/**
 * Chunk 26 Part B, names not ids, in the "All data" widgets (`.ai/reports/26-look-layout-spec.md`
 * B2-B5): `CollectionIndex` link labels, `CollectionList` names, `RecordDetail` names, linked
 * references, nested lists and empty text.
 *
 * The widgets are rendered by calling their registered component with a fake host context built
 * only from `HostContext`'s fields (collections + records); the vnode tree is read as text and
 * elements, the way the a11y tree reads the DOM. If the implementer gives the host context a new
 * member (a name index, collection labels), add it to `fakeCtx` below.
 */
import { loadPlugins } from '@trip/core';
import type { ComponentChildren, VNode } from 'preact';
import { h } from 'preact';
import { describe, expect, it } from 'vitest';
import { routeHref } from '../host/route.js';
import { buildNameIndex } from '../names.js';
import type { Route } from '../host/route.js';
import type { HostContext, WidgetProps } from '../host/types.js';
import { register } from './index.js';

type Obj = Record<string, unknown>;
type Data = Record<string, Obj>;

const EMPTY = 'Nothing here yet';
const ROUTE = { kind: 'page', safe: false, page: 'data' } as unknown as Route;

function fakeCtx(data: Data): HostContext {
  return {
    route: ROUTE,
    trips: [],
    collections: Object.keys(data).sort(),
    records: (c: string) => data[c] ?? {},
    names: buildNameIndex(data),
    userSettings: {},
    saveSettings: () => Promise.resolve([]),
    trip: () => undefined,
    setting: () => undefined,
    enqueue: () => Promise.resolve(),
    renderInstances: () => null,
    empty: () => h('p', null, EMPTY),
  };
}

const component = (name: string) => {
  const w = loadPlugins([{ name: 'app-widgets', register }])
    .widgets()
    .find((x) => x.spec.name === name);
  if (w === undefined) throw new Error(`no widget ${name}`);
  return w.component as (p: WidgetProps) => ComponentChildren;
};

function render(name: string, props: Obj, data: Data): ComponentChildren {
  return component(name)({ id: 'w1', page: 'data', props, ctx: fakeCtx(data) });
}

/** An element node in the rendered tree (function components expanded). */
interface El {
  tag: string;
  props: Obj;
  children: (El | string)[];
}

function tree(node: unknown): (El | string)[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(tree);
  const v = node as VNode<Obj>;
  if (typeof v.type === 'function') {
    return tree((v.type as (p: Obj) => unknown)(v.props));
  }
  const { children, ...props } = v.props;
  return [{ tag: v.type, props, children: tree(children) }];
}

const textOf = (nodes: (El | string)[]): string =>
  nodes.map((n) => (typeof n === 'string' ? n : textOf(n.children))).join('');

function all(nodes: (El | string)[], pred: (e: El) => boolean): El[] {
  const out: El[] = [];
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (pred(n)) out.push(n);
    out.push(...all(n.children, pred));
  }
  return out;
}

const byTag = (nodes: (El | string)[], ...tags: string[]) =>
  all(nodes, (e) => tags.includes(e.tag));
const links = (nodes: (El | string)[]) =>
  byTag(nodes, 'a').map((a) => ({ text: textOf(a.children), href: a.props['href'] }));
const recordHref = (collection: string, id: string) =>
  routeHref({ kind: 'record', safe: false, collection, id } as unknown as Route);

/** The `dd` that follows the `dt` reading `field`, in the first `dl` that has it. */
function ddFor(nodes: (El | string)[], field: string): El {
  for (const dl of byTag(nodes, 'dl')) {
    const kids = dl.children.filter((c): c is El => typeof c !== 'string');
    const i = kids.findIndex((k) => k.tag === 'dt' && textOf(k.children) === field);
    if (i >= 0 && kids[i + 1]?.tag === 'dd') return kids[i + 1] as El;
  }
  throw new Error(`no dt ${field}`);
}

