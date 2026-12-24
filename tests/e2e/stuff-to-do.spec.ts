/**
 * Chunk 47 (plan-v0.2 C26): Stuff To Do through face B, the `now` View's evaluated sections read
 * from the running app (spec `.ai/reports/47-stuff-to-do-spec.md` calls 1, 5, 6, 7, 11; DESIGN-v25
 * §5.2, §15.2, §15.4; residue R7-05). The pure half (row source, scorers, sections) is
 * `packages/core/src/things-to-do.test.ts`; this file proves the app wires it: the clock, the
 * Location Service's fix, the `todo.prep_horizon_days` setting and the manual override all reach
 * the View the page shows.
 *
 * The data is the `stuff-to-do` overlay, the unit test's synthetic set (user `~demo`, near (10, -40)
 * in America/New_York), clock T = 2026-11-08 10:00 New York (15:00Z), the permission granted
 * through the bridge and location turned on by Settings' "Use location", one fix at (10, -40):
 * - `2026-11-harbor-visit` (active): Tasks "Confirm ferry tickets" due T+47h, "Pay harbor fees"
 *   T+49h, "Return rental bikes" 2026-11-11; Optional Activities "Near cove" 1.5 km and "Far ridge"
 *   2.5 km (undated), "Fishing pier" 0.56 km (undated, priority 5), "Sunset deck" 1.33 km (T+8h);
 *   Scheduled "Harbor boat tour" T+1h.
 * - `2026-11-island-hop` (11-20..25): prep Task "Book island lodging" due T+24h, task-relevant under
 *   `todo.prep_horizon_days` 30 (the default), not under 5.
 * - the Location "Lighthouse point" (10.04, -40): from there "Far ridge" is ~1.95 km and "Near
 *   cove" ~2.95 km, so the manual override swaps them in Nearby.
 *
 * Contract this file pins (guesses the implementer keeps or records):
 * - `state.viewSections(viewId)` → the View's sections as `evaluateView` gives them
 *   (`[{section, label?, items}]`, items carrying `title`), bare or as `{sections, …}`; evaluated
 *   as of the bridge clock, the current or overridden location and the resolved settings.
 * - Stuff To Do is the layout page `active-todos` (`#/p/active-todos`); its override is a select
 *   "Where you are" (role combobox) whose options are the places by name; its first option is
 *   "no override" (the Location Service's fix).
 * - `todo.prep_horizon_days` is a number row on Settings › Stuff To Do (`#/p/settings/stuff-to-do`)
 *   whose accessible name mentions "prep" (a spinbutton, or a slider's number field).
 *
 * One session for the file (the `test:e2e` budget): the tests run in order and each restores what
 * it changes.
 */
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { pairApp, startDemoApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { openApp, type AppSession } from './support/app.js';
import { ROOT } from './support/spawn.js';

test.describe.configure({ timeout: 120_000 });

const OVERLAY = join(ROOT, 'tests', 'e2e', 'fixtures', 'data-overlays', 'stuff-to-do');
const CLOCK = '2026-11-08T15:00:00.000Z';
const HERE = { lat: 10, lon: -40, acc_m: 20 };
const PAGE = '#/p/active-todos';
const SETTINGS = '#/p/settings/stuff-to-do';

const TITLE = {
  due47: 'Confirm ferry tickets',
  due49: 'Pay harbor fees',
  prep: 'Book island lodging',
  near: 'Near cove',
  far: 'Far ridge',
  pier: 'Fishing pier',
  deck: 'Sunset deck',
};

type Obj = Record<string, unknown>;
interface Section {
  section: unknown;
  items: Obj[];
}

/** Calls `window.__trip.<path>(...args)` in the page and returns its result. */
function bridge<T = unknown>(page: Page, path: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ([p, a]) => {
      let target: unknown = (window as unknown as { __trip: unknown }).__trip;
      let self: unknown;
      for (const part of p.split('.')) {
        self = target;
        target = (target as Record<string, unknown> | undefined)?.[part];
      }
      if (typeof target !== 'function') throw new Error(`__trip.${p} is not a function`);
      return (await (target as (...x: unknown[]) => unknown).apply(self, a)) as T;
    },
    [path, args] as const,
  );
}

async function sections(page: Page): Promise<Section[]> {
  const r = await bridge(page, 'state.viewSections', 'now');
  const list = Array.isArray(r) ? r : (r as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(list)) throw new Error(`state.viewSections('now') gave ${JSON.stringify(r)}`);
  return list as Section[];
}
const titlesIn = (s: Section[], id: string): unknown[] =>
  s.filter((x) => x.section === id).flatMap((x) => x.items.map((i) => i['title']));
const everywhere = (s: Section[]): unknown[] => s.flatMap((x) => x.items.map((i) => i['title']));

