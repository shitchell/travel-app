/**
 * C14 part B, the trip page (plan v0.1 C14 acceptance, Q35/Q36: "journeys: rate 4/5 → op → fold →
 * bundle; reword a Task's text → its tick survives"; DESIGN §4.1, §13.1, §15.2, §15.6, §21 phase 1;
 * design:D33, design:D34, design:D36, design:D125, design:D146, design:D163; residue R4-09;
 * spec-gate choices `.ai/c14-spec.md` GAP-B1-GAP-B9).
 *
 * The data is the e2e fixture with the `trip-page` overlay (GAP-B9): trip `2026-12-kit-check`
 * ("Kit check") packs kit `basics` ("Basics": a Lamp, model generic.lamp-small, and kit `wash`)
 * and `wash` ("Wash kit": a Soap, model generic.soap-bar, and a Towel with no model); its Tasks
 * are `task-bag` "Pack the bag" and `task-keys` "Leave the keys"; usage of the Lamp is rated 3/5
 * and importance of the Soap 5/5; dimensions `usage` (u) and `importance` (i), scale [0, 5].
 *
 * Proof is face B (`window.__trip`), the accessibility tree (`screen`, roles and names) and the
 * folded files on the mock (as CI's fold leaves them); never logs. Op → fold → bundle runs through
 * C11's harness (`DemoApp.fold()`: the `core` fold and `trip build` over the mock's `main`,
 * publishing the bundle; R4-09); the reword edits the trip file on the mock's `main` directly and
 * rebuilds through the same harness (Q36; DESIGN §13.2, design:D210).
 */
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { pairApp, startDemoApp, type DemoApp } from '../../packages/trip-drive/src/demo-app.js';
import { openApp, type AppSession } from './support/app.js';
import { ROOT, spawnRoot } from './support/spawn.js';

test.describe.configure({ timeout: 240_000 });

const OVERLAY = join(ROOT, 'tests', 'e2e', 'fixtures', 'data-overlays', 'trip-page');
const JOURNEYS = join(ROOT, 'tests', 'e2e', 'journeys');
const TRIP = '2026-12-kit-check';
const TRIP_FILE = `~demo/trips/${TRIP}.json`;
const TRIP_PAGE = `#/t/${TRIP}`;
const LAMP_KEY = { trip: TRIP, role: 'lamp', model: 'generic.lamp-small', instance: '_' };
const BLOCKING = ['serious', 'critical'];

type Obj = Record<string, unknown>;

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

/** Reloads and waits for the app to settle. */
async function reload(page: Page): Promise<void> {
  await page.reload();
  await page.waitForFunction(
    () => typeof (window as unknown as { __trip?: unknown }).__trip === 'object',
  );
  await bridge(page, 'state.ready');
}

/** Turns the rating steppers on at the user level through the raw settings editor (C13). */
async function stepperSettingOn(page: Page): Promise<void> {
  // The raw view, under Data & sync › Advanced since chunk 43 (S9).
  await open(page, '#/p/settings/data-sync');
  await page.getByRole('button', { name: 'Advanced', exact: true }).click({ timeout: 5_000 });
  await page
    .getByRole('textbox', { name: 'Settings JSON', exact: true })
    .fill('{"ui.rating_steppers": true}');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect
    .poll(() => bridge(page, 'state.settings.resolve', 'ui.rating_steppers'))
    .toEqual({ key: 'ui.rating_steppers', value: true, layer: 'user' });
}

/** Flushes the outbox and waits until every op is delivered. */
async function flushDelivered(s: AppSession): Promise<void> {
  await s.fireSync('outbox');
  await expect
    .poll(
      async () =>
        (await bridge<{ delivered: boolean }[]>(s.page, 'state.outbox')).every((r) => r.delivered),
      { timeout: 30_000 },
    )
    .toBe(true);
}

/** Folds and publishes a new bundle, reloads, and waits until the outbox has retired. */
async function foldAndReload(app: DemoApp, s: AppSession): Promise<void> {
  const res = await app.fold();
  expect(res.build.ok).toBe(true);
  await reload(s.page);
  await expect.poll(() => bridge(s.page, 'state.outbox'), { timeout: 10_000 }).toEqual([]);
}

