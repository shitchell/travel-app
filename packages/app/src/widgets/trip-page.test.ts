/**
 * Chunk 26 Part C, the trip page's widgets (`.ai/reports/26-look-layout-spec.md` C2-C4): a visible
 * heading from `props.title` on `QueryList`, `TaskList` and the new `TripRatings`; `TripRatings`
 * lists every item the trip has ratings for by name (role, model) with each rating's dimension
 * label and value; one distinct, actionable empty text per widget, never the host's generic one.
 *
 * The data is a small synthetic bundle run through the app's own load (`loadFiles`) and trip page
 * data (`tripPage`), so the widgets read the trip the way the app hands it to them. The vnode tree
 * is read as text and elements, the way the a11y tree reads the DOM.
 */
import { buildSettingsStack, loadPlugins } from '@trip/core';
import type { LoadOk } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import type { ComponentChildren, VNode } from 'preact';
import { h } from 'preact';
import { describe, expect, it } from 'vitest';
import { checkProps } from '../host/props-schema.js';
import type { Route } from '../host/route.js';
import type { HostContext, WidgetProps } from '../host/types.js';
import { buildNameIndex } from '../names.js';
import { tripPage } from '../trip-data.js';
import { loadFiles } from '../view.js';
import { register } from './index.js';

type Obj = Record<string, unknown>;

const EMPTY = 'Nothing here yet';
const USER = '~demo';
/** Kit, tasks, no ratings. */
const FULL = '2026-11-full';
/** Tied to its items only by ratings (the fixture's "Hill weekend" shape). */
const RATED = '2026-10-rated';
/** Nothing: no kits, no tasks, no ratings. */
const BARE = '2026-12-bare';
/** Chunk 31 A1, A2, A5: the `extras` kit (unnamed roles, a second instance, emphasis). */
const EXTRA = '2026-09-extra';
/** Chunk 31 A3: the `carry` kit, plus ratings on rows it shows and on rows it doesn't. */
const BOTH = '2026-08-both';
/** Chunk 31 A3: the `carry` kit, rated only on rows the packing list shows with steppers. */
const ALLIN = '2026-07-allin';

