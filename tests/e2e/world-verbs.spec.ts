/**
 * C0's world verbs, each watched taking effect on the blank fixture page (plan v0.1 C0;
 * design:D196; residue R4-01 for what each verb is watched as, R4-17 for the session).
 */
import { expect, test } from '@playwright/test';
import {
  type BridgeWindow,
  installId,
  ping,
  readOwnRecord,
  readToken,
  registrations,
  requireBaseURL,
  startInfo,
  waitForBlankReady,
  workerPings,
  writeOwnRecord,
} from './support/blank.js';
import { bridgeMarker, openSession, type Session } from './support/drive.js';

const TOKEN = 'synthetic-token-c0';

async function withSession(
  browser: Parameters<typeof openSession>[0]['browser'],
  baseURL: string | undefined,
  body: (s: Session, url: string) => Promise<void>,
): Promise<void> {
  const url = requireBaseURL(baseURL);
  const session = await openSession({ browser, baseURL: url });
  try {
    await waitForBlankReady(session.page);
    await body(session, url);
  } finally {
    await session.close();
  }
}

test.describe('blank page', () => {
  test('blank page: titled Blank, main "blank", bridge v0 with the marker, page controlled by its service worker', async ({
    browser,
    baseURL,
  }) => {
    await withSession(browser, baseURL, async (s) => {
      await expect(s.page).toHaveTitle('Blank');
      await expect(s.page.getByRole('main', { name: 'blank' })).toBeAttached();
      const info = await s.page.evaluate(() => {
        const t = (window as unknown as BridgeWindow).__trip;
        return {
          version: t.version,
          marker: t.marker,
          controlled: navigator.serviceWorker.controller !== null,
        };
      });
      expect(info.version).toBe(0);
      expect(info.marker).toBe(bridgeMarker());
      expect(info.controlled).toBe(true);
      const start = await startInfo(s.page);
      expect(start?.startId).toBeTruthy();
    });
  });
});

test.describe('kill', () => {
  test('kill: every page closes, then the service worker reports a new start id', async ({
    browser,
    baseURL,
  }) => {
    await withSession(browser, baseURL, async (s) => {
      const before = await startInfo(s.page);
      expect(before?.startId).toBeTruthy();
      // A cold start of the same registration keeps the origin's data and the worker's install
      // stamp; a kill that wiped storage or re-registered would change one of them.
      await s.injectToken(TOKEN);
      await s.page.evaluate(() => {
        localStorage.setItem('c0-key', 'c0-value');
      });
      const installBefore = await installId(s.page);
      expect(installBefore).toBeTruthy();
      const regsBefore = await registrations(s.page);
      expect(regsBefore.length).toBe(1);
      expect(regsBefore[0]?.activeScriptURL).toMatch(/\/sw\.js$/);
      const oldPage = s.page;
      const oldURL = oldPage.url();
      const extra = await s.context.newPage();
      await extra.goto(oldURL);
      expect(s.context.pages().length).toBe(2);

      await s.kill();

      expect(oldPage.isClosed()).toBe(true);
      expect(extra.isClosed()).toBe(true);
      expect(s.context.pages().length).toBe(1);
      expect(s.page).not.toBe(oldPage);
      expect(s.page.url()).toBe(oldURL);
      await waitForBlankReady(s.page);
      const after = await startInfo(s.page);
      expect(after?.startId).toBeTruthy();
      expect(after?.startId).not.toBe(before?.startId);

      expect(await readToken(s.page)).toBe(TOKEN);
      expect(await s.page.evaluate(() => localStorage.getItem('c0-key'))).toBe('c0-value');
      expect(await installId(s.page)).toBe(installBefore);
      expect(await registrations(s.page)).toEqual(regsBefore);
    });
  });

  test('kill control: a plain reload keeps the same service worker start id', async ({
    browser,
    baseURL,
  }) => {
    await withSession(browser, baseURL, async (s) => {
      const before = await startInfo(s.page);
      expect(before?.startId).toBeTruthy();
      await s.page.reload();
      await waitForBlankReady(s.page);
      const after = await startInfo(s.page);
      expect(after?.startId).toBe(before?.startId);
    });
  });
});

