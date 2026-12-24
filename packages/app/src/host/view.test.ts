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

function expand(node: unknown, deep = false): Node[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap((n) => expand(n, deep));
  const v = node as { type: unknown; props: Obj };
  if (typeof v.type === 'string') {
    const { children, ...props } = v.props;
    return [{ tag: v.type, props, children: expand(children, deep) }];
  }
  if (typeof v.type === 'function') {
    const fn = v.type as { prototype?: { render?: unknown } } & ((p: Obj) => unknown);
    // A class component is the error boundary around one widget instance: kept opaque.
    // `deep` draws it (no error: the boundary renders its children) to read widget headings.
    if (fn.prototype?.render !== undefined) {
      if (deep) return expand(v.props['children'], deep);
      return [{ tag: 'widget', props: { id: v.props['id'] }, children: [] }];
    }
    return expand(fn(v.props), deep);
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

/** The diagnostics page's export handler: the export button is found by it, not its words (B2). */
const ON_EXPORT = (): void => undefined;

/** The shell for `hash` over the default layout (or `layout`), as expanded nodes. */
function shell(
  hash: string,
  opts: {
    status?: ShellModel['status'];
    layout?: Obj;
    diagnostics?: boolean;
    trips?: boolean;
    /** Draw widget instances too (their boundaries rendered), not opaque `widget` nodes. */
    deep?: boolean;
    /** The shell's notice (chunk 45 review UX-02). */
    notice?: string;
    /** The reminder banner's model (chunk 48). */
    reminders?: ShellModel['reminders'];
    /** The data's records by collection (default: none). */
    records?: (c: string) => Record<string, unknown>;
    /** The calendar actions (chunk 48). */
    calendar?: ShellModel['ctx']['calendar'];
  } = {},
): { tree: Node[]; onExport: () => void } {
  const h = host();
  const route = parseRoute(hash);
  const resolved = resolveFor(h, {}, '~demo', route.safe).layout;
  const layout = opts.layout === undefined ? resolved : { ...resolved, layout: opts.layout };
  const onExport = ON_EXPORT;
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
      records: opts.records ?? (() => ({})),
      names: buildNameIndex({}),
      userSettings: {},
      saveSettings: () => Promise.resolve([]),
      trip: () => undefined,
      setting: () => undefined,
      enqueue: () => Promise.resolve(),
      ...(opts.calendar === undefined ? {} : { calendar: opts.calendar }),
    },
    onExport,
    ...(opts.diagnostics === false ? {} : { diagnostics: DIAG_ROWS }),
    ...(opts.notice === undefined ? {} : { notice: opts.notice }),
    ...(opts.reminders === undefined ? {} : { reminders: opts.reminders }),
  };
  return { tree: expand(shellVNode(model), opts.deep === true), onExport };
}

const nav = (tree: Node[]): El =>
  one(tree, (e) => e.tag === 'nav' && e.props['aria-label'] === 'Menu', 'the menu nav');
const menuLinks = (tree: Node[]): El[] => all([nav(tree)], (e) => e.tag === 'a');
const exportButtons = (tree: Node[]): El[] =>
  all(tree, (e) => e.tag === 'button' && e.props['onClick'] === ON_EXPORT);

const defaultLayout = (): Obj =>
  JSON.parse(readFileSync(join(ROOT, 'defaults', 'layouts', 'default.json'), 'utf8')) as Obj;