const leaf = (v: number): Obj => ({ _: { v } });
const FILES: Obj = {
  'travel.json': { $schema: 'urn:trip:schema:manifest', schema: 1 },
  'catalog/users.json': { $schema: 'urn:trip:schema:users', [USER]: { name: 'Demo' } },
  'catalog/roles.json': {
    $schema: 'urn:trip:schema:roles',
    'bag.daypack': { name: 'Daypack', category: 'Bag' },
    'clothing.fleece': { name: 'Fleece', category: 'Clothing' },
    'bag.drybag': { name: 'Dry bag', category: 'Bag' },
    // Chunk 31 A1: roles with no name of their own.
    'bag.pouch': { category: 'Bag' },
    'bag.sack': { category: 'Bag' },
    'bag.tote': { category: 'Bag' },
    // Chunk 31 UX31-1: another unnamed role whose model shares the pouch model's name.
    'bag.case': { category: 'Bag' },
  },
  [`${USER}/models.json`]: {
    $schema: 'urn:trip:schema:models',
    'generic.bag.daypack': { name: 'Plain daypack', roles: ['bag.daypack'] },
    'generic.clothing.fleece': { name: 'Warm fleece', roles: ['clothing.fleece'] },
    'generic.bag.pouch': { name: 'Zip pouch', roles: ['bag.pouch'] },
    'generic.bag.case': { name: 'Zip pouch', roles: ['bag.case'] },
    // Chunk 31 A5: inline emphasis in a name.
    'generic.bag.tote': { name: '**Big** tote', roles: ['bag.tote'] },
  },
  [`${USER}/kits.json`]: {
    $schema: 'urn:trip:schema:kits',
    carry: {
      name: 'Carry',
      items: [
        { role: 'bag.daypack', model: 'generic.bag.daypack' },
        { role: 'clothing.fleece', model: 'generic.clothing.fleece', qty: 2 },
        // No model: the row names its role only (chunk 27 part 1).
        { role: 'bag.drybag' },
      ],
    },
    // Chunk 31: A5's emphasis in a kit name; A1's unnamed roles; A2's second instance.
    extras: {
      name: '_Spare_ kit',
      items: [
        { role: 'bag.pouch', model: 'generic.bag.pouch' },
        { role: 'bag.case', model: 'generic.bag.case' },
        { role: 'bag.sack' },
        { role: 'bag.tote', model: 'generic.bag.tote' },
        { role: 'bag.daypack', model: 'generic.bag.daypack' },
        { role: 'bag.daypack', model: 'generic.bag.daypack', instance: '2' },
      ],
    },
  },
  [`${USER}/tasks.json`]: {
    $schema: 'urn:trip:schema:tasks',
    'check-bag': { text: 'Check the bag' },
    'pack-snacks': { text: 'Pack **snacks**' },
  },
  [`${USER}/trips/${FULL}.json`]: {
    $schema: 'urn:trip:schema:trips',
    [FULL]: {
      name: 'Full trip',
      start: '2026-11-06',
      end: '2026-11-08',
      kits: ['carry'],
      tasks: [{ id: 'task-bag', template: 'check-bag' }],
    },
  },
  [`${USER}/trips/${RATED}.json`]: {
    $schema: 'urn:trip:schema:trips',
    [RATED]: { name: 'Rated trip', start: '2026-10-16', end: '2026-10-18' },
  },
  [`${USER}/trips/${BARE}.json`]: {
    $schema: 'urn:trip:schema:trips',
    [BARE]: { name: 'Bare trip', start: '2026-12-01', end: '2026-12-02' },
  },
  [`${USER}/trips/${EXTRA}.json`]: {
    $schema: 'urn:trip:schema:trips',
    [EXTRA]: {
      name: 'Extra trip',
      start: '2026-09-04',
      end: '2026-09-06',
      kits: ['extras'],
      tasks: [{ template: 'pack-snacks' }],
    },
  },
  [`${USER}/trips/${BOTH}.json`]: {
    $schema: 'urn:trip:schema:trips',
    [BOTH]: { name: 'Both trip', start: '2026-08-07', end: '2026-08-09', kits: ['carry'] },
  },
  [`${USER}/trips/${ALLIN}.json`]: {
    $schema: 'urn:trip:schema:trips',
    [ALLIN]: { name: 'All-in trip', start: '2026-07-03', end: '2026-07-05', kits: ['carry'] },
  },
  [`${USER}/ratings/dimensions.json`]: {
    $schema: 'urn:trip:schema:rating-dimensions',
    usage: { name: 'Usage level', abbr: 'u', scale: [0, 5], subject: 'gear' },
    importance: { abbr: 'i', scale: [0, 5], subject: 'gear' },
  },
  [`${USER}/ratings/usage.json`]: {
    $schema: 'urn:trip:schema:ratings',
    [RATED]: {
      'bag.daypack': { 'generic.bag.daypack': leaf(2) },
      'clothing.fleece': { 'generic.clothing.fleece': leaf(3) },
    },
    // A3: the daypack row (shown with steppers), its second instance and the model-less dry bag
    // row (neither shown with steppers).
    [BOTH]: {
      'bag.daypack': { 'generic.bag.daypack': { _: { v: 2 }, '2': { v: 1 } } },
      'bag.drybag': { _: leaf(1) },
    },
    [ALLIN]: {
      'bag.daypack': { 'generic.bag.daypack': leaf(2) },
      'clothing.fleece': { 'generic.clothing.fleece': leaf(3) },
    },
  },
  [`${USER}/ratings/importance.json`]: {
    $schema: 'urn:trip:schema:ratings',
    [RATED]: { 'bag.daypack': { 'generic.bag.daypack': leaf(4) } },
  },
};

const plugins = () =>
  loadPlugins([
    { name: 'core-plugins', register: corePlugins },
    { name: 'app-widgets', register },
  ]);

/**
 * Chunk 31 A6: the same data with no Task templates at all (no `tasks` collection, no trip listing
 * one).
 */
