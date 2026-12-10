/**
 * `trip-drive`'s service-worker event verbs (plan v0.1 C12; BUILD 5.3: "notifications asserted
 * headlessly through `registration.getNotifications()`; push, sync and periodic-sync fired through
 * CDP"; residue R4-26: these are session verbs, not bridge calls). Each verb is watched taking
 * effect on `tests/e2e/fixtures/sw-events/`: its worker records every push and periodic-sync event
 * it handles (read by the page's `window.swEvents()`) and shows a notification per push.
 */
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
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

/** Opens a session on the fixture with notifications granted, once its worker controls it. */
async function open(browser: import('@playwright/test').Browser): Promise<SwSession> {
  const origin = new URL(url()).origin;
  const s = await openSwSession(browser, url(), (context) =>
    context.grantPermissions(['notifications'], { origin }),
  );
  await s.page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  return s;
}

function swEvents(page: Page): Promise<SwEvent[]> {
  return page.evaluate(() => (window as unknown as { swEvents(): Promise<SwEvent[]> }).swEvents());
}

test.describe('service-worker event verbs', () => {
  test('firePush(payload): the worker’s push handler runs once with the payload as its data', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      expect(await swEvents(s.page)).toEqual([]);
      const payload = JSON.stringify({ title: 'Synthetic push', body: 'c12', tag: 'c12-a' });
      await s.firePush(payload);
      await expect
        .poll(async () => (await swEvents(s.page)).map(({ type, data }) => ({ type, data })), {
          timeout: 10_000,
        })
        .toEqual([{ type: 'push', data: payload }]);
    } finally {
      await s.close();
    }
  });

  test('firePeriodicSync(tag): the worker’s periodicsync handler runs once with that tag', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.firePeriodicSync('c12-refresh');
      await expect
        .poll(async () => (await swEvents(s.page)).map(({ type, tag }) => ({ type, tag })), {
          timeout: 10_000,
        })
        .toEqual([{ type: 'periodicsync', tag: 'c12-refresh' }]);
    } finally {
      await s.close();
    }
  });

  test('notifications(): empty at first, then lists a notification the worker showed, read through getNotifications()', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      expect(await s.notifications()).toEqual([]);
      await s.page.evaluate(() =>
        (window as unknown as { swShow(t: string, b: string): Promise<void> }).swShow(
          'Shown title',
          'Shown body',
        ),
      );
      const page = await s.page.evaluate(async () =>
        (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => n.title),
      );
      expect(page).toEqual(['Shown title']);
      expect(await s.notifications()).toEqual([
        { title: 'Shown title', body: 'Shown body', tag: 'c12-shown' },
      ]);
    } finally {
      await s.close();
    }
  });

  test('firePush then notifications(): the push handler’s notification is listed with the payload’s title, body and tag', async ({
    browser,
  }) => {
    const s = await open(browser);
    try {
      await s.firePush(
        JSON.stringify({ title: 'Pushed title', body: 'Pushed body', tag: 'c12-p' }),
      );
      await expect
        .poll(() => s.notifications(), { timeout: 10_000 })
        .toEqual([{ title: 'Pushed title', body: 'Pushed body', tag: 'c12-p' }]);
    } finally {
      await s.close();
    }
  });

  test('firePush rejects when the origin has no service worker registration', async ({
    browser,
  }) => {
    // The fixture's worker script is refused, so `register` fails and no registration exists.
    const s = await openSwSession(browser, url(), (context) =>
      context.route('**/sw.js', (route) => route.fulfill({ status: 404, body: 'refused' })),
    );
    try {
      // `register` settles after `goto`; wait for its refusal rather than racing it.
      await expect
        .poll(() =>
          s.page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
        )
        .toBe(0);
      await expect(s.firePush(JSON.stringify({ title: 'nobody' }))).rejects.toThrow();
    } finally {
      await s.close();
    }
  });
});
