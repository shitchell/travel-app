/**
 * Face C for the Doorbell (plan v0.2 C22b acceptance: "a subscribed page receives a data-updated
 * push fired through CDP (`trip-drive`'s `firePush(payload)`) and its `notifications()` shows 'trip
 * updated' after the bundle fetch"; DESIGN-v25 §14.1; residue C22b-10, C22b-12, C22b-14,
 * C22b-15, C22b-17, C22b-18, C22b-22).
 *
 * Each test: a build whose `config.json` has `push` (built once), the app served with the GitHub
 * mock and paired (source + PAT), C22a's real sender in test mode with the app's origin, a token the
 * test registers, and a join code carrying it. `PushManager` is stubbed in the page so the
 * subscription sits on the recording fake's endpoint (nothing reaches a vendor push service). The
 * user pastes the join code, then presses "Turn on" in the pairing screen's Notifications group.
 *
 * UI contract: on `#/pair`, with a stored join code that has a push block, a
 * `role=group` named "Notifications" holding a "Turn on" button (and, once on, "Turn off") and
 * the status text, placed after the pairing steps. The diagnostics page (`#/p/diagnostics`) has a
 * row whose name starts "Push notifications".
 */
import { expect, test, type Browser, type TestInfo } from '@playwright/test';
import { pair, startApp, type AppServer } from './support/app.js';
import { BUNDLE_PATH } from './support/fold-build.js';
import {
  buildPushApp,
  fakeSubscription,
  freePort,
  makePushJoinCode,
  pasteJoinCode,
  pushStub,
  startPushEndpoint,
  startTestSender,
  stubCalls,
  vapidPair,
  type FakeSubscription,
  type PushBuild,
  type PushEndpoint,
  type PushJoinCode,
  type TestSender,
  type Vapid,
} from './support/push-app.js';
import { openSwSession, type SwSession } from './support/sw-session.js';

test.describe.configure({ timeout: 120_000 });
test.use({ actionTimeout: 15_000 });

let build: PushBuild | undefined;
let senderPort = 0;
let senderUrl = '';
let vapid: Vapid | undefined;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  // The sender's URL is baked into the build's config (and so its CSP): fix its port first.
  senderPort = await freePort();
  senderUrl = `http://127.0.0.1:${String(senderPort)}`;
  vapid = vapidPair();
  build = await buildPushApp({ senderUrl, vapidPublicKey: vapid.pub });
});

test.afterAll(() => {
  build?.remove();
});

function theBuild(): PushBuild {
  if (build === undefined) throw new Error('the push build is missing');
  return build;
}
function theVapid(): Vapid {
  if (vapid === undefined) throw new Error('no VAPID pair');
  return vapid;
}

/** Everything one test holds; `close` tears it all down. */
interface World {
  server: AppServer;
  s: SwSession;
  sender: TestSender;
  fake: PushEndpoint;
  join: PushJoinCode;
  sub: FakeSubscription;
  close(): Promise<void>;
}

/** Serves, starts the sender, registers a token, opens a stubbed, paired session, pastes the code. */
async function openWorld(browser: Browser, testInfo: TestInfo): Promise<World> {
  const server = await startApp({ dir: theBuild().dir });
  const origin = new URL(server.url).origin;
  const fake = await startPushEndpoint();
  const sender = await startTestSender({ port: senderPort, origin, vapid: theVapid() });
  const join = makePushJoinCode({ senderUrl, vapidPublicKey: theVapid().pub });
  await sender.registerToken(join.token);
  const sub = fakeSubscription(fake.endpoint(`face-c-${String(testInfo.workerIndex)}`));
  // Both before `pair` reloads the page: permission granted, PushManager stubbed.
  const s = await openSwSession(browser, server.url, async (context) => {
    await context.grantPermissions(['notifications'], { origin });
    await context.addInitScript(pushStub, sub);
  });
  await pair(s, server);
  await pasteJoinCode(s.page, server.url, join.text);
  return {
    server,
    s,
    sender,
    fake,
    join,
    sub,
    close: async () => {
      await s.close();
      await sender.close();
      await fake.close();
      await server.close();
    },
  };
}