const NO_TEMPLATES: Obj = (() => {
  const unlisted = (t: string): [string, Obj] => {
    const file = `${USER}/trips/${t}.json`;
    const doc = FILES[file] as Obj;
    const trip = Object.fromEntries(Object.entries(doc[t] as Obj).filter(([k]) => k !== 'tasks'));
    return [file, { ...doc, [t]: trip }];
  };
  const out = Object.fromEntries(
    Object.entries(FILES).filter(([path]) => path !== `${USER}/tasks.json`),
  );
  return { ...out, ...Object.fromEntries([unlisted(FULL), unlisted(EXTRA)]) };
})();

interface RenderOpts {
  files?: Obj;
  settings?: Obj;
}

async function loaded(files: Obj = FILES): Promise<LoadOk> {
  const res = await loadFiles(files, USER);
  if (!res.ok) throw new Error(`fixture did not load: ${JSON.stringify(res.errors)}`);
  return res;
}

function fakeCtx(load: LoadOk, trip: string, opts: RenderOpts = {}): HostContext {
  const files = opts.files ?? FILES;
  const settings = opts.settings ?? {};
  const views = plugins().defaults('views');
  return {
    route: { kind: 'trip', safe: false, trip } as unknown as Route,
    trips: [],
    collections: Object.keys(load.collections).sort(),
    records: (c: string) => load.collections[c] ?? {},
    names: buildNameIndex(load.collections),
    userSettings: {},
    saveSettings: () => Promise.resolve([]),
    trip: (id: string) =>
      tripPage({
        loaded: load,
        files,
        user: USER,
        views,
        id,
        nowMs: Date.parse('2026-12-12T00:00:00Z'),
        deviceZone: 'UTC',
        stack: buildSettingsStack({ registry: plugins().settings }),
      }),
    setting: (key: string) => settings[key],
    enqueue: () => Promise.resolve(),
    renderInstances: () => null,
    empty: () => h('p', null, EMPTY),
  };
}

const widget = (name: string) =>
  plugins()
    .widgets()
    .find((x) => x.spec.name === name);

async function render(
  name: string,
  trip: string,
  props: Obj,
  opts: RenderOpts = {},
): Promise<Nodes> {
  const w = widget(name);
  if (w === undefined) throw new Error(`no widget ${name}`);
  const component = w.component as (p: WidgetProps) => ComponentChildren;
  const ctx = fakeCtx(await loaded(opts.files), trip, opts);
  return tree(component({ id: 'w1', page: 'trip', props, ctx }));
}

interface El {
  tag: string;
  props: Obj;
  children: Nodes;
}
type Nodes = (El | string)[];

function tree(node: unknown): Nodes {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(tree);
  const v = node as VNode<Obj>;
  if (typeof v.type === 'function') return tree((v.type as (p: Obj) => unknown)(v.props));
  const { children, ...props } = v.props;
  return [{ tag: v.type, props, children: tree(children) }];
}

const textOf = (nodes: Nodes): string =>
  nodes.map((n) => (typeof n === 'string' ? n : textOf(n.children))).join('');

/** Every element in document order. */
function els(nodes: Nodes): El[] {
  return nodes.flatMap((n) => (typeof n === 'string' ? [] : [n, ...els(n.children)]));
}
const headings = (nodes: Nodes): El[] => els(nodes).filter((e) => /^h[1-6]$/.test(e.tag));
const items = (nodes: Nodes): string[] =>
  els(nodes)
    .filter((e) => e.tag === 'li')
    .map((e) => textOf(e.children));

/** The first element is a heading reading `title`, before any list. */
function expectTitledFirst(out: Nodes, title: string): void {
  const all = els(out);
  const first = headings(out)[0];
  expect(first, `a heading in ${JSON.stringify(textOf(out))}`).toBeDefined();
  expect(textOf(first?.children ?? [])).toBe(title);
  const list = all.findIndex((e) => e.tag === 'ul' || e.tag === 'ol');
  if (list >= 0) expect(all.indexOf(first as El)).toBeLessThan(list);
}

const schemaOf = (name: string): unknown => {
  const s = widget(name)?.spec.propsSchema;
  expect(s, `${name} declares a propsSchema`).toBeDefined();
  return s;
};

