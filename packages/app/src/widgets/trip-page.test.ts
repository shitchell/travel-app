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
import { loadPlugins } from '@trip/core';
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

const leaf = (v: number): Obj => ({ _: { v } });
const FILES: Obj = {
  'travel.json': { $schema: 'urn:trip:schema:manifest', schema: 1 },
  'catalog/users.json': { $schema: 'urn:trip:schema:users', [USER]: { name: 'Demo' } },
  'catalog/roles.json': {
    $schema: 'urn:trip:schema:roles',
    'bag.daypack': { name: 'Daypack', category: 'Bag' },
    'clothing.fleece': { name: 'Fleece', category: 'Clothing' },
    'bag.drybag': { name: 'Dry bag', category: 'Bag' },
  },
  [`${USER}/models.json`]: {
    $schema: 'urn:trip:schema:models',
    'generic.bag.daypack': { name: 'Plain daypack', roles: ['bag.daypack'] },
    'generic.clothing.fleece': { name: 'Warm fleece', roles: ['clothing.fleece'] },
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
  },
  [`${USER}/tasks.json`]: {
    $schema: 'urn:trip:schema:tasks',
    'check-bag': { text: 'Check the bag' },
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

async function loaded(): Promise<LoadOk> {
  const res = await loadFiles(FILES, USER);
  if (!res.ok) throw new Error(`fixture did not load: ${JSON.stringify(res.errors)}`);
  return res;
}

function fakeCtx(load: LoadOk, trip: string): HostContext {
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
        files: FILES,
        user: USER,
        views,
        id,
        nowMs: Date.parse('2026-12-12T00:00:00Z'),
        deviceZone: 'UTC',
      }),
    setting: () => undefined,
    enqueue: () => Promise.resolve(),
    renderInstances: () => null,
    empty: () => h('p', null, EMPTY),
  };
}

const widget = (name: string) =>
  plugins()
    .widgets()
    .find((x) => x.spec.name === name);

async function render(name: string, trip: string, props: Obj): Promise<Nodes> {
  const w = widget(name);
  if (w === undefined) throw new Error(`no widget ${name}`);
  const component = w.component as (p: WidgetProps) => ComponentChildren;
  return tree(component({ id: 'w1', page: 'trip', props, ctx: fakeCtx(await loaded(), trip) }));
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

  it('UXP-3: TaskList with no Tasks says what is missing, then what to add in the data (a task or a trigger)', async () => {
    const out = await render('TaskList', BARE, {});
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
    const out = await render('TaskList', BARE, {});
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
