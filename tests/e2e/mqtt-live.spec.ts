/**
 * The app's live layer against a real Mosquitto (plan v0.2 C20 part B; spec H13, H14, H15;
 * DESIGN §12.3, §12.5).
 *
 * The interface these tests fix:
 * - face B `state.transport(): {lock: 'held' | 'waiting' | 'none', connected}` and
 *   `state.bundle(): {source: 'git' | 'mqtt', version, generation, watermark} | null` (H14), the
 *   watermark being `bundleOrderKey`'s;
 * - the pairing screen's paste field ("Token or code", button "Connect") takes a `trip1:` join
 *   code (H16); the join code lives in IndexedDB `kv`, never in `localStorage` (H15);
 * - one browsing context holds the Web Lock `trip-mqtt` and the connection; a context becoming
 *   visible steals it; the loser disconnects and doesn't reconnect (H13);
 * - every bundle candidate (git or MQTT) is validated; the held `version` again is a no-op;
 *   otherwise `compareBundles` with git winning a full tie; never an older bundle (H14);
 * - each new outbox op goes out on `ops`, sealed with the room key; un-acked ops go out again on
 *   reconnect, acked ones don't (H4, H15); mqtt.js loads only with a relay join code (H15);
 * - diagnostics counts dropped live messages once a transport exists (H3).
 *
 * One broker and one per-config build (`config.json` naming the broker's websockets listener, so
 * the CSP admits it) for the file; each test serves its own app and opens its own context, with a
 * fresh room, so a retained bundle never crosses tests.
 *
 * Synthetic data only: the demo fixture, random rooms and keys, a synthetic relay login.
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import * as core from '@trip/core';
import {
  type AppServer,
  type AppSession,
  TRIP_NAME,
  enqueue,
  openApp,
  pair,
  ready,
  startApp,
  tickIntent,
} from './support/app.js';
import {
  BUNDLE_PATH,
  type BundleObject,
  type MadeJoinCode,
  type Mosquitto,
  type RawClient,
  type RelayBuild,
  type TransportView,
  TIE_TRIP_NAME,
  becomeVisible,
  buildRelayApp,
  diagnostics,
  heldBundle,
  higherWatermarkBundle,
  makeJoinCode,
  pasteJoinCode,
  rawClient,
  rawPublish,
  standIn,
  startMosquitto,
  storedText,
  tieBundle,
  transportLock,
  transportState,
} from './support/relay-app.js';

test.describe.configure({ timeout: 120_000 });
test.use({ actionTimeout: 15_000 });

let broker: Mosquitto | undefined;
let build: RelayBuild | undefined;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  broker = await startMosquitto();
  build = await buildRelayApp(broker);
});

test.afterAll(async () => {
  build?.remove();
  await broker?.stop();
});

function theBroker(): Mosquitto {
  if (broker === undefined) throw new Error('the broker did not start');
  return broker;
}
function theBuild(): RelayBuild {
  if (build === undefined) throw new Error('the relay build is missing');
  return build;
}

/** What each test opens: a served app, a paired session, a join code for a fresh room. */
interface Live {
  server: AppServer;
  s: AppSession;
  made: MadeJoinCode;
  close(): Promise<void>;
}

async function openLive(browser: Parameters<typeof openApp>[0]): Promise<Live> {
  const server = await startApp({ dir: theBuild().dir });
  const s = await openApp(browser, server);
  await pair(s, server);
  const made = makeJoinCode(theBroker());
  return {
    server,
    s,
    made,
    close: async () => {
      await s.close();
      await server.close();
    },
  };
}

/** Waits until face B's transport matches `want`; a bridge without `state.transport()` fails at once. */
async function waitTransport(page: Page, want: Partial<TransportView>): Promise<void> {
  await transportState(page);
  await expect.poll(() => transportState(page), { timeout: 20_000 }).toMatchObject(want);
}

/** Pastes the join code and waits for the page to hold the lock and be connected. */
async function joinAndConnect(live: Live): Promise<void> {
  await pasteJoinCode(live.s.page, live.server.url, live.made.text);
  await waitTransport(live.s.page, { lock: 'held', connected: true });
}

function b1Of(server: AppServer): { text: string; bundle: BundleObject } {
  const file = server.mock.file('bundle', BUNDLE_PATH);
  if (file === undefined) throw new Error('startApp seeded no bundle');
  return { text: file.text, bundle: JSON.parse(file.text) as BundleObject };
}