describe('C2: title is an optional string prop (propsSchema)', () => {
  it('QueryList takes {view, title}', () => {
    expect(checkProps(schemaOf('QueryList'), { view: 'loadout', title: 'Packing list' })).toEqual(
      [],
    );
  });

  it('TaskList takes {title}', () => {
    expect(checkProps(schemaOf('TaskList'), { title: 'To-dos' })).toEqual([]);
  });

  it('TaskList still takes {} (title is optional)', () => {
    expect(checkProps(schemaOf('TaskList'), {})).toEqual([]);
  });

  it('TaskList refuses a title that is not a string', () => {
    expect(checkProps(schemaOf('TaskList'), { title: 3 }).length).toBeGreaterThan(0);
  });

  it('TripRatings takes {title} and {}', () => {
    expect(checkProps(schemaOf('TripRatings'), { title: 'Ratings' })).toEqual([]);
    expect(checkProps(schemaOf('TripRatings'), {})).toEqual([]);
  });

  it('TripRatings refuses an unknown prop', () => {
    expect(checkProps(schemaOf('TripRatings'), { bogus: 1 }).length).toBeGreaterThan(0);
  });
});

describe('C2: each trip widget shows its title as a visible heading', () => {
  it('QueryList with title "Packing list" is headed "Packing list", above its kit sections', async () => {
    const out = await render('QueryList', FULL, { view: 'loadout', title: 'Packing list' });
    expectTitledFirst(out, 'Packing list');
    expect(headings(out).map((e) => textOf(e.children))).toContain('Carry');
  });

  it('TaskList with title "To-dos" is headed "To-dos", above its ticks', async () => {
    const out = await render('TaskList', FULL, { title: 'To-dos' });
    expectTitledFirst(out, 'To-dos');
    expect(items(out).join('|')).toContain('Check the bag');
  });

  it('TripRatings with title "Ratings" is headed "Ratings", above its rows', async () => {
    const out = await render('TripRatings', RATED, { title: 'Ratings' });
    expectTitledFirst(out, 'Ratings');
    expect(items(out).length).toBeGreaterThan(0);
  });

  it.each([
    ['QueryList', { view: 'loadout', title: 'Packing list' }, 'Packing list'],
    ['TaskList', { title: 'To-dos' }, 'To-dos'],
    ['TripRatings', { title: 'Ratings' }, 'Ratings'],
  ] as const)('%s keeps its heading over its empty text', async (name, props, title) => {
    const out = await render(name, BARE, props);
    expectTitledFirst(out, title);
  });

  it('TaskList with no title draws no heading', async () => {
    const out = await render('TaskList', FULL, {});
    expect(headings(out)).toEqual([]);
  });
});

describe('chunk 27 part 1: a packing-list row separates role and model in its text (UX-3)', () => {
  const rows = async (): Promise<string[]> =>
    items(await render('QueryList', FULL, { view: 'loadout', title: 'Packing list' }));

  it('a row with a model reads "<role> · <model>", the separator TripRatings uses', async () => {
    expect(await rows()).toContain('Daypack · Plain daypack');
  });

  it('a row with a quantity and a model reads "<role> ×<qty> · <model>"', async () => {
    expect(await rows()).toContain('Fleece ×2 · Warm fleece');
  });

  it('a row with no model reads its role name only, with no separator', async () => {
    const all = await rows();
    const drybag = all.find((r) => r.includes('Dry bag'));
    expect(drybag, `a Dry bag row in ${JSON.stringify(all)}`).toBe('Dry bag');
    expect(drybag).not.toContain('·');
  });
});

