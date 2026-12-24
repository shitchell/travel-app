/**
 * View evaluation (DESIGN §4.3, §15.2 "Views, scorers, sections, templates: who owns what", §21
 * phase 1; design:D38, design:D146; plan v0.1 C14 part A; spec-gate choices `.ai/c14-spec.md`
 * GAP-1..GAP-9). A View is `{source, where, group_by, group_mode, order_by}`; `evaluateView` runs
 * it over named row sources and returns `[{section, items}]`, or a typed refusal, never a throw.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as core from './index.js';
import {
  createAjv,
  createEvaluator,
  load,
  memorySource,
  resolveTrip,
  tripEvaluator,
  tripTimeContext,
} from './index.js';
import type { CelScope, Evaluator, LoadOk, ResolvedTrip } from './index.js';

type Obj = Record<string, unknown>;
type Row = Obj;

interface ViewSection {
  section: unknown;
  items: Row[];
}
interface ViewError {
  code: string;
  message: string;
  path?: string;
}
type ViewResult = { ok: true; sections: ViewSection[] } | { ok: false; error: ViewError };
interface ViewInput {
  sources: Record<string, readonly Row[]>;
  evaluator: Evaluator;
  scope: Omit<CelScope, 'vars'>;
}

/** A core export by name, or a clear failure while it doesn't exist yet. */
function exported(name: string): (...args: unknown[]) => unknown {
  const fn = (core as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`@trip/core does not export ${name} yet`);
  return fn as (...args: unknown[]) => unknown;
}
const evaluateView = (view: unknown, input: ViewInput): ViewResult =>
  exported('evaluateView')(view, input) as ViewResult;
const viewSources = (l: LoadOk, trip?: ResolvedTrip): Record<string, Row[]> =>
  exported('viewSources')(l, trip) as Record<string, Row[]>;
const loadoutRows = (trip: ResolvedTrip): Row[] => exported('loadoutRows')(trip) as Row[];

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const readJson = (path: string): Obj => JSON.parse(readFileSync(path, 'utf8')) as Obj;

// ---- a synthetic scope for views over plain rows ----

const SCOPE: Omit<CelScope, 'vars'> = {
  ctx: {
    trip: { id: 't', start: '2026-07-10', end: '2026-07-14', legs: [] },
    locations: {},
    deviceZone: 'UTC',
  },
  nowMs: Date.parse('2026-07-01T00:00:00Z'),
};

function run(view: unknown, rows: readonly Row[], source = 'things'): ViewResult {
  return evaluateView(view, {
    sources: { [source]: rows },
    evaluator: createEvaluator(),
    scope: SCOPE,
  });
}

function ok(result: ViewResult): ViewSection[] {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.sections;
}

function refused(result: ViewResult): ViewError {
  if (result.ok) throw new Error(`expected a refusal, got ${JSON.stringify(result.sections)}`);
  return result.error;
}

const ids = (items: Row[]): unknown[] => items.map((r) => r['id']);
const shape = (sections: ViewSection[]): [unknown, unknown[]][] =>
  sections.map((s) => [s.section, ids(s.items)]);

const ROWS: Row[] = [
  { id: 'a', kind: 'x', n: 3, name: 'cherry' },
  { id: 'b', kind: 'y', n: 1, name: 'apple' },
  { id: 'c', kind: 'x', n: 2, name: 'banana' },
  { id: 'd', kind: 'z', n: 10, name: 'Date' },
];

// ---- source ----

describe('evaluateView: source (GAP-1, GAP-4)', () => {
  it('a View with only a source returns every row of that source, in source order, as one null section', () => {
    expect(shape(ok(run({ source: 'things' }, ROWS)))).toEqual([[null, ['a', 'b', 'c', 'd']]]);
  });

  it('returns the rows themselves, fields intact', () => {
    expect(ok(run({ source: 'things' }, ROWS))[0]?.items[1]).toEqual(ROWS[1]);
  });

  it('reads only the named source when several are given', () => {
    const r = evaluateView(
      { source: 'other' },
      {
        sources: { things: ROWS, other: [{ id: 'o' }] },
        evaluator: createEvaluator(),
        scope: SCOPE,
      },
    );
    expect(shape(ok(r))).toEqual([[null, ['o']]]);
  });

  it('an empty source gives one empty section', () => {
    expect(shape(ok(run({ source: 'things' }, [])))).toEqual([[null, []]]);
  });

  it('refuses a source nobody provides with unknown-source at /source', () => {
    const e = refused(run({ source: 'nope' }, ROWS));
    expect(e.code).toBe('unknown-source');
    expect(e.path).toBe('/source');
    expect(e.message).toContain('nope');
  });
});

