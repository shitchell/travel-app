/**
 * Issue #18: `trip-drive`'s service-worker event verbs (`firePush`, `fireSync`,
 * `firePeriodicSync`) against the two race windows that made `sw-events.spec.ts` flaky on loaded
 * CI runners, each held open on purpose instead of left to load:
 *
 * - the worker is `activating` (its `activate` held open by `?holdActivate=1`, read by the
 *   fixture's sw.js, until the spec releases it): a verb fired then must still reach the worker's
 *   handler;
 * - the push handler is still running (its `showNotification` held by the payload's `holdMs`):
 *   `firePush` must not resolve before it ends, so one `notifications()` read right after it lists
 *   the push's notification;
 * - the worker script's request is held: a verb fired while the registration is mid-install (no
 *   worker version yet) must reach the worker once the script is served and the worker activates,
 *   and must reject if the script is refused (404), as there is then no worker to reach.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  FIXTURES,
  openSwSession,
  serveDir,
  type DirServer,
  type SwSession,
} from './support/sw-session.js';

interface SwEvent {
  type: string;
  data?: string;
  tag?: string;
}

/** How long to wait for the held worker to reach `activating`: covers register, fetch and install. */
const ACTIVATING_TIMEOUT_MS = 10_000;
/** How long after firing a verb the held `activate` is released, so the verb lands while held. */
const RELEASE_AFTER_MS = 500;
/** How long the push handler holds `showNotification` open. */
const SHOW_HOLD_MS = 1_000;
/** How long a served worker script is held before its 200. */
const SERVED_SCRIPT_HOLD_MS = 1_500;
/** The longest the refused worker script is held before its 404 (released earlier once the verb settles). */
const SCRIPT_HOLD_MS = 3_000;

let server: DirServer | undefined;

test.beforeAll(async () => {
  server = await serveDir(join(FIXTURES, 'sw-events'));
});

test.afterAll(async () => {
  await server?.close();
});

function url(): string {
  if (server === undefined) throw new Error('the fixture server did not start');
  return server.url;
}

function swEvents(page: Page): Promise<SwEvent[]> {
  return page.evaluate(() => (window as unknown as { swEvents(): Promise<SwEvent[]> }).swEvents());
}

/**
 * Opens the fixture with its worker's `activate` held open until released, and returns once the
 * registration has an active worker that is still `activating` (the window
 * `navigator.serviceWorker.ready` can resolve in). The hold has no time limit, so the worker is
 * caught `activating` however slow the runner.
 */
async function openActivating(browser: Browser): Promise<SwSession> {
  const origin = new URL(url()).origin;
  const s = await openSwSession(browser, `${url()}?holdActivate=1`, (c) =>
    c.grantPermissions(['notifications'], { origin }),
  );
  await expect
    .poll(
      () =>
        s.page.evaluate(
          async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? 'none',
        ),
      { intervals: [10], timeout: ACTIVATING_TIMEOUT_MS },
    )
    .toBe('activating');
  return s;
}

/**
 * Starts `fire` while the worker is held `activating`, releases the hold RELEASE_AFTER_MS later
 * (a verb waiting on the push event's end can't settle before activation completes), then awaits
 * the verb.
 */
async function fireWhileActivating(s: SwSession, fire: () => Promise<void>): Promise<void> {
  const fired = fire();
  fired.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, RELEASE_AFTER_MS));
  await s.page.evaluate(() => {
    (window as unknown as { swReleaseActivate(): void }).swReleaseActivate();
  });
  await fired;
}