describe('CollectionIndex link text is a label (B2)', () => {
  const data: Data = {
    'phrase-categories': { a: {} },
    'rating-dimensions': { b: {} },
    models: { m: { name: 'M' } },
  };

  it.each([
    ['phrase-categories', 'Phrase categories (1)'],
    ['rating-dimensions', 'Rating dimensions (1)'],
    ['models', 'Models (1)'],
  ])(
    'collection %j links as %j (label, then its record count; ruling R-B1), to the same route',
    (c, label) => {
      const out = tree(render('CollectionIndex', {}, data));
      const href = routeHref({
        kind: 'collection',
        safe: false,
        collection: c,
      } as unknown as Route);
      expect(links(out)).toContainEqual({ text: label, href });
    },
  );

  it('no link text is a raw collection id', () => {
    const out = tree(render('CollectionIndex', {}, data));
    for (const l of links(out)) expect(Object.keys(data)).not.toContain(l.text);
  });
});

describe('CollectionIndex link text carries the record count (ruling R-B1)', () => {
  const href = (collection: string) =>
    routeHref({ kind: 'collection', safe: false, collection } as unknown as Route);

  it('a collection of 3 records reads "Trips (3)"', () => {
    const data: Data = { trips: { a: {}, b: {}, c: {} } };
    expect(links(tree(render('CollectionIndex', {}, data)))).toContainEqual({
      text: 'Trips (3)',
      href: href('trips'),
    });
  });

  it('a collection with no records reads "(0)"', () => {
    const data: Data = { settings: {}, trips: { a: {} } };
    expect(links(tree(render('CollectionIndex', {}, data)))).toContainEqual({
      text: 'Settings (0)',
      href: href('settings'),
    });
  });

  it('no collection link reads as a menu entry alone ("Trips", "Settings")', () => {
    const data: Data = { settings: { s: {} }, trips: { a: {} } };
    const texts = links(tree(render('CollectionIndex', {}, data))).map((l) => l.text);
    expect(texts).not.toContain('Trips');
    expect(texts).not.toContain('Settings');
  });
});

describe('CollectionList items show the record name (B3)', () => {
  const data: Data = {
    models: {
      'generic.bag.backpack': { name: 'Backpack' },
      'generic.bag.sling': { title: 'Sling bag' },
      'generic.bag.plain': { colour: 'grey' },
    },
  };
  const items = () => byTag(tree(render('CollectionList', { collection: 'models' }, data)), 'li');
  const item = (href: string) => {
    const li = items().find((i) => links(i.children).some((l) => l.href === href));
    if (li === undefined) throw new Error(`no item linking ${href}`);
    return li;
  };

  it("a named record's item links by its name, to its record route", () => {
    const li = item(recordHref('models', 'generic.bag.backpack'));
    expect(links(li.children)[0]?.text).toBe('Backpack');
  });

  it("a named record's item does not show its id", () => {
    const li = item(recordHref('models', 'generic.bag.backpack'));
    expect(textOf(li.children)).not.toContain('generic.bag.backpack');
  });

  it('a record with only a title is shown by its title', () => {
    const li = item(recordHref('models', 'generic.bag.sling'));
    expect(links(li.children)[0]?.text).toBe('Sling bag');
    expect(textOf(li.children)).not.toContain('generic.bag.sling');
  });

  it('a record without a name keeps its id', () => {
    const li = item(recordHref('models', 'generic.bag.plain'));
    expect(links(li.children)[0]?.text).toBe('generic.bag.plain');
  });
});

