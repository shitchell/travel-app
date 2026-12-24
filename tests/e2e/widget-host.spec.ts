/**
 * C13 part 3, the app (plan v0.1 C13 acceptance: "a bad layout falls back; `#/safe` works; any
 * collection is browsable", and the raw-JSON settings edit, deviation D-16; DESIGN §15.2, §15.5,
 * §10.1; design:D141-D145, design:D155, design:D156; residue R4-28; spec-gate digest
 * `.ai/c13-spec.md` W1, W6, L1-L4, S3-S5, §5, GAP-W1, GAP-W2, GAP-L1-L4, GAP-S1, GAP-S2, GAP-SF1).
 *
 * Proof is face B (`window.__trip`), `trip-drive` journeys (`screen`, `visible`, `tap`) and face A
 * (`trip resolve --json` as the oracle for which records each collection holds); never logs.
 *
 * Routes (GAP-L1): `#/` (the start page), `#/p/<page>`, `#/c/<collection>`,
 * `#/c/<collection>/<record id, URI-encoded>`, and the `#/safe` prefix.
 *
 * Accessible names this file and the C13 journeys fix (new; the spec names none):
 * - Home's CollectionIndex: a list "Collections", one link per collection named exactly by the
 *   collection's name.
 * - A collection's list page: a list named exactly by the collection, one item per record, each
 *   holding one link named exactly by the record id (the terse label, GAP-L2, beside it). An empty
 *   collection shows the host's empty-state text "Nothing here yet" (GAP-W2) instead.
 * - A record's detail page: a heading named exactly by the record id, then its fields.
 *
 * Bridge calls added (BUILD-v2 §5.2; GAP-L3): `state.settings.resolve(key)` → `{key, value,
 * layer}`; `layout.instances()` → `[{page, id, w, props, stale?}]`; `layout.source()` →
 * `"default" | "stored" | "safe" | "fallback"`; `widgets.list()` → `[{name, version}]`.
 *
 * Journey runner additions: a `data: <dir>` header key (fixture files laid over the demo data before
 * the first bundle; `app: demo` only) and an `open: <#hash>` step (navigate the page to that hash
 * route; with `app`, then wait for the bridge's `state.ready()`).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import { loadPlugins } from '../../packages/core/src/index.js';
import { register as corePlugins } from '../../packages/core-plugins/src/index.js';
import { openApp, pair, startApp, USER, type AppServer, type AppSession } from './support/app.js';
import { ROOT, spawnRoot } from './support/spawn.js';

test.describe.configure({ timeout: 240_000 });

const JOURNEYS = join(ROOT, 'tests', 'e2e', 'journeys');
const FIXTURES = join(ROOT, 'tests', 'e2e', 'fixtures', 'journeys');
const BLOCKING = ['serious', 'critical'];
const SCHEMES = ['light', 'dark'];

/** GAP-W1: the built-in widgets the layouts and generic pages name. */
const BUILTIN_WIDGETS = [
  'Stack',
  'Columns',
  'Banner',
  'CollectionIndex',
  'CollectionList',
  'RecordDetail',
  'SettingsPages',
  'TripList',
];

interface Violation {
  id: string;
  impact: string;
  nodes: number;
}
interface Checkpoint {
  name: string;
  scheme: string;
  violations: Violation[];
}
interface JourneyReport {
  journey: string;
  file: string;
  ok: boolean;
  steps: { index: number; step: string; ok: boolean; error?: string }[];
  failed: { index: number; step: string; error: string } | null;
  checkpoints: Checkpoint[];
}

async function replay(file: string): Promise<{ code: number; report: JourneyReport }> {
  const rel = relative(ROOT, file);
  const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'journey', rel, '--json'], 220_000);
  let report: JourneyReport;
  try {
    report = JSON.parse(res.stdout) as JourneyReport;
  } catch {
    throw new Error(
      `trip-drive journey ${rel} --json printed no JSON report (exit ${String(res.code)})\n` +
        `stdout: ${res.stdout.slice(0, 2000)}\nstderr: ${res.stderr.slice(0, 2000)}`,
    );
  }
  return { code: res.code, report };
}