// ---- where ----

describe('evaluateView: where is CEL over row (GAP-4)', () => {
  it('keeps only rows whose where is true', () => {
    const v = { source: 'things', where: "row.kind == 'x'" };
    expect(shape(ok(run(v, ROWS)))).toEqual([[null, ['a', 'c']]]);
  });

  it('reads numbers and lists on the row', () => {
    expect(shape(ok(run({ source: 'things', where: 'row.n >= 3' }, ROWS)))).toEqual([
      [null, ['a', 'd']],
    ]);
    const rows = [
      { id: 'p', kit: ['base', 'clothes'] },
      { id: 'q', kit: ['clothes'] },
    ];
    expect(shape(ok(run({ source: 'things', where: "'base' in row.kit" }, rows)))).toEqual([
      [null, ['p']],
    ]);
  });

  it('can read the trip in scope', () => {
    const v = { source: 'things', where: "trip.id == 't' && row.kind == 'y'" };
    expect(shape(ok(run(v, ROWS)))).toEqual([[null, ['b']]]);
  });

  it('a where that keeps nothing gives one empty section', () => {
    expect(shape(ok(run({ source: 'things', where: 'false' }, ROWS)))).toEqual([[null, []]]);
  });

  it('refuses a where that does not parse with cel-type at /where, without throwing', () => {
    let r: ViewResult | undefined;
    expect(() => {
      r = run({ source: 'things', where: 'row.' }, ROWS);
    }).not.toThrow();
    const e = refused(r as ViewResult);
    expect(e.code).toBe('cel-type');
    expect(e.path).toBe('/where');
  });

  it('refuses a where whose type is not bool with cel-result-type at /where', () => {
    const e = refused(run({ source: 'things', where: "'abc'" }, ROWS));
    expect(e.code).toBe('cel-result-type');
    expect(e.path).toBe('/where');
  });

  it('refuses a where that gives a non-bool on a row with cel-result-type', () => {
    const e = refused(run({ source: 'things', where: 'row.name' }, ROWS));
    expect(e.code).toBe('cel-result-type');
    expect(e.path).toBe('/where');
  });

  it('refuses a where that fails on a row with cel-eval, naming the error, without throwing', () => {
    let r: ViewResult | undefined;
    expect(() => {
      r = run({ source: 'things', where: "row.missing == 'x'" }, ROWS);
    }).not.toThrow();
    const e = refused(r as ViewResult);
    expect(e.code).toBe('cel-eval');
    expect(e.path).toBe('/where');
    expect(e.message).toContain('missing');
  });
});

// ---- group_by ----