describe('RecordDetail shows names, links references, nests structure (B4)', () => {
  const data: Data = {
    kits: {
      carry: {
        name: 'Carry',
        items: [{ role: 'x', model: 'x' }, { kit: 'wash' }],
      },
      wash: { name: 'Wash kit', items: [] },
      bare: { items: [] },
    },
    roles: { x: { name: 'Role X' } },
    models: { x: { name: 'Model X' }, 'generic.plain': {} },
    trips: { '2026-09-coast-walk': { name: 'Coast walk', location: 'example.coast' } },
    locations: { 'example.coast': { name: 'The coast' } },
    ratings: {
      importance: {
        '2026-09-coast-walk': { x: { _: { v: 3 } } },
      },
    },
    notes: { n1: { model: 'generic.plain', tags: ['a', 'b'], text: 'Carry' } },
  };
  const detail = (collection: string, id: string) =>
    tree(render('RecordDetail', { collection, id }, data));

  it("the heading is the record's name", () => {
    expect(textOf(byTag(detail('kits', 'carry'), 'h1', 'h2', 'h3'))).toBe('Carry');
  });

  it("the article's label is the record's name", () => {
    const [article] = byTag(detail('kits', 'carry'), 'article');
    expect(article?.props['aria-label']).toBe('Carry');
  });

  it("chunk 31 UX31-2: shows the record's id, as a first ID term and definition", () => {
    const [dl] = byTag(detail('kits', 'carry'), 'dl');
    const [dt, dd] = (dl?.children ?? []).filter((c): c is El => typeof c !== 'string');
    expect(textOf(dt?.children ?? [])).toBe('ID');
    expect(textOf(dd?.children ?? [])).toBe('carry');
  });

  it('chunk 31 UX31-2: shows the id for a record with no fields too', () => {
    const out = tree(
      render('RecordDetail', { collection: 'x', id: 'empty' }, { x: { empty: {} } }),
    );
    expect(textOf(out)).toContain('ID');
    expect(textOf(out)).toContain('empty');
  });

  it('a record without a name is headed and labelled by its id', () => {
    const out = detail('kits', 'bare');
    expect(textOf(byTag(out, 'h1', 'h2', 'h3'))).toBe('bare');
    expect(byTag(out, 'article')[0]?.props['aria-label']).toBe('bare');
  });

  it('a field value that is a named id shows the name, linked to that record', () => {
    const dd = ddFor(detail('trips', '2026-09-coast-walk'), 'location');
    expect(links(dd.children)).toEqual([
      { text: 'The coast', href: recordHref('locations', 'example.coast') },
    ]);
    expect(textOf(dd.children)).not.toContain('example.coast');
  });

  it('the same id in two collections links by its field: `role` to roles, `model` to models (B1)', () => {
    const out = detail('kits', 'carry');
    expect(links(out)).toContainEqual({ text: 'Role X', href: recordHref('roles', 'x') });
    expect(links(out)).toContainEqual({ text: 'Model X', href: recordHref('models', 'x') });
  });

  it('a nested array renders as a list, with names substituted and linked inside', () => {
    const items = ddFor(detail('kits', 'carry'), 'items');
    const lists = byTag(items.children, 'ul', 'ol');
    expect(lists.length).toBeGreaterThan(0);
    expect(byTag(items.children, 'li')).toHaveLength(2);
    expect(links(items.children)).toContainEqual({
      text: 'Wash kit',
      href: recordHref('kits', 'wash'),
    });
  });

  it('a nested object renders as a nested dl', () => {
    const items = ddFor(detail('kits', 'carry'), 'items');
    expect(byTag(items.children, 'dl').length).toBeGreaterThan(0);
    expect(byTag(items.children, 'dt').map((d) => textOf(d.children))).toEqual(
      expect.arrayContaining(['role', 'model', 'kit']),
    );
  });

  it('nothing nested is shown as a JSON string (no pre, no braces or brackets)', () => {
    for (const [c, id] of [
      ['kits', 'carry'],
      ['ratings', 'importance'],
      ['notes', 'n1'],
    ] as const) {
      const out = detail(c, id);
      expect(byTag(out, 'pre'), `${c}/${id}`).toEqual([]);
      expect(textOf(out), `${c}/${id}`).not.toMatch(/[[\]{}]/);
    }
  });

  it('keys that are ids of named records show the name (ratings keyed by trip, role)', () => {
    const out = detail('ratings', 'importance');
    const text = textOf(out);
    expect(text).toContain('Coast walk');
    expect(text).toContain('Role X');
    expect(text).not.toContain('2026-09-coast-walk');
    expect(text).toContain('3');
  });

  it('a value stored as {_: {v: x}} shows x alone, no `_` or `v` field (UX-5)', () => {
    const out = detail('ratings', 'importance');
    const dts = byTag(out, 'dt').map((d) => textOf(d.children));
    expect(dts).not.toContain('_');
    expect(dts).not.toContain('v');
    expect(textOf(ddFor(out, 'Role X').children)).toBe('3');
  });

  it('field names stay as they are', () => {
    const dts = byTag(detail('notes', 'n1'), 'dt').map((d) => textOf(d.children));
    expect(dts).toEqual(expect.arrayContaining(['model', 'tags', 'text']));
  });

  it('a plain string value stays as written, unlinked', () => {
    const dd = ddFor(detail('notes', 'n1'), 'text');
    expect(textOf(dd.children)).toBe('Carry');
    expect(links(dd.children)).toEqual([]);
  });

  it('a value that is the id of a nameless record keeps the id, unlinked', () => {
    const dd = ddFor(detail('notes', 'n1'), 'model');
    expect(textOf(dd.children)).toBe('generic.plain');
    expect(links(dd.children)).toEqual([]);
  });

  it('an array of plain values renders as a list of them', () => {
    const dd = ddFor(detail('notes', 'n1'), 'tags');
    expect(byTag(dd.children, 'li').map((l) => textOf(l.children))).toEqual(['a', 'b']);
  });
});

