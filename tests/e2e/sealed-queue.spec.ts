/**
 * Chunk 49 (plan-v0.2 C28; issue #49): the content-free digest and the sealed queue, through
 * face B (the bridge, `world.setZone`, the lockstep clock), face C (a real sender in test mode, the
 * recording fake push endpoint, `firePush` / `notifications()`) and the accessibility tree
 * (DESIGN-v25 §14.1; spec `.ai/reports/49-sealed-queue-spec.md` calls 1-14; residue R7-07,
 * R7P-04; D2-32). Core's planner, ids, padding and digest instants are proven by
 * `packages/core/src/sealed-queue.test.ts`; this file proves the app and its service worker wire
 * them to the sender, and that no dummy ever produces a push (the plan's Acceptance).
 *
 * Data: the `reminders` overlay (`2026-11-harbor-visit`, 11-06..12) plus the "Harbor dinner"
 * Scheduled Activity (11-08 19:00), as `calendar-export.spec.ts` has it. CLOCK is 11-05 12:00Z;
 * `ferry` (time-only) reminds 11-06 15:45Z; `laundry` (time and location) is never queued.
 *
 * Contract this file pins (for the implementer):
 * - Each test: a push build (config `push`), the app served with the GitHub mock seeded with the
 *   data, a persistent context with `timezoneId`, Playwright's clock fixed at CLOCK before boot,
 *   `PushManager` stubbed onto the fake endpoint with a key pair this file keeps, paired, the
 *   bridge clock frozen at CLOCK, a join code with a push block pasted, "Turn on" pressed. The
 *   sender runs in test mode, its clock set to CLOCK before the first queue put.
 * - Settings › Notifications & calendar (`#/p/settings/notifications-calendar`) has checkboxes
 *   "Reminders while the app is closed" (`reminders.layers.sealed`) and "Daily reminder digest"
 *   (`reminders.layers.digest`), shown only once a join code with a push block is stored.
 * - `__trip.state.sealedQueue.current()` resolves at least `{secret}`: the device's
 *   per-subscription HMAC secret, base64url (call 4), so this file can compute the opaque ids.
 * - `__trip.world.setZone(zone)`: overrides `deviceZone()` in the page and the service worker and
 *   runs the app's zone check (call 13).
 * - A sealed item's notification has the reminder's occurrence id as its tag and its Task text in
 *   title or body; one computed in another zone names that zone (call 9). A dummy shows "Reminders
 *   refreshed" (call 3). The digest's notification has tag `digest` and lists the day's items or
 *   says nothing is due (call 11).
 *
 * Synthetic data only.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Download, Page, TestInfo } from '@playwright/test';
import {
  SEALED_HORIZON_MS,
  digestInstants,
  dueReminders,
  planSealedQueue,
  toICS,
  type LoadOk,
} from '@trip/core';
import { pairApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { openSession } from '../../packages/trip-drive/src/index.js';
import {
  buildPushApp,
  freePort,
  makePushJoinCode,
  pasteJoinCode,
  pushStub,
  stubWorkerPush,
  startPushEndpoint,
  startTestSender,
  vapidPair,
  type PushBuild,
  type PushEndpoint,
  type PushJoinCode,
  type TestSender,
  type Vapid,
} from './support/push-app.js';
import { BUILTIN_TASKS, TRIP, USER, loadData, reminderFiles } from './support/reminders-data.js';
import {
  advanceTogether,
  bridge,
  decryptPush,
  deliveryLog,
  keyedSubscription,
  startPushDataApp,
  storedSub,
  type KeyedSubscription,
  type StoredItem,
} from './support/sealed-queue.js';
import { SW_VERBS, type SwSession } from './support/sw-session.js';
import { ROOT } from './support/spawn.js';

test.describe.configure({ timeout: 300_000 });
test.use({ actionTimeout: 15_000 });

const CLOCK = '2026-11-05T12:00:00.000Z';
const CLOCK_MS = Date.parse(CLOCK);
const DAY_MS = 86_400_000;
const SETTINGS = '#/p/settings/notifications-calendar';
const SEALED = 'Reminders while the app is closed';
const DIGEST = 'Daily reminder digest';
const LAYER_KEY: Record<string, string> = {
  [SEALED]: 'reminders.layers.sealed',
  [DIGEST]: 'reminders.layers.digest',
};
const FERRY_ID = `${TRIP}.ferry.2026-11-06T16:00`;
const TEXT = {
  ferry: 'Confirm ferry tickets',
  laundry: 'Collect laundry',
  bikes: 'Return rental bikes',
};
const DINNER_NAME = 'Harbor dinner';
const CAL_FILE = `${USER}/calendar/2026.json`;
const CAL_TEXT = `${JSON.stringify(
  {
    $schema: 'urn:trip:schema:calendar',
    'harbor-dinner': { name: DINNER_NAME, at: '2026-11-08T19:00', location: 'example.harbor' },
  },
  null,
  2,
)}\n`;
const files = (): Record<string, string> => ({ ...reminderFiles(), [CAL_FILE]: CAL_TEXT });
const SEALED_ON = { 'reminders.layers.sealed': true };
const DIGEST_ON = { 'reminders.layers.digest': true };

let build: PushBuild | undefined;
let senderPort = 0;
let senderUrl = '';
let vapid: Vapid | undefined;
let data: LoadOk | undefined;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  senderPort = await freePort();
  senderUrl = `http://127.0.0.1:${String(senderPort)}`;
  vapid = vapidPair();
  build = await buildPushApp({ senderUrl, vapidPublicKey: vapid.pub });
  data = await loadData(files());
});

test.afterAll(() => {
  build?.remove();
});

const need = <T>(v: T | undefined, what: string): T => {
  if (v === undefined) throw new Error(`${what} is missing`);
  return v;
};

interface World {
  app: DemoApp;
  context: BrowserContext;
  s: SwSession;
  page: Page;
  sender: TestSender;
  fake: PushEndpoint;
  join: PushJoinCode;
  keyed: KeyedSubscription;
  /** The fake endpoint's name for this subscription (`fake.to(name)`). */
  name: string;
  /** Every `v1/subscribe` body the page sent, in order. */
  subscribes: { digest?: unknown }[];
  close(): Promise<void>;
}

