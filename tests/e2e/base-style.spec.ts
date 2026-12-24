/**
 * The base stylesheet, by computed style (chunk 26, issue #26, spec Part D2/D3; DESIGN §15.8;
 * design:D165, design:D166, design:D196). Text only: computed styles and boxes, never a screenshot.
 *
 * One app (the test build over `tests/e2e/fixtures/data-realistic`) for the file. One light
 * session walks `#/pair` (inputs, buttons, keyboard focus), then pairs and reads `#/`, the trip
 * page and Diagnostics; one dark session reads `#/pair` and `#/` for the dark tokens. `trip-drive
 * inspect` (`runInspect`, in process) reports contrast, overflow and spacing on `#/`, the trip
 * page, `#/p/diagnostics` and `#/pair`.
 *
 * Token values are read from `defaults/settings/theme-tokens.json` (spec D1; their own unit tests
 * are `packages/app/src/base-tokens.test.ts`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { pairApp, startDataApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { readDataDir } from '../../packages/trip-drive/src/fold-build.js';
import { runInspect, type InspectReport } from '../../packages/trip-drive/src/inspect.js';
import { openSession, type Session } from '../../packages/trip-drive/src/index.js';
import { ROOT } from './support/spawn.js';

test.describe.configure({ timeout: 120_000 });

const DATA = join(ROOT, 'tests', 'e2e', 'fixtures', 'data-realistic');
const TRIP_PAGE = '#/t/2026-09-coast-walk';
const ROUTES = ['#/', TRIP_PAGE, '#/p/diagnostics', '#/pair'];

type Obj = Record<string, unknown>;

/** A length token's default in px (`px`, or `rem`/`em` at 16px). */
function tokenPx(v: string): number {
  const json = JSON.parse(
    readFileSync(join(ROOT, 'defaults', 'settings', 'theme-tokens.json'), 'utf8'),
  ) as Record<string, Obj>;
  const t = Object.values(json).find((x) => x['var'] === v);
  const d = t?.['default'];
  if (typeof d !== 'string') throw new Error(`${v} is not a registered length token`);
  const m = /^([\d.]+)(px|rem|em)$/.exec(d.trim());
  if (m === null) throw new Error(`${v}: cannot read ${d}`);
  return parseFloat(m[1] ?? 'NaN') * (m[2] === 'px' ? 1 : 16);
}

let app: DemoApp | undefined;
const started = (): DemoApp => {
  if (app === undefined) throw new Error('the app did not start');
  return app;
};

test.beforeAll(async () => {
  app = await startDataApp(ROOT, readDataDir(DATA));
});

test.afterAll(async () => {
  await app?.close();
});

let inspected: Promise<InspectReport[]> | undefined;
/** One `runInspect` per route, in parallel, shared by the file's tests. */
function inspectAll(): Promise<InspectReport[]> {
  inspected ??= Promise.all(
    ROUTES.map((route) => runInspect({ root: ROOT, route, dataDir: DATA })),
  );
  return inspected;
}

async function openIn(
  browser: Browser,
  scheme: 'light' | 'dark',
  viewport = { width: 1280, height: 800 },
): Promise<Session> {
  const context = await browser.newContext({ colorScheme: scheme, viewport });
  const via = { newContext: () => Promise.resolve(context) } as unknown as Browser;
  return openSession({ browser: via, baseURL: started().url });
}

async function go(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    location.hash = h;
  }, hash);
  await page.evaluate(
    () =>
      new Promise<void>((r) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            r();
          });
        });
      }),
  );
  await page.waitForTimeout(150);
}

/** Selected computed style properties of the first element matching `sel` (throws if none). */
function styleOf(page: Page, sel: string, props: string[]): Promise<Record<string, string>> {
  return page.evaluate(
    ([s, ps]) => {
      const el = document.querySelector(s);
      if (el === null) throw new Error(`no element matches ${s}`);
      const cs = getComputedStyle(el);
      return Object.fromEntries(ps.map((p) => [p, cs.getPropertyValue(p)]));
    },
    [sel, props] as const,
  );
}

const px = (v: string | undefined): number => parseFloat(v ?? 'NaN');

interface LightRead {
  pair: {
    controls: { tag: string; padding: number[]; radius: number; border: number }[];
    focus: { tag: string; outlineStyle: string; outlineWidth: number } | null;
    buttons: { name: string; background: string }[];
    colorScheme: string;
    surface: string;
    text: string;
  };
  home: {
    menu: { name: string; top: number; height: number; current: boolean; marks: string }[];
    main: { width: number; left: number; right: number };
    bar: { background: string; bodyBackground: string; padding: number[] };
    links: { name: string; height: number }[];
    dateColor: string;
  };
  trip: { body: number; h1: number; h2: number; h3: number; muted: string; text: string };
  diagnostics: { th: string; cellPadding: number[]; cellBorder: number };
  narrow: { navOverflow: boolean; topsDistinct: number };
}