function stepCount(file: string): number {
  const text = readFileSync(file, 'utf8');
  const steps = text.slice(text.indexOf('\nsteps:\n'));
  return steps.split('\n').filter((l) => l.startsWith('  - ')).length;
}

function checkpointNames(file: string): string[] {
  return [...readFileSync(file, 'utf8').matchAll(/^ {2}- checkpoint: (\S+)$/gm)].map(
    (m) => m[1] ?? '',
  );
}

function expectPassed(code: number, report: JourneyReport, file: string): void {
  expect(report.failed, JSON.stringify(report.failed)).toBeNull();
  expect(report.ok).toBe(true);
  expect(code).toBe(0);
  expect(report.steps).toHaveLength(stepCount(file));
  expect(report.steps.filter((s) => !s.ok)).toEqual([]);
}

/** Each C13 journey and the checkpoints it declares (a11y now; visual snapshots from part 4). */
const C13_JOURNEYS: Record<string, string[]> = {
  'bad-layout': ['layout-fallback'],
  'safe-route': ['safe-mode'],
  'browse-collections': ['collections', 'collection-list', 'record-detail', 'collection-empty'],
  'settings-raw': ['settings-raw', 'settings-invalid'],
};

test.describe("C13's journeys, replayed through trip-drive journey", () => {
  for (const [name, checkpoints] of Object.entries(C13_JOURNEYS)) {
    test(`journey ${name}.yaml passes every step, and its checkpoints (${checkpoints.join(', ')}) pass axe serious+ in light then dark, with no axe "region" (chunk 27)`, async () => {
      const file = join(JOURNEYS, `${name}.yaml`);
      expect(checkpointNames(file)).toEqual(checkpoints);
      const { code, report } = await replay(file);
      expectPassed(code, report, file);
      expect(report.checkpoints.map((c) => [c.name, c.scheme])).toEqual(
        checkpoints.flatMap((n) => SCHEMES.map((s) => [n, s])),
      );
      for (const cp of report.checkpoints) {
        expect(
          cp.violations.filter((v) => BLOCKING.includes(v.impact)),
          `${cp.name} (${cp.scheme})`,
        ).toEqual([]);
        // All content in landmarks (chunk 27): a moderate finding, so asserted here, not by the
        // gate's threshold. The checkpoint list above proves each ran in both schemes.
        expect(
          cp.violations.filter((v) => v.id === 'region'),
          `${cp.name} (${cp.scheme}): axe region`,
        ).toEqual([]);
      }
    });
  }
});

/**
 * The region guard beyond C13 (chunk 46 S3; closes UX27-1): the screens outside the shell's
 * landmarks so far, each journey and the checkpoint whose page must keep all content in landmarks
 * (axe "region", moderate, so asserted here rather than by the gate's threshold).
 */
const REGION_GUARD: Record<string, string> = {
  'offline-render': 'not-paired',
  'pair-screen': 'pair-screen',
  'first-run': 'first-run-page',
};

test.describe('no axe "region" on the setup screens (chunk 46 S3, UX27-1)', () => {
  for (const [name, checkpoint] of Object.entries(REGION_GUARD)) {
    test(`journey ${name}.yaml: checkpoint ${checkpoint} has no axe "region" finding in any scheme or variant`, async () => {
      const file = join(JOURNEYS, `${name}.yaml`);
      expect(checkpointNames(file)).toContain(checkpoint);
      const { code, report } = await replay(file);
      expectPassed(code, report, file);
      const at = report.checkpoints.filter((c) => c.name === checkpoint);
      // Ran in light and dark at least (a matrix journey adds its theme variants).
      expect(at.map((c) => c.scheme)).toEqual(expect.arrayContaining(SCHEMES));
      for (const cp of at) {
        expect(
          cp.violations.filter((v) => v.id === 'region'),
          `${cp.name} (${cp.scheme}): axe region`,
        ).toEqual([]);
      }
    });
  }
});