async function open(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await bridge(page, 'state.ready');
}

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
  const p = s.page;
  await bridge(p, 'world.setClock', CLOCK);
  // Location on as a person turns it on (chunk 45's route): the fake permission sends no change
  // event, so a setting already on at load would never see the grant.
  await bridge(p, 'world.setLocationPermission', 'granted');
  await open(p, '#/p/settings/location-check-ins');
  await p.getByRole('checkbox', { name: 'Use location' }).click();
  await expect
    .poll(() => bridge<Obj>(p, 'state.location.current'), { timeout: 10_000 })
    .toMatchObject({ enabled: true, permissionState: 'granted', watching: true });
  await bridge(p, 'world.setLocation', HERE);
  await open(p, PAGE);
});

test.afterAll(async () => {
  await s?.close();
  await app?.close();
});

test('a Task due in 47 h is in Due; one due in 49 h is not (due_hours 48)', async () => {
  const sec = await sections(page());
  expect(titlesIn(sec, 'due')).toContain(TITLE.due47);
  expect(titlesIn(sec, 'due')).not.toContain(TITLE.due49);
});

test('an undated Activity 1.5 km from the fix is in Nearby; one 2.5 km away is not', async () => {
  await expect.poll(async () => titlesIn(await sections(page()), 'nearby')).toContain(TITLE.near);
  expect(titlesIn(await sections(page()), 'nearby')).not.toContain(TITLE.far);
});

test('dated rows precede undated: Sunset deck (T+8h) before Fishing pier (undated) in Nearby', async () => {
  const nearby = titlesIn(await sections(page()), 'nearby');
  expect(nearby).toContain(TITLE.deck);
  expect(nearby).toContain(TITLE.pier);
  expect(nearby.indexOf(TITLE.deck)).toBeLessThan(nearby.indexOf(TITLE.pier));
});

test('the page shows the View: the 47 h Task is on screen, the 49 h one is not', async () => {
  const p = page();
  await expect(p.getByText(TITLE.due47)).toBeVisible();
  await expect(p.getByText(TITLE.due49)).toHaveCount(0);
});

test('todo.prep_horizon_days 5 takes the prep Task out of every section; 30 puts it back in Due', async () => {
  const p = page();
  expect(titlesIn(await sections(p), 'due')).toContain(TITLE.prep);
  await open(p, SETTINGS);
  const field = p.getByRole('spinbutton', { name: /prep/i }).first();
  await field.fill('5', { timeout: 10_000 });
  await field.press('Enter');
  await expect
    .poll(() => bridge<Obj>(p, 'state.settings.resolve', 'todo.prep_horizon_days'))
    .toMatchObject({ value: 5, layer: 'user' });
  await expect.poll(async () => everywhere(await sections(p))).not.toContain(TITLE.prep);
  await field.fill('30');
  await field.press('Enter');
  await expect.poll(async () => titlesIn(await sections(p), 'due')).toContain(TITLE.prep);
  await open(p, PAGE);
});

test('the manual location override ("Where you are") moves Nearby to that place, and clearing it moves it back', async () => {
  const p = page();
  const where = p.getByRole('combobox', { name: 'Where you are' });
  await where.selectOption({ label: 'Lighthouse point' }, { timeout: 10_000 });
  await expect.poll(async () => titlesIn(await sections(p), 'nearby')).toContain(TITLE.far);
  expect(titlesIn(await sections(p), 'nearby')).not.toContain(TITLE.near);
  await where.selectOption({ index: 0 });
  await expect.poll(async () => titlesIn(await sections(p), 'nearby')).toContain(TITLE.near);
  expect(titlesIn(await sections(p), 'nearby')).not.toContain(TITLE.far);
});

test('with nothing to show, the page says what is empty, when to-dos show, and links to Trips (UX47-2)', async () => {
  const p = page();
  // Years past every trip and calendar entry in the data: nothing is due, nearby or on.
  await bridge(p, 'world.setClock', '2031-06-15T15:00:00.000Z');
  try {
    await expect.poll(async () => everywhere(await sections(p)), { timeout: 10_000 }).toEqual([]);
    // The page draws as of the clock when it is opened.
    await open(p, '#/p/home');
    await open(p, PAGE);
    await expect(p.getByText('Nothing due, nearby or on today.')).toBeVisible();
    await expect(p.getByText('To-dos show from 30 days before a trip starts.')).toBeVisible();
    await expect(p.getByRole('main').getByRole('link', { name: 'All trips' })).toBeVisible();
  } finally {
    await bridge(p, 'world.setClock', CLOCK);
    await open(p, '#/p/home');
    await open(p, PAGE);
  }
  await expect.poll(async () => titlesIn(await sections(p), 'due')).toContain(TITLE.due47);
});