describe('RecordDetail links back to its collection as "Back to <label>" (ruling R-B2)', () => {
  const data: Data = { 'rating-dimensions': { usage: { abbr: 'u' } }, trips: { t: { name: 'T' } } };
  const back = (collection: string, id: string) =>
    links(tree(render('RecordDetail', { collection, id }, data))).filter(
      (l) =>
        l.href === routeHref({ kind: 'collection', safe: false, collection } as unknown as Route),
    );

  it('a rating dimension links "Back to Rating dimensions", to its collection', () => {
    expect(back('rating-dimensions', 'usage').map((l) => l.text)).toEqual([
      'Back to Rating dimensions',
    ]);
  });

  it('a trip links "Back to Trips"', () => {
    expect(back('trips', 't').map((l) => l.text)).toEqual(['Back to Trips']);
  });
});

describe('RecordDetail says when a record or field is empty (B5)', () => {
  const data: Data = {
    watermark: { files: {} },
    quarantine: { lines: [] },
    layouts: { menu: [{ page: 'home', label: 'Home' }] },
    things: {
      blank: { a: '', b: [], c: {}, d: null },
    },
  };
  const detail = (collection: string, id: string) =>
    tree(render('RecordDetail', { collection, id }, data));

  it('a record with no fields says "No fields"', () => {
    expect(textOf(detail('watermark', 'files'))).toContain('No fields');
  });

  it('a record that is an empty list says it holds nothing', () => {
    expect(textOf(detail('quarantine', 'lines'))).toMatch(/No fields|None/);
  });

  it('a record that is a list renders its entries, not only a heading', () => {
    const out = detail('layouts', 'menu');
    expect(byTag(out, 'li').length).toBeGreaterThan(0);
    expect(textOf(out)).toContain('Home');
  });

  it.each(['a', 'b', 'c', 'd'])('field %j with nothing in it reads "None"', (field) => {
    const dd = ddFor(detail('things', 'blank'), field);
    expect(textOf(dd.children)).toBe('None');
  });
});