function stepper(page: Page, name: string) {
  return page.getByRole('group', { name, exact: true });
}

async function session(
  browser: Parameters<typeof openApp>[0],
): Promise<{ app: DemoApp; s: AppSession }> {
  const app = await startDemoApp(ROOT, OVERLAY);
  const s = await openApp(browser, app);
  // The support session is trip-drive's own session object (support/drive.ts types a subset).
  await pairApp(s as unknown as Parameters<typeof pairApp>[0], app);
  return { app, s };
}

test.describe('the trip page (DESIGN §21 phase 1; GAP-B1, GAP-B5)', () => {
  let app: DemoApp | undefined;
  let s: AppSession | undefined;

  test.beforeAll(async ({ browser }) => {
    ({ app, s } = await session(browser));
  });
  test.afterAll(async () => {
    await s?.close();
    await app?.close();
  });
  /** The shared session's page (opened in beforeAll). */
  const pg = (): Page => {
    if (s === undefined) throw new Error('the session did not open');
    return s.page;
  };

  test("Home's trip list links each trip by name to its trip page (#/t/<trip>)", async () => {
    const page = pg();
    await open(page, '#/');
    const link = page.getByRole('link', { name: 'Kit check', exact: true });
    await expect(link).toBeVisible();
    await link.click();
    await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(TRIP_PAGE);
    await expect(page.getByRole('heading', { name: 'Kit check', exact: true })).toBeVisible();
  });

  test('the layout holds a QueryList instance over the loadout View on page trip, titled "Packing list" (chunk 26 C2)', async () => {
    const instances = await bridge<Obj[]>(pg(), 'layout.instances');
    expect(instances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          page: 'trip',
          id: 'loadout',
          w: 'QueryList',
          props: { view: 'loadout', title: 'Packing list' },
        }),
      ]),
    );
  });

  test('the QueryList groups the loadout by kit: one list per kit named by the kit, in kit order', async () => {
    const page = pg();
    await open(page, TRIP_PAGE);
    const basics = page.getByRole('list', { name: 'Basics', exact: true });
    const wash = page.getByRole('list', { name: 'Wash kit', exact: true });
    await expect(basics.getByRole('listitem')).toHaveCount(1);
    await expect(basics.getByRole('listitem').nth(0)).toContainText('Lamp');
    await expect(wash.getByRole('listitem')).toHaveCount(2);
    await expect(wash.getByRole('listitem').nth(0)).toContainText('Soap');
    await expect(wash.getByRole('listitem').nth(1)).toContainText('Towel');
    const tree = await page.locator(':root').ariaSnapshot();
    expect(tree.indexOf('list "Basics"')).toBeGreaterThanOrEqual(0);
    expect(tree.indexOf('list "Basics"')).toBeLessThan(tree.indexOf('list "Wash kit"'));
  });

  test("the trip's Tasks are checkboxes named by their text, unticked to begin with", async () => {
    const page = pg();
    await open(page, TRIP_PAGE);
    const tasks = page.getByRole('list', { name: 'Tasks', exact: true });
    await expect(
      tasks.getByRole('checkbox', { name: 'Pack the bag', exact: true }),
    ).not.toBeChecked();
    await expect(
      tasks.getByRole('checkbox', { name: 'Leave the keys', exact: true }),
    ).not.toBeChecked();
  });

  test('rating steppers are hidden by default (ui.rating_steppers false, built-in)', async () => {
    const page = pg();
    expect(await bridge(page, 'state.settings.resolve', 'ui.rating_steppers')).toEqual({
      key: 'ui.rating_steppers',
      value: false,
      layer: 'built-in',
    });
    await open(page, TRIP_PAGE);
    await expect(page.getByRole('list', { name: 'Basics', exact: true })).toBeVisible();
    await expect(page.getByRole('group', { name: /^(Usage|Importance) of / })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^(Raise|Lower) / })).toHaveCount(0);
  });

  test('with the setting on, each modelled row shows a u and an i stepper reading its rating; a row with no model shows none', async () => {
    const page = pg();
    await stepperSettingOn(page);
    await open(page, TRIP_PAGE);
    await expect(stepper(page, 'Usage of Lamp')).toContainText('3/5');
    await expect(stepper(page, 'Importance of Lamp')).toContainText('–/5');
    await expect(stepper(page, 'Usage of Soap')).toContainText('–/5');
    await expect(stepper(page, 'Importance of Soap')).toContainText('5/5');
    await expect(page.getByRole('group', { name: /of Towel$/ })).toHaveCount(0);
    for (const name of ['Usage of Lamp', 'Importance of Soap']) {
      const g = stepper(page, name);
      await expect(
        g.getByRole('button', {
          name: `Lower ${name.charAt(0).toLowerCase()}${name.slice(1)}`,
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        g.getByRole('button', {
          name: `Raise ${name.charAt(0).toLowerCase()}${name.slice(1)}`,
          exact: true,
        }),
      ).toBeVisible();
    }
  });

  test("a stepper can't go past its dimension's scale: Raise is disabled at 5/5, Lower is not", async () => {
    const page = pg();
    await stepperSettingOn(page);
    await open(page, TRIP_PAGE);
    const raise = stepper(page, 'Importance of Soap').getByRole('button', {
      name: 'Raise importance of Soap',
      exact: true,
    });
    await expect(raise).toBeDisabled();
    await expect(stepper(page, 'Importance of Soap')).toContainText('5/5');
    await expect(
      stepper(page, 'Importance of Soap').getByRole('button', {
        name: 'Lower importance of Soap',
        exact: true,
      }),
    ).toBeEnabled();
  });
});

