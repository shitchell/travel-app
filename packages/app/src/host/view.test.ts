/**
 * Chunk 26 (R2-3) Part A, the host view's shell (spec `.ai/reports/26-look-layout-spec.md` A1-A5;
 * design:D141-D145): the menu (the layout's entries, then the built-in Diagnostics, the current
 * page marked), "Export outbox" on the diagnostics page instead of the shell, the home page's
 * trip list with "All data" behind it, and `#/p/trip` opened with no trip.
 *
 * The shell's vnode tree is expanded without a DOM: function components are called, widget
 * instances (each inside its error boundary) are kept as opaque `widget` nodes. The browser-level
 * proofs are in tests/e2e/widget-host.spec.ts ("Part A").
 */
import { loadPlugins } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildNameIndex } from '../names.js';
import { register as appWidgets } from '../widgets/index.js';
import { resolveFor } from './model.js';
import { parseRoute } from './route.js';
import type { ShellModel } from './view.js';
import { shellVNode } from './view.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
type Obj = Record<string, unknown>;

const host = () =>
  loadPlugins([
    { name: 'core-plugins', register: corePlugins },
    { name: 'app-widgets', register: appWidgets },
  ]);

/** An expanded node: an element, a widget instance (opaque) or text. */
interface El {
  tag: string;
  props: Obj;
  children: Node[];
}
type Node = El | string;

function expand(node: unknown): Node[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(expand);
  const v = node as { type: unknown; props: Obj };
  if (typeof v.type === 'string') {
    const { children, ...props } = v.props;
    return [{ tag: v.type, props, children: expand(children) }];
  }
  if (typeof v.type === 'function') {
    const fn = v.type as { prototype?: { render?: unknown } } & ((p: Obj) => unknown);
    // A class component is the error boundary around one widget instance: kept opaque.
    if (fn.prototype?.render !== undefined) {
      return [{ tag: 'widget', props: { id: v.props['id'] }, children: [] }];
    }
    return expand(fn(v.props));
  }
  return [];
}

const els = (nodes: Node[]): El[] =>
  nodes.flatMap((n) => (typeof n === 'string' ? [] : [n, ...els(n.children)]));
const text = (n: Node): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
const all = (root: Node[], pred: (e: El) => boolean): El[] => els(root).filter(pred);
const one = (root: Node[], pred: (e: El) => boolean, what: string): El => {
  const found = all(root, pred);
  expect(found, what).toHaveLength(1);
  return found[0] as El;
};

const DIAG_ROWS = [
  ['Persist state', 'persisted'],
  ['Unsynced changes', '0'],
] as const;

/** The shell for `hash` over the default layout (or `layout`), as expanded nodes. */
function shell(
  hash: string,
  opts: {
    status?: ShellModel['status'];
    layout?: Obj;
    diagnostics?: boolean;
    trips?: boolean;
  } = {},
): { tree: Node[]; onExport: () => void } {
  const h = host();
  const route = parseRoute(hash);
  const resolved = resolveFor(h, {}, '~demo', route.safe).layout;
  const layout = opts.layout === undefined ? resolved : { ...resolved, layout: opts.layout };
  const onExport = (): void => undefined;
  const trips =
    opts.trips === true
      ? [{ id: 't1', name: 'Coast walk', start: '2026-09-01', end: '2026-09-03' }]
      : [];
  const model: ShellModel = {
    status: opts.status ?? 'view',
    route,
    layout,
    widgets: h.widgets(),
    ctx: {
      trips,
      collections: ['trips'],
      records: () => ({}),
      names: buildNameIndex({}),
      userSettings: {},
      saveSettings: () => Promise.resolve([]),
      trip: () => undefined,
      setting: () => undefined,
      enqueue: () => Promise.resolve(),
    },
    onExport,
    ...(opts.diagnostics === false ? {} : { diagnostics: DIAG_ROWS }),
  };
  return { tree: expand(shellVNode(model)), onExport };
}

const nav = (tree: Node[]): El =>
  one(tree, (e) => e.tag === 'nav' && e.props['aria-label'] === 'Menu', 'the menu nav');
const menuLinks = (tree: Node[]): El[] => all([nav(tree)], (e) => e.tag === 'a');
const exportButtons = (tree: Node[]): El[] =>
  all(tree, (e) => e.tag === 'button' && text(e) === 'Export outbox');

const defaultLayout = (): Obj =>
  JSON.parse(readFileSync(join(ROOT, 'defaults', 'layouts', 'default.json'), 'utf8')) as Obj;

