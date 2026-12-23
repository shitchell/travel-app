/**
 * Themes (chunk 44, plan v0.2 C24; spec `.ai/reports/44-themes-spec.md` S5-S7, S9, S10;
 * DESIGN-v25 §15.8, §15.9). Face C through `trip-drive` verbs by role and exact name, face B through
 * the bridge's `state.theme.current()` / `state.theme.set()` and `state.settings.resolve(key)`,
 * against the shared test build (`dist-test/`, which carries the CSP meta, as production does).
 *
 * What the UI must provide (the names these tests resolve):
 * - UI › Theme (`#/p/settings/ui-theme`): comboboxes "Color scheme" (option `aqua`, label Aqua),
 *   "Light or dark" and "Density"; buttons "Make this my default" and "Use my default" (S5).
 * - Its "Advanced" disclosure (a button): a heading "Editing: <scheme name> · <Light|Dark>"; per
 *   colour token, a colour input named by the token's label and a textbox "<label> value" (the
 *   C23a slider + "<label> value" convention); a button "Reset <label> to scheme default" when
 *   overridden; a checkbox "Contrast warnings"; buttons "Export theme" and "Import theme"; a
 *   button "Reset all edits for <scheme name> · <Light|Dark>" that opens a dialog of that name with
 *   "?" (buttons "Reset all edits" and "Cancel"). An import shows its plan (a list "Changes", and
 *   a list "Skipped" when some is refused) and applies only on "Apply theme".
 * - The contrast warning: text "Low contrast: <r>:1 against <label> (needs <min>:1)" inside an
 *   element of role status.
 *
 * The no-flash leg (S9 4-5) throttles through CDP `Network.emulateNetworkConditions` directly
 * (Chrome DevTools' Slow 3G figures), not S8's `throttle` verb, whose Session API isn't settled
 * yet; it bypasses the service worker (`Network.setBypassServiceWorker`) so `page.route` sees the
 * app's module request on the reload, and holds that request until the checks are done.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { pairApp, startDemoApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import type { Session as DriveSession } from '../../packages/trip-drive/src/index.js';
import { openApp, type AppSession as BaseSession } from './support/app.js';
import { ROOT, spawnRoot } from './support/spawn.js';

test.describe.configure({ timeout: 240_000 });

/** The app session with `trip-drive`'s verbs (`tap`, `fill`, `select`). */
type AppSession = BaseSession & DriveSession;

const THEME = '#/p/settings/ui-theme';
const SCHEME = { role: 'combobox', name: 'Color scheme' };
const MODE = { role: 'combobox', name: 'Light or dark' };
const DENSITY = { role: 'combobox', name: 'Density' };
const ADVANCED = { role: 'button', name: 'Advanced' };
/** The registry's base dark surface (`theme-tokens.json`), which Aqua dark must not equal. */
const BASE_DARK_SURFACE = '#121212';

/** What `state.theme.current()` returns (S9). */
interface ThemeNow {
  scheme: string;
  mode: 'light' | 'dark';
  modeSetting: string;
  density: string;
  vars: Record<string, string>;
  sources: Record<string, unknown>;
  warnings: unknown[];
}

/** The boot script's cache, `localStorage['trip.theme.v1']` (S3). */
interface ThemeCache {
  v: number;
  mode: string;
  light: Record<string, string>;
  dark: Record<string, string>;
}

/** Calls `window.__trip.<path>(...args)` in the page; a missing hook fails naming the path. */
function bridge<T = unknown>(page: Page, path: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ([p, a]) => {
      let target: unknown = (window as unknown as { __trip: unknown }).__trip;
      let self: unknown;
      for (const part of p.split('.')) {
        self = target;
        target = (target as Record<string, unknown> | undefined)?.[part];
      }
      if (typeof target !== 'function') throw new Error(`the bridge has no ${p}() yet`);
      return (await (target as (...x: unknown[]) => unknown).apply(self, a)) as T;
    },
    [path, args] as const,
  );
}