describe("names fall back to a task's text and an owned item's model (UX-7)", () => {
  const data: Data = {
    tasks: { 'task-keys': { text: 'Leave the keys' } },
    models: { 'generic.bag.backpack': { name: 'Backpack' } },
    owned: { 'generic.bag.backpack#2': { model: 'generic.bag.backpack' } },
  };
  const firstLink = (collection: string): string | undefined =>
    links(tree(render('CollectionList', { collection }, data)))[0]?.text;

  it('a task is listed by its text', () => {
    expect(firstLink('tasks')).toBe('Leave the keys');
  });

  it('an owned item is listed as "<model name> #<n>"', () => {
    expect(firstLink('owned')).toBe('Backpack #2');
  });

  it('an owned item is headed as "<model name> #<n>"', () => {
    const out = tree(
      render('RecordDetail', { collection: 'owned', id: 'generic.bag.backpack#2' }, data),
    );
    expect(textOf(byTag(out, 'h2'))).toBe('Backpack #2');
  });
});

describe('chunk 31 A5: record names and values render inline emphasis, labels drop the markers', () => {
  const data: Data = {
    models: {
      'generic.bag.main': { name: '**Main** bag', notes: 'Keep *dry* and _flat_' },
      'generic.bag.odd': { name: 'Odd **bag', notes: 'a * b' },
    },
  };
  const detail = (id: string) => tree(render('RecordDetail', { collection: 'models', id }, data));

  it('a record name with **x** heads the detail with <strong>x</strong>, reading without markers', () => {
    const [heading] = byTag(detail('generic.bag.main'), 'h1', 'h2', 'h3');
    expect(textOf(heading?.children ?? [])).toBe('Main bag');
    expect(byTag(heading?.children ?? [], 'strong').map((e) => textOf(e.children))).toEqual([
      'Main',
    ]);
  });

  it("the detail article's aria-label is the name without markers", () => {
    const [article] = byTag(detail('generic.bag.main'), 'article');
    expect(article?.props['aria-label']).toBe('Main bag');
  });

  it('a field value with *x* and _x_ renders each as <em>', () => {
    const dd = ddFor(detail('generic.bag.main'), 'notes');
    expect(textOf(dd.children)).toBe('Keep dry and flat');
    expect(byTag(dd.children, 'em').map((e) => textOf(e.children))).toEqual(['dry', 'flat']);
  });

  it('unbalanced markers are shown as typed, with no emphasis', () => {
    const out = detail('generic.bag.odd');
    expect(textOf(byTag(out, 'h1', 'h2', 'h3'))).toBe('Odd **bag');
    expect(textOf(ddFor(out, 'notes').children)).toBe('a * b');
    expect(byTag(out, 'strong', 'em')).toEqual([]);
  });

  it('chunk 31 UX31-4: a CollectionList link with emphasis is labelled by the plain name', () => {
    const out = tree(render('CollectionList', { collection: 'models' }, data));
    const link = byTag(out, 'a').find((a) => textOf(a.children) === 'Main bag');
    expect(link?.props['aria-label']).toBe('Main bag');
  });

  it('chunk 31 UX31-4: a linked reference with emphasis is labelled by the plain name', () => {
    const refs: Data = { ...data, notes: { n1: { model: 'generic.bag.main' } } };
    const out = tree(render('RecordDetail', { collection: 'notes', id: 'n1' }, refs));
    const link = byTag(out, 'a').find((a) => textOf(a.children) === 'Main bag');
    expect(link, JSON.stringify(links(out))).toBeDefined();
    expect(link?.props['aria-label']).toBe('Main bag');
  });

  it('a CollectionList item renders the name with <strong>, its link text without markers', () => {
    const out = tree(render('CollectionList', { collection: 'models' }, data));
    const link = byTag(out, 'a').find((a) => textOf(a.children) === 'Main bag');
    expect(link, `a "Main bag" link in ${JSON.stringify(links(out))}`).toBeDefined();
    expect(byTag(link?.children ?? [], 'strong').map((e) => textOf(e.children))).toEqual(['Main']);
  });
});