describe('A1: the menu is the layout entries, then the built-in Diagnostics', () => {
  it("the default layout's menu is home, trips, settings (no trip)", () => {
    expect(defaultLayout()['menu']).toEqual(['home', 'trips', 'settings']);
  });

  it('the rendered default menu reads Home, Trips, Settings, Diagnostics, in that order', () => {
    const { tree } = shell('#/');
    expect(menuLinks(tree).map(text)).toEqual(['Home', 'Trips', 'Settings', 'Diagnostics']);
  });

  it('the Diagnostics entry links #/p/diagnostics', () => {
    const { tree } = shell('#/');
    const diag = menuLinks(tree).find((a) => text(a) === 'Diagnostics');
    expect(diag?.props['href']).toBe('#/p/diagnostics');
  });

  it('pages the layout does not list in its menu (trip, data) are not in the menu', () => {
    const { tree } = shell('#/');
    const names = menuLinks(tree).map(text);
    expect(names).not.toContain('Trip');
    expect(names).not.toContain('All data');
  });

  it('a user layout whose menu omits diagnostics still gets Diagnostics, appended after its entries', () => {
    const layout = {
      pages: {
        home: { title: 'Home', widgets: [] },
        notes: { title: 'Notes', widgets: [] },
      },
      menu: ['notes', 'home'],
    };
    const { tree } = shell('#/', { layout });
    expect(menuLinks(tree).map(text)).toEqual(['Notes', 'Home', 'Diagnostics']);
  });
});

describe('A2: the menu marks the current page aria-current="page"', () => {
  const current = (hash: string): string[] =>
    menuLinks(shell(hash).tree)
      .filter((a) => a.props['aria-current'] === 'page')
      .map(text);

  it('on #/p/trips only Trips is current', () => {
    expect(current('#/p/trips')).toEqual(['Trips']);
  });

  it('on #/p/settings only Settings is current', () => {
    expect(current('#/p/settings')).toEqual(['Settings']);
  });

  it('on #/p/diagnostics only Diagnostics is current', () => {
    expect(current('#/p/diagnostics')).toEqual(['Diagnostics']);
  });

  it('on the start route #/ (the home page) only Home is current', () => {
    expect(current('#/')).toEqual(['Home']);
  });

  it("on a trip's page (#/t/<id>) Trips is current (UX-6)", () => {
    expect(current('#/t/2026-09-coast-walk')).toEqual(['Trips']);
  });

  it('on a page the menu does not list (#/p/data) no link is current', () => {
    expect(current('#/p/data')).toEqual([]);
  });
});

describe('A3: "Export outbox" lives on the diagnostics page, not in the shell', () => {
  it('the home page shows no Export outbox button', () => {
    expect(exportButtons(shell('#/').tree)).toHaveLength(0);
  });

  it('the trips page shows no Export outbox button', () => {
    expect(exportButtons(shell('#/p/trips').tree)).toHaveLength(0);
  });

  it('"No data yet" on the start route shows no Export outbox button', () => {
    expect(exportButtons(shell('#/', { status: 'no-data' }).tree)).toHaveLength(0);
  });

  it('the diagnostics page has the button inside main, after the table, wired to onExport', () => {
    const { tree, onExport } = shell('#/p/diagnostics');
    const main = one(tree, (e) => e.tag === 'main', 'main');
    const inMain = els([main]);
    const button = one([main], (e) => e.tag === 'button' && text(e) === 'Export outbox', 'button');
    const table = one([main], (e) => e.tag === 'table', 'the diagnostics table');
    expect(inMain.indexOf(button)).toBeGreaterThan(inMain.indexOf(table));
    expect(button.props['onClick']).toBe(onExport);
  });

  it('the diagnostics page says in a sentence, after the table, what the button is for', () => {
    const { tree } = shell('#/p/diagnostics');
    const main = one(tree, (e) => e.tag === 'main', 'main');
    const inMain = els([main]);
    const table = inMain.findIndex((e) => e.tag === 'table');
    const said = inMain
      .slice(table + 1)
      .filter((e) => e.tag === 'p')
      .map(text)
      .filter((t) => /\bfile\b/i.test(t) && /\.\s*$/.test(t.trim()));
    expect(said.length).toBeGreaterThan(0);
  });

  it('with a source but no data yet, the diagnostics page still has the button', () => {
    const { tree } = shell('#/p/diagnostics', { status: 'no-data' });
    expect(exportButtons(tree)).toHaveLength(1);
  });

  it('not paired (no source), there is no Export outbox button on the diagnostics route', () => {
    const { tree } = shell('#/p/diagnostics', { status: 'not-paired' });
    expect(exportButtons(tree)).toHaveLength(0);
  });
});

