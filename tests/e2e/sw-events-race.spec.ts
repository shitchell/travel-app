/**
 * Issue #18: `trip-drive`'s service-worker event verbs (`firePush`, `fireSync`,
 * `firePeriodicSync`) against the two race windows that made `sw-events.spec.ts` flaky on loaded
 * CI runners, each held open on purpose instead of left to load:
 *
 * - the worker is `activating` (its `activate` held open by `?activateHoldMs=`, read by the
 *   fixture's sw.js): a verb fired then must still reach the worker's handler;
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

/** How long the held worker's `activate` stays open: long enough to fire into, short of the poll. */
const ACTIVATE_HOLD_MS = 1_500;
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
 * Opens the fixture with its worker's `activate` held open, and returns once the registration has
 * an active worker that is still `activating` (the window `navigator.serviceWorker.ready` can
 * resolve in).
 */
async function openActivating(browser: Browser): Promise<SwSession> {
  const origin = new URL(url()).origin;
  const s = await openSwSession(
    browser,
    `${url()}?activateHoldMs=${String(ACTIVATE_HOLD_MS)}`,
    (c) => c.grantPermissions(['notifications'], { origin }),
  );
  await expect
    .poll(
      () =>
        s.page.evaluate(
          async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? 'none',
        ),
      { intervals: [10], timeout: ACTIVATE_HOLD_MS },
    )
    .toBe('activating');
  return s;
}

test.describe('service-worker event verbs fired while the worker is activating', () => {
  test('firePush into an activating worker: its push handler still runs with the payload', async ({
    browser,
  }) => {
    const s = await openActivating(browser);
    try {
      const payload = JSON.stringify({ title: 'Activating push', body: 'i18', tag: 'i18-push' });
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

  test('firePush into an activating worker, then notifications(): the push’s notification is listed', async ({
    browser,
  }) => {
    const s = await openActivating(browser);
    try {
      await s.firePush(JSON.stringify({ title: 'Activating title', body: 'b', tag: 'i18-n' }));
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
      await s.firePeriodicSync('i18-refresh');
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
      await (s as SwSession & { fireSync(tag: string): Promise<void> }).fireSync('i18-outbox');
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