/** Presses "Turn on" in the Notifications group and waits for it to offer "Turn off". */
async function turnOn(w: World): Promise<void> {
  const group = w.s.page.getByRole('group', { name: 'Notifications' });
  await expect(group).toBeVisible();
  await group.getByRole('button', { name: 'Turn on' }).click();
  await expect(group.getByRole('button', { name: 'Turn off' })).toBeVisible({ timeout: 15_000 });
}

const bundleFetches = (server: AppServer): number =>
  server.requests().filter((r) => r.method === 'GET' && r.path.endsWith(BUNDLE_PATH)).length;

test.describe('the Doorbell, through the page and the service worker', () => {
  test('the pairing screen shows a Notifications group with "Turn on" once a join code with a push block is stored', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      const group = w.s.page.getByRole('group', { name: 'Notifications' });
      await expect(group).toBeVisible();
      await expect(group.getByRole('button', { name: 'Turn on' })).toBeVisible();
    } finally {
      await w.close();
    }
  });

  test('the Notifications group comes after the pairing steps: below Connect and Advanced (C22b round 1, UX-01)', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      const group = w.s.page.getByRole('group', { name: 'Notifications' });
      await expect(group).toBeVisible();
      await expect(group.getByRole('heading', { name: 'Notifications' })).toBeVisible();
      const after = await w.s.page.evaluate(() => {
        const g = document.querySelector('[aria-labelledby="pair-notifications"]');
        const details = document.querySelector('main details');
        const follows = (a: Element | null, b: Element | null): boolean =>
          a !== null &&
          b !== null &&
          (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        const buttons = [...document.querySelectorAll('main button')].filter(
          (b) => !(g?.contains(b) ?? false),
        );
        return {
          afterAdvanced: follows(details, g),
          afterEveryOtherButton: buttons.every((b) => follows(b, g)),
        };
      });
      expect(after).toEqual({ afterAdvanced: true, afterEveryOtherButton: true });
    } finally {
      await w.close();
    }
  });

  test('a fresh, granted device reads "Off: turn on …" and Settings\' link names notifications (C22b round 1, UX-05, UX-06)', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      const group = w.s.page.getByRole('group', { name: 'Notifications' });
      await expect(group.getByRole('status')).toHaveText(
        'Off: turn on to get a notification on this device when the trip data changes',
      );
      await w.s.page.goto(new URL('#/p/settings', w.server.url).href);
      await expect(
        w.s.page.getByRole('link', { name: 'Pair, live updates and notifications' }),
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      await w.close();
    }
  });

  test('"Turn on" subscribes with userVisibleOnly and the join code\'s key, and the sender\'s store holds the subscription', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await turnOn(w);
      const calls = await stubCalls(w.s.page);
      expect(calls.length).toBeGreaterThanOrEqual(1);
      expect(calls[0]).toEqual({ userVisibleOnly: true, key: theVapid().pub });
      await expect.poll(() => w.sender.storeText(), { timeout: 10_000 }).toContain(w.sub.endpoint);
    } finally {
      await w.close();
    }
  });

  test('a data-updated push fired through CDP fetches the bundle, then notifications() shows "trip updated" with tag data-updated', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await turnOn(w);
      await expect.poll(() => w.sender.storeText(), { timeout: 10_000 }).toContain(w.sub.endpoint);
      const before = bundleFetches(w.server);
      await w.s.firePush('{"kind":"data-updated"}');
      await expect.poll(() => bundleFetches(w.server), { timeout: 10_000 }).toBeGreaterThan(before);
      const shown = await w.s.notifications();
      expect(shown).toContainEqual(
        expect.objectContaining({ title: 'trip updated', tag: 'data-updated' }),
      );
    } finally {
      await w.close();
    }
  });

  test('two data-updated pushes leave one "trip updated" notification (a fixed tag)', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await turnOn(w);
      await w.s.firePush('{"kind":"data-updated"}');
      await w.s.firePush('{"kind":"data-updated"}');
      const shown = await w.s.notifications();
      expect(shown.filter((n) => n.tag === 'data-updated')).toHaveLength(1);
    } finally {
      await w.close();
    }
  });

  test('a push of another kind (digest) still shows a notification, "trip" / "Open the app" with tag trip-push, and fetches no bundle', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await turnOn(w);
      const before = bundleFetches(w.server);
      await w.s.firePush('{"kind":"digest"}');
      const shown = await w.s.notifications();
      expect(shown).toContainEqual({ title: 'trip', body: 'Open the app', tag: 'trip-push' });
      expect(bundleFetches(w.server)).toBe(before);
    } finally {
      await w.close();
    }
  });

  test("pushsubscriptionchange dispatched in the worker re-POSTs: a second subscription lands in the sender's store", async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await turnOn(w);
      await expect.poll(() => w.sender.storeText(), { timeout: 10_000 }).toContain(w.sub.endpoint);
      const second = fakeSubscription(
        w.fake.endpoint(`face-c-renewed-${String(testInfo.workerIndex)}`),
      );
      const worker =
        w.s.context.serviceWorkers()[0] ?? (await w.s.context.waitForEvent('serviceworker'));
      // The worker's own subscribe is stubbed there (the page's init script doesn't reach it);
      // CDP has no verb for this event, so a plain Event runs the real handler (C22b-18).
      await worker.evaluate(
        ([stub, sub]) => {
          const install = (0, eval)(`(${stub})`) as (s: typeof sub) => void;
          install(sub);
          self.dispatchEvent(new Event('pushsubscriptionchange'));
        },
        [pushStub.toString(), second] as const,
      );
      await expect.poll(() => w.sender.storeText(), { timeout: 15_000 }).toContain(second.endpoint);
      expect(w.sender.storeText()).toContain(w.sub.endpoint);
    } finally {
      await w.close();
    }
  });

  test('diagnostics gains a Push row; neither it, the page, nor state.diagnostics() carries the token or the endpoint', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await turnOn(w);
      const group = w.s.page.getByRole('group', { name: 'Notifications' });
      const pairText = (await group.textContent()) ?? '';
      expect(pairText).not.toContain(w.join.token);
      expect(pairText).not.toContain(w.sub.endpoint);
      await w.s.page.goto(new URL('#/p/diagnostics', w.server.url).href);
      const row = w.s.page.getByRole('row', { name: /^Push notifications\b/ });
      await expect(row).toBeVisible();
      const body = await w.s.page.locator('body').innerText();
      expect(body).not.toContain(w.join.token);
      expect(body).not.toContain(w.sub.endpoint);
      const diag = await w.s.page.evaluate(async () => {
        const fn = (
          window as unknown as { __trip?: { state?: { diagnostics?: () => Promise<unknown> } } }
        ).__trip?.state?.diagnostics;
        return JSON.stringify(typeof fn === 'function' ? await fn() : null);
      });
      expect(diag).not.toContain(w.join.token);
      expect(diag).not.toContain(w.sub.endpoint);
      expect(diag).toContain('"push"');
    } finally {
      await w.close();
    }
  });

  test('"Turn off" unsubscribes in the browser and the group offers "Turn on" again', async ({
    browser,
  }, testInfo) => {
    const w = await openWorld(browser, testInfo);
    try {
      await turnOn(w);
      const group = w.s.page.getByRole('group', { name: 'Notifications' });
      await group.getByRole('button', { name: 'Turn off' }).click();
      await expect(group.getByRole('button', { name: 'Turn on' })).toBeVisible();
      const held = await w.s.page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        return (await reg.pushManager.getSubscription()) !== null;
      });
      expect(held).toBe(false);
    } finally {
      await w.close();
    }
  });
});