/**
 * Chunk 31 B3 (issue item 9; spec `.ai/reports/31-post-v01-polish/spec.md` B3, ruling "group,
 * don't hide"): user collections first; the machine collections the app writes itself (`ops`,
 * `quarantine`, `watermark`, `clock`) under a "System" heading below, in their own list, still
 * linked. Whether `ticks` (user ticks kept under `state/`) is machine is left to the implementer.
 */
describe('B3: CollectionIndex puts the machine collections under "System", in their own list', () => {
  const MACHINE = ['ops', 'quarantine', 'watermark', 'clock'];
  const USER = ['trips', 'models', 'kits'];
  const data: Data = {
    trips: { a: { name: 'A' } },
    models: { m: { name: 'M' } },
    kits: { k: { name: 'K' } },
    ops: { x: {} },
    quarantine: {},
    watermark: { files: {} },
    clock: { f: {} },
  };
  const href = (collection: string) =>
    routeHref({ kind: 'collection', safe: false, collection } as unknown as Route);
  /** Every node in document order (pre-order), elements only. */
  const order = (nodes: (El | string)[]): El[] => all(nodes, () => true);
  const listOf = (out: (El | string)[], collection: string): El => {
    const lists = byTag(out, 'ul', 'ol').filter((l) =>
      byTag([l], 'a').some((a) => a.props['href'] === href(collection)),
    );
    expect(lists, `exactly one list links ${collection}`).toHaveLength(1);
    return lists[0] as El;
  };
  const systemHeading = (out: (El | string)[]): El[] =>
    all(out, (e) => /^h[1-6]$/.test(e.tag) && textOf(e.children).trim() === 'System');

  it('renders one heading reading "System"', () => {
    expect(systemHeading(tree(render('CollectionIndex', {}, data)))).toHaveLength(1);
  });

  it.each(MACHINE)('the machine collection %j is still linked to its collection route', (c) => {
    const out = tree(render('CollectionIndex', {}, data));
    expect(links(out).map((l) => l.href)).toContain(href(c));
  });

  it('the machine collections share one list, and no user collection is in it', () => {
    const out = tree(render('CollectionIndex', {}, data));
    const system = listOf(out, 'ops');
    for (const c of MACHINE) expect(listOf(out, c), c).toBe(system);
    const inSystem = byTag([system], 'a').map((a) => a.props['href']);
    for (const c of USER) expect(inSystem, c).not.toContain(href(c));
  });

  it('the user collections share one list, with no machine collection in it', () => {
    const out = tree(render('CollectionIndex', {}, data));
    const user = listOf(out, 'trips');
    for (const c of USER) expect(listOf(out, c), c).toBe(user);
    const inUser = byTag([user], 'a').map((a) => a.props['href']);
    for (const c of MACHINE) expect(inUser, c).not.toContain(href(c));
  });

  it('order: the user list, then the "System" heading, then the machine list', () => {
    const out = tree(render('CollectionIndex', {}, data));
    const seq = order(out);
    const user = seq.indexOf(listOf(out, 'trips'));
    const heading = seq.indexOf(systemHeading(out)[0] as El);
    const system = seq.indexOf(listOf(out, 'ops'));
    expect(user).toBeGreaterThanOrEqual(0);
    expect(heading).toBeGreaterThan(user);
    expect(system).toBeGreaterThan(heading);
  });

  it('with no machine collection in the data there is no "System" heading', () => {
    const userOnly: Data = { trips: { a: { name: 'A' } }, models: { m: { name: 'M' } } };
    const out = tree(render('CollectionIndex', {}, userOnly));
    expect(systemHeading(out)).toHaveLength(0);
    expect(links(out).map((l) => l.href)).toEqual([href('models'), href('trips')]);
  });
});