/** Calls the bridge clock and waits for the app to settle. */
async function settle(page: Page, iso: string): Promise<void> {
  await bridge(page, 'state.ready');
  await bridge(page, 'world.setClock', iso);
}

async function openWorld(
  browser: Browser,
  testInfo: TestInfo,
  opts: { zone?: string; paste?: boolean } = {},
): Promise<World> {
  const zone = opts.zone ?? 'UTC';
  const app = await startPushDataApp(need(build, 'the push build').dir, files());
  const origin = new URL(app.url).origin;
  const fake = await startPushEndpoint();
  const sender = await startTestSender({ port: senderPort, origin, vapid: need(vapid, 'VAPID') });
  // The sender's test clock starts at real time; the fixture trip is 2026-11 (hand-off trap).
  await sender.clock({ nowMs: CLOCK_MS });
  const join = makePushJoinCode({ senderUrl, vapidPublicKey: need(vapid, 'VAPID').pub });
  await sender.registerToken(join.token);
  const name = `c28-${String(testInfo.workerIndex)}-${testInfo.testId}`;
  const keyed = keyedSubscription(fake.endpoint(name));
  const { viewport, userAgent, deviceScaleFactor } = devices['Desktop Chrome'];
  const context = await browser.browserType().launchPersistentContext('', {
    channel: 'chromium',
    viewport,
    userAgent,
    deviceScaleFactor,
    timezoneId: zone,
    acceptDownloads: true,
  });
  await context.clock.setFixedTime(CLOCK);
  await context.grantPermissions(['notifications'], { origin });
  await context.addInitScript(pushStub, keyed.sub);
  // No share sheet: the calendar export takes its download fallback.
  await context.addInitScript(() => {
    for (const k of ['share', 'canShare']) {
      Object.defineProperty(Navigator.prototype, k, { value: undefined, configurable: true });
    }
  });
  const subscribes: { digest?: unknown }[] = [];
  context.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/v1/subscribe')) {
      subscribes.push(req.postDataJSON() as { digest?: unknown });
    }
  });
  for (const p of context.pages()) await p.close();
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  const session = await openSession({ browser: via, baseURL: app.url });
  const missing = SW_VERBS.filter(
    (v) => typeof (session as unknown as Record<string, unknown>)[v] !== 'function',
  );
  if (missing.length > 0) throw new Error(`trip-drive lacks ${missing.join(', ')}`);
  const s = session as unknown as SwSession;
  const close = async (): Promise<void> => {
    await s.close();
    await context.close().catch(() => undefined);
    await sender.close();
    await fake.close();
    await app.close();
  };
  try {
    await pairApp(session, app);
    await settle(s.page, CLOCK);
    if (opts.paste !== false) {
      await pasteJoinCode(s.page, app.url, join.text);
      await settle(s.page, CLOCK);
      await turnOn(s.page);
      // The worker's pushManager is the browser's: give it the page's stubbed subscription.
      await stubWorkerPush(context, keyed.sub, need(vapid, 'VAPID').pub);
    }
  } catch (err) {
    await close();
    throw err;
  }
  return { app, context, s, page: s.page, sender, fake, join, keyed, name, subscribes, close };
}