describe('C3: TripRatings lists every rated item by name, with each rating', () => {
  it('is registered through registerWidget, with a component', () => {
    const w = widget('TripRatings');
    expect(w).toBeDefined();
    expect(typeof w?.component).toBe('function');
  });

  it('a trip tied to its items only by ratings lists each of them by role name', async () => {
    const rows = items(await render('TripRatings', RATED, {}));
    expect(rows.some((r) => r.includes('Daypack'))).toBe(true);
    expect(rows.some((r) => r.includes('Fleece'))).toBe(true);
  });

  it("each row names the rating's model by its name, not its id", async () => {
    const rows = items(await render('TripRatings', RATED, {}));
    const daypack = rows.find((r) => r.includes('Daypack'));
    expect(daypack).toContain('Plain daypack');
    expect(rows.find((r) => r.includes('Fleece'))).toContain('Warm fleece');
    expect(rows.join('|')).not.toContain('generic.');
  });

  it('no row prints a role id', async () => {
    const all = items(await render('TripRatings', RATED, {})).join('|');
    expect(all).not.toContain('bag.daypack');
    expect(all).not.toContain('clothing.fleece');
  });

  it("each rating shows its dimension's name, then its value", async () => {
    const rows = items(await render('TripRatings', RATED, {}));
    expect(rows.find((r) => r.includes('Daypack'))).toMatch(/Usage level\D*2/);
    expect(rows.find((r) => r.includes('Fleece'))).toMatch(/Usage level\D*3/);
  });

  it('a dimension with no name is labelled by its id', async () => {
    const rows = items(await render('TripRatings', RATED, {}));
    expect(rows.find((r) => r.includes('Daypack'))).toMatch(/importance\D*4/i);
  });

  it('a row separates role and model in its text, and humanises a dimension id (UX-3)', async () => {
    const rows = items(await render('TripRatings', RATED, {}));
    const daypack = rows.find((r) => r.includes('Daypack'));
    expect(daypack).toContain('Daypack · Plain daypack');
    expect(daypack).toContain('Importance 4/5');
  });

  it('an item rated in two dimensions is one row holding both ratings', async () => {
    const rows = items(await render('TripRatings', RATED, {}));
    const daypack = rows.filter((r) => r.includes('Daypack') && !r.includes('Fleece'));
    expect(daypack).toHaveLength(1);
    expect(daypack[0]).toMatch(/Usage level\D*2/);
    expect(daypack[0]).toMatch(/importance\D*4/i);
  });

  it('an item with no rating on that dimension shows no value for it', async () => {
    const fleece = items(await render('TripRatings', RATED, {})).find((r) => r.includes('Fleece'));
    expect(fleece).not.toMatch(/importance/i);
  });

  it("another trip's ratings do not show (a trip with none has no rows)", async () => {
    const out = await render('TripRatings', FULL, {});
    expect(textOf(out)).not.toContain('Daypack');
  });
});

describe('C4: one distinct, actionable empty text per widget, never the generic one', () => {
  it('QueryList with no packing list says what is missing and what to do (add a kit)', async () => {
    const text = textOf(await render('QueryList', BARE, { view: 'loadout' }));
    expect(text).toMatch(/no packing list/i);
    expect(text).toMatch(/kit/i);
    expect(text).not.toContain(EMPTY);
  });

  it('UXP-3: TaskList with no Tasks (and no Task templates in the data) says what is missing, then what to add in the data (a task or a trigger)', async () => {
    // Chunk 31 A6: with templates in the data the text names how to list one; this is the text
    // for data with none.
    const out = await render('TaskList', BARE, {}, { files: NO_TEMPLATES });
    const p = els(out).filter((e) => e.tag === 'p');
    expect(p).toHaveLength(1);
    const line = textOf([p[0] as El]);
    expect(line).toMatch(/^No to-dos/);
    // The data model's own terms for where a trip's to-dos come from (Task templates, triggers).
    expect(line).toMatch(/\btasks?\b/i);
    expect(line).toMatch(/\btriggers?\b/i);
    expect(line).toMatch(/\bdata\b/i);
    expect(line).not.toBe('No to-dos for this trip.');
    expect(line).not.toContain(EMPTY);
  });

  it("UXP-3: the to-dos empty text stays under walk's 80-character content line", async () => {
    const out = await render('TaskList', BARE, {}, { files: NO_TEMPLATES });
    const p = els(out).filter((e) => e.tag === 'p');
    expect(textOf([p[0] as El]).length).toBeLessThan(80);
  });

  it('TripRatings with no ratings says "No ratings for this trip yet."', async () => {
    const text = textOf(await render('TripRatings', BARE, {}));
    expect(text).toContain('No ratings for this trip yet.');
    expect(text).not.toContain(EMPTY);
  });

  it('the three empty texts are distinct', async () => {
    const texts = await Promise.all([
      render('QueryList', BARE, { view: 'loadout' }).then(textOf),
      render('TaskList', BARE, {}).then(textOf),
      render('TripRatings', BARE, {}).then(textOf),
    ]);
    expect(new Set(texts).size).toBe(3);
  });

  it('a widget off the trip page keeps the host\'s "Nothing here yet" (CollectionList, no records)', async () => {
    const out = await render('CollectionList', BARE, { collection: 'phrases' });
    expect(textOf(out)).toBe(EMPTY);
  });
});