// Chunk 47 (DESIGN §15.3: the menu always lists every page; L0's ruling over chunk 26 A1): every
// layout page but `trip`, in the layout's `menu` order, then the built-in Diagnostics.
describe('A1: the menu is every page but trip, in the layout menu order, then Diagnostics', () => {
  it("the default layout's menu orders every page but trip", () => {
    expect(defaultLayout()['menu']).toEqual([
      'home',
      'active-trips',
      'active-todos',
      'trips',
      'search',
      'data',
      'settings',
    ]);
  });

  it('the rendered default menu reads every page title, then Diagnostics, in that order', () => {
    const { tree } = shell('#/');
    expect(menuLinks(tree).map(text)).toEqual([
      'Home',
      'Active trips',
      'Stuff To Do',
      'Trips',
      'Search',
      'All data',
      'Settings',
      // Chunk 50: not in the layout's menu, so listed after its entries (DESIGN §15.3).
      'How we use your data',
      'Diagnostics',
    ]);
  });

  it('the Diagnostics entry links #/p/diagnostics', () => {
    const { tree } = shell('#/');
    const diag = menuLinks(tree).find((a) => text(a) === 'Diagnostics');
    expect(diag?.props['href']).toBe('#/p/diagnostics');
  });

  it('the trip page is not in the menu', () => {
    const { tree } = shell('#/');
    expect(menuLinks(tree).map(text)).not.toContain('Trip');
  });

  it('a page the layout menu omits is still listed, after the menu entries (chunk 47)', () => {
    const layout = {
      pages: {
        home: { title: 'Home', widgets: [] },
        notes: { title: 'Notes', widgets: [] },
        trip: { title: 'Trip', widgets: [] },
      },
      menu: ['notes'],
    };
    const { tree } = shell('#/', { layout });
    expect(menuLinks(tree).map(text)).toEqual(['Notes', 'Home', 'Diagnostics']);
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

  it('on #/p/data only All data is current', () => {
    expect(current('#/p/data')).toEqual(['All data']);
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
    const button = one(
      [main],
      (e) => e.tag === 'button' && e.props['onClick'] === ON_EXPORT,
      'button',
    );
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

  it('data is in the default menu (chunk 47: the menu lists every page)', () => {
    expect(defaultLayout()['menu']).toContain('data');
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

/** Chunk 31 B1 (issue item 7; spec B1): the not-paired guide says where the token is pasted. */
describe('B1: the not-paired guide says where to paste the token', () => {
  const guide = (): El =>
    one(shell('#/', { status: 'not-paired' }).tree, (e) => e.tag === 'main', 'main');
  const intro = (): string => {
    const ps = all([guide()], (e) => e.tag === 'p').map(text);
    expect(ps.length, 'the guide has its paragraph').toBeGreaterThan(0);
    return ps[0] as string;
  };

  it('the paragraph no longer says "paste it here" (the field is on the next page)', () => {
    expect(intro()).not.toMatch(/paste it here/i);
  });

  it('the paragraph names the "Pair this device" step, the link that opens the field', () => {
    expect(intro()).toContain('Pair this device');
    const link = one([guide()], (e) => e.tag === 'a' && text(e) === 'Pair this device', 'the link');
    expect(link.props['href']).toBe('#/pair');
  });
});

/**
 * Chunk 31 B2 (issue item 8; spec B2): the diagnostics page's button and its help say what they do
 * in plain words: no "ops", "outbox", "quarantine" or "machine".
 */
describe("B2: the diagnostics page's export button reads in plain words", () => {
  const JARGON = [/\bops?\b/i, /outbox/i, /quarantin/i, /machine/i];
  const main = (): El => one(shell('#/p/diagnostics').tree, (e) => e.tag === 'main', 'main');

  it('the button (wired to onExport) is still there, once', () => {
    expect(exportButtons([main()])).toHaveLength(1);
  });

  it('the button text says none of ops, outbox, quarantine, machine', () => {
    const label = text(exportButtons([main()])[0] as El);
    expect(label.trim()).not.toBe('');
    for (const word of JARGON) expect(label).not.toMatch(word);
  });

  it('the help text beside it says none of them either', () => {
    for (const p of all([main()], (e) => e.tag === 'p').map(text)) {
      for (const word of JARGON) expect(p).not.toMatch(word);
    }
  });
});

/**
 * Chunk 31 B4 (issue item 10; spec B4): the home page draws no page-title h2 "Home" under the
 * app's h1; the trips widget's heading "Trips" is the first heading under it, with no level
 * skipped (the heading-order gate). Other pages keep their title h2.
 */
describe('B4: home has no page-title h2; other pages keep theirs', () => {
  const headings = (tree: Node[]): { level: number; text: string }[] =>
    all(tree, (e) => /^h[1-6]$/.test(e.tag)).map((e) => ({
      level: Number(e.tag.slice(1)),
      text: text(e).trim(),
    }));
  const noSkip = (hs: { level: number }[]): void => {
    for (let i = 1; i < hs.length; i++) {
      expect(hs[i]?.level, `heading ${String(i)}`).toBeLessThanOrEqual((hs[i - 1]?.level ?? 0) + 1);
    }
  };

  it.each(['#/', '#/p/home'])('%s: no heading reads "Home"', (hash) => {
    const hs = headings(shell(hash, { trips: true, deep: true }).tree);
    expect(hs.map((x) => x.text)).not.toContain('Home');
  });

  it.each([true, false])(
    '#/ (trips: %s): the first heading under the h1 "Trip" is "Trips", with no level skipped',
    (trips) => {
      const hs = headings(shell('#/', { trips, deep: true }).tree);
      expect(hs[0]).toEqual({ level: 1, text: 'Trip' });
      expect(hs[1]?.text).toBe('Trips');
      noSkip(hs);
    },
  );

  it.each([
    ['#/p/trips', 'Trips'],
    ['#/p/settings', 'Settings'],
    ['#/p/data', 'All data'],
  ])('%s keeps its page-title h2 %j', (hash, title) => {
    const main = one(shell(hash).tree, (e) => e.tag === 'main', 'main');
    expect(all([main], (e) => e.tag === 'h2').map(text)).toContain(title);
  });

  it('#/t/<trip> keeps the trip name as its h2', () => {
    const main = one(shell('#/t/t1', { trips: true }).tree, (e) => e.tag === 'main', 'main');
    expect(all([main], (e) => e.tag === 'h2').map(text)).toContain('Coast walk');
  });
});

describe('SC-R2-3: safe mode resolves theme profiles from the built-ins only', () => {
  const files = {
    'catalog/profiles/p.json': {
      base: { name: 'Catalog base' },
      extra: { name: 'Catalog extra' },
    },
    '~demo/profiles/p.json': { mine: { name: 'User profile' } },
  };

  it('a normal start merges catalog and user profiles over the built-ins', () => {
    const { profiles } = resolveFor(host(), files, '~demo', false);
    expect(profiles['base']?.name).toBe('Catalog base');
    expect(profiles['extra']).toBeDefined();
    expect(profiles['mine']).toBeDefined();
  });

  it('#/safe keeps only the built-in profiles', () => {
    const h = host();
    const builtIn = h.defaults('profiles');
    const { profiles } = resolveFor(h, files, '~demo', true);
    expect(Object.keys(profiles).sort()).toEqual(Object.keys(builtIn).sort());
    expect(profiles['base']).toEqual(builtIn['base']);
    expect(profiles['extra']).toBeUndefined();
    expect(profiles['mine']).toBeUndefined();
  });
});

/** Chunk 45 review UX-02: a notice is a status above `<main>`, with the shell's other statuses. */
describe('UX-02: the notice is a status drawn above main', () => {
  const NOTICE = 'Checked in at Lighthouse lookout';
  it('the notice is a role=status sibling of main, drawn before it, not inside it', () => {
    const { tree } = shell('#/', { notice: NOTICE });
    const root = tree[0] as El;
    const kids = root.children.filter((c): c is El => typeof c !== 'string');
    const at = kids.findIndex((e) => e.props['role'] === 'status' && text(e) === NOTICE);
    const main = kids.findIndex((e) => e.tag === 'main');
    expect(at, 'the notice is a child of the shell root').toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(main);
    expect(all([kids[main] as El], (e) => e.props['role'] === 'status')).toHaveLength(0);
  });

  it('it follows the safe-mode status', () => {
    const { tree } = shell('#/safe', { notice: NOTICE });
    const kids = (tree[0] as El).children.filter((c): c is El => typeof c !== 'string');
    const statuses = kids.filter((e) => e.props['role'] === 'status').map(text);
    expect(statuses).toHaveLength(2);
    expect(statuses[1]).toBe(NOTICE);
  });

  it('no notice, no extra status', () => {
    const { tree } = shell('#/');
    expect(all(tree, (e) => e.props['role'] === 'status')).toHaveLength(0);
  });
});

// Chunk 48 review round 1 (DESIGN §14.1 In-app "a banner shows on open"; UX-03, UX-06, UX-10).
describe('the reminder banner', () => {
  const reminders: NonNullable<ShellModel['reminders']> = {
    items: [
      { id: 't.laundry.x', text: 'Collect laundry', trip: 'Harbor visit', missed: true },
      { id: 't.ferry.y', text: 'Confirm ferry tickets', trip: 'Harbor visit', missed: false },
    ],
    dismiss: () => undefined,
  };
  const views = (c: string): Record<string, unknown> =>
    c === 'views'
      ? (JSON.parse(readFileSync(join(ROOT, 'defaults', 'views', 'now.json'), 'utf8')) as Obj)
      : {};
  const region = (tree: Node[]): El[] =>
    all(tree, (e) => e.tag === 'section' && e.props['class'] === 'reminders');

  it('UX-10: a region with a heading "Reminders" that names it', () => {
    const { tree } = shell('#/p/trips', { reminders, records: views });
    const found = region(tree);
    expect(found).toHaveLength(1);
    const r = found[0] as El;
    const heading = one([r], (e) => e.tag === 'h2', 'its heading');
    expect(text(heading)).toBe('Reminders');
    expect(r.props['aria-labelledby']).toBe(heading.props['id']);
  });

  it('UX-03: each item reads "<text> · <trip>", its Dismiss labelled to match', () => {
    const { tree } = shell('#/p/trips', { reminders, records: views });
    const items = all(region(tree), (e) => e.tag === 'li');
    expect(items.map((li) => text(one([li], (e) => e.tag === 'span', 'text')))).toEqual([
      'Missed: Collect laundry · Harbor visit',
      'Confirm ferry tickets · Harbor visit',
    ]);
    expect(all(region(tree), (e) => e.tag === 'button').map((b) => b.props['aria-label'])).toEqual([
      'Dismiss Missed: Collect laundry · Harbor visit',
      'Dismiss Confirm ferry tickets · Harbor visit',
    ]);
  });

  it('UX-06: not drawn on the Stuff To Do page (a things-to-do View lists the same items)', () => {
    expect(region(shell('#/p/active-todos', { reminders, records: views }).tree)).toHaveLength(0);
    expect(region(shell('#/', { reminders, records: views }).tree)).toHaveLength(1);
  });
});

describe('chunk 48: the trip page\'s "Add to calendar" offers only a non-empty export', () => {
  const calendar = (hasItems: boolean, datesChanged = false) => ({
    datesChanged: () => datesChanged,
    hasItems: () => hasItems,
    exportTrip: () => undefined,
    exportTask: () => undefined,
    eventTrip: () => undefined,
    exportEvent: () => undefined,
  });
  const buttons = (tree: Node[], name: string): El[] =>
    all(tree, (e) => e.tag === 'button' && text(e) === name);

  it('a trip with an event or a dated Task shows "Add to calendar"', () => {
    const { tree } = shell('#/t/t1', { trips: true, calendar: calendar(true) });
    expect(buttons(tree, 'Add to calendar')).toHaveLength(1);
  });

  it('a trip with nothing to export shows no "Add to calendar"', () => {
    const { tree } = shell('#/t/t1', { trips: true, calendar: calendar(false) });
    expect(buttons(tree, 'Add to calendar')).toHaveLength(0);
  });

  it('nor its "Trip dates changed: re-export" prompt, which would re-export nothing', () => {
    const { tree } = shell('#/t/t1', { trips: true, calendar: calendar(false, true) });
    expect(buttons(tree, 'Re-export')).toHaveLength(0);
    const shown = shell('#/t/t1', { trips: true, calendar: calendar(true, true) }).tree;
    expect(buttons(shown, 'Re-export')).toHaveLength(1);
  });
});