describe('evaluateView: group_by gives sections in a defined order (GAP-5)', () => {
  it('one section per value, in order of first appearance in the source', () => {
    const v = { source: 'things', group_by: 'kind' };
    expect(shape(ok(run(v, ROWS)))).toEqual([
      ['x', ['a', 'c']],
      ['y', ['b']],
      ['z', ['d']],
    ]);
  });

  it('section order follows the source, not order_by; items inside follow order_by', () => {
    const v = { source: 'things', group_by: 'kind', order_by: [{ field: 'n', dir: 'desc' }] };
    expect(shape(ok(run(v, ROWS)))).toEqual([
      ['x', ['a', 'c']],
      ['y', ['b']],
      ['z', ['d']],
    ]);
    const asc = { source: 'things', group_by: 'kind', order_by: [{ field: 'n' }] };
    expect(shape(ok(run(asc, ROWS)))).toEqual([
      ['x', ['c', 'a']],
      ['y', ['b']],
      ['z', ['d']],
    ]);
  });

  it('section order counts only rows that pass where', () => {
    const v = { source: 'things', where: "row.id != 'a'", group_by: 'kind' };
    expect(shape(ok(run(v, ROWS)))).toEqual([
      ['y', ['b']],
      ['x', ['c']],
      ['z', ['d']],
    ]);
  });

  it('rows with a missing, null or empty group value go in a null section, placed last', () => {
    const rows = [
      { id: 'a' },
      { id: 'b', kind: 'x' },
      { id: 'c', kind: null },
      { id: 'd', kind: [] },
      { id: 'e', kind: 'y' },
    ];
    expect(shape(ok(run({ source: 'things', group_by: 'kind' }, rows)))).toEqual([
      ['x', ['b']],
      ['y', ['e']],
      [null, ['a', 'c', 'd']],
    ]);
  });

  it('a multi-valued field puts the row under each value by default (group_mode each)', () => {
    const rows = [
      { id: 'p', kit: ['base'] },
      { id: 's', kit: ['base', 'clothes'] },
      { id: 't', kit: ['clothes'] },
    ];
    expect(shape(ok(run({ source: 'things', group_by: 'kit' }, rows)))).toEqual([
      ['base', ['p', 's']],
      ['clothes', ['s', 't']],
    ]);
    expect(shape(ok(run({ source: 'things', group_by: 'kit', group_mode: 'each' }, rows)))).toEqual(
      [
        ['base', ['p', 's']],
        ['clothes', ['s', 't']],
      ],
    );
  });

  it('group_mode first puts a multi-valued row under its first value only', () => {
    const rows = [
      { id: 's', kit: ['clothes', 'base'] },
      { id: 'p', kit: ['base'] },
    ];
    expect(
      shape(ok(run({ source: 'things', group_by: 'kit', group_mode: 'first' }, rows))),
    ).toEqual([
      ['clothes', ['s']],
      ['base', ['p']],
    ]);
  });

  it('a dotted group_by reads a nested field', () => {
    const rows = [
      { id: 'a', meta: { bag: 'pack' } },
      { id: 'b', meta: { bag: 'tote' } },
      { id: 'c', meta: { bag: 'pack' } },
    ];
    expect(shape(ok(run({ source: 'things', group_by: 'meta.bag' }, rows)))).toEqual([
      ['pack', ['a', 'c']],
      ['tote', ['b']],
    ]);
  });
});

// ---- order_by ----