// ---------------------------------------------------------------------------------------------
// Chunk 31 Part A (`.ai/reports/31-post-v01-polish/spec.md` A1-A6).

const STEPPERS = { settings: { 'ui.rating_steppers': true } };
const LOADOUT = { view: 'loadout', title: 'Packing list' };

/** A row's own text, before its steppers (the text of its children that are not stepper groups). */
const rowText = (li: El): string =>
  textOf(li.children.filter((c) => typeof c === 'string' || c.props['role'] !== 'group')).trim();

/** The `li` whose own text (steppers left out) reads `lead` exactly. */
function rowEl(out: Nodes, lead: string): El {
  const li = els(out).filter((e) => e.tag === 'li');
  const found = li.find((e) => rowText(e) === lead);
  if (found === undefined) {
    throw new Error(`no row reading ${lead} in ${JSON.stringify(li.map(rowText))}`);
  }
  return found;
}

/** Every accessible name in a subtree (`aria-label`s), in document order. */
const ariaLabels = (nodes: Nodes): string[] =>
  els(nodes)
    .map((e) => e.props['aria-label'])
    .filter((l): l is string => typeof l === 'string');

const groups = (nodes: Nodes): El[] => els(nodes).filter((e) => e.props['role'] === 'group');

describe('chunk 31 A1, UX31-1: a row names the item (role name · model name, else model name · role id, else role id)', () => {
  it('a row whose role has no name leads with its model\'s name, then " · <role id>"', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT);
    expect(items(out)).toContain('Zip pouch · bag.pouch');
    expect(items(out).join('|')).not.toContain('Zip pouch · Zip pouch');
  });

  it("the role id after an unnamed role's model name is muted, after the separator", async () => {
    const out = await render('QueryList', EXTRA, LOADOUT);
    const li = rowEl(out, 'Zip pouch · bag.pouch');
    const muted = els(li.children).filter((e) => e.props['class'] === 'muted');
    expect(muted.map((e) => textOf(e.children))).toEqual(['bag.pouch']);
  });

  it('two unnamed roles whose models share a name differ in text and in every stepper name', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT, STEPPERS);
    const pouch = rowEl(out, 'Zip pouch · bag.pouch');
    const kase = rowEl(out, 'Zip pouch · bag.case');
    const a = ariaLabels([pouch]);
    const b = ariaLabels([kase]);
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBe(a.length);
    for (const l of b) expect(a).not.toContain(l);
  });

  it('a row whose role has a name keeps it as the lead, the model\'s name after " · "', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT);
    expect(items(out)).toContain('Daypack · Plain daypack');
  });

  it('a row with no role name and no model falls back to the role id', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT);
    expect(items(out)).toContain('bag.sack');
  });

  it('an unnamed role\'s steppers are named by the row\'s text: "<model name> · <role id>"', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT, STEPPERS);
    const labels = ariaLabels([rowEl(out, 'Zip pouch · bag.pouch')]);
    expect(labels).toContain('Importance of Zip pouch · bag.pouch');
    expect(labels).toContain('Raise importance of Zip pouch · bag.pouch');
    expect(labels).toContain('Lower importance of Zip pouch · bag.pouch');
  });

  it('TripRatings leads a row whose role has no name with "<model name> · <role id>"', async () => {
    const files: Obj = {
      ...FILES,
      [`${USER}/ratings/importance.json`]: {
        $schema: 'urn:trip:schema:ratings',
        [RATED]: {
          'bag.daypack': { 'generic.bag.daypack': leaf(4) },
          'bag.pouch': { 'generic.bag.pouch': leaf(1) },
          'bag.case': { 'generic.bag.case': leaf(2) },
        },
      },
    };
    const rows = items(await render('TripRatings', RATED, {}, { files }));
    expect(
      rows.find((r) => r.includes('bag.pouch')),
      JSON.stringify(rows),
    ).toMatch(/^Zip pouch · bag\.pouch: /);
    expect(
      rows.find((r) => r.includes('bag.case')),
      JSON.stringify(rows),
    ).toMatch(/^Zip pouch · bag\.case: /);
  });
});