/** Presses "Turn on" in the pairing screen's Notifications group (C22b). */
async function turnOn(page: Page): Promise<void> {
  const group = page.getByRole('group', { name: 'Notifications' });
  await expect(group).toBeVisible();
  await group.getByRole('button', { name: 'Turn on' }).click();
  await expect(group.getByRole('button', { name: 'Turn off' })).toBeVisible({ timeout: 15_000 });
}

async function openHash(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await bridge(page, 'state.ready');
}

/** Sets the named Notifications & calendar checkboxes to `on`. */
async function setLayers(page: Page, names: string[], on = true): Promise<void> {
  await openHash(page, SETTINGS);
  for (const name of names) {
    const box = page.getByRole('checkbox', { name, exact: true });
    await expect(box).toBeVisible({ timeout: 10_000 });
    await box.setChecked(on);
    await expect(box).toBeChecked({ checked: on });
    // The box shows checked before the settings write lands; wait for the resolved value so a
    // step that reads the stack next (an export, a sync) sees it.
    await expect
      .poll(() => bridge<{ value: unknown }>(page, 'state.settings.resolve', LAYER_KEY[name]), {
        timeout: 5_000,
      })
      .toMatchObject({ value: on });
  }
}

/** The device secret, as bytes (`state.sealedQueue.current().secret`, base64url). */
async function secretOf(page: Page): Promise<Uint8Array> {
  const cur = await bridge<{ secret?: string }>(page, 'state.sealedQueue.current');
  if (typeof cur.secret !== 'string') throw new Error('state.sealedQueue.current() has no secret');
  return new Uint8Array(Buffer.from(cur.secret, 'base64url'));
}

interface Real {
  occurrenceId: string;
  deliverAt: string;
  message: { kind: string; id: string; title: string; at: string; zone: string };
}

/** The real (non-dummy) items core plans for this device at `nowMs` in `zone`. */
async function realPlan(secret: Uint8Array, nowMs: number, zone: string): Promise<Real[]> {
  const items = await planSealedQueue(need(data, 'data'), {
    nowMs,
    deviceZone: zone,
    settings: SEALED_ON,
    builtinTasks: BUILTIN_TASKS,
    secret,
  });
  return items
    .map((i) => ({ ...i, message: JSON.parse(i.plaintext) as Real['message'] }))
    .filter((i) => i.message.kind === 'sealed')
    .map(({ occurrenceId, deliverAt, message }) => ({ occurrenceId, deliverAt, message }));
}

