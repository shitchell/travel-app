/**
 * Chunk 47 (plan-v0.2 C26): search, capture and the Active tabs (spec
 * `.ai/reports/47-stuff-to-do-spec.md` calls 8, 9, 10 and the amendments "Capture", "Tabs",
 * "Search fixture"; DESIGN-v25 §10 "Search", §15.3; residue R7-05).
 *
 * The data is the `stuff-to-do` overlay (see `stuff-to-do.spec.ts`): the active trip
 * `2026-11-harbor-visit` ("Harbor visit") with four Optional Activities, the later trip
 * `2026-11-island-hop` ("Island hop") whose inline Task is "Book island lodging", and the catalog
 * Activity "Fish market" (`example.fish-market`), on no trip's list. Clock T = 2026-11-08 15:00Z.
 *
 * Contract this file pins (guesses the implementer keeps or records):
 * - Search is the layout page `search` (`#/p/search`), a searchbox "Search"; a result is a link
 *   named by the record's title (a trip's inline Task: its text); a Task result opens its trip's
 *   page (`#/t/<trip>`).
 * - Capture: the Activity's detail page (`#/c/activities/<id>`) has a button "Add to <trip name>"
 *   per active trip; one tap enqueues one `set` of `trips/<trip>.optional_activities` whose value is
 *   the current list plus the Activity (an id or `{activity}`), deduped by `activity`.
 * - The bottom tabs are a navigation landmark named "Tabs" holding one link per layout tab, named by
 *   the page's title; the layout's tabs are `active-trips`, `home`, `active-todos` (call 9). The
 *   menu (navigation "Menu") lists every layout page but `trip`, then Diagnostics.
 *
 * One session for the file (the `test:e2e` budget).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { pairApp, startDemoApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { openApp, outbox, type AppSession } from './support/app.js';
import { ROOT } from './support/spawn.js';

test.describe.configure({ timeout: 120_000 });

const OVERLAY = join(ROOT, 'tests', 'e2e', 'fixtures', 'data-overlays', 'stuff-to-do');
const CLOCK = '2026-11-08T15:00:00.000Z';
const ACTIVE = '2026-11-harbor-visit';
const LATER = '2026-11-island-hop';
const MARKET = 'example.fish-market';
const ALREADY = ['example.cove', 'example.ridge', 'example.pier', 'example.deck'];

type Obj = Record<string, unknown>;
const LAYOUT = JSON.parse(
  readFileSync(join(ROOT, 'defaults', 'layouts', 'default.json'), 'utf8'),
) as { pages: Record<string, { title?: string }>; tabs: string[] };
const titleOf = (id: string): string => LAYOUT.pages[id]?.title ?? id;

async function bridge(page: Page, path: string, ...args: unknown[]): Promise<unknown> {
  return page.evaluate(
    async ([p, a]) => {
      let target: unknown = (window as unknown as { __trip: unknown }).__trip;
      let self: unknown;
      for (const part of p.split('.')) {
        self = target;
        target = (target as Record<string, unknown> | undefined)?.[part];
      }
      if (typeof target !== 'function') throw new Error(`__trip.${p} is not a function`);
      return await (target as (...x: unknown[]) => unknown).apply(self, a);
    },
    [path, args] as const,
  );
}

async function open(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await bridge(page, 'state.ready');
}

/** An `optional_activities` entry's Activity id (an id string or `{activity, note}`). */
const activityOf = (e: unknown): unknown =>
  typeof e === 'object' && e !== null ? (e as Obj)['activity'] : e;

let app: DemoApp | undefined;
let s: AppSession | undefined;
const page = (): Page => {
  if (s === undefined) throw new Error('no session');
  return s.page;
};

test.beforeAll(async ({ browser }) => {
  app = await startDemoApp(ROOT, OVERLAY);
  s = await openApp(browser, app);
  await pairApp(s as unknown as Parameters<typeof pairApp>[0], app);
  await bridge(s.page, 'world.setClock', CLOCK);
});

test.afterAll(async () => {
  await s?.close();
  await app?.close();
});

test('the layout tabs are Active trips, Home, Active todos; the bottom tab bar shows them in that order', async () => {
  expect(LAYOUT.tabs).toEqual(['active-trips', 'home', 'active-todos']);
  const p = page();
  await open(p, '#/');
  const tabs = p.getByRole('navigation', { name: 'Tabs' }).getByRole('link');
  await expect(tabs).toHaveText(LAYOUT.tabs.map(titleOf));
});

test('the menu lists every layout page except trip, search included', async () => {
  const pages = Object.keys(LAYOUT.pages);
  expect(pages).toEqual(expect.arrayContaining(['search', 'active-trips', 'active-todos']));
  const p = page();
  const names = await p.getByRole('navigation', { name: 'Menu' }).getByRole('link').allInnerTexts();
  const want = pages.filter((id) => id !== 'trip').map(titleOf);
  expect(names.map((n) => n.trim())).toEqual(expect.arrayContaining(want));
});

test('searching "lodging" finds the inline Task, and the result opens its trip', async () => {
  const p = page();
  await open(p, '#/p/search');
  await p.getByRole('searchbox', { name: 'Search' }).fill('lodging', { timeout: 10_000 });
  const hit = p.getByRole('link', { name: /Book island lodging/ });
  await expect(hit).toBeVisible({ timeout: 10_000 });
  await hit.click();
  await expect.poll(() => p.evaluate(() => window.location.hash)).toBe(`#/t/${LATER}`);
  await expect(p.getByRole('heading', { name: 'Island hop' })).toBeVisible();
});

test('the search index runs in a Web Worker from the app’s own origin (DESIGN §10)', async () => {
  const p = page();
  const origin = new URL(p.url()).origin;
  await expect
    .poll(() => p.workers().map((w) => w.url()))
    .toContainEqual(
      expect.stringMatching(new RegExp(`^${origin.replace(/[.]/g, '\\.')}/.*worker[^/]*\\.js$`)),
    );
});

test('capture: one tap on "Add to Harbor visit" queues a set of the trip’s optional_activities with the Activity added', async () => {
  const p = page();
  await open(p, `#/c/activities/${MARKET}`);
  const before = (await outbox(p)).length;
  await p.getByRole('button', { name: 'Add to Harbor visit' }).click({ timeout: 10_000 });
  await expect.poll(async () => (await outbox(p)).length).toBe(before + 1);
  const op = (await outbox(p)).at(-1)?.op as Obj;
  expect(op).toMatchObject({ field: 'optional_activities', op: 'set' });
  expect(op['target']).toMatchObject({ collection: 'trips' });
  expect(JSON.stringify((op['target'] as Obj)['key'])).toContain(ACTIVE);
  const value = op['value'] as unknown[];
  expect(Array.isArray(value)).toBe(true);
  const ids = value.map(activityOf);
  expect(ids).toContain(MARKET);
  expect(ids).toEqual(expect.arrayContaining(ALREADY));
  expect(new Set(ids).size).toBe(ids.length);
});