let lightRead: Promise<LightRead> | undefined;
/** The light session's reads, once per worker. */
function readLight(browser: Browser): Promise<LightRead> {
  lightRead ??= (async (): Promise<LightRead> => {
    const s = await openIn(browser, 'light');
    try {
      const page = s.page;
      await page.waitForFunction(() => typeof (window as unknown as Obj)['__trip'] === 'object');
      await go(page, '#/pair');
      const controls = await page.evaluate(() =>
        [...document.querySelectorAll('main input:not([type=checkbox]), main button')].map((el) => {
          const cs = getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(
              parseFloat,
            ),
            radius: parseFloat(cs.borderTopLeftRadius),
            border: parseFloat(cs.borderTopWidth),
          };
        }),
      );
      // Keyboard focus: Tab until an input or button in main holds focus.
      let focus: LightRead['pair']['focus'] = null;
      for (let i = 0; i < 12 && focus === null; i++) {
        await page.keyboard.press('Tab');
        focus = await page.evaluate(() => {
          const el = document.activeElement;
          if (el === null || !el.matches('main input, main button')) return null;
          const cs = getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            outlineStyle: cs.outlineStyle,
            outlineWidth: parseFloat(cs.outlineWidth),
          };
        });
      }
      const body = await styleOf(page, 'body', ['background-color', 'color']);
      const buttons = await page.evaluate(() =>
        [...document.querySelectorAll('main button')].map((b) => ({
          name: b.textContent,
          background: getComputedStyle(b).backgroundColor,
        })),
      );
      const colorScheme = await page.evaluate(
        () => getComputedStyle(document.documentElement).colorScheme,
      );

      await pairApp(s, started());
      await go(page, '#/');
      const menu = await page.evaluate(() =>
        [...document.querySelectorAll('nav[aria-label="Menu"] a')].map((a) => {
          const cs = getComputedStyle(a);
          const r = a.getBoundingClientRect();
          return {
            name: a.textContent,
            top: r.top,
            height: r.height,
            current: a.hasAttribute('aria-current'),
            marks: [
              cs.fontWeight,
              cs.textDecorationLine,
              `${cs.borderBottomStyle} ${cs.borderBottomWidth}`,
              `${cs.borderTopStyle} ${cs.borderTopWidth}`,
            ].join('|'),
          };
        }),
      );
      const main = await page.evaluate(() => {
        const r = document.querySelector('main')?.getBoundingClientRect();
        if (r === undefined) throw new Error('no main');
        return { width: r.width, left: r.left, right: window.innerWidth - r.right };
      });
      const h1 = await styleOf(page, 'h1', [
        'background-color',
        'padding-top',
        'padding-right',
        'padding-bottom',
        'padding-left',
      ]);
      const bodyBg = await styleOf(page, 'body', ['background-color']);
      const links = await page.evaluate(() =>
        [...document.querySelectorAll('main a')].map((a) => ({
          name: a.textContent,
          height: a.getBoundingClientRect().height,
        })),
      );
      const dateColor =
        (await styleOf(page, 'main li[data-trip] > span', ['color']))['color'] ?? '';

      await go(page, TRIP_PAGE);
      const size = async (sel: string): Promise<number> =>
        px((await styleOf(page, sel, ['font-size']))['font-size']);
      const trip = {
        body: await size('body'),
        h1: await size('h1'),
        h2: await size('main h2'),
        h3: await size('main h3'),
        muted: (await styleOf(page, '.muted', ['color']))['color'] ?? '',
        text: (await styleOf(page, 'main h2', ['color']))['color'] ?? '',
      };

      await go(page, '#/p/diagnostics');
      const th = await styleOf(page, 'main table th[scope="row"]', ['text-align']);
      const td = await styleOf(page, 'main table td', [
        'padding-top',
        'padding-left',
        'border-bottom-width',
      ]);

      await page.setViewportSize({ width: 320, height: 640 });
      await go(page, '#/');
      const narrow = await page.evaluate(() => {
        const nav = document.querySelector('nav[aria-label="Menu"]');
        if (nav === null) throw new Error('no nav');
        const tops = new Set(
          [...nav.querySelectorAll('a')].map((a) => Math.round(a.getBoundingClientRect().top)),
        );
        return {
          navOverflow:
            nav.scrollWidth > nav.clientWidth ||
            document.documentElement.scrollWidth > window.innerWidth,
          topsDistinct: tops.size,
        };
      });

      return {
        pair: {
          controls,
          focus,
          buttons,
          colorScheme,
          surface: body['background-color'] ?? '',
          text: body['color'] ?? '',
        },
        home: {
          menu,
          main,
          bar: {
            background: h1['background-color'] ?? '',
            bodyBackground: bodyBg['background-color'] ?? '',
            padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'].map((p) =>
              px(h1[p]),
            ),
          },
          links,
          dateColor,
        },
        trip,
        diagnostics: {
          th: th['text-align'] ?? '',
          cellPadding: [px(td['padding-top']), px(td['padding-left'])],
          cellBorder: px(td['border-bottom-width']),
        },
        narrow,
      };
    } finally {
      await s.close();
    }
  })();
  return lightRead;
}