test.describe('service-worker event verbs fired while the worker is activating', () => {
  test('firePush into an activating worker: its push handler still runs with the payload', async ({
    browser,
  }) => {
    const s = await openActivating(browser);
    try {
      const payload = JSON.stringify({ title: 'Activating push', body: 'i18', tag: 'i18-push' });
      await fireWhileActivating(s, () => s.firePush(payload));
      await expect
        .poll(
          async () =>
            (await swEvents(s.page))
              .filter(({ type }) => type === 'push')
              .map(({ type, data }) => ({ type, data })),
          { timeout: 10_000 },
        )
        .toEqual([{ type: 'push', data: payload }]);
    } finally {
      await s.close();
    }
  });

  test('firePush into an activating worker, then notifications(): the push’s notification is listed', async ({
    browser,
  }) => {
    const s = await openActivating(browser);
    try {
      await fireWhileActivating(s, () =>
        s.firePush(JSON.stringify({ title: 'Activating title', body: 'b', tag: 'i18-n' })),
      );
      await expect
        .poll(() => s.notifications(), { timeout: 10_000 })
        .toEqual([{ title: 'Activating title', body: 'b', tag: 'i18-n' }]);
    } finally {
      await s.close();
    }
  });

  test('firePeriodicSync into an activating worker: its periodicsync handler still runs with the tag', async ({
    browser,
  }) => {
    const s = await openActivating(browser);
    try {
      await fireWhileActivating(s, () => s.firePeriodicSync('i18-refresh'));
      await expect
        .poll(
          async () =>
            (await swEvents(s.page))
              .filter(({ type }) => type === 'periodicsync')
              .map(({ type, tag }) => ({ type, tag })),
          { timeout: 10_000 },
        )
        .toEqual([{ type: 'periodicsync', tag: 'i18-refresh' }]);
    } finally {
      await s.close();
    }
  });

  test('fireSync into an activating worker: its sync handler still runs with the tag', async ({
    browser,
  }) => {
    const s = await openActivating(browser);
    try {
      // `fireSync` is C11's verb (support/app.ts types it); every SwSession has it.
      const sync = s as SwSession & { fireSync(tag: string): Promise<void> };
      await fireWhileActivating(s, () => sync.fireSync('i18-outbox'));
      await expect
        .poll(
          async () =>
            (await swEvents(s.page))
              .filter(({ type }) => type === 'sync')
              .map(({ type, tag }) => ({ type, tag })),
          { timeout: 10_000 },
        )
        .toEqual([{ type: 'sync', tag: 'i18-outbox' }]);
    } finally {
      await s.close();
    }
  });
});

test.describe('firePush while the push handler is still running', () => {
  test('firePush with showNotification held, then one notifications() read: the notification is listed', async ({
    browser,
  }) => {
    const origin = new URL(url()).origin;
    const s = await openSwSession(browser, url(), (c) =>
      c.grantPermissions(['notifications'], { origin }),
    );
    try {
      await s.firePush(
        JSON.stringify({ title: 'Held title', body: 'b', tag: 'i18-held', holdMs: SHOW_HOLD_MS }),
      );
      // One read, no poll: `firePush` resolving means the handler, and its notification, are done.
      expect(await s.notifications()).toEqual([
        { title: 'Held title', body: 'b', tag: 'i18-held' },
      ]);
    } finally {
      await s.close();
    }
  });
});

test.describe('service-worker event verbs fired while the worker script is still being fetched', () => {
  test('firePush while the refused worker script is held: rejects, as there is no worker to reach', async ({
    browser,
  }) => {
    let requested: () => void = () => undefined;
    const scriptRequested = new Promise<void>((resolve) => {
      requested = resolve;
    });
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
      setTimeout(resolve, SCRIPT_HOLD_MS);
    });
    const s = await openSwSession(browser, url(), (context) =>
      context.route('**/sw.js*', async (route) => {
        requested();
        await released;
        await route.fulfill({ status: 404, body: 'refused' });
      }),
    );
    try {
      // The registration exists from here until the held script is refused.
      await scriptRequested;
      const fired = s.firePush(JSON.stringify({ title: 'nobody' }));
      void fired.then(release, release);
      await expect(fired).rejects.toThrow();
    } finally {
      release();
      await s.close();
    }
  });

  test('firePush while the served worker script is held: the push reaches the worker once it activates, not dropped', async ({
    browser,
  }) => {
    const origin = new URL(url()).origin;
    const script = readFileSync(join(FIXTURES, 'sw-events', 'sw.js'), 'utf8');
    let requested: () => void = () => undefined;
    const scriptRequested = new Promise<void>((resolve) => {
      requested = resolve;
    });
    const s = await openSwSession(browser, url(), async (context) => {
      await context.grantPermissions(['notifications'], { origin });
      await context.route('**/sw.js*', async (route) => {
        requested();
        await new Promise((resolve) => setTimeout(resolve, SERVED_SCRIPT_HOLD_MS));
        await route.fulfill({ status: 200, contentType: 'text/javascript', body: script });
      });
    });
    try {
      // The registration exists, with no worker version yet, until the held script is served.
      await scriptRequested;
      const payload = JSON.stringify({ title: 'Mid-install push', body: 'i18', tag: 'i18-mid' });
      await s.firePush(payload);
      await expect
        .poll(
          async () =>
            (await swEvents(s.page))
              .filter(({ type }) => type === 'push')
              .map(({ type, data }) => ({ type, data })),
          { timeout: 10_000 },
        )
        .toEqual([{ type: 'push', data: payload }]);
    } finally {
      await s.close();
    }
  });
});