describe('evaluateView: order_by by field (GAP-6)', () => {
  it('asc is the default; numbers compare as numbers (2 < 10)', () => {
    const v = { source: 'things', order_by: [{ field: 'n' }] };
    expect(shape(ok(run(v, ROWS)))).toEqual([[null, ['b', 'c', 'a', 'd']]]);
  });

  it('desc reverses it', () => {
    const v = { source: 'things', order_by: [{ field: 'n', dir: 'desc' }] };
    expect(shape(ok(run(v, ROWS)))).toEqual([[null, ['d', 'a', 'c', 'b']]]);
  });

  it('strings compare by code unit, locale-free (upper case before lower)', () => {
    const v = { source: 'things', order_by: [{ field: 'name' }] };
    expect(shape(ok(run(v, ROWS)))).toEqual([[null, ['d', 'b', 'c', 'a']]]);
  });

  it('is stable: rows with equal keys keep their source order, asc and desc', () => {
    const rows = [
      { id: '1', k: 1 },
      { id: '2', k: 0 },
      { id: '3', k: 1 },
      { id: '4', k: 0 },
      { id: '5', k: 1 },
    ];
    expect(shape(ok(run({ source: 'things', order_by: [{ field: 'k' }] }, rows)))).toEqual([
      [null, ['2', '4', '1', '3', '5']],
    ]);
    expect(
      shape(ok(run({ source: 'things', order_by: [{ field: 'k', dir: 'desc' }] }, rows))),
    ).toEqual([[null, ['1', '3', '5', '2', '4']]]);
  });

  it('a later key breaks ties left by an earlier one', () => {
    const v = { source: 'things', order_by: [{ field: 'kind' }, { field: 'n', dir: 'desc' }] };
    expect(shape(ok(run(v, ROWS)))).toEqual([[null, ['a', 'c', 'b', 'd']]]);
  });

  it('missing and null values go last by default, keeping source order, under asc and desc', () => {
    const rows = [{ id: 'a' }, { id: 'b', n: 2 }, { id: 'c', n: null }, { id: 'd', n: 1 }];
    expect(shape(ok(run({ source: 'things', order_by: [{ field: 'n' }] }, rows)))).toEqual([
      [null, ['d', 'b', 'a', 'c']],
    ]);
    expect(
      shape(ok(run({ source: 'things', order_by: [{ field: 'n', dir: 'desc' }] }, rows))),
    ).toEqual([[null, ['b', 'd', 'a', 'c']]]);
  });

  it('nulls first puts missing and null values first, whatever dir', () => {
    const rows = [{ id: 'a' }, { id: 'b', n: 2 }, { id: 'c', n: null }, { id: 'd', n: 1 }];
    const asc = { source: 'things', order_by: [{ field: 'n', nulls: 'first' }] };
    expect(shape(ok(run(asc, rows)))).toEqual([[null, ['a', 'c', 'd', 'b']]]);
    const desc = { source: 'things', order_by: [{ field: 'n', dir: 'desc', nulls: 'first' }] };
    expect(shape(ok(run(desc, rows)))).toEqual([[null, ['a', 'c', 'b', 'd']]]);
  });

  it('a dotted field sorts by a nested value', () => {
    const rows = [
      { id: 'a', meta: { rank: 2 } },
      { id: 'b', meta: { rank: 1 } },
    ];
    expect(shape(ok(run({ source: 'things', order_by: [{ field: 'meta.rank' }] }, rows)))).toEqual([
      [null, ['b', 'a']],
    ]);
  });

  it('an empty order_by keeps source order', () => {
    expect(shape(ok(run({ source: 'things', order_by: [] }, ROWS)))).toEqual([
      [null, ['a', 'b', 'c', 'd']],
    ]);
  });

  it('does not reorder or mutate the caller’s rows', () => {
    const rows = ROWS.map((r) => ({ ...r }));
    const before = JSON.stringify(rows);
    ok(run({ source: 'things', order_by: [{ field: 'n', dir: 'desc' }] }, rows));
    expect(JSON.stringify(rows)).toBe(before);
  });

  it('a scorer entry is no longer refused as unsupported (chunk 47, C26 call 4: phase 2 lifts it)', () => {
    const r = run({ source: 'things', order_by: [{ field: 'n' }, { scorer: 'relevance' }] }, ROWS);
    expect(r.ok ? 'ok' : r.error.code).not.toBe('unsupported-scorer');
  });
});

// ---- validation ----

describe('evaluateView: a View that fails validation is refused, never thrown (GAP-4, GAP-6)', () => {
  const cases: [string, unknown, string][] = [
    ['not an object (null)', null, ''],
    ['not an object (string)', 'loadout', ''],
    ['no source', { where: 'true' }, ''],
    ['a non-string source', { source: 3 }, '/source'],
    ['a non-string where', { source: 'things', where: true }, '/where'],
    ['a non-string group_by', { source: 'things', group_by: ['kind'] }, '/group_by'],
    [
      'an unknown group_mode',
      { source: 'things', group_by: 'kind', group_mode: 'all' },
      '/group_mode',
    ],
    ['order_by not a list', { source: 'things', order_by: { field: 'n' } }, '/order_by'],
    [
      'an entry with both field and scorer',
      { source: 'things', order_by: [{ field: 'n', scorer: 's' }] },
      '/order_by/0',
    ],
    ['an entry with neither', { source: 'things', order_by: [{ dir: 'asc' }] }, '/order_by/0'],
    ['an unknown dir', { source: 'things', order_by: [{ field: 'n', dir: 'up' }] }, '/order_by/0'],
    [
      'an unknown nulls',
      { source: 'things', order_by: [{ field: 'n', nulls: 'middle' }] },
      '/order_by/0',
    ],
  ];

  for (const [name, view, path] of cases) {
    it(`refuses ${name} with invalid-view`, () => {
      let r: ViewResult | undefined;
      expect(() => {
        r = run(view, ROWS);
      }).not.toThrow();
      const e = refused(r as ViewResult);
      expect(e.code).toBe('invalid-view');
      expect(e.path?.startsWith(path)).toBe(true);
      expect(e.message.length).toBeGreaterThan(0);
    });
  }
});

// ---- row sources and the loadout View over the demo fixture ----

const GOLDEN = join(ROOT, 'packages', 'core', 'goldens', 'resolve', 'kits-presets');
const TRIP = '2026-05-city-break';
const AT = Date.parse('2026-04-01T12:00:00Z');
const TZ = 'America/New_York';