test.describe('journey: rate 4/5 → op → fold → bundle (C14 acceptance 1; Q35; R4-09)', () => {
  test("tapping Raise on the Lamp's usage stepper makes one ratings/usage set op of 4; folded, the new bundle reads 4/5", async ({
    browser,
  }) => {
    const { app, s } = await session(browser);
    try {
      const page = s.page;
      await stepperSettingOn(page);
      await open(page, TRIP_PAGE);
      const usage = stepper(page, 'Usage of Lamp');
      await expect(usage).toContainText('3/5');
      const outboxBefore = await bridge<unknown[]>(page, 'state.outbox');

      await usage.getByRole('button', { name: 'Raise usage of Lamp', exact: true }).click();
      await expect(usage).toContainText('4/5');

      // The op (DESIGN §13.1; design:D33 key, design:D34 leaf field `v`).
      const outbox = await bridge<{ op: Obj; delivered: boolean }[]>(page, 'state.outbox');
      const rating = outbox.slice(outboxBefore.length);
      expect(rating).toHaveLength(1);
      expect(rating[0]?.op).toMatchObject({
        target: { collection: 'ratings/usage', key: LAMP_KEY },
        field: 'v',
        op: 'set',
        value: 4,
      });

      await flushDelivered(s);
      await foldAndReload(app, s);

      // Folded on main, as CI's fold leaves it: one leaf {v: 4} at trip/role/model/instance.
      const folded = JSON.parse(
        app.mock.file('main', '~demo/ratings/usage.json')?.text ?? '{}',
      ) as Obj;
      expect(folded[TRIP]).toEqual({ lamp: { 'generic.lamp-small': { _: { v: 4 } } } });

      // The rebuilt bundle loaded: face B reads the rating from it, and the screen agrees.
      const view = await bridge<{ ratings?: Obj }>(page, 'state.resolvedTrip', TRIP);
      expect(view.ratings?.['usage']).toEqual({ lamp: { 'generic.lamp-small': { _: { v: 4 } } } });
      await open(page, TRIP_PAGE);
      await expect(stepper(page, 'Usage of Lamp')).toContainText('4/5');
      const tree = await page.locator(':root').ariaSnapshot();
      expect(tree).toContain('group "Usage of Lamp"');
    } finally {
      await s.close();
      await app.close();
    }
  });

  test('journey rate-trip-item.yaml replays through trip-drive journey, passing every step and axe at trip-page', async () => {
    const rel = join('tests', 'e2e', 'journeys', 'rate-trip-item.yaml');
    const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'journey', rel, '--json'], 220_000);
    const report = JSON.parse(res.stdout || '{}') as {
      ok?: boolean;
      failed?: unknown;
      steps?: { ok: boolean }[];
      checkpoints?: { name: string; violations: { impact: string }[] }[];
    };
    expect(report.failed ?? null, JSON.stringify(report.failed)).toBeNull();
    expect(report.ok).toBe(true);
    expect(res.code).toBe(0);
    const text = readFileSync(join(JOURNEYS, 'rate-trip-item.yaml'), 'utf8');
    const steps = text
      .slice(text.indexOf('\nsteps:\n'))
      .split('\n')
      .filter((l) => l.startsWith('  - '));
    expect(report.steps).toHaveLength(steps.length);
    expect((report.checkpoints ?? []).map((c) => c.name)).toEqual(['trip-page', 'trip-page']);
    for (const cp of report.checkpoints ?? []) {
      expect(cp.violations.filter((v) => BLOCKING.includes(v.impact))).toEqual([]);
    }
  });
});