test.describe('D2: the base stylesheet, light', () => {
  test('type scale: h1 > h2 > h3 > body font size on the trip page', async ({ browser }) => {
    const { trip } = await readLight(browser);
    expect(trip.h1).toBeGreaterThan(trip.h2);
    expect(trip.h2).toBeGreaterThan(trip.h3);
    expect(trip.h3).toBeGreaterThan(trip.body);
    expect(trip.body).toBe(tokenPx('--font-size-body'));
    expect(trip.h1).toBe(tokenPx('--font-size-h1'));
  });

  test('the h1 is an app bar: the raised surface behind it, padded', async ({ browser }) => {
    const { bar } = (await readLight(browser)).home;
    expect(bar.background).not.toBe('rgba(0, 0, 0, 0)');
    expect(bar.background).not.toBe(bar.bodyBackground);
    expect(Math.min(...bar.padding)).toBeGreaterThan(0);
  });

  test('the menu is a horizontal row: every link shares one top', async ({ browser }) => {
    const { menu } = (await readLight(browser)).home;
    expect(menu.length).toBeGreaterThan(1);
    const tops = menu.map((m) => m.top);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
  });

  test('each menu link is a tap target at least 44px tall', async ({ browser }) => {
    const { menu } = (await readLight(browser)).home;
    expect(menu.length).toBeGreaterThan(0);
    for (const m of menu) expect(m.height, m.name).toBeGreaterThanOrEqual(44);
  });

  test('the aria-current link differs from the others by more than colour', async ({ browser }) => {
    const { menu } = (await readLight(browser)).home;
    const current = menu.filter((m) => m.current);
    expect(current.map((m) => m.name)).toEqual(['Home']);
    for (const other of menu.filter((m) => !m.current))
      expect(other.marks, `${other.name} vs Home`).not.toBe(current[0]?.marks);
  });

  test('on a 320px screen the menu wraps instead of overflowing', async ({ browser }) => {
    const { narrow } = await readLight(browser);
    expect(narrow.navOverflow).toBe(false);
    expect(narrow.topsDistinct).toBeGreaterThan(1);
  });

  test('main is no wider than --content-max and centred on a wide screen', async ({ browser }) => {
    const { main } = (await readLight(browser)).home;
    expect(main.width).toBeLessThanOrEqual(tokenPx('--content-max'));
    expect(Math.abs(main.left - main.right)).toBeLessThanOrEqual(1);
    expect(main.left).toBeGreaterThan(16);
  });

  test('buttons and inputs on the pairing screen have padding, a border and a radius', async ({
    browser,
  }) => {
    const { controls } = (await readLight(browser)).pair;
    expect(controls.map((c) => c.tag)).toEqual(expect.arrayContaining(['input', 'button']));
    const radius = tokenPx('--radius');
    for (const c of controls) {
      expect(Math.min(...c.padding), c.tag).toBeGreaterThanOrEqual(tokenPx('--space-1'));
      expect(c.radius, c.tag).toBe(radius);
      expect(c.border, c.tag).toBeGreaterThan(0);
    }
  });

  test('UX-1, UXP-1: the pairing screen has one primary button, "Connect"; "Scan a QR code" is secondary', async ({
    browser,
  }) => {
    const { buttons } = (await readLight(browser)).pair;
    const bg = (name: string): string | undefined =>
      buttons.find((b) => b.name === name)?.background;
    expect(buttons.map((b) => b.name)).not.toContain('Use token');
    expect(bg('Connect')).toBeDefined();
    expect(bg('Scan a QR code')).toBeDefined();
    expect(bg('Scan a QR code')).not.toBe(bg('Connect'));
    expect(buttons.filter((b) => b.background === bg('Connect')).map((b) => b.name)).toEqual([
      'Connect',
    ]);
  });

  test('UX-4: the page declares color-scheme light dark (native controls follow the mode)', async ({
    browser,
  }) => {
    expect((await readLight(browser)).pair.colorScheme).toBe('light dark');
  });

  test('UX-2: every link in main on Home (trip names, All data) is at least 44px tall', async ({
    browser,
  }) => {
    const { links } = (await readLight(browser)).home;
    expect(links.map((l) => l.name)).toContain('All data');
    for (const l of links) expect(l.height, l.name).toBeGreaterThanOrEqual(44);
  });

  test("UX-9: a trip's dates on Home are muted like on the trip page", async ({ browser }) => {
    const r = await readLight(browser);
    expect(r.home.dateColor).toBe(r.trip.muted);
  });

  test('keyboard focus (:focus-visible) draws a solid outline on the focused control', async ({
    browser,
  }) => {
    const { focus } = (await readLight(browser)).pair;
    expect(focus, 'Tab never reached an input or button in main').not.toBeNull();
    expect(focus?.outlineStyle).not.toBe('none');
    expect(focus?.outlineStyle).not.toBe('auto');
    expect(focus?.outlineWidth).toBeGreaterThanOrEqual(2);
  });

  test('.muted text differs in colour from the heading text', async ({ browser }) => {
    const { trip } = await readLight(browser);
    expect(trip.muted).not.toBe(trip.text);
  });

  test('Diagnostics table: row headers left-aligned, cells padded and bordered', async ({
    browser,
  }) => {
    const { diagnostics } = await readLight(browser);
    expect(['left', 'start']).toContain(diagnostics.th);
    for (const p of diagnostics.cellPadding) expect(p).toBeGreaterThan(0);
    expect(diagnostics.cellBorder).toBeGreaterThan(0);
  });
});