/** The held-bundle read C20 adds, as expected for `bundle` from `source`. */
function heldAs(source: 'git' | 'mqtt', bundle: unknown): Record<string, unknown> {
  const key = core.bundleOrderKey(bundle);
  return {
    source,
    version: (bundle as { version: string }).version,
    generation: key.generation,
    watermark: key.watermark,
  };
}

function watermarkSum(bundle: unknown): number {
  return Object.values(core.bundleOrderKey(bundle).watermark).reduce((a, b) => a + b, 0);
}

/** Publishes `bundle` retained on the room's bundle topic from a Node stand-in (QoS 1). */
async function publishRetained(made: MadeJoinCode, bundle: unknown): Promise<void> {
  const t = await standIn(theBroker(), made);
  try {
    await t.publish('bundle', bundle, { retain: true });
  } finally {
    t.disconnect();
  }
}

/** Clears the room's retained bundle (an empty retained payload). */
async function clearRetained(made: MadeJoinCode): Promise<void> {
  const c = await rawClient(theBroker());
  try {
    await rawPublish(c, made.topics.bundle, new Uint8Array(0), true);
  } finally {
    c.end(true);
  }
}

/** Reloads and waits until the page has fetched the git bundle again (a GET of `bundle.json`). */
async function reloadAndRefetch(live: Live): Promise<void> {
  const fetches = (): number =>
    live.server.requests().filter((r) => r.path.endsWith(BUNDLE_PATH)).length;
  const before = fetches();
  await live.s.page.reload();
  await ready(live.s.page);
  await expect.poll(fetches, { timeout: 15_000 }).toBeGreaterThan(before);
  // The fetched candidate has been through the held-bundle decision once ready settles again.
  await ready(live.s.page);
}

/** A held MQTT bundle B2 with a higher watermark than the git B1 (the "higher → mqtt" setup). */
async function holdMqttBundle(
  live: Live,
): Promise<{ b1: BundleObject; b2Text: string; b2: BundleObject }> {
  const { bundle: b1 } = b1Of(live.server);
  const b2Text = await higherWatermarkBundle();
  const b2 = JSON.parse(b2Text) as BundleObject;
  // The precondition the case rests on: same generation, strictly higher watermark.
  expect(core.bundleOrderKey(b2).generation).toBe(core.bundleOrderKey(b1).generation);
  expect(watermarkSum(b2)).toBeGreaterThan(watermarkSum(b1));
  await publishRetained(live.made, b2);
  await joinAndConnect(live);
  await expect.poll(() => heldBundle(live.s.page), { timeout: 20_000 }).toEqual(heldAs('mqtt', b2));
  return { b1, b2Text, b2 };
}