test.describe("journey: reword a Task's text → its tick survives (C14 acceptance 2; Q36; design:D125)", () => {
  test('a Task ticked on the trip page and folded stays ticked after its text is reworded in the data and the bundle rebuilt', async ({
    browser,
  }) => {
    const { app, s } = await session(browser);
    try {
      const page = s.page;
      await open(page, TRIP_PAGE);
      const bag = page.getByRole('checkbox', { name: 'Pack the bag', exact: true });
      await expect(bag).not.toBeChecked();
      const outboxBefore = await bridge<unknown[]>(page, 'state.outbox');

      await bag.click();
      await expect(bag).toBeChecked();

      // The tick op targets the Task by type and id, not its text (DESIGN §13.1; design:D125).
      const outbox = await bridge<{ op: Obj }[]>(page, 'state.outbox');
      const tick = outbox.slice(outboxBefore.length);
      expect(tick).toHaveLength(1);
      expect(tick[0]?.op).toMatchObject({
        target: {
          collection: 'state/ticks',
          key: { trip: TRIP, item: { type: 'task', id: 'task-bag' } },
        },
        field: 'done',
        op: 'set',
        value: true,
      });

      await flushDelivered(s);
      await foldAndReload(app, s);
      expect(await bridge<Obj>(page, 'state.resolvedTrip', TRIP)).toMatchObject({
        ticks: { task: { 'task-bag': { _: { _: { done: true } } } } },
      });

      // Reword the Task directly in the data (no Task editing UI in phase 1; DESIGN §13.2).
      const tripFile = app.mock.file('main', TRIP_FILE);
      expect(tripFile).toBeDefined();
      const doc = JSON.parse(tripFile?.text ?? '{}') as Record<string, { tasks: Obj[] }>;
      const task = doc[TRIP]?.tasks.find((t) => t['id'] === 'task-bag');
      expect(task?.['text']).toBe('Pack the bag');
      if (task) task['text'] = 'Pack the travel bag';
      await app.mock.seed('main', TRIP_FILE, `${JSON.stringify(doc, null, 2)}\n`);

      // Rebuild with trip build (through the harness) and serve the new bundle.
      const rebuilt = await app.fold();
      expect(rebuilt.build.ok).toBe(true);
      expect(rebuilt.bundleText).toContain('Pack the travel bag');
      await reload(page);
      await open(page, TRIP_PAGE);

      // The screen: the reworded text, still ticked; the old text is gone; the other Task unticked.
      await expect(
        page.getByRole('checkbox', { name: 'Pack the travel bag', exact: true }),
      ).toBeChecked({ timeout: 10_000 });
      await expect(page.getByRole('checkbox', { name: 'Pack the bag', exact: true })).toHaveCount(
        0,
      );
      await expect(
        page.getByRole('checkbox', { name: 'Leave the keys', exact: true }),
      ).not.toBeChecked();
      const tree = await page.locator(':root').ariaSnapshot();
      expect(tree).toContain('checkbox "Pack the travel bag" [checked]');

      // Face B agrees: the resolved trip has the new text, and the tick by id.
      const view = await bridge<{ resolved: { derived: { tasks: Obj[] } }; ticks: unknown }>(
        page,
        'state.resolvedTrip',
        TRIP,
      );
      expect(view.resolved.derived.tasks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'task-bag', text: 'Pack the travel bag' }),
        ]),
      );
      expect(view.ticks).toEqual({ task: { 'task-bag': { _: { _: { done: true } } } } });
      expect(await bridge(page, 'state.outbox')).toEqual([]);
    } finally {
      await s.close();
      await app.close();
    }
  });
});