const queueOf = (w: World): StoredItem[] => storedSub(w.sender, w.keyed.sub.endpoint)?.queue ?? [];

const decryptItem = (w: World, item: StoredItem): { kind: string; [k: string]: unknown } =>
  JSON.parse(decryptPush(Buffer.from(item.ciphertext, 'base64url'), w.keyed)) as {
    kind: string;
  };

/** Waits for the sender to hold a non-empty queue for this subscription. */
async function queued(w: World): Promise<StoredItem[]> {
  await expect.poll(() => queueOf(w).length, { timeout: 20_000 }).toBeGreaterThan(0);
  return queueOf(w);
}

/** Reloads at `iso` (Playwright's clock and the bridge clock), the "app open" trigger. */
async function reopen(w: World, iso: string): Promise<void> {
  await w.context.clock.setFixedTime(iso);
  await w.page.reload();
  await w.page.waitForFunction(
    () => typeof (window as unknown as { __trip?: unknown }).__trip === 'object',
  );
  await settle(w.page, iso);
}

const shownText = (n: { title: string; body: string }): string => `${n.title}\n${n.body}`;

test.describe('the sealed queue and the digest (C28)', () => {
  test('no dummy ever produces a push: over a 16-day lockstep run with a reopen a day, the queue stays a multiple of 16, every dummy is due in (now+H, now+2H], and the delivery log holds only real occurrence ids, ferry among them', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await setLayers(w.page, [SEALED]);
      await queued(w);
      const secret = await secretOf(w.page);
      const realIds = new Set<string>();
      let now = CLOCK_MS;
      const check = async (at: number): Promise<void> => {
        const real = await realPlan(secret, at, 'UTC');
        for (const r of real) realIds.add(r.occurrenceId);
        const ids = new Set(real.map((r) => r.occurrenceId));
        await expect
          .poll(
            () => {
              const q = queueOf(w);
              const dummies = q.filter((i) => !ids.has(i.occurrenceId));
              return {
                multipleOf16: q.length >= 16 && q.length % 16 === 0,
                realHeld: real.every((r) => q.some((i) => i.occurrenceId === r.occurrenceId)),
                dummiesPastHorizon: dummies.every((d) => {
                  const t = Date.parse(d.deliverAt);
                  return t > at + SEALED_HORIZON_MS && t <= at + 2 * SEALED_HORIZON_MS;
                }),
              };
            },
            { timeout: 20_000, message: `queue at ${new Date(at).toISOString()}` },
          )
          .toEqual({ multipleOf16: true, realHeld: true, dummiesPastHorizon: true });
      };
      await check(now);
      for (let day = 1; day <= 16; day += 1) {
        now = await advanceTogether(w.page, w.sender, DAY_MS);
        await reopen(w, new Date(now).toISOString());
        await check(now);
      }
      expect(now - CLOCK_MS).toBeGreaterThanOrEqual(SEALED_HORIZON_MS);
      const sealed = deliveryLog(w.sender.stateDir).filter((l) => l.kind === 'sealed');
      const ferry = (await realPlan(secret, CLOCK_MS, 'UTC')).find(
        (r) => r.message.id === FERRY_ID,
      );
      expect(ferry, 'ferry is in the first plan').toBeDefined();
      expect(sealed.map((l) => l.occurrenceId)).toContain(ferry?.occurrenceId);
      const strays = sealed.filter((l) => !realIds.has(l.occurrenceId ?? ''));
      expect(strays, 'sealed deliveries whose id is no real occurrence (a dummy)').toEqual([]);
    } finally {
      await w.close();
    }
  });

  test("a zone change (world.setZone) replaces the whole queue: every stored ciphertext is new, the real items are core's plan for the new zone, and the digest is re-posted for it", async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await setLayers(w.page, [SEALED, DIGEST]);
      const before = new Set((await queued(w)).map((i) => i.ciphertext));
      const secret = await secretOf(w.page);
      await bridge(w.page, 'world.setZone', 'Asia/Tokyo');
      await expect
        .poll(() => queueOf(w).filter((i) => before.has(i.ciphertext)).length, { timeout: 20_000 })
        .toBe(0);
      const q = queueOf(w);
      expect(q.length % 16).toBe(0);
      const tokyo = await realPlan(secret, CLOCK_MS, 'Asia/Tokyo');
      const held = q
        .map((i) => ({ i, m: decryptItem(w, i) }))
        .filter(({ m }) => m.kind === 'sealed')
        .map(({ i, m }) => ({
          occurrenceId: i.occurrenceId,
          deliverAt: i.deliverAt,
          message: m as unknown as Real['message'],
        }));
      const key = (r: Real): string => r.occurrenceId;
      expect([...held].sort((a, b) => key(a).localeCompare(key(b)))).toEqual(
        [...tokyo].sort((a, b) => key(a).localeCompare(key(b))),
      );
      for (const r of held) expect(r.message.zone).toBe('Asia/Tokyo');
      await expect
        .poll(() => (storedSub(w.sender, w.keyed.sub.endpoint)?.digest ?? []).map((d) => d.at), {
          timeout: 20_000,
        })
        .toEqual(
          digestInstants({ nowMs: CLOCK_MS, deviceZone: 'Asia/Tokyo', settings: DIGEST_ON }),
        );
    } finally {
      await w.close();
    }
  });

  test('a sealed item delivered at its time is opaque to the sender and the push service, and shows its notification (tag = occurrence id) only once decrypted on the device', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await setLayers(w.page, [SEALED]);
      const secret = await secretOf(w.page);
      const ferry = (await realPlan(secret, CLOCK_MS, 'UTC')).find(
        (r) => r.message.id === FERRY_ID,
      );
      await expect
        .poll(() => queueOf(w).map((i) => i.occurrenceId), { timeout: 20_000 })
        .toContain(ferry?.occurrenceId);
      // Only the sender's clock moves: the page stays at CLOCK, so its in-app layer stays quiet.
      await w.sender.clock({ nowMs: Date.parse('2026-11-06T15:46:00Z') });
      await expect.poll(() => w.fake.to(w.name).length, { timeout: 15_000 }).toBeGreaterThan(0);
      const secrets = [TEXT.ferry, FERRY_ID, 'ferry'];
      const store = w.sender.storeText();
      for (const s of secrets) expect(store, `store.json holds ${s}`).not.toContain(s);
      for (const req of w.fake.to(w.name)) {
        for (const s of secrets) expect(req.body.toString('latin1')).not.toContain(s);
      }
      const plain = w.fake
        .to(w.name)
        .map((r) => decryptPush(r.body, w.keyed))
        .find((p) => (JSON.parse(p) as { id?: string }).id === FERRY_ID);
      expect(plain, 'a recorded push decrypts to the ferry reminder').toBeDefined();
      expect((await w.s.notifications()).map((n) => n.tag)).not.toContain(FERRY_ID);
      await w.s.firePush(plain ?? '');
      const shown = (await w.s.notifications()).find((n) => n.tag === FERRY_ID);
      expect(shown, 'a notification tagged with the occurrence id').toBeDefined();
      expect(shownText(shown ?? { title: '', body: '' })).toContain(TEXT.ferry);
    } finally {
      await w.close();
    }
  });

  test('a sealed item computed in another zone shows its reminder with a line naming the old zone, and the worker replaces the queue', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await setLayers(w.page, [SEALED]);
      const q = await queued(w);
      const old = q.map((i) => decryptItem(w, i)).find((m) => m['id'] === FERRY_ID);
      expect(old, 'the UTC queue holds ferry').toBeDefined();
      expect(old?.['zone']).toBe('UTC');
      await bridge(w.page, 'world.setZone', 'Asia/Tokyo');
      const before = new Set(queueOf(w).map((i) => i.ciphertext));
      await w.s.firePush(JSON.stringify(old));
      const shown = (await w.s.notifications()).find((n) => n.tag === FERRY_ID);
      expect(shown, 'the old-zone item still shows').toBeDefined();
      const text = shownText(shown ?? { title: '', body: '' });
      expect(text).toContain(TEXT.ferry);
      expect(text).toContain('UTC');
      await expect
        .poll(() => queueOf(w).filter((i) => before.has(i.ciphertext)).length, { timeout: 20_000 })
        .toBe(0);
    } finally {
      await w.close();
    }
  });

  test('a dummy that reaches the device still shows a neutral "Reminders refreshed" notification', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await setLayers(w.page, [SEALED]);
      const dummy = (await queued(w)).map((i) => decryptItem(w, i)).find((m) => m.kind === 'dummy');
      expect(dummy, 'the queue is padded with dummies').toBeDefined();
      await w.s.firePush(JSON.stringify(dummy));
      const shown = await w.s.notifications();
      expect(shown.map(shownText).join('\n')).toMatch(/Reminders refreshed/);
    } finally {
      await w.close();
    }
  });

  test('turning the sealed layer off replaces the queue with []', async ({ browser }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await setLayers(w.page, [SEALED]);
      await queued(w);
      await setLayers(w.page, [SEALED], false);
      await expect.poll(() => queueOf(w).length, { timeout: 20_000 }).toBe(0);
    } finally {
      await w.close();
    }
  });

  test('the digest schedule is posted as UTC instants: [] while the digest is off, then 08:00 New York each day from 2026-11-05T13:00Z, as core computes', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo, { zone: 'America/New_York' });
    try {
      await expect.poll(() => w.subscribes.length, { timeout: 15_000 }).toBeGreaterThan(0);
      expect(w.subscribes[0]?.digest).toEqual([]);
      await setLayers(w.page, [DIGEST]);
      const want = digestInstants({
        nowMs: CLOCK_MS,
        deviceZone: 'America/New_York',
        settings: DIGEST_ON,
      });
      expect(want[0]).toBe('2026-11-05T13:00:00.000Z');
      await expect.poll(() => w.subscribes.at(-1)?.digest, { timeout: 20_000 }).toEqual(want);
      expect((storedSub(w.sender, w.keyed.sub.endpoint)?.digest ?? []).map((d) => d.at)).toEqual(
        want,
      );
    } finally {
      await w.close();
    }
  });

  test("a digest push lists the day's items from local data (tag digest), and says nothing is due on a day with none", async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await setLayers(w.page, [DIGEST]);
      const day = '2026-11-06T09:00:00.000Z';
      await bridge(w.page, 'world.setClock', day);
      const today = dueReminders(need(data, 'data'), {
        nowMs: Date.parse(day),
        deviceZone: 'UTC',
        location: null,
        builtinTasks: BUILTIN_TASKS,
      });
      expect(today.map((r) => r.id)).toContain(FERRY_ID);
      await w.s.firePush('{"kind":"digest"}');
      let shown = (await w.s.notifications()).filter((n) => n.tag === 'digest');
      expect(shown).toHaveLength(1);
      const text = shownText(shown[0] ?? { title: '', body: '' });
      expect(text).toMatch(new RegExp(`${TEXT.ferry}|${TEXT.laundry}`));
      expect(text).not.toContain(TEXT.bikes); // due 11-09, not today
      expect((await w.s.notifications()).map((n) => n.tag)).not.toContain('trip-push');
      await bridge(w.page, 'world.setClock', '2026-11-20T09:00:00.000Z');
      await w.s.firePush('{"kind":"digest"}');
      shown = (await w.s.notifications()).filter((n) => n.tag === 'digest');
      expect(shown).toHaveLength(1);
      const empty = shownText(shown[0] ?? { title: '', body: '' });
      expect(empty).toMatch(/nothing/i);
      expect(empty).not.toContain(TEXT.ferry);
    } finally {
      await w.close();
    }
  });

  test('with the sealed queue on, the trip export equals toICS(..., {sealedQueue: true}): ferry has no VALARM, laundry (remind_near) and the Harbor dinner keep theirs', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await setLayers(w.page, [SEALED]);
      await openHash(w.page, `#/t/${TRIP}`);
      const pending: Promise<Download> = w.page.waitForEvent('download', { timeout: 10_000 });
      await w.page.getByRole('button', { name: 'Add to calendar', exact: true }).click();
      const body = readFileSync(await (await pending).path(), 'utf8').replace(/\r\n/g, '\n');
      const want = toICS(need(data, 'data'), {
        trip: TRIP,
        nowMs: CLOCK_MS,
        deviceZone: 'UTC',
        settings: {},
        sequence: 0,
        builtinTasks: BUILTIN_TASKS,
        sealedQueue: true,
      }).replace(/\r\n/g, '\n');
      expect(body).toBe(want);
      const blocks = body.split(/\nBEGIN:(?=VEVENT|VTODO)/).slice(1);
      const block = (text: string): string => blocks.find((b) => b.includes(text)) ?? '';
      expect(block(TEXT.ferry), 'ferry has an event').not.toBe('');
      expect(block(TEXT.ferry)).not.toContain('BEGIN:VALARM');
      expect(block(TEXT.laundry)).toContain('BEGIN:VALARM');
      expect(block(DINNER_NAME)).toContain('BEGIN:VALARM');
    } finally {
      await w.close();
    }
  });

  test('the sealed and digest toggles are offered only once a join code with a push block is stored and notifications are on', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo, { paste: false });
    try {
      await openHash(w.page, SETTINGS);
      await expect(w.page.getByRole('heading').first()).toBeVisible({ timeout: 10_000 });
      expect(await w.page.getByRole('checkbox', { name: SEALED, exact: true }).count()).toBe(0);
      expect(await w.page.getByRole('checkbox', { name: DIGEST, exact: true }).count()).toBe(0);
      await pasteJoinCode(w.page, w.app.url, w.join.text);
      await settle(w.page, CLOCK);
      // Paired but notifications off: the sync would do nothing, so still not offered (UX-01).
      await openHash(w.page, SETTINGS);
      await expect(w.page.getByRole('heading').first()).toBeVisible({ timeout: 10_000 });
      expect(await w.page.getByRole('checkbox', { name: SEALED, exact: true }).count()).toBe(0);
      expect(await w.page.getByRole('checkbox', { name: DIGEST, exact: true }).count()).toBe(0);
      await openHash(w.page, '#/pair');
      await turnOn(w.page);
      await openHash(w.page, SETTINGS);
      await expect(w.page.getByRole('checkbox', { name: SEALED, exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await expect(w.page.getByRole('checkbox', { name: DIGEST, exact: true })).toBeVisible();
    } finally {
      await w.close();
    }
  });

  test('axe: the Notifications & calendar settings page with the sealed and digest toggles shown has no serious or critical issue', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await openHash(w.page, SETTINGS);
      await expect(w.page.getByRole('checkbox', { name: SEALED, exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await expect(w.page.getByRole('checkbox', { name: DIGEST, exact: true })).toBeVisible();
      // @axe-core/playwright is trip-drive's dependency, not the root's: resolve it from there.
      const req = createRequire(join(ROOT, 'packages', 'trip-drive', 'package.json'));
      const { AxeBuilder } = (await import(req.resolve('@axe-core/playwright'))) as {
        AxeBuilder: new (o: { page: Page }) => {
          analyze(): Promise<{ violations: { id: string; impact?: string | null }[] }>;
        };
      };
      const res = await new AxeBuilder({ page: w.page }).analyze();
      expect(
        res.violations
          .filter((v) => v.impact === 'serious' || v.impact === 'critical')
          .map((v) => v.id),
      ).toEqual([]);
    } finally {
      await w.close();
    }
  });
});