test.describe('H13: one browsing context holds the MQTT connection (Web Lock trip-mqtt)', () => {
  /** Page A paired and connected; page B opened in the same context (same storage, same locks). */
  async function twoPages(
    browser: Parameters<typeof openApp>[0],
  ): Promise<{ live: Live; b: Page }> {
    const live = await openLive(browser);
    await joinAndConnect(live);
    const b = await live.s.page.context().newPage();
    await b.goto(live.server.url);
    await ready(b);
    return { live, b };
  }

  test('two pages in one context: the first holds the lock and is connected, the second waits and is not connected; one holder in navigator.locks', async ({
    browser,
  }) => {
    const { live, b } = await twoPages(browser);
    try {
      await waitTransport(b, { lock: 'waiting', connected: false });
      expect(await transportState(live.s.page)).toEqual({ lock: 'held', connected: true });
      expect(await transportLock(b)).toEqual({ held: 1, waiting: 1 });
    } finally {
      await live.close();
    }
  });

  test('a page becoming visible steals the lock: it holds and connects, the loser lets go, disconnects and does not reconnect', async ({
    browser,
  }) => {
    const { live, b } = await twoPages(browser);
    const a = live.s.page;
    try {
      await waitTransport(b, { lock: 'waiting', connected: false });
      await becomeVisible(b);
      await waitTransport(b, { lock: 'held', connected: true });
      await expect
        .poll(
          async () => {
            const t = await transportState(a);
            return t.lock !== 'held' && !t.connected;
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      expect((await transportLock(a)).held).toBe(1);
      // No reconnect while it doesn't hold the lock: A stays off, and B (same client id) stays on.
      await a.waitForTimeout(3_000);
      const after = await transportState(a);
      expect(after.lock).not.toBe('held');
      expect(after.connected).toBe(false);
      expect(await transportState(b)).toEqual({ lock: 'held', connected: true });
      expect((await transportLock(b)).held).toBe(1);
    } finally {
      await live.close();
    }
  });
});

test.describe('H14: the held bundle, git vs MQTT (state.bundle())', () => {
  test('paired over git only: state.bundle() reports the git bundle, its version, generation and watermark', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    try {
      const { bundle: b1 } = b1Of(live.server);
      expect(await heldBundle(live.s.page)).toEqual(heldAs('git', b1));
    } finally {
      await live.close();
    }
  });

  test('an MQTT bundle with a higher watermark than the git one: the app holds the MQTT one', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    try {
      const { b2 } = await holdMqttBundle(live);
      expect(await heldBundle(live.s.page)).toEqual(heldAs('mqtt', b2));
    } finally {
      await live.close();
    }
  });

  test('a tie (same generation and watermark, another version): the app keeps the git one, and shows its trip name', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    try {
      const { bundle: b1 } = b1Of(live.server);
      const tie = tieBundle(b1);
      expect(tie.version).not.toBe(b1.version);
      expect(JSON.stringify(tie.files)).toContain(TIE_TRIP_NAME);
      expect(core.checkBundleOrdering(tie)).toEqual({ ok: true });
      await publishRetained(live.made, tie);
      await joinAndConnect(live);
      // The retained tie arrives with the subscription; give the decision time to run.
      await live.s.page.waitForTimeout(3_000);
      expect(await heldBundle(live.s.page)).toEqual(heldAs('git', b1));
      await live.s.page.goto(live.server.url);
      await ready(live.s.page);
      const screen = await live.s.screen();
      expect(screen).toContain(TRIP_NAME);
      expect(screen).not.toContain(TIE_TRIP_NAME);
    } finally {
      await live.close();
    }
  });

  test('an MQTT bundle that fails validation (its version does not match its content) is never held, even with a higher watermark', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    try {
      const { bundle: b1 } = b1Of(live.server);
      const b2 = JSON.parse(await higherWatermarkBundle()) as BundleObject;
      expect(watermarkSum(b2)).toBeGreaterThan(watermarkSum(b1));
      const forged = { ...b2, version: `sha256-${'0'.repeat(64)}` };
      await publishRetained(live.made, forged);
      await joinAndConnect(live);
      await live.s.page.waitForTimeout(3_000);
      expect(await heldBundle(live.s.page)).toEqual(heldAs('git', b1));
    } finally {
      await live.close();
    }
  });

  test('never an older bundle: holding the MQTT one, a reload that fetches the older git bundle keeps the MQTT one', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    try {
      const { b2 } = await holdMqttBundle(live);
      // Only git offers a candidate now: the mock still serves B1, and the retained B2 is gone.
      await clearRetained(live.made);
      await reloadAndRefetch(live);
      await waitTransport(live.s.page, { connected: true });
      expect(await heldBundle(live.s.page)).toEqual(heldAs('mqtt', b2));
    } finally {
      await live.close();
    }
  });

  test('the held version again is a no-op: git serving the MQTT bundle’s exact bytes leaves it held as source mqtt', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    try {
      const { b2Text, b2 } = await holdMqttBundle(live);
      await live.server.mock.seed('bundle', BUNDLE_PATH, b2Text);
      await clearRetained(live.made);
      await reloadAndRefetch(live);
      expect(await heldBundle(live.s.page)).toEqual(heldAs('mqtt', b2));
    } finally {
      await live.close();
    }
  });
});