test.describe('D2: dark mode', () => {
  test('in dark mode the surface and text colours differ from light, and the bar is raised', async ({
    browser,
  }) => {
    const light = (await readLight(browser)).pair;
    const s = await openIn(browser, 'dark');
    try {
      await s.page.waitForFunction(() => typeof (window as unknown as Obj)['__trip'] === 'object');
      await go(s.page, '#/pair');
      const body = await styleOf(s.page, 'body', ['background-color', 'color']);
      const h1 = await styleOf(s.page, 'h1', ['background-color']);
      expect(body['background-color']).not.toBe(light.surface);
      expect(body['color']).not.toBe(light.text);
      expect(h1['background-color']).not.toBe('rgba(0, 0, 0, 0)');
      expect(h1['background-color']).not.toBe(body['background-color']);
    } finally {
      await s.close();
    }
  });
});

test.describe('D3: trip-drive inspect on #/, the trip page, Diagnostics and #/pair', () => {
  test('every text element has contrast of at least 4.5:1', async () => {
    for (const r of await inspectAll()) {
      const low = r.elements
        .filter((e) => e.hasText && e.contrast < 4.5)
        .map((e) => `${e.tag} "${e.name.slice(0, 30)}" ${String(e.contrast)}`);
      expect(low, r.route).toEqual([]);
    }
  });

  test('no element overflows and no siblings are misaligned', async () => {
    for (const r of await inspectAll()) {
      expect(r.summary.overflowing, r.route).toEqual([]);
      expect(r.summary.misaligned, r.route).toEqual([]);
    }
  });

  test('the spacing tokens show on the bar, the lists and main', async () => {
    const space = ['--space-1', '--space-2', '--space-3'].map((v) => `${String(tokenPx(v))}px`);
    const uses = (spacing: string): boolean => spacing.split(' ').some((v) => space.includes(v));
    const home = (await inspectAll())[0];
    if (home === undefined) throw new Error('no inspect report for #/');
    const of = (pred: (e: InspectReport['elements'][number]) => boolean): string[] =>
      home.elements.filter(pred).flatMap((e) => [e.margin, e.padding]);
    expect(of((e) => e.tag === 'h1' || e.tag === 'nav').some(uses), 'the bar').toBe(true);
    expect(of((e) => e.tag === 'main').some(uses), 'main').toBe(true);
    expect(
      of((e) => (e.tag === 'ul' || e.tag === 'li') && !e.name.startsWith('Home Trips')).some(uses),
      'a list in main',
    ).toBe(true);
  });
});