function readTree(dir: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = prefix === '' ? name : `${prefix}/${name}`;
    if (statSync(full).isDirectory()) Object.assign(out, readTree(full, rel));
    else out[rel] = readFileSync(full, 'utf8');
  }
  return out;
}

let loaded: LoadOk;
let trip: ResolvedTrip;

beforeAll(async () => {
  const res = await load({
    builtin: readJson(join(ROOT, 'defaults', 'manifest.json')),
    mounts: [
      { root: '/catalog', source: memorySource(readTree(join(GOLDEN, 'catalog'))) },
      { root: '/~demo', source: memorySource(readTree(join(GOLDEN, '~demo'))) },
    ],
  });
  if (!res.ok) throw new Error(`the kits-presets fixture does not load: ${JSON.stringify(res)}`);
  loaded = res;
  trip = resolveTrip({ load: loaded, nowMs: AT, deviceZone: TZ }, TRIP);
});

const tripInput = (sources: Record<string, readonly Row[]>): ViewInput => ({
  sources,
  evaluator: tripEvaluator(loaded),
  scope: { ctx: tripTimeContext(loaded, TRIP, TZ), nowMs: AT },
});

describe('loadoutRows: the loadout row source (GAP-3)', () => {
  it('is one row per Loadout entry, in the resolver’s order, carrying its fields', () => {
    const rows = loadoutRows(trip);
    expect(rows.map((r) => r['role'])).toEqual(trip.derived.loadout.map((e) => e.role));
    expect(rows[4]).toEqual(
      expect.objectContaining({ role: 'charger', model: 'generic.charger-small', qty: 1 }),
    );
  });

  it('kit is the innermost kit of each via, de-duplicated, in via order', () => {
    const kit = Object.fromEntries(loadoutRows(trip).map((r) => [String(r['role']), r['kit']]));
    expect(kit).toEqual({
      phone: ['base'],
      toothbrush: ['toiletries'],
      toothpaste: ['toiletries'],
      earplugs: ['toiletries'],
      charger: ['base', 'clothes'],
      socks: ['base', 'clothes'],
      shirt: ['clothes'],
      hat: ['clothes'],
      'rain-jacket': ['cycle.a'],
      poncho: ['cycle.b'],
    });
  });
});

describe('viewSources: collections and the trip as row sources (GAP-2)', () => {
  it('every loaded collection is a source of {id, ...record} rows in record order', () => {
    const sources = viewSources(loaded);
    expect(sources['roles']?.slice(0, 2)).toEqual([
      { id: 'phone', name: 'Phone' },
      { id: 'toothbrush', name: 'Toothbrush' },
    ]);
    expect(sources['roles']).toHaveLength(14);
    expect(sources['kits']?.map((r) => r['id'])).toContain('toiletries');
  });

  it('with no trip there is no loadout source; with one, loadout is loadoutRows(trip)', () => {
    expect(viewSources(loaded)['loadout']).toBeUndefined();
    expect(viewSources(loaded, trip)['loadout']).toEqual(loadoutRows(trip));
  });

  it('a View over a collection source filters, sorts and groups its records', () => {
    const v = { source: 'roles', where: "row.id.startsWith('s')", order_by: [{ field: 'name' }] };
    const r = evaluateView(v, tripInput(viewSources(loaded)));
    expect(shape(ok(r))).toEqual([[null, ['shirt', 'socks', 'sunscreen', 'swimsuit']]]);
  });

  it('a View over the trip’s loadout can read the trip in its where', () => {
    const v = { source: 'loadout', where: "'US' in trip.countries && row.qty > 1" };
    const r = evaluateView(v, tripInput(viewSources(loaded, trip)));
    expect(ok(r)[0]?.items.map((i) => i['role'])).toEqual(['toothpaste', 'earplugs', 'socks']);
  });
});

// ---- the shipped loadout View ----

const LOADOUT_FILE = join(ROOT, 'defaults', 'views', 'loadout.json');
const loadoutDoc = (): Obj => readJson(LOADOUT_FILE);