test.describe('H15: start, storage and ops over the relay', () => {
  test('the pasted join code is stored in IndexedDB kv and nowhere in localStorage', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    try {
      await joinAndConnect(live);
      const stored = await storedText(live.s.page);
      expect(stored.kv).toContain(live.made.code.room);
      expect(stored.local).not.toContain(live.made.code.room);
      expect(stored.local).not.toContain(live.made.code.key);
      expect(stored.local).not.toContain(core.JOIN_CODE_PREFIX);
    } finally {
      await live.close();
    }
  });

  test('mqtt.js loads only with a relay join code: not requested by a git-only page, requested once the join code is pasted', async ({
    browser,
  }) => {
    const chunks = theBuild().mqttChunks;
    // mqtt.js is in the build, and not in an entry chunk index.html loads.
    expect(chunks.length).toBeGreaterThan(0);
    for (const entry of theBuild().entryChunks) expect(chunks).not.toContain(entry);
    const live = await openLive(browser);
    try {
      const loaded = (): Promise<string[]> =>
        live.s.page.evaluate(
          (names) =>
            performance
              .getEntriesByType('resource')
              .map((e) => new URL(e.name).pathname)
              .filter((p) => names.some((n) => p.endsWith(`/${n}`))),
          chunks,
        );
      await live.s.page.waitForTimeout(2_000);
      expect(await loaded()).toEqual([]);
      await joinAndConnect(live);
      expect((await loaded()).length).toBeGreaterThan(0);
    } finally {
      await live.close();
    }
  });

  test('an op made in the app is published on ops, sealed with the room key: a Node stand-in subscriber receives it whole', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    const phone = await standIn(theBroker(), live.made);
    const got: Record<string, unknown>[] = [];
    phone.on('ops', (msg) => {
      got.push(msg as Record<string, unknown>);
    });
    try {
      await joinAndConnect(live);
      const op = await enqueue(live.s.page, tickIntent('task-relay-1'));
      await expect
        .poll(() => got.filter((m) => m['id'] === op.id).length, { timeout: 15_000 })
        .toBe(1);
      expect(got.find((m) => m['id'] === op.id)).toEqual(op);
    } finally {
      phone.disconnect();
      await live.close();
    }
  });

  test('an un-acked op is published again when the app reconnects (reload)', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    const phone = await standIn(theBroker(), live.made);
    const ids: unknown[] = [];
    phone.on('ops', (msg) => {
      ids.push((msg as { id?: unknown }).id);
    });
    try {
      await joinAndConnect(live);
      const op = await enqueue(live.s.page, tickIntent('task-relay-2'));
      await expect.poll(() => ids.filter((i) => i === op.id).length, { timeout: 15_000 }).toBe(1);
      await live.s.page.reload();
      await ready(live.s.page);
      await expect.poll(() => ids.filter((i) => i === op.id).length, { timeout: 20_000 }).toBe(2);
    } finally {
      phone.disconnect();
      await live.close();
    }
  });

  test('an acked op is not published again when the app reconnects', async ({ browser }) => {
    const live = await openLive(browser);
    const phone = await standIn(theBroker(), live.made);
    const ids: unknown[] = [];
    phone.on('ops', (msg) => {
      ids.push((msg as { id?: unknown }).id);
    });
    try {
      await joinAndConnect(live);
      const op = await enqueue(live.s.page, tickIntent('task-relay-3'));
      await expect.poll(() => ids.filter((i) => i === op.id).length, { timeout: 15_000 }).toBe(1);
      await phone.publish('ack', { ids: [op.id] });
      await live.s.page.waitForTimeout(3_000);
      await live.s.page.reload();
      await ready(live.s.page);
      await waitTransport(live.s.page, { lock: 'held', connected: true });
      await live.s.page.waitForTimeout(4_000);
      expect(ids.filter((i) => i === op.id)).toHaveLength(1);
    } finally {
      phone.disconnect();
      await live.close();
    }
  });

  test('diagnostics with a transport: "Dropped live messages" is a count (no "no live transport" text) and counts a message that fails to open', async ({
    browser,
  }) => {
    const live = await openLive(browser);
    let raw: RawClient | undefined;
    try {
      await joinAndConnect(live);
      const page = live.s.page;
      await page.goto(new URL('#/p/diagnostics', live.server.url).href);
      await ready(page);
      const row = page.getByRole('row', { name: /Dropped live messages/ });
      await expect(row).toBeVisible();
      await expect(row).not.toContainText('no live transport');
      await expect(row).toContainText('0');
      expect((await diagnostics(page))['droppedMessages']).toBe(0);

      raw = await rawClient(theBroker());
      // On the bundle topic, which the app surely subscribes to; not retained.
      await rawPublish(raw, live.made.topics.bundle, 'not a sealed payload');
      await expect
        .poll(async () => (await diagnostics(page))['droppedMessages'], { timeout: 15_000 })
        .toBe(1);
      await page.reload();
      await ready(page);
      await expect(page.getByRole('row', { name: /Dropped live messages/ })).not.toContainText(
        'no live transport',
      );
    } finally {
      raw?.end(true);
      await live.close();
    }
  });
});