describe('chunk 31 A2: a second-instance row names its instance, in its text and every stepper', () => {
  it('a row with instance "2" reads "<name> · <model> · 2"', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT);
    expect(items(out)).toContain('Daypack · Plain daypack · 2');
  });

  it('the row with no instance shows no instance suffix', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT);
    const daypacks = items(out).filter((r) => r.startsWith('Daypack'));
    expect(daypacks).toHaveLength(2);
    expect(daypacks).toContain('Daypack · Plain daypack');
  });

  it('the second instance\'s steppers carry it: "Importance of Daypack · 2", "Raise importance of Daypack · 2"', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT, STEPPERS);
    const labels = ariaLabels([rowEl(out, 'Daypack · Plain daypack · 2')]);
    expect(labels).toContain('Importance of Daypack · 2');
    expect(labels).toContain('Raise importance of Daypack · 2');
    expect(labels).toContain('Lower importance of Daypack · 2');
  });

  it('two rows for the same role differ in every stepper name', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT, STEPPERS);
    const first = ariaLabels([rowEl(out, 'Daypack · Plain daypack')]);
    const second = ariaLabels([rowEl(out, 'Daypack · Plain daypack · 2')]);
    expect(first.length).toBeGreaterThan(0);
    expect(second.length).toBe(first.length);
    for (const l of second) expect(first).not.toContain(l);
  });
});

describe('chunk 31 A3: with steppers on, TripRatings leaves out what the packing list rates', () => {
  it('leaves out an item the packing list shows with steppers (same role, model, instance)', async () => {
    const rows = items(await render('TripRatings', BOTH, { title: 'Ratings' }, STEPPERS));
    expect(rows.some((r) => r.startsWith('Daypack · Plain daypack:'))).toBe(false);
  });

  it('keeps a rated instance the packing list does not show (instance "2")', async () => {
    const rows = items(await render('TripRatings', BOTH, { title: 'Ratings' }, STEPPERS));
    expect(rows.some((r) => r.startsWith('Daypack · Plain daypack · 2'))).toBe(true);
  });

  it('keeps a rated item whose packing-list row has no steppers (no model)', async () => {
    const rows = items(await render('TripRatings', BOTH, { title: 'Ratings' }, STEPPERS));
    expect(rows.some((r) => r.startsWith('Dry bag'))).toBe(true);
  });

  it('renders nothing (no heading, no empty text) when every rated item is in the packing list', async () => {
    const out = await render('TripRatings', ALLIN, { title: 'Ratings' }, STEPPERS);
    expect(headings(out)).toEqual([]);
    expect(textOf(out)).toBe('');
  });

  it('a past trip tied to its items only by ratings still lists them', async () => {
    const rows = items(await render('TripRatings', RATED, { title: 'Ratings' }, STEPPERS));
    expect(rows.some((r) => r.startsWith('Daypack'))).toBe(true);
    expect(rows.some((r) => r.startsWith('Fleece'))).toBe(true);
  });

  it('with steppers off, TripRatings lists every rated item, packing-list ones included', async () => {
    const rows = items(await render('TripRatings', ALLIN, { title: 'Ratings' }));
    expect(rows.some((r) => r.startsWith('Daypack · Plain daypack:'))).toBe(true);
    expect(rows.some((r) => r.startsWith('Fleece · Warm fleece:'))).toBe(true);
  });
});

describe("chunk 31 A4: a stepper's visible label is its dimension's label, not its abbr", () => {
  const daypackGroups = async (): Promise<El[]> =>
    groups([rowEl(await render('QueryList', FULL, LOADOUT, STEPPERS), 'Daypack · Plain daypack')]);

  it('a dimension with a name shows it ("Usage level")', async () => {
    const usage = (await daypackGroups()).find((g) => textOf(g.children).includes('Usage level'));
    expect(usage, 'a stepper reading "Usage level"').toBeDefined();
  });

  it('a dimension with no name shows its id with a capital first letter ("Importance")', async () => {
    const all = await daypackGroups();
    expect(all.some((g) => textOf(g.children).includes('Importance'))).toBe(true);
  });

  it('no stepper shows its abbr ("u", "i") as visible text', async () => {
    for (const g of await daypackGroups()) {
      const words = textOf(g.children).split(/\s+/);
      expect(words).not.toContain('u');
      expect(words).not.toContain('i');
    }
  });
});