describe('defaults/views/loadout.json (DESIGN §21 phase 1; GAP-7, GAP-8, GAP-9)', () => {
  it('is a views document with one loadout View: source loadout, grouped by kit', () => {
    const doc = loadoutDoc();
    expect(doc['$schema']).toBe('urn:trip:schema:views');
    expect(Object.keys(doc).filter((k) => k !== '$schema')).toEqual(['loadout']);
    expect(doc['loadout']).toEqual(expect.objectContaining({ source: 'loadout', group_by: 'kit' }));
  });

  it('is valid against schema/views.json', () => {
    const validate = createAjv().compile(readJson(join(ROOT, 'schema', 'views.json')));
    expect(validate(loadoutDoc()), JSON.stringify(validate.errors)).toBe(true);
  });

  it('over the demo fixture’s trip gives one section per kit, in packing order', () => {
    const r = evaluateView(loadoutDoc()['loadout'], tripInput(viewSources(loaded, trip)));
    const sections = ok(r).map((s) => [s.section, s.items.map((i) => i['role'])]);
    expect(sections).toEqual([
      ['base', ['phone', 'charger', 'socks']],
      ['toiletries', ['toothbrush', 'toothpaste', 'earplugs']],
      ['clothes', ['charger', 'socks', 'shirt', 'hat']],
      ['cycle.a', ['rain-jacket']],
      ['cycle.b', ['poncho']],
    ]);
  });

  it('keeps its order under the row sources’ declared time fields: loadout declares none, so no implicit dated-first key (chunk 47, C26 call 5)', () => {
    const fields = (core as unknown as Record<string, unknown>)['ROW_SOURCE_TIME_FIELDS'];
    if (typeof fields !== 'object' || fields === null) {
      throw new Error('@trip/core does not export ROW_SOURCE_TIME_FIELDS yet');
    }
    expect(Object.hasOwn(fields, 'things-to-do')).toBe(true);
    expect(Object.hasOwn(fields, 'loadout')).toBe(false);
    const r = evaluateView(loadoutDoc()['loadout'], {
      ...tripInput(viewSources(loaded, trip)),
      timeFields: fields,
    } as ViewInput);
    const sections = ok(r).map((s) => [s.section, s.items.map((i) => i['role'])]);
    expect(sections).toEqual([
      ['base', ['phone', 'charger', 'socks']],
      ['toiletries', ['toothbrush', 'toothpaste', 'earplugs']],
      ['clothes', ['charger', 'socks', 'shirt', 'hat']],
      ['cycle.a', ['rain-jacket']],
      ['cycle.b', ['poncho']],
    ]);
  });

  it('over a trip with no loadout source is refused with unknown-source, not thrown', () => {
    const r = evaluateView(loadoutDoc()['loadout'], tripInput(viewSources(loaded)));
    expect(refused(r).code).toBe('unknown-source');
  });
});

describe('schema/views.json types the View record (GAP-8)', () => {
  const validate = () => createAjv().compile(readJson(join(ROOT, 'schema', 'views.json')));
  const doc = (view: unknown): Obj => ({ $schema: 'urn:trip:schema:views', v: view });

  it('accepts a full phase-1 View and a scorer entry (phase 2 data stays valid)', () => {
    const v = validate();
    const full = {
      name: 'All',
      source: 'roles',
      where: 'true',
      group_by: 'kind',
      group_mode: 'first',
      order_by: [{ field: 'name', dir: 'desc', nulls: 'first' }, { scorer: 'relevance' }],
    };
    expect(v(doc(full)), JSON.stringify(v.errors)).toBe(true);
  });

  const bad: [string, unknown][] = [
    ['no source', { where: 'true' }],
    ['a non-string group_by', { source: 's', group_by: ['k'] }],
    ['an unknown group_mode', { source: 's', group_by: 'k', group_mode: 'all' }],
    ['order_by not a list', { source: 's', order_by: { field: 'n' } }],
    [
      'an entry with both field and scorer',
      { source: 's', order_by: [{ field: 'n', scorer: 'r' }] },
    ],
    ['an entry with neither', { source: 's', order_by: [{ dir: 'asc' }] }],
    ['an unknown dir', { source: 's', order_by: [{ field: 'n', dir: 'up' }] }],
    ['an unknown nulls', { source: 's', order_by: [{ field: 'n', nulls: 'middle' }] }],
  ];
  for (const [name, view] of bad) {
    it(`rejects ${name}`, () => {
      expect(validate()(doc(view))).toBe(false);
    });
  }
});
