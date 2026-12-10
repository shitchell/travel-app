/**
 * `trip-drive`'s install-prompt verb (plan v0.1 C12; BUILD 5.3: "the install prompt's event
 * asserted to fire"). `installPrompt()` reports whether `beforeinstallprompt` fired: it does on the
 * app's test build (a manifest, icons and a service worker with a fetch handler), and not on the
 * sw-events fixture page, which has a worker but no manifest.
 */
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { startApp, type AppServer } from './support/app.js';
import { FIXTURES, openSwSession, serveDir, type DirServer } from './support/sw-session.js';

test.describe.configure({ timeout: 90_000 });

let app: AppServer | undefined;
let fixture: DirServer | undefined;

test.beforeAll(async () => {
  app = await startApp({ bundle: false });
  fixture = await serveDir(join(FIXTURES, 'sw-events'));
});

test.afterAll(async () => {
  await fixture?.close();
  await app?.close();
});

test.describe('install prompt', () => {
  test('installPrompt(): beforeinstallprompt fires on the app’s test build, for the web platform', async ({
    browser,
  }) => {
    if (app === undefined) throw new Error('the app server did not start');
    const s = await openSwSession(browser, app.url);
    try {
      const result = await s.installPrompt({ timeout: 20_000 });
      expect(result.fired).toBe(true);
      expect(result.platforms).toContain('web');
    } finally {
      await s.close();
    }
  });

  test('installPrompt(): beforeinstallprompt does not fire on a page with no manifest', async ({
    browser,
  }) => {
    if (fixture === undefined) throw new Error('the fixture server did not start');
    const s = await openSwSession(browser, fixture.url);
    try {
      await s.page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      expect(await s.page.locator('link[rel="manifest"]').count()).toBe(0);
      expect(await s.installPrompt({ timeout: 5_000 })).toEqual({ fired: false, platforms: [] });
    } finally {
      await s.close();
    }
  });
});