describe('A4: Home is the trip list; "All data" leads to the data page', () => {
  const pages = (): Obj => defaultLayout()['pages'] as Obj;
  const widgetsOf = (page: string): string[] =>
    (((pages()[page] as Obj | undefined)?.['widgets'] as Obj[] | undefined) ?? []).map((w) =>
      String(w['w']),
    );

  it("the default layout's home page starts with the TripList and holds no CollectionIndex", () => {
    expect(widgetsOf('home')[0]).toBe('TripList');
    expect(widgetsOf('home')).not.toContain('CollectionIndex');
  });

  it('the default layout has a page data, titled "All data", holding the CollectionIndex', () => {
    expect((pages()['data'] as Obj | undefined)?.['title']).toBe('All data');
    expect(widgetsOf('data')).toContain('CollectionIndex');
  });

  it('data is not in the default menu', () => {
    expect(defaultLayout()['menu']).not.toContain('data');
  });

  it('#/p/data draws the page "All data"', () => {
    const { tree } = shell('#/p/data');
    const main = one(tree, (e) => e.tag === 'main', 'main');
    expect(all([main], (e) => e.tag === 'h2').map(text)).toContain('All data');
  });
});

describe('A5: #/p/trip with no trip shows one line and a link to Trips', () => {
  const LINE = 'Pick a trip to see its packing list and to-dos.';

  it('#/p/trip shows the line and a "Trips" link to #/p/trips', () => {
    const { tree } = shell('#/p/trip');
    const main = one(tree, (e) => e.tag === 'main', 'main');
    expect(text(main)).toContain(LINE);
    const link = one([main], (e) => e.tag === 'a' && text(e) === 'Trips', 'the Trips link');
    expect(link.props['href']).toBe('#/p/trips');
  });

  it('UXP-8: the #/p/trip region has an h2, with text, ahead of the line', () => {
    const { tree } = shell('#/p/trip');
    const main = one(tree, (e) => e.tag === 'main', 'main');
    const region = one([main], (e) => e.tag === 'section', 'the #/p/trip region');
    const h2s = all([region], (e) => e.tag === 'h2');
    expect(h2s).toHaveLength(1);
    const h2 = h2s[0] as El;
    expect(text(h2).trim().length).toBeGreaterThan(0);
    const kids = region.children.filter((c): c is El => typeof c !== 'string');
    const line = kids.findIndex((c) => text(c).includes(LINE));
    expect(kids.indexOf(h2)).toBeGreaterThanOrEqual(0);
    expect(kids.indexOf(h2)).toBeLessThan(line);
  });

  it("#/p/trip draws none of the trip page's widgets (no empty states)", () => {
    const { tree } = shell('#/p/trip');
    const main = one(tree, (e) => e.tag === 'main', 'main');
    expect(all([main], (e) => e.tag === 'widget')).toEqual([]);
    expect(text(main)).not.toContain('Nothing here yet');
  });

  it("#/t/<trip> for a known trip still draws the trip page's widgets, not the line", () => {
    const { tree } = shell('#/t/t1', { trips: true });
    const main = one(tree, (e) => e.tag === 'main', 'main');
    expect(all([main], (e) => e.tag === 'widget').map((w) => w.props['id'])).toEqual([
      'loadout',
      'tasks',
      'ratings',
    ]);
    expect(text(main)).not.toContain(LINE);
  });
});

describe("C1: the trip page shows the trip's dates under its heading", () => {
  const section = (tree: Node[]): El =>
    one(tree, (e) => e.tag === 'section' && e.props['aria-label'] === 'Coast walk', 'trip section');

  it('the element right after the heading "Coast walk" reads its dates as the trip list does', () => {
    const kids = section(shell('#/t/t1', { trips: true }).tree).children.filter(
      (c): c is El => typeof c !== 'string',
    );
    const at = kids.findIndex((k) => k.tag === 'h2' && text(k) === 'Coast walk');
    expect(at, 'the trip heading').toBeGreaterThanOrEqual(0);
    expect(kids[at + 1] === undefined ? '' : text(kids[at + 1] as El).trim()).toBe(
      '2026-09-01 – 2026-09-03',
    );
  });

  it('the dates line is not a heading (the trip name stays the only page heading)', () => {
    const { tree } = shell('#/t/t1', { trips: true });
    const heads = all([section(tree)], (e) => /^h[1-6]$/.test(e.tag)).map(text);
    expect(heads).toEqual(['Coast walk']);
  });
});