const current = (page: Page): Promise<ThemeNow> => bridge<ThemeNow>(page, 'state.theme.current');

/** Navigates to a hash route and waits for the app to settle. */
async function open(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await bridge(page, 'state.ready');
}

/** A fresh context (its own temporary profile), paired with the demo app, offline afterwards. */
async function fresh(browser: Browser, app: DemoApp): Promise<AppSession> {
  const s = (await openApp(browser, app)) as AppSession;
  await pairApp(s, app);
  await s.offline();
  return s;
}

/** Opens UI › Theme's Advanced disclosure (once). */
async function openAdvanced(s: AppSession): Promise<void> {
  const button = s.page.getByRole('button', { name: 'Advanced', exact: true });
  if ((await button.getAttribute('aria-expanded', { timeout: 5_000 })) !== 'true') {
    await s.tap(ADVANCED);
  }
}

/** `#rgb`, `#rrggbb` or `rgb()/rgba()` → `rgb(r, g, b)` as Chromium computes it. */
function rgb(value: string): string {
  const v = value.trim().toLowerCase();
  let parts: number[] | undefined;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)?.[1];
  if (hex !== undefined) {
    const full = hex.length === 3 ? hex.replace(/./g, (c) => c + c) : hex;
    parts = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  } else {
    const m = /^rgba?\(([^)]*)\)$/.exec(v)?.[1];
    if (m !== undefined)
      parts = m
        .split(/[\s,/]+/)
        .filter(Boolean)
        .slice(0, 3)
        .map(Number);
  }
  if (parts?.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    throw new Error(`not a colour this test can compare: ${value}`);
  }
  return `rgb(${parts.join(', ')})`;
}

/** The element's effective background: its own, else the nearest ancestor's that isn't clear. */
async function effectiveBackground(loc: ReturnType<Page['locator']>): Promise<string> {
  return loc.evaluate((el) => {
    for (let n: Element | null = el; n !== null; n = n.parentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
    }
    return 'rgba(0, 0, 0, 0)';
  });
}

function readCache(page: Page): Promise<ThemeCache | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('trip.theme.v1');
    return raw === null ? null : (JSON.parse(raw) as ThemeCache);
  });
}

/** Picks Aqua, Dark (and optionally a density) on UI › Theme through the comboboxes. */
async function pickAquaDark(s: AppSession, density?: string): Promise<void> {
  await open(s.page, THEME);
  await s.select(SCHEME, 'aqua');
  await s.select(MODE, 'dark');
  if (density !== undefined) await s.select(DENSITY, density);
  await expect
    .poll(
      async () => {
        const t = await current(s.page);
        return { scheme: t.scheme, mode: t.mode, density: t.density };
      },
      { timeout: 5_000 },
    )
    .toEqual({ scheme: 'aqua', mode: 'dark', density: density ?? 'comfortable' });
}

