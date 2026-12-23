/**
 * Settings export, then import into a fresh context (chunk 43, plan C23a acceptance 4; spec
 * `.ai/reports/43-settings-pages-spec.md` S6). A journey file holds one browser context, so this
 * round trip is its own spec. Context A (paired, offline so nothing reaches the shared repo)
 * turns on ui.rating_steppers ("Rating steppers", a user-level setting) on UI › Layout
 * (`#/p/settings/ui-layout`, its Advanced open by default) and taps "Export settings" on
 * Data & sync (`#/p/settings/data-sync`): a download `trip-settings-<device>-<digits>.json` holding
 * `{kind: "trip-settings", v: 1, exportedAt, settings, layouts}`. Context B, a fresh profile
 * paired afresh, still resolves the built-in; it imports the file through "Import settings" (a
 * file picker) and then resolves the same value and layer as A. A file of the wrong `kind` is
 * refused whole, with a message in role alert, and changes nothing.
 *
 * Not a UI › Theme selector: from chunk 44 (C24, spec S5) those write the device level, and the
 * settings export carries user-level settings only (the theme export carries device picks).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { pairApp, startDemoApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { device, openApp, type AppSession } from './support/app.js';
import { ROOT } from './support/spawn.js';

test.describe.configure({ timeout: 240_000, mode: 'serial' });

const KEY = 'ui.rating_steppers';
const LABEL = 'Rating steppers';
const LAYOUT = '#/p/settings/ui-layout';
const DATA_SYNC = '#/p/settings/data-sync';

/** Calls `window.__trip.<path>(...args)` in the page and returns its result. */
function bridge<T = unknown>(page: Page, path: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ([p, a]) => {
      let target: unknown = (window as unknown as { __trip: unknown }).__trip;
      let self: unknown;
      for (const part of p.split('.')) {
        self = target;
        target = (target as Record<string, unknown>)[part];
      }
      return (await (target as (...x: unknown[]) => unknown).apply(self, a)) as T;
    },
    [path, args] as const,
  );
}

/** Navigates to a hash route and waits for the app to settle. */
async function open(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await bridge(page, 'state.ready');
}

/** A fresh context (its own temporary profile), paired with the demo app. */
async function fresh(browser: Parameters<typeof openApp>[0], app: DemoApp): Promise<AppSession> {
  const s = await openApp(browser, app);
  await pairApp(s as unknown as Parameters<typeof pairApp>[0], app);
  return s;
}

/** Picks `file` in the file picker that "Import settings" opens. */
async function importFile(page: Page, file: string): Promise<void> {
  await open(page, DATA_SYNC);
  const chooser = page.waitForEvent('filechooser');
  await page
    .getByRole('main')
    .getByRole('button', { name: 'Import settings', exact: true })
    .click({ timeout: 5_000 });
  await (await chooser).setFiles(file);
}

test.describe('settings export and import across contexts (S6)', () => {
  let app: DemoApp | undefined;
  let dir = '';

  test.beforeAll(async () => {
    app = await startDemoApp(ROOT);
    dir = mkdtempSync(join(tmpdir(), 'settings-transfer-'));
  });
  test.afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const served = (): DemoApp => {
    if (app === undefined) throw new Error('the demo app did not start');
    return app;
  };

  test('a changed setting exported from one context and imported into a fresh one resolves to the same value and layer in both', async ({
    browser,
  }) => {
    const a = await fresh(browser, served());
    let b: AppSession | undefined;
    try {
      await a.offline();
      await open(a.page, LAYOUT);
      await a.page
        .getByRole('main')
        .getByRole('checkbox', { name: LABEL, exact: true })
        .check({ timeout: 5_000 });
      await expect
        .poll(() => bridge(a.page, 'state.settings.resolve', KEY), { timeout: 5_000 })
        .toEqual({ key: KEY, value: true, layer: 'user' });

      const self = await device(a.page);
      await open(a.page, DATA_SYNC);
      const download = a.page.waitForEvent('download');
      await a.page
        .getByRole('main')
        .getByRole('button', { name: 'Export settings', exact: true })
        .click({ timeout: 5_000 });
      const file = await download;
      expect(file.suggestedFilename()).toMatch(new RegExp(`^trip-settings-${self}-\\d+\\.json$`));
      const path = join(dir, file.suggestedFilename());
      await file.saveAs(path);
      const doc = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      expect(doc['kind']).toBe('trip-settings');
      expect(doc['v']).toBe(1);
      expect(typeof doc['exportedAt']).toBe('string');
      expect(doc['settings']).toEqual({ [KEY]: true });
      expect(doc['layouts']).toEqual({});

      b = await fresh(browser, served());
      expect(await bridge(b.page, 'state.settings.resolve', KEY)).toEqual({
        key: KEY,
        value: false,
        layer: 'built-in',
      });
      await importFile(b.page, path);
      await expect(b.page.getByRole('main')).toContainText('1 setting applied', {
        timeout: 5_000,
      });
      const inA = await bridge(a.page, 'state.settings.resolve', KEY);
      await expect
        .poll(() => bridge(b?.page as Page, 'state.settings.resolve', KEY), { timeout: 5_000 })
        .toEqual(inA);
      expect(inA).toEqual({ key: KEY, value: true, layer: 'user' });
    } finally {
      await b?.close();
      await a.close();
    }
  });

  test('a file of the wrong kind is refused whole, with an alert, and changes no setting', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      const path = join(dir, 'wrong-kind.json');
      writeFileSync(
        path,
        JSON.stringify({ kind: 'trip-outbox', v: 1, settings: { [KEY]: true }, layouts: {} }),
      );
      const outbox = await bridge(s.page, 'state.outbox');
      await importFile(s.page, path);
      await expect(s.page.getByRole('alert')).toBeVisible({ timeout: 5_000 });
      expect(await bridge(s.page, 'state.settings.resolve', KEY)).toEqual({
        key: KEY,
        value: false,
        layer: 'built-in',
      });
      expect(await bridge(s.page, 'state.outbox')).toEqual(outbox);
    } finally {
      await s.close();
    }
  });
});