test.describe('offline / online', () => {
  test('offline/online: fetch /ping through the service worker fails offline, then succeeds online', async ({
    browser,
    baseURL,
  }) => {
    await withSession(browser, baseURL, async (s) => {
      const first = await ping(s.page);
      expect(first).toEqual({ n: first.n, ok: true, via: 'sw' });
      await s.offline();
      const offline = await ping(s.page);
      expect(offline.ok).toBe(false);
      await s.online();
      const back = await ping(s.page);
      expect(back).toEqual({ n: back.n, ok: true, via: 'sw' });
      // Each fetch, the failed one included, went through the worker.
      expect(await workerPings(s.page)).toEqual([first.n, offline.n, back.n]);
    });
  });
});

test.describe('clear-storage', () => {
  test('clear-storage: a stored value, an IndexedDB record and the token are gone', async ({
    browser,
    baseURL,
  }) => {
    await withSession(browser, baseURL, async (s) => {
      await s.page.evaluate(() => {
        localStorage.setItem('c0-key', 'c0-value');
      });
      await writeOwnRecord(s.page, 'c0-record');
      await s.injectToken(TOKEN);

      await s.clearStorage();
      await s.page.reload();
      await waitForBlankReady(s.page);

      expect(await s.page.evaluate(() => localStorage.getItem('c0-key'))).toBeNull();
      expect(await readOwnRecord(s.page)).toBeNull();
      expect(await readToken(s.page)).toBeNull();
    });
  });

  test('clear-storage: Cache Storage and cookies are gone, and the re-registered service worker reports a new start id', async ({
    browser,
    baseURL,
  }) => {
    await withSession(browser, baseURL, async (s) => {
      const before = await startInfo(s.page);
      expect(before?.startId).toBeTruthy();
      await s.page.evaluate(async () => {
        const cache = await caches.open('c0-cache');
        await cache.put('/c0-cached', new Response('cached'));
        document.cookie = 'c0cookie=1; path=/';
      });
      expect((await s.context.cookies()).length).toBeGreaterThan(0);

      expect((await registrations(s.page)).length).toBe(1);

      await s.clearStorage();
      // The registration itself is gone before the reload (polled: CDP's clear may settle late).
      await expect.poll(() => registrations(s.page)).toEqual([]);
      await s.page.reload();
      await waitForBlankReady(s.page);

      expect(await s.page.evaluate(() => caches.keys())).not.toContain('c0-cache');
      expect(await s.context.cookies()).toEqual([]);
      const after = await startInfo(s.page);
      expect(after?.startId).toBeTruthy();
      expect(after?.startId).not.toBe(before?.startId);
    });
  });

  test('clear-storage control: without it, the stored value, IndexedDB record and token survive a reload', async ({
    browser,
    baseURL,
  }) => {
    await withSession(browser, baseURL, async (s) => {
      await s.page.evaluate(() => {
        localStorage.setItem('c0-key', 'c0-value');
      });
      await writeOwnRecord(s.page, 'c0-record');
      await s.injectToken(TOKEN);

      await s.page.reload();
      await waitForBlankReady(s.page);

      expect(await s.page.evaluate(() => localStorage.getItem('c0-key'))).toBe('c0-value');
      expect(await readOwnRecord(s.page)).toBe('c0-record');
      expect(await readToken(s.page)).toBe(TOKEN);
    });
  });
});

test.describe('token injection', () => {
  test('token injection: the bridge reads back the injected token after a reload', async ({
    browser,
    baseURL,
  }) => {
    await withSession(browser, baseURL, async (s) => {
      expect(await readToken(s.page)).toBeNull();
      await s.injectToken(TOKEN);
      await s.page.reload();
      await waitForBlankReady(s.page);
      expect(await readToken(s.page)).toBe(TOKEN);
    });
  });
});