test.describe('the runner: open and data (C13 additions)', () => {
  test('open: <#hash> navigates the page to that hash route (open-hash.yaml)', async () => {
    const file = join(FIXTURES, 'open-hash.yaml');
    const { code, report } = await replay(file);
    expectPassed(code, report, file);
    expect(report.steps.map((s) => s.step).filter((s) => s.includes('open'))).toHaveLength(2);
  });

  test('open: with a non-string fails the journey naming step 2, before any step runs', async () => {
    const { code, report } = await replay(join(FIXTURES, 'open-bad.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.index).toBe(2);
    expect(report.failed?.step).toContain('open');
    expect(report.steps.filter((s) => s.ok)).toEqual([]);
  });

  test('data: naming a directory that does not exist fails the journey file before the app starts', async () => {
    const { code, report } = await replay(join(FIXTURES, 'data-missing.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.index).toBe(0);
    expect(report.failed?.error).toContain('no-such-overlay');
    expect(report.steps).toEqual([]);
  });

  test('data: with page: (no demo app to overlay) is refused before any step runs', async () => {
    const { code, report } = await replay(join(FIXTURES, 'data-on-page.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.index).toBe(0);
    expect(report.failed?.error).toMatch(/data/);
    expect(report.failed?.error).toMatch(/app/);
    expect(report.steps).toEqual([]);
  });
});

/**
 * Face A's view of the data the app loads: `main` as `startApp()` left it (the fixture plus what
 * its fold wrote, e.g. `state/clock.json`), copied out and resolved → every collection's record ids.
 */
async function resolvedCollections(
  app: AppServer,
): Promise<Record<string, Record<string, unknown>>> {
  return withMainCopy(app, resolveDir);
}

/** Runs `fn` over a temporary copy of every file on `main` (fixture, PUTs, fold output). */
async function withMainCopy<T>(app: AppServer, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'c13-folded-'));
  try {
    for (const path of app.mainPaths) {
      const file = app.mock.file('main', path);
      expect(file, `main:${path}`).toBeDefined();
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), file?.text ?? '');
    }
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Face A: `trip settings get <key> --json` over `dir` as the demo user. */
async function settingsGet(dir: string, key: string): Promise<unknown> {
  const res = await spawnRoot('pnpm', [
    'exec',
    'trip',
    'settings',
    'get',
    '--json',
    '--user',
    USER,
    key,
    dir,
  ]);
  expect(res.code, res.stdout + res.stderr).toBe(0);
  return JSON.parse(res.stdout) as unknown;
}

async function resolveDir(dir: string): Promise<Record<string, Record<string, unknown>>> {
  const res = await spawnRoot('pnpm', ['exec', 'trip', 'resolve', '--json', '--user', USER, dir]);
  expect(res.code, res.stderr).toBe(0);
  const out = JSON.parse(res.stdout) as {
    ok: boolean;
    collections: Record<string, Record<string, unknown>>;
  };
  expect(out.ok).toBe(true);
  return out.collections;
}

/** A record's shown name (chunk 26 B1, B3): a non-empty `name`, else `title`, else its id. */
function shownName(id: string, record: unknown): string {
  if (typeof record === 'object' && record !== null) {
    const r = record as Record<string, unknown>;
    for (const k of ['name', 'title']) {
      const v = r[k];
      if (typeof v === 'string' && v !== '') return v;
    }
  }
  return id;
}

/** The collections the app writes itself, listed under "System" on All data (chunk 31 B3). */
const MACHINE = ['ops', 'quarantine', 'watermark', 'clock'];

/** The app's own labels for its built-in collections (C25a UX-08), written out here, not imported. */
const APP_LABELS: Readonly<Record<string, string>> = { 'checkin-state': 'Check-in preferences' };

/**
 * A collection's label with none registered (chunk 26 B2): the app's own if it has one, else
 * `-`/`.`/`_` as spaces, capitalised.
 */
function labelOf(collection: string): string {
  const own = APP_LABELS[collection];
  if (own !== undefined) return own;
  const words = collection.replace(/[-._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * What each collection's list shows: the data's records plus the built-in level's (S2, L1), as
 * `[id, shown name]` sorted by id.
 */
async function expectedRecords(app: AppServer): Promise<Record<string, [string, string][]>> {
  const data = await resolvedCollections(app);
  const host = loadPlugins([{ name: 'core-plugins', register: corePlugins }]);
  const out: Record<string, [string, string][]> = {};
  for (const [c, records] of Object.entries(data)) {
    const merged: Record<string, unknown> = { ...host.defaults(c), ...records };
    out[c] = Object.keys(merged)
      .sort()
      .map((id) => [id, shownName(id, merged[id])]);
  }
  return out;
}

test.describe('the app (face B and the screen) over the demo fixture', () => {
  test.describe.configure({ mode: 'serial' });
  let app: AppServer | undefined;
  let s: AppSession | undefined;

  const server = (): AppServer => {
    if (app === undefined) throw new Error('the app server did not start');
    return app;
  };

  const session = (): AppSession => {
    if (s === undefined) throw new Error('the app session did not open');
    return s;
  };

  /** Calls `window.__trip.<path>(...args)` in the page. */
  const call = (path: string, ...args: unknown[]): Promise<unknown> =>
    session().page.evaluate(
      ({ path, args }) => {
        let owner: unknown;
        let at: unknown = (window as unknown as { __trip?: unknown }).__trip;
        for (const part of path.split('.')) {
          owner = at;
          at = (at as Record<string, unknown> | undefined)?.[part];
        }
        if (typeof at !== 'function') throw new Error(`window.__trip.${path} is not a function`);
        return (at as (...a: unknown[]) => unknown).apply(owner, args);
      },
      { path, args },
    );

  const go = async (hash: string): Promise<void> => {
    await session().page.evaluate((h) => {
      location.hash = h;
    }, hash);
  };

  test.beforeAll(async ({ browser }) => {
    app = await startApp();
    s = await openApp(browser, app);
    await pair(s, app);
  });

  test.afterAll(async () => {
    await s?.close();
    await app?.close();
  });

  test('widgets.list() names every built-in widget (GAP-W1), each with a version', async () => {
    const list = (await call('widgets.list')) as { name: string; version: unknown }[];
    expect(list.map((w) => w.name)).toEqual(expect.arrayContaining(BUILTIN_WIDGETS));
    for (const w of list) expect(['string', 'number']).toContain(typeof w.version);
    expect(new Set(list.map((w) => w.name)).size).toBe(list.length);
  });

  test('state.settings.resolve(key) on a fresh app gives the built-in value and layer "built-in" (S3, T4)', async () => {
    expect(await call('state.settings.resolve', 'ui.tab_cap')).toEqual({
      key: 'ui.tab_cap',
      value: 4,
      layer: 'built-in',
    });
    expect(await call('state.settings.resolve', 'theme.color.surface')).toEqual({
      key: 'theme.color.surface',
      value: { light: '#fff', dark: '#121212' },
      layer: 'built-in',
    });
  });

  test('with no stored layout, layout.source() is "default" and every instance has an id (L4)', async () => {
    expect(await call('layout.source')).toBe('default');
    const instances = (await call('layout.instances')) as { page: string; id: string }[];
    expect(instances.length).toBeGreaterThan(0);
    for (const i of instances) {
      expect(i.id.length).toBeGreaterThan(0);
      expect(i.page.length).toBeGreaterThan(0);
    }
  });

  test('#/ is the start page: the trip list ("Trips") first under a visible heading "Trips", then the link "All data"; no CollectionIndex (chunk 26 A4)', async () => {
    await go('#/');
    const main = session().page.getByRole('main');
    const heading = main.getByRole('heading', { name: 'Trips', exact: true });
    const list = main.getByRole('list', { name: 'Trips', exact: true });
    const allData = main.getByRole('link', { name: 'All data', exact: true });
    await expect(heading).toBeVisible();
    await expect(list).toBeVisible();
    await expect(allData).toBeVisible();
    await expect(allData).toHaveAttribute('href', '#/p/data');
    await expect(main.getByRole('list', { name: 'Collections', exact: true })).toHaveCount(0);
    // Document order: heading, then the list, then "All data".
    const follows = async (
      a: ReturnType<typeof main.getByRole>,
      b: ReturnType<typeof main.getByRole>,
    ): Promise<boolean> => {
      const other = await b.elementHandle();
      return a.evaluate(
        (x, y) => (x.compareDocumentPosition(y as Node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        other,
      );
    };
    expect(await follows(heading, list)).toBe(true);
    expect(await follows(list, allData)).toBe(true);
    const instances = (await call('layout.instances')) as { page: string; w: string }[];
    const home = instances.filter((i) => i.page === 'home').map((i) => i.w);
    expect(home[0]).toBe('TripList');
    expect(home).not.toContain('CollectionIndex');
    expect(instances.filter((i) => i.page === 'data').map((i) => i.w)).toContain('CollectionIndex');
  });

  test('"All data" (#/p/data) lists every collection in the effective manifest (built-in ∪ travel.json) as a link (L3; chunk 26 A4)', async () => {
    const expected = await expectedRecords(server());
    const collections = Object.keys(expected);
    expect(collections).toEqual(
      expect.arrayContaining(['field-notes', 'layouts', 'trips', 'users']),
    );
    await go('#/p/data');
    const page = session().page;
    const index = page.getByRole('list', { name: 'Collections', exact: true });
    await expect(index).toBeVisible();
    // The user's collections in "Collections", the app's own under "System" (chunk 31 B3).
    const system = page.getByRole('list', { name: 'System', exact: true });
    const userNames = await index.getByRole('link').allInnerTexts();
    const systemNames =
      (await system.count()) === 0 ? [] : await system.getByRole('link').allInnerTexts();
    const shown = (c: string): string => `${labelOf(c)} (${String(expected[c]?.length ?? 0)})`;
    // Each by its label (chunk 26 B2), "Field notes" for `field-notes`, then its record count
    // (ruling R-B1: "Trips (3)", so no collection link shares a name with a menu link).
    expect([...userNames, ...systemNames].map((n) => n.trim()).sort()).toEqual(
      collections.map(shown).sort(),
    );
    const machine = collections.filter((c) => MACHINE.includes(c));
    expect(systemNames.map((n) => n.trim()).sort()).toEqual(machine.map(shown).sort());
  });

  test('every collection is browsable: its list shows exactly its records, and a record opens its detail page (L1, L2, W5)', async () => {
    const page = session().page;
    const expected = await expectedRecords(server());
    const browsed: string[] = [];
    for (const [collection, rows] of Object.entries(expected)) {
      const label = labelOf(collection);
      await go('#/p/data');
      // Either list: "Collections" or "System" (chunk 31 B3).
      await page
        .getByRole('main')
        .getByRole('link', { name: `${label} (${String(rows.length)})`, exact: true })
        .click();
      await expect(page).toHaveURL(new RegExp(`#/c/${collection}$`));
      if (rows.length === 0) {
        await expect(page.getByText('Nothing here yet', { exact: true }), collection).toBeVisible();
        continue;
      }
      // The list is named by the label, each record linked by its name (chunk 26 B2, B3).
      const list = page.getByRole('list', { name: label, exact: true });
      await expect(list, collection).toBeVisible();
      await expect(list.getByRole('listitem'), collection).toHaveCount(rows.length);
      for (const [id, name] of rows) {
        await expect(
          list.getByRole('link', { name, exact: true }).first(),
          `${collection}/${id}`,
        ).toBeVisible();
      }
      const [first, firstName] = rows[0] ?? ['', ''];
      await list.getByRole('link', { name: firstName, exact: true }).first().click();
      await expect(page).toHaveURL(
        new RegExp(
          `#/c/${collection}/${encodeURIComponent(first).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
        ),
      );
      await expect(
        page.getByRole('heading', { name: firstName, exact: true }),
        `${collection}/${first}`,
      ).toBeVisible();
      browsed.push(collection);
    }
    // The data-declared collection and a collection with built-in-level records were among them.
    expect(browsed).toEqual(expect.arrayContaining(['field-notes', 'layouts', 'tasks', 'trips']));
  });

  test("a record's detail page shows its top-level fields when no template exists (GAP-L2)", async () => {
    const page = session().page;
    await go('#/c/field-notes/note.harbor-fog');
    // Headed by its title (chunk 26 B4).
    await expect(page.getByRole('heading', { name: 'Morning fog', exact: true })).toBeVisible();
    for (const text of ['title', 'Morning fog', 'body', 'The harbor was hidden until ten.']) {
      await expect(page.getByText(text, { exact: true }).first(), text).toBeVisible();
    }
  });

  test('a record id that needs URI-encoding round-trips through its detail route (GAP-L1)', async () => {
    const page = session().page;
    await go(`#/c/users/${encodeURIComponent('~demo')}`);
    // Headed by its name (chunk 26 B4).
    await expect(page.getByRole('heading', { name: 'Demo', exact: true })).toBeVisible();
    await expect(page.getByText('Demo', { exact: true }).first()).toBeVisible();
  });

  // Chunk 26 (R2-3) Part A (spec `.ai/reports/26-look-layout-spec.md` A1-A6); unit-level shapes
  // in packages/app/src/host/view.test.ts.
  const menuNav = () => session().page.getByRole('navigation', { name: 'Menu' });

  // Chunk 47 (L0's ruling, DESIGN §15.3): the menu lists every page but Trip, in the layout's
  // `menu` order, then Diagnostics; All data is listed again.
  test('A1: the menu reads Home, Active trips, Stuff To Do, Trips, Search, All data, Settings, How we use your data, Diagnostics (no Trip)', async () => {
    await go('#/');
    await expect(menuNav()).toBeVisible();
    const names = (await menuNav().getByRole('link').allInnerTexts()).map((n) => n.trim());
    expect(names).toEqual([
      'Home',
      'Active trips',
      'Stuff To Do',
      'Trips',
      'Search',
      'All data',
      'Settings',
      // Chunk 50: not in the layout's menu, listed after its entries (DESIGN §15.3).
      'How we use your data',
      'Diagnostics',
    ]);
  });

  test('A1: tapping Diagnostics in the menu opens #/p/diagnostics with its heading', async () => {
    const page = session().page;
    await go('#/');
    await menuNav()
      .getByRole('link', { name: 'Diagnostics', exact: true })
      .click({ timeout: 5_000 });
    await expect(page).toHaveURL(/#\/p\/diagnostics$/);
    await expect(page.getByRole('heading', { name: 'Diagnostics', exact: true })).toBeVisible();
  });

  test('A2: the current page\'s menu link, and only it, is aria-current="page"', async () => {
    for (const [hash, name] of [
      ['#/p/trips', 'Trips'],
      ['#/p/settings', 'Settings'],
      ['#/p/diagnostics', 'Diagnostics'],
    ] as const) {
      await go(hash);
      const link = menuNav().getByRole('link', { name, exact: true });
      await expect(link, hash).toHaveAttribute('aria-current', 'page');
      await expect(menuNav().locator('a[aria-current]'), hash).toHaveCount(1);
    }
  });

  test('A3: "Save unsynced changes to a file" is not on the home page; it is on the diagnostics page, below the table, with a sentence saying what it is for', async () => {
    const page = session().page;
    const button = page.getByRole('button', {
      name: 'Save unsynced changes to a file',
      exact: true,
    });
    await go('#/');
    await expect(page.getByRole('list', { name: 'Trips', exact: true })).toBeVisible();
    await expect(button).toHaveCount(0);
    await go('#/p/diagnostics');
    const main = page.getByRole('main');
    await expect(
      main.getByRole('button', { name: 'Save unsynced changes to a file', exact: true }),
    ).toBeVisible();
    const table = main.getByRole('table', { name: 'Diagnostics' });
    const tableBox = await table.boundingBox();
    const buttonBox = await button.boundingBox();
    expect(tableBox).not.toBeNull();
    expect(buttonBox).not.toBeNull();
    expect((buttonBox?.y ?? 0) >= (tableBox?.y ?? 0) + (tableBox?.height ?? 0)).toBe(true);
    // The help paragraph, not the button, which also says "file" (chunk 31 B2).
    await expect(main.getByRole('paragraph').filter({ hasText: /\bfile\b/i })).toBeVisible();
  });

  test('A4: tapping "All data" on home opens #/p/data, titled "All data", holding the collection index', async () => {
    const page = session().page;
    await go('#/');
    await page
      .getByRole('main')
      .getByRole('link', { name: 'All data', exact: true })
      .click({ timeout: 5_000 });
    await expect(page).toHaveURL(/#\/p\/data$/);
    await expect(page.getByRole('heading', { name: 'All data', exact: true })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Collections', exact: true })).toBeVisible();
  });

  test('A5: #/p/trip with no trip shows one line and a Trips link to #/p/trips, no empty states', async () => {
    const page = session().page;
    await go('#/p/trip');
    const main = page.getByRole('main');
    await expect(
      main.getByText('Pick a trip to see its packing list and to-dos.', { exact: true }),
    ).toBeVisible();
    await expect(main.getByText('Nothing here yet')).toHaveCount(0);
    await main.getByRole('link', { name: 'Trips', exact: true }).click({ timeout: 5_000 });
    await expect(page).toHaveURL(/#\/p\/trips$/);
  });

  test("A6: layout.builtinPages() answers the app's built-in page ids: ['diagnostics']", async () => {
    expect(await call('layout.builtinPages')).toEqual(['diagnostics']);
  });

  // Runs last in this serial block: it changes the user level the tests above read.
  test('a raw-JSON user-level change, flushed and folded, is what trip settings get --json reports, layer "user" (C13 acceptance; S4)', async () => {
    const page = session().page;
    const key = 'ui.tab_cap';
    expect(await call('state.settings.resolve', key)).toEqual({ key, value: 4, layer: 'built-in' });
    // The raw view, under Data & sync › Advanced since chunk 43 (S9).
    await go('#/p/settings/data-sync');
    await page.getByRole('button', { name: 'Advanced', exact: true }).click({ timeout: 5_000 });
    await page.getByRole('textbox', { name: 'Settings JSON' }).fill(`{"${key}": 2}`);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(() => call('state.settings.resolve', key), { timeout: 5_000 })
      .toEqual({ key, value: 2, layer: 'user' });
    await expect
      .poll(() => call('state.outbox'), { timeout: 30_000 })
      .toMatchObject([{ op: { field: key, op: 'set', value: 2 }, delivered: true }]);
    await server().fold();
    const got = await withMainCopy(server(), (dir) => settingsGet(dir, key));
    expect(got).toMatchObject({ key, value: 2, layer: 'user' });
  });
});