test.describe('themes (S9)', () => {
  let app: DemoApp | undefined;
  let dir = '';

  test.beforeAll(async () => {
    app = await startDemoApp(ROOT);
    dir = mkdtempSync(join(tmpdir(), 'themes-'));
  });
  test.afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const served = (): DemoApp => {
    if (app === undefined) throw new Error('the demo app did not start');
    return app;
  };

  test('S9.1: picking Aqua, Dark, Big on UI › Theme themes the page: a row sits on Aqua-dark surface, the row and a button are at least 48px, the picks are device-level, and state.theme.current() agrees', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      await pickAquaDark(s, 'big');
      const t = await current(s.page);
      expect(t.modeSetting).toBe('dark');
      expect(t.sources['theme.color.surface']).toEqual({ scheme: 'aqua' });
      expect(t.sources['theme.size.hit-target']).toEqual({ density: 'big' });
      const surface = t.vars['--color-surface'] ?? '';
      const raised = t.vars['--color-surface-raised'] ?? '';
      expect(rgb(surface)).not.toBe(rgb(BASE_DARK_SURFACE));

      // S5: the picker writes the device level, and the row says so.
      for (const [key, value] of [
        ['ui.theme.scheme', 'aqua'],
        ['ui.theme.mode', 'dark'],
        ['ui.theme.density', 'big'],
      ]) {
        expect(await bridge(s.page, 'state.settings.resolve', key)).toEqual({
          key,
          value,
          layer: 'device',
        });
      }
      await expect(s.page.getByRole('main')).toContainText('this device', { timeout: 5_000 });

      // The computed look (the same read `trip-drive inspect` makes): a list row and a button.
      const html = await s.page.evaluate(() => ({
        mode: document.documentElement.dataset['mode'],
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
        surface: getComputedStyle(document.documentElement).getPropertyValue('--color-surface'),
      }));
      expect(html.mode).toBe('dark');
      expect(html.colorScheme).toBe('dark');
      expect(rgb(html.surface)).toBe(rgb(surface));
      const row = s.page
        .getByRole('main')
        .getByRole('combobox', { name: 'Density', exact: true })
        .locator('xpath=ancestor::li[1]');
      expect([rgb(surface), rgb(raised)]).toContain(await effectiveBackground(row));
      const rowBox = await row.boundingBox();
      expect(rowBox?.height ?? 0).toBeGreaterThanOrEqual(48);
      const button = s.page.getByRole('button', { name: 'Reset this section', exact: true });
      const minHeight = await button.evaluate((el) => getComputedStyle(el).minHeight);
      expect(parseFloat(minHeight)).toBeGreaterThanOrEqual(48);
    } finally {
      await s.close();
    }
  });

  test('S9.2: an Aqua-dark colour override leaves Aqua light at its scheme value, is back in Dark, and "Reset to scheme default" removes it', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      await open(s.page, THEME);
      await s.select(SCHEME, 'aqua');
      await s.select(MODE, 'light');
      await expect.poll(async () => (await current(s.page)).mode, { timeout: 5_000 }).toBe('light');
      const lightValue = (await current(s.page)).vars['--color-surface-raised'];
      await s.select(MODE, 'dark');
      await expect.poll(async () => (await current(s.page)).mode, { timeout: 5_000 }).toBe('dark');
      const darkValue = (await current(s.page)).vars['--color-surface-raised'];

      await openAdvanced(s);
      await expect(
        s.page.getByRole('heading', { name: 'Editing: Aqua · Dark', exact: true }),
      ).toBeVisible({ timeout: 5_000 });
      // UX-08: in each colour and size row, the swatch or slider sits level with the value field
      // (same top, same height), read from the laid-out boxes.
      const misaligned = await s.page.evaluate(() => {
        const out: string[] = [];
        const rows = document.querySelectorAll('.theme-color, .theme-token .setting-range');
        for (const row of rows) {
          const field = row.querySelector('input[type="text"]');
          const other = row.querySelector('input[type="color"], input[type="range"]');
          if (field === null || other === null) continue;
          const a = field.getBoundingClientRect();
          const b = other.getBoundingClientRect();
          if (Math.abs(a.top - b.top) > 1 || Math.abs(a.height - b.height) > 1) {
            out.push(
              `${field.id}: field ${String(a.top)}+${String(a.height)}, control ${String(b.top)}+${String(b.height)}`,
            );
          }
        }
        return { rows: rows.length, out };
      });
      expect(misaligned.rows).toBeGreaterThan(0);
      expect(misaligned.out).toEqual([]);
      const OVERRIDE = '#2a0f3d';
      await s.fill({ role: 'textbox', name: 'Bar background value' }, OVERRIDE);
      await expect
        .poll(async () => (await current(s.page)).vars['--color-surface-raised'], {
          timeout: 5_000,
        })
        .toBe(OVERRIDE);
      expect((await current(s.page)).sources['theme.color.surface-raised']).toBe('override');
      const applied = await s.page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--color-surface-raised'),
      );
      expect(rgb(applied)).toBe(rgb(OVERRIDE));

      await s.select(MODE, 'light');
      await expect
        .poll(async () => (await current(s.page)).vars['--color-surface-raised'], {
          timeout: 5_000,
        })
        .toBe(lightValue);
      expect((await current(s.page)).sources['theme.color.surface-raised']).toEqual({
        scheme: 'aqua',
      });

      await s.select(MODE, 'dark');
      await expect
        .poll(async () => (await current(s.page)).vars['--color-surface-raised'], {
          timeout: 5_000,
        })
        .toBe(OVERRIDE);

      await openAdvanced(s);
      await s.tap({ role: 'button', name: 'Reset Bar background to scheme default' });
      await expect
        .poll(async () => (await current(s.page)).vars['--color-surface-raised'], {
          timeout: 5_000,
        })
        .toBe(darkValue);
      expect((await current(s.page)).sources['theme.color.surface-raised']).toEqual({
        scheme: 'aqua',
      });
      await expect(
        s.page.getByRole('button', { name: 'Reset Bar background to scheme default', exact: true }),
      ).toHaveCount(0);
    } finally {
      await s.close();
    }
  });

  test('SC-1: #/safe shows the defaults: no device override applied, the boot cache left alone, and the boot script applies nothing there; UX-05: "Reset all edits" asks first', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      await open(s.page, THEME);
      await s.select(SCHEME, 'aqua');
      await s.select(MODE, 'dark');
      await expect.poll(async () => (await current(s.page)).mode, { timeout: 5_000 }).toBe('dark');
      await openAdvanced(s);
      const OVERRIDE = '#2a0f3d';
      await s.fill({ role: 'textbox', name: 'Bar background value' }, OVERRIDE);
      await expect
        .poll(async () => (await readCache(s.page))?.dark['--color-surface-raised'], {
          timeout: 5_000,
        })
        .toBe(OVERRIDE);
      const cache = await readCache(s.page);

      await open(s.page, '#/safe/p/settings/ui-theme');
      await expect
        .poll(async () => (await current(s.page)).scheme, { timeout: 5_000 })
        .toBe('base');
      const safe = await current(s.page);
      expect(Object.values(safe.sources)).not.toContain('override');
      expect(await readCache(s.page)).toEqual(cache);

      // SC-R2-2: the page agrees with what is applied, and nothing on it can be changed.
      const main = s.page.getByRole('main');
      await expect(
        main.getByText('Safe mode shows the default theme. Theme edits are off here.', {
          exact: true,
        }),
      ).toHaveCount(1, { timeout: 5_000 });
      for (const pick of [SCHEME, MODE, DENSITY]) {
        await expect(main.getByRole('combobox', { name: pick.name, exact: true })).toBeDisabled();
      }
      await expect(
        main.getByRole('button', { name: 'Make this my default', exact: true }),
      ).toHaveCount(0);
      await openAdvanced(s);
      const bar = main.getByRole('textbox', { name: 'Bar background value', exact: true });
      await expect(bar).toBeDisabled({ timeout: 5_000 });
      expect(await bar.inputValue()).not.toBe(OVERRIDE);
      await expect(main.getByRole('checkbox', { name: 'Contrast warnings' })).toBeDisabled();
      await expect(main.getByRole('button', { name: /^Reset .* to scheme default$/ })).toHaveCount(
        0,
      );
      await expect(main.getByRole('button', { name: /^Reset all edits/ })).toHaveCount(0);
      await expect(main.getByRole('button', { name: 'Import theme', exact: true })).toHaveCount(0);

      // A reload on #/safe: the boot script leaves the cached theme out.
      await s.page.reload();
      await bridge(s.page, 'state.ready');
      expect(
        await s.page.evaluate(() =>
          document.documentElement.style.getPropertyValue('--color-surface-raised'),
        ),
      ).toBe('');
      expect(await readCache(s.page)).toEqual(cache);

      // Back to normal: the override is still there; "Reset all edits" asks before it resets.
      await open(s.page, THEME);
      await expect
        .poll(async () => (await current(s.page)).vars['--color-surface-raised'], {
          timeout: 5_000,
        })
        .toBe(OVERRIDE);
      await openAdvanced(s);
      await s.tap({ role: 'button', name: 'Reset all edits for Aqua · Dark' });
      const dialog = s.page.getByRole('dialog', { name: 'Reset all edits for Aqua · Dark?' });
      await expect(dialog).toBeVisible({ timeout: 5_000 });
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      expect((await current(s.page)).sources['theme.color.surface-raised']).toBe('override');
      await s.tap({ role: 'button', name: 'Reset all edits for Aqua · Dark' });
      await dialog.getByRole('button', { name: 'Reset all edits', exact: true }).click();
      await expect
        .poll(async () => (await current(s.page)).sources['theme.color.surface-raised'], {
          timeout: 5_000,
        })
        .toEqual({ scheme: 'aqua' });
    } finally {
      await s.close();
    }
  });

  test('SC-R2-1: two theme writes issued together both land (they run one after the other)', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      await open(s.page, THEME);
      await s.page.evaluate(async () => {
        const t = (
          window as unknown as {
            __trip: { state: { theme: { set(x: Record<string, string>): Promise<void> } } };
          }
        ).__trip.state.theme;
        await Promise.all([t.set({ scheme: 'aqua' }), t.set({ mode: 'dark' })]);
      });
      await s.page.reload();
      await bridge(s.page, 'state.ready');
      const t = await current(s.page);
      expect([t.scheme, t.modeSetting]).toEqual(['aqua', 'dark']);
    } finally {
      await s.close();
    }
  });

  test('S9.3: a text colour below 4.5:1 on its surface shows the low-contrast warning in role status, and the value is still applied', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      await pickAquaDark(s);
      await openAdvanced(s);
      // The surface's own colour as text: 1:1, below any minimum, whatever Aqua's values are.
      const surface = (await current(s.page)).vars['--color-surface'] ?? '';
      await s.fill({ role: 'textbox', name: 'Text value' }, surface);
      const warning = s.page
        .getByRole('status')
        .filter({ hasText: /Low contrast: [\d.]+:1 against .+ \(needs 4\.5:1\)/ });
      await expect(warning.first()).toBeVisible({ timeout: 5_000 });
      await expect(warning.first()).toContainText('against Page background');
      const t = await current(s.page);
      expect(t.vars['--color-text']).toBe(surface);
      expect(t.sources['theme.color.text']).toBe('override');
    } finally {
      await s.close();
    }
  });

  test('S6: with "Contrast warnings" unchecked, a low-contrast edit shows no warning (and is applied)', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      await pickAquaDark(s);
      await openAdvanced(s);
      const toggle = { role: 'checkbox', name: 'Contrast warnings' };
      await expect(s.page.getByRole('checkbox', { name: toggle.name, exact: true })).toBeChecked({
        timeout: 5_000,
      });
      await s.tap(toggle);
      const surface = (await current(s.page)).vars['--color-surface'] ?? '';
      await s.fill({ role: 'textbox', name: 'Text value' }, surface);
      await expect
        .poll(async () => (await current(s.page)).vars['--color-text'], { timeout: 5_000 })
        .toBe(surface);
      await expect(s.page.getByRole('status').filter({ hasText: 'Low contrast' })).toHaveCount(0);
    } finally {
      await s.close();
    }
  });

  test('S6: a refused value (a breakout) shows an inline error and is not stored or applied', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      await pickAquaDark(s);
      await openAdvanced(s);
      const before = (await current(s.page)).vars['--color-text'];
      await s.fill({ role: 'textbox', name: 'Text value' }, 'red;} body{display:none');
      await expect(
        s.page.getByRole('textbox', { name: 'Text value', exact: true }),
      ).toHaveAttribute('aria-invalid', 'true', { timeout: 5_000 });
      const t = await current(s.page);
      expect(t.vars['--color-text']).toBe(before);
      expect(t.sources['theme.color.text']).toEqual({ scheme: 'aqua' });
    } finally {
      await s.close();
    }
  });

  test('S5: "Make this my default" writes the user level and clears the device pick; "Use my default" clears a later device pick', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      await open(s.page, THEME);
      await s.select(SCHEME, 'aqua');
      await expect
        .poll(() => bridge(s.page, 'state.settings.resolve', 'ui.theme.scheme'), {
          timeout: 5_000,
        })
        .toEqual({ key: 'ui.theme.scheme', value: 'aqua', layer: 'device' });
      await s.tap({ role: 'button', name: 'Make this my default' });
      await expect
        .poll(() => bridge(s.page, 'state.settings.resolve', 'ui.theme.scheme'), {
          timeout: 5_000,
        })
        .toEqual({ key: 'ui.theme.scheme', value: 'aqua', layer: 'user' });
      expect((await current(s.page)).scheme).toBe('aqua');

      await s.select(SCHEME, 'base');
      await expect
        .poll(() => bridge(s.page, 'state.settings.resolve', 'ui.theme.scheme'), {
          timeout: 5_000,
        })
        .toEqual({ key: 'ui.theme.scheme', value: 'base', layer: 'device' });
      await s.tap({ role: 'button', name: 'Use my default' });
      await expect
        .poll(() => bridge(s.page, 'state.settings.resolve', 'ui.theme.scheme'), {
          timeout: 5_000,
        })
        .toEqual({ key: 'ui.theme.scheme', value: 'aqua', layer: 'user' });
      expect((await current(s.page)).scheme).toBe('aqua');
    } finally {
      await s.close();
    }
  });

  /**
   * S9 4-5: with Aqua dark applied (and its cache written), reload on Slow 3G with the app's
   * module held. Returns what was seen while it was held and after it was released.
   */
  async function heldReload(s: AppSession): Promise<{
    cache: ThemeCache;
    held: {
      appBooted: boolean;
      cspMetas: number;
      htmlSurface: string;
      pageBackground: string;
      dataMode: string | undefined;
      mark: { startTime: number; detail: unknown } | null;
      firstPaint: number | null;
      violations: unknown[];
    };
    after: { theme: ThemeNow; violations: unknown[] };
  }> {
    await pickAquaDark(s);
    await expect
      .poll(async () => (await readCache(s.page))?.dark['--color-surface'], { timeout: 5_000 })
      .toBe((await current(s.page)).vars['--color-surface']);
    const cache = (await readCache(s.page)) as ThemeCache;
    expect(cache.v).toBe(1);
    expect(cache.mode).toBe('dark');
    expect(typeof cache.light['--color-surface']).toBe('string');

    // S9 5: a listener from document start records every CSP violation.
    await s.context.addInitScript(() => {
      const w = window as unknown as { __cspViolations: unknown[] };
      w.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        w.__cspViolations.push({
          directive: e.effectiveDirective,
          blocked: e.blockedURI,
          sample: e.sample,
        });
      });
    });

    // The app's module script, as the served index.html names it.
    const index = await (await s.page.request.get(served().url)).text();
    const src = /<script\b[^>]*type="module"[^>]*src="([^"]+)"/.exec(index)?.[1];
    if (src === undefined) throw new Error('the served index.html has no module script');
    const moduleUrl = new URL(src, served().url).href;

    const cdp = await s.context.newCDPSession(s.page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setBypassServiceWorker', { bypass: true });
    // Chrome DevTools' Slow 3G: 2 s latency, 400 kbit/s each way.
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 2000,
      downloadThroughput: 50_000,
      uploadThroughput: 50_000,
    });

    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let requested: () => void = () => undefined;
    const seen = new Promise<void>((r) => {
      requested = r;
    });
    await s.page.route(moduleUrl, async (route) => {
      requested();
      await gate;
      await route.continue();
    });
    try {
      await s.online();
      await s.page.reload({ waitUntil: 'commit' });
      await seen;
      // Parsing done (the held module is deferred) and every stylesheet loaded.
      await s.page.waitForFunction(
        () =>
          document.readyState !== 'loading' &&
          [...document.querySelectorAll('link[rel="stylesheet"]')].every(
            (l) => (l as HTMLLinkElement).sheet !== null,
          ),
        undefined,
        { timeout: 60_000 },
      );
      const held = await s.page.evaluate(() => {
        const root = document.documentElement;
        const clear = (c: string): boolean => c === 'rgba(0, 0, 0, 0)' || c === 'transparent';
        const htmlBg = getComputedStyle(root).backgroundColor;
        const mark = performance.getEntriesByName('trip:theme-boot', 'mark')[0] as
          PerformanceMark | undefined;
        const fp = performance.getEntriesByName('first-paint')[0];
        return {
          appBooted: (window as unknown as { __trip?: unknown }).__trip !== undefined,
          cspMetas: document.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')
            .length,
          htmlSurface: getComputedStyle(root).getPropertyValue('--color-surface').trim(),
          // The canvas: html's background, else body's (CSS root background propagation).
          pageBackground: clear(htmlBg) ? getComputedStyle(document.body).backgroundColor : htmlBg,
          dataMode: root.dataset['mode'],
          mark:
            mark === undefined
              ? null
              : { startTime: mark.startTime, detail: mark.detail as unknown },
          firstPaint: fp === undefined ? null : fp.startTime,
          violations: [
            ...((window as unknown as { __cspViolations?: unknown[] }).__cspViolations ?? []),
          ],
        };
      });
      release();
      await s.page.waitForFunction(
        () =>
          typeof (window as unknown as { __trip?: { state?: { ready?: unknown } } }).__trip?.state
            ?.ready === 'function',
        undefined,
        { timeout: 120_000 },
      );
      await bridge(s.page, 'state.ready');
      const after = {
        theme: await current(s.page),
        violations: await s.page.evaluate(() => [
          ...((window as unknown as { __cspViolations?: unknown[] }).__cspViolations ?? []),
        ]),
      };
      return { cache, held, after };
    } finally {
      release();
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    }
  }

  test('S9.4 no flash: on Slow 3G with the app module held, the page background is already the cached Aqua-dark surface, and the trip:theme-boot mark (before first paint) names it; released, the app boots in Aqua dark', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      const { cache, held, after } = await heldReload(s);
      const surface = cache.dark['--color-surface'] ?? '';
      expect(rgb(surface)).not.toBe(rgb(BASE_DARK_SURFACE));
      expect(held.appBooted).toBe(false);
      expect(rgb(held.htmlSurface)).toBe(rgb(surface));
      expect(held.pageBackground).toBe(rgb(surface));
      expect(held.dataMode).toBe('dark');
      expect(held.mark).not.toBeNull();
      expect(held.mark?.detail).toEqual({ mode: 'dark', surface });
      if (held.firstPaint !== null) {
        expect(held.mark?.startTime ?? Infinity).toBeLessThan(held.firstPaint);
      }
      expect(after.theme.scheme).toBe('aqua');
      expect(after.theme.mode).toBe('dark');
      expect(after.theme.vars['--color-surface']).toBe(surface);
    } finally {
      await s.close();
    }
  });

  test('S9.5: no securitypolicyviolation fires during the held boot or after it, with the CSP meta present', async ({
    browser,
  }) => {
    const s = await fresh(browser, served());
    try {
      const { held, after } = await heldReload(s);
      expect(held.cspMetas).toBe(1);
      // The boot script ran under the CSP (its mark exists), so the check isn't vacuous.
      expect(held.mark).not.toBeNull();
      expect(held.violations).toEqual([]);
      expect(after.violations).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test('S9.6: "Export theme" downloads a trip-theme file; "Import theme" in a fresh context makes state.theme.current() match', async ({
    browser,
  }) => {
    const a = await fresh(browser, served());
    let b: AppSession | undefined;
    try {
      await pickAquaDark(a, 'compact');
      await openAdvanced(a);
      const OVERRIDE = '#3d1f0f';
      await a.fill({ role: 'textbox', name: 'Bar background value' }, OVERRIDE);
      await expect
        .poll(async () => (await current(a.page)).vars['--color-surface-raised'], {
          timeout: 5_000,
        })
        .toBe(OVERRIDE);

      const download = a.page.waitForEvent('download');
      await a.tap({ role: 'button', name: 'Export theme' });
      const file = await download;
      const path = join(dir, file.suggestedFilename() || 'theme.json');
      await file.saveAs(path);
      const doc = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      expect(doc).toEqual({
        kind: 'trip-theme',
        version: 1,
        scheme: 'aqua',
        mode: 'dark',
        density: 'compact',
        overrides: { 'aqua/dark': { 'theme.color.surface-raised': OVERRIDE } },
      });

      b = await fresh(browser, served());
      expect((await current(b.page)).scheme).toBe('base');
      await open(b.page, THEME);
      await openAdvanced(b);
      const chooser = b.page.waitForEvent('filechooser');
      await b.tap({ role: 'button', name: 'Import theme' });
      await (await chooser).setFiles(path);
      // UX-03: the plan is shown first (what changes), and applied only on "Apply theme".
      const changes = b.page.getByRole('list', { name: 'Changes', exact: true });
      await expect(changes).toContainText('Color scheme: Aqua', { timeout: 5_000 });
      await expect(changes).toContainText('Aqua · Dark: 1 edit replaces');
      expect((await current(b.page)).scheme).toBe('base');
      await b.tap({ role: 'button', name: 'Apply theme' });
      const inA = await current(a.page);
      await expect.poll(() => current((b as AppSession).page), { timeout: 5_000 }).toEqual(inA);
      expect(inA.vars['--color-surface-raised']).toBe(OVERRIDE);
    } finally {
      await b?.close();
      await a.close();
    }
  });
});

test.describe('the themes journey (S10: checkpoints settings-ui-theme-advanced, theme-contrast-warning)', () => {
  test('journey themes.yaml passes every step, with axe clean (serious+) at both checkpoints in light and dark', async () => {
    const rel = relative(ROOT, join(ROOT, 'tests', 'e2e', 'journeys', 'themes.yaml'));
    const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'journey', rel, '--json'], 220_000);
    let report: {
      ok?: boolean;
      failed?: unknown;
      checkpoints?: { name: string; scheme: string; violations: { impact: string }[] }[];
    };
    try {
      report = JSON.parse(res.stdout) as typeof report;
    } catch {
      throw new Error(
        `trip-drive journey ${rel} --json printed no JSON report (exit ${String(res.code)})\n` +
          `stderr: ${res.stderr.slice(0, 2000)}`,
      );
    }
    expect(report.failed ?? null, JSON.stringify(report.failed)).toBeNull();
    expect(report.ok).toBe(true);
    expect(res.code).toBe(0);
    const cps = report.checkpoints ?? [];
    expect(cps.map((c) => [c.name, c.scheme])).toEqual([
      ['settings-ui-theme-advanced', 'light'],
      ['settings-ui-theme-advanced', 'dark'],
      ['theme-contrast-warning', 'light'],
      ['theme-contrast-warning', 'dark'],
    ]);
    for (const cp of cps) {
      expect(
        cp.violations.filter((v) => ['serious', 'critical'].includes(v.impact)),
        `${cp.name} ${cp.scheme}`,
      ).toEqual([]);
    }
  });
});