describe('chunk 31 A5: names render inline emphasis; accessible names drop the markers', () => {
  it('a row name with **x** renders <strong>x</strong>, its text without the markers', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT);
    const li = rowEl(out, 'Big tote · bag.tote');
    expect(els([li]).some((e) => e.tag === 'strong' && textOf(e.children) === 'Big')).toBe(true);
    expect(rowText(li)).toBe('Big tote · bag.tote');
  });

  it("the row's stepper names use the name without markers", async () => {
    const out = await render('QueryList', EXTRA, LOADOUT, STEPPERS);
    const labels = ariaLabels([rowEl(out, 'Big tote · bag.tote')]);
    expect(labels).toContain('Importance of Big tote · bag.tote');
    expect(labels.join('|')).not.toContain('*');
  });

  it('a kit name with _x_ renders <em>x</em> in its section heading', async () => {
    const out = await render('QueryList', EXTRA, LOADOUT);
    const kit = headings(out).find((e) => textOf(e.children) === 'Spare kit');
    expect(
      kit,
      `a "Spare kit" heading in ${JSON.stringify(headings(out).map((e) => textOf(e.children)))}`,
    ).toBeDefined();
    expect(els([kit as El]).some((e) => e.tag === 'em' && textOf(e.children) === 'Spare')).toBe(
      true,
    );
  });

  it('a task text with **x** renders <strong>x</strong> in its label', async () => {
    const out = await render('TaskList', EXTRA, {});
    const label = els(out).find((e) => e.tag === 'label');
    expect(textOf(label?.children ?? [])).toBe('Pack snacks');
    expect(
      els([label as El]).some((e) => e.tag === 'strong' && textOf(e.children) === 'snacks'),
    ).toBe(true);
  });

  it('no rendered text on the trip page keeps a ** or _x_ marker', async () => {
    const texts = await Promise.all([
      render('QueryList', EXTRA, LOADOUT, STEPPERS).then(textOf),
      render('TaskList', EXTRA, {}).then(textOf),
    ]);
    for (const t of texts) {
      expect(t).not.toContain('**');
      expect(t).not.toContain('_Spare_');
    }
  });
});

describe('chunk 31 A6: with Task templates the trip does not list, the to-dos empty text says how to add one', () => {
  const lines = async (files: Obj = FILES): Promise<string[]> =>
    els(await render('TaskList', BARE, { title: 'To-dos' }, { files }))
      .filter((e) => e.tag === 'p')
      .map((e) => textOf(e.children));

  it("says there are no to-dos yet and names the trip's tasks list and a template entry", async () => {
    const text = (await lines()).join(' ');
    expect(text).toMatch(/^No to-dos/);
    // The real field: a trip's `tasks` entry names a template (`{template: <id>}`).
    expect(text).toMatch(/\btasks\b/);
    expect(text).toMatch(/\btemplate\b/);
    expect(text).not.toContain(EMPTY);
  });

  it('UX31-2: links to the task templates collection, where their ids are shown', async () => {
    const out = await render('TaskList', BARE, { title: 'To-dos' });
    const link = els(out).find((e) => e.tag === 'a');
    expect(link?.props['href']).toBe('#/c/tasks');
    expect(textOf(link?.children ?? [])).toMatch(/task templates/);
  });

  it('differs from the text for data with no templates at all', async () => {
    const withTemplates = (await lines()).join(' ');
    const without = (await lines(NO_TEMPLATES)).join(' ');
    expect(withTemplates).not.toBe(without);
  });

  it("each line stays under walk's 80-character content line", async () => {
    const all = await lines();
    expect(all.length).toBeGreaterThan(0);
    for (const l of all) expect(l.length).toBeLessThan(80);
  });

  it("with no templates at all, keeps today's text", async () => {
    expect((await lines(NO_TEMPLATES)).join(' ')).toBe(
      'No to-dos yet. Add a task or a trigger for this trip in your data.',
    );
  });
});
