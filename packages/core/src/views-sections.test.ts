/**
 * Views phase 2: sections, scorers and undated-last (chunk 47, plan-v0.2 C26; spec
 * `.ai/reports/47-stuff-to-do-spec.md` calls 1, 4, 5; DESIGN-v25 §15.2 "Views, scorers, sections,
 * templates: who owns what", §15.4; the spiked `relevance` from DESIGN-v3 §Stuff To Do; residue
 * R7-05). Plain synthetic rows only; the `things-to-do` source and the shipped `now` View over a
 * real load are in `things-to-do.test.ts`.
 *
 * Contract this file pins where the spec leaves a signature open (the implementer records it):
 * - `ViewInput.scorers`: scorer records by id, as the `scorers` collection holds them (here: every
 *   `defaults/scorers/*.json` record). The record shape is the implementer's; these tests only
 *   name a scorer in `order_by` and read the order it gives.
 * - `ViewInput.timeFields`: row-source name → the field naming its rows' time (DESIGN §15.2
 *   `registerRowSource(…, {timeField})`). A source with no entry declares no time field.
 * - A View's `sections: [{id, label, where}]` give result sections `{section: <id>, items}` in
 *   section order (an empty one may be present or omitted), then one trailing `{section: null}`
 *   holding the rows that pass the View's `where` and match no section (call 1).
 * - Placement is first match: a row shows in the first section whose `where` holds, only (call 1).
 * - Under `params.undated_last` (default true, also when the View declares no params) rows with a
 *   time sort before rows without, ahead of every `order_by` key (call 5).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { createEvaluator } from './index.js';
import type { CelScope } from './index.js';

type Obj = Record<string, unknown>;
type Row = Obj;

interface Section {
  section: unknown;
  label?: unknown;
  items: Row[];
}
type Result =
  { ok: true; sections: Section[] } | { ok: false; error: { code: string; path?: string } };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** A core export by name, or a clear failure while it doesn't exist yet. */
function exported(name: string): (...args: unknown[]) => unknown {
  const fn = (core as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`@trip/core does not export ${name} yet`);
  return fn as (...args: unknown[]) => unknown;
}

/** Every record of `defaults/scorers/*.json`, by id. */
function shippedScorers(): Record<string, Obj> {
  const dir = join(ROOT, 'defaults', 'scorers');
  const out: Record<string, Obj> = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const doc = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Obj;
    for (const [id, rec] of Object.entries(doc)) if (id !== '$schema') out[id] = rec as Obj;
  }
  return out;
}

const SCOPE: Omit<CelScope, 'vars'> = {
  ctx: {
    trip: { id: 't', start: '2026-07-10', end: '2026-07-14', legs: [] },
    locations: {},
    deviceZone: 'UTC',
  },
  nowMs: Date.parse('2026-07-01T00:00:00Z'),
};

function run(
  view: unknown,
  rows: readonly Row[],
  opts: { timeFields?: Record<string, string>; params?: Obj } = {},
): Result {
  return exported('evaluateView')(view, {
    sources: { things: rows },
    evaluator: createEvaluator(),
    scope: SCOPE,
    scorers: shippedScorers(),
    timeFields: opts.timeFields ?? {},
    ...(opts.params === undefined ? {} : { params: opts.params }),
  }) as Result;
}

function ok(r: Result): Section[] {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
  return r.sections;
}

/** `[[section, [ids]]]`, empty sections dropped (whether they are kept is the implementer's). */
const shape = (sections: Section[]): [unknown, unknown[]][] =>
  sections.filter((s) => s.items.length > 0).map((s) => [s.section, s.items.map((i) => i['id'])]);

const ids = (r: Result): unknown[] => ok(r).flatMap((s) => s.items.map((i) => i['id']));

// ---------- sections (call 1) ----------

const TWO = [
  { id: 'small', label: 'Small', where: 'row.n < 5.0' },
  { id: 'medium', label: 'Medium', where: 'row.n < 10.0' },
];

describe('sections: first-match placement and the trailing null section (call 1)', () => {
  it('a row matching two sections shows in the first only', () => {
    const rows = [{ id: 'one', n: 1 }];
    const s = ok(run({ source: 'things', sections: TWO }, rows));
    expect(shape(s)).toEqual([['small', ['one']]]);
    expect(ids({ ok: true, sections: s })).toEqual(['one']);
  });

  it('sections come in the View’s order, each holding the rows its where keeps and no earlier one did', () => {
    const rows = [
      { id: 'a', n: 7 },
      { id: 'b', n: 2 },
      { id: 'c', n: 9 },
    ];
    expect(shape(ok(run({ source: 'things', sections: TWO }, rows)))).toEqual([
      ['small', ['b']],
      ['medium', ['a', 'c']],
    ]);
  });

  it('a row that passes the View’s where but matches no section lands in a trailing section: null', () => {
    const rows = [
      { id: 'big', n: 50 },
      { id: 'tiny', n: 1 },
    ];
    const s = ok(run({ source: 'things', sections: TWO }, rows));
    expect(shape(s)).toEqual([
      ['small', ['tiny']],
      [null, ['big']],
    ]);
    expect(s.at(-1)?.section).toBeNull();
  });

  it('with every row placed there is no null section holding rows', () => {
    const rows = [{ id: 'tiny', n: 1 }];
    const s = ok(run({ source: 'things', sections: TWO }, rows));
    expect(s.filter((x) => x.section === null && x.items.length > 0)).toEqual([]);
  });

  it('a row the View’s where drops is in no section, not in the null one', () => {
    const v = { source: 'things', where: 'row.n > 0.0', sections: TWO };
    const rows = [
      { id: 'gone', n: -1 },
      { id: 'kept', n: 3 },
    ];
    expect(shape(ok(run(v, rows)))).toEqual([['small', ['kept']]]);
  });

  it('a section where reads the View’s params, and a param value overrides its default', () => {
    const v = {
      source: 'things',
      params: { limit: 2.0 },
      sections: [{ id: 'near', label: 'Near', where: 'row.d < params.limit' }],
    };
    const rows = [
      { id: 'x', d: 1.5 },
      { id: 'y', d: 2.5 },
    ];
    expect(shape(ok(run(v, rows)))).toEqual([
      ['near', ['x']],
      [null, ['y']],
    ]);
    expect(shape(ok(run(v, rows, { params: { limit: 3 } })))).toEqual([['near', ['x', 'y']]]);
  });

  it('within a section rows keep the View’s order', () => {
    const v = { source: 'things', order_by: [{ field: 'n', dir: 'desc' }], sections: TWO };
    const rows = [
      { id: 'a', n: 1 },
      { id: 'b', n: 4 },
      { id: 'c', n: 3 },
    ];
    expect(shape(ok(run(v, rows)))).toEqual([['small', ['b', 'c', 'a']]]);
  });

  it('property: every kept row appears exactly once, in the first section whose where holds, or in null', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: -5, max: 20 }), { maxLength: 25 }), (ns) => {
        const rows = ns.map((n, i) => ({ id: `r${String(i)}`, n }));
        const s = ok(run({ source: 'things', sections: TWO }, rows));
        const placed = s.flatMap((sec) =>
          sec.items.map((r): [unknown, number] => [sec.section, r['n'] as number]),
        );
        expect(placed).toHaveLength(rows.length);
        expect(new Set(s.flatMap((sec) => sec.items.map((r) => r['id']))).size).toBe(rows.length);
        for (const [section, n] of placed) {
          expect(section).toBe(n < 5 ? 'small' : n < 10 ? 'medium' : null);
        }
        const order = s.filter((x) => x.items.length > 0).map((x) => x.section);
        expect(order).toEqual(['small', 'medium', null].filter((x) => order.includes(x)));
      }),
      { numRuns: 60 },
    );
  });
});

// ---------- scorers (call 4) ----------

/** The spiked relevance (DESIGN-v3), kind `event` → `scheduled`, a null field contributes 0. */
function relevance(r: Row): number {
  const num = (k: string): number | null => {
    const v = r[k];
    return typeof v === 'number' ? v : null;
  };
  const due = num('due_hours');
  const dist = num('distance_km');
  const starts = num('starts_hours');
  return (
    (due !== null && due < 24 ? 50 : 0) +
    (dist === null ? 0 : dist < 1 ? 30 : dist < 5 ? 15 : 0) +
    (num('priority') ?? 0) * 10 +
    (r['kind'] === 'scheduled' && starts !== null && starts < 3 ? 40 : 0)
  );
}

const by = (scorer: string): Obj => ({ source: 'things', order_by: [{ scorer }] });

describe('defaults/scorers: relevance, time, distance, priority (call 4)', () => {
  it('ships exactly the four scorers, valid against schema/scorers.json', () => {
    const scorers = shippedScorers();
    expect(Object.keys(scorers).sort()).toEqual(['distance', 'priority', 'relevance', 'time']);
    const validate = core
      .createAjv()
      .compile(JSON.parse(readFileSync(join(ROOT, 'schema', 'scorers.json'), 'utf8')) as Obj);
    for (const f of readdirSync(join(ROOT, 'defaults', 'scorers'))) {
      const doc = JSON.parse(readFileSync(join(ROOT, 'defaults', 'scorers', f), 'utf8')) as Obj;
      expect(validate(doc), `${f}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
  });

  it('a scorer entry is evaluated, no longer refused', () => {
    const r = run(by('relevance'), [{ id: 'a', kind: 'task' }]);
    expect(r.ok).toBe(true);
  });

  it('relevance: higher scores first (the spiked expression, kind scheduled)', () => {
    const rows = [
      { id: 'e', kind: 'task', due_hours: 30, priority: 0 }, // 0
      { id: 'c', kind: 'optional', distance_km: 3, priority: 0 }, // 15
      { id: 'a', kind: 'task', due_hours: 10, priority: 0 }, // 50
      { id: 'd', kind: 'optional', priority: 2 }, // 20
      { id: 'b', kind: 'scheduled', starts_hours: 1, distance_km: 0.5, priority: 1 }, // 80
    ];
    expect(ids(run(by('relevance'), rows))).toEqual(['b', 'a', 'd', 'c', 'e']);
  });

  it('relevance: the scheduled bonus needs kind scheduled (an optional row starting soon gets none)', () => {
    const rows = [
      { id: 'opt', kind: 'optional', starts_hours: 1, priority: 0 }, // 0
      { id: 'pri', kind: 'optional', priority: 1 }, // 10
      { id: 'sch', kind: 'scheduled', starts_hours: 1, priority: 0 }, // 40
    ];
    expect(ids(run(by('relevance'), rows))).toEqual(['sch', 'pri', 'opt']);
  });

  it('relevance never yields null: a row with every field null scores 0 and sorts above a negative score', () => {
    const rows = [
      { id: 'neg', kind: 'task', due_hours: 100, distance_km: 50, priority: -1 }, // -10
      {
        id: 'nulls',
        kind: 'optional',
        due_hours: null,
        starts_hours: null,
        distance_km: null,
        priority: null,
      }, // 0
      { id: 'pos', kind: 'optional', priority: 1 }, // 10
    ];
    const r = run(by('relevance'), rows);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(ids(r)).toEqual(['pos', 'nulls', 'neg']);
  });

  it('property: relevance orders rows by the spiked score, highest first, nulls counting 0', () => {
    const maybe = (arb: fc.Arbitrary<number>): fc.Arbitrary<number | null> =>
      fc.option(arb, { nil: null });
    const row = fc.record({
      kind: fc.constantFrom('task', 'scheduled', 'optional'),
      due_hours: maybe(fc.integer({ min: -48, max: 200 })),
      starts_hours: maybe(fc.integer({ min: -5, max: 100 })),
      distance_km: maybe(fc.double({ min: 0, max: 20, noNaN: true })),
      priority: maybe(fc.integer({ min: -2, max: 5 })),
    });
    fc.assert(
      fc.property(fc.array(row, { maxLength: 15 }), (raw) => {
        const rows = raw.map((r, i) => ({ id: `r${String(i)}`, ...r }));
        const r = run(by('relevance'), rows);
        expect(r.ok).toBe(true);
        const out = ok(r).flatMap((s) => s.items);
        expect(out).toHaveLength(rows.length);
        const scores = out.map(relevance);
        for (let i = 1; i < scores.length; i++) {
          expect(scores[i - 1]).toBeGreaterThanOrEqual(scores[i] as number);
        }
      }),
      { numRuns: 60 },
    );
  });

  it('time: ascending by the row’s time (soonest first)', () => {
    const rows = [
      { id: 'p', at: '2026-07-01T05:00:00Z', starts_hours: 5, due_hours: 5 },
      { id: 'q', at: '2026-07-01T01:00:00Z', starts_hours: 1, due_hours: 1 },
      { id: 'r', at: '2026-07-01T03:00:00Z', starts_hours: 3, due_hours: 3 },
    ];
    expect(ids(run(by('time'), rows, { timeFields: { things: 'at' } }))).toEqual(['q', 'r', 'p']);
  });

  it('distance: ascending by distance_km (nearest first)', () => {
    const rows = [
      { id: 'far', distance_km: 3 },
      { id: 'near', distance_km: 0.5 },
      { id: 'mid', distance_km: 1.2 },
    ];
    expect(ids(run(by('distance'), rows))).toEqual(['near', 'mid', 'far']);
  });

  it('priority: descending by priority (highest first)', () => {
    const rows = [
      { id: 'one', priority: 1 },
      { id: 'three', priority: 3 },
      { id: 'two', priority: 2 },
    ];
    expect(ids(run(by('priority'), rows))).toEqual(['three', 'two', 'one']);
  });

  it('an order_by scorer not among the scorers is refused at its path, never thrown', () => {
    let r: Result | undefined;
    expect(() => {
      r = run({ source: 'things', order_by: [{ field: 'n' }, { scorer: 'no-such' }] }, []);
    }).not.toThrow();
    expect(r?.ok).toBe(false);
    if (r !== undefined && !r.ok) expect(r.error.path).toBe('/order_by/1');
  });
});

// ---------- undated last (call 5) ----------

const AT = { things: 'at' };
/** Undated, but the top score under relevance (80) and the nearest. */
const UNDATED = { id: 'undated', kind: 'optional', distance_km: 0.2, priority: 5, n: 1 };
/** Dated, scoring 0 under relevance and farther. */
const DATED = {
  id: 'dated',
  kind: 'optional',
  at: '2026-07-02T10:00:00Z',
  starts_hours: 34,
  distance_km: 4.5,
  priority: -1.5,
  n: 2,
};

describe('undated last: one implicit dated-first key ahead of every order_by (call 5)', () => {
  it('under relevance a dated row precedes an undated one that outscores it', () => {
    expect(ids(run(by('relevance'), [UNDATED, DATED], { timeFields: AT }))).toEqual([
      'dated',
      'undated',
    ]);
  });

  it('under distance a dated row precedes a nearer undated one', () => {
    expect(ids(run(by('distance'), [UNDATED, DATED], { timeFields: AT }))).toEqual([
      'dated',
      'undated',
    ]);
  });

  it('under a field key too (n asc would put undated first)', () => {
    const v = { source: 'things', order_by: [{ field: 'n' }] };
    expect(ids(run(v, [UNDATED, DATED], { timeFields: AT }))).toEqual(['dated', 'undated']);
  });

  it('holds with no order_by at all (source order would put undated first)', () => {
    expect(ids(run({ source: 'things' }, [UNDATED, DATED], { timeFields: AT }))).toEqual([
      'dated',
      'undated',
    ]);
  });

  it('params.undated_last false drops the key: the scorer alone orders', () => {
    const v = { ...by('relevance'), params: { undated_last: false } };
    expect(ids(run(v, [DATED, UNDATED], { timeFields: AT }))).toEqual(['undated', 'dated']);
  });

  it('a param value false overrides the View’s default true', () => {
    const v = { ...by('relevance'), params: { undated_last: true } };
    expect(
      ids(run(v, [DATED, UNDATED], { timeFields: AT, params: { undated_last: false } })),
    ).toEqual(['undated', 'dated']);
  });

  it('a source with no declared time field gets no implicit key', () => {
    expect(ids(run(by('relevance'), [DATED, UNDATED], { timeFields: {} }))).toEqual([
      'undated',
      'dated',
    ]);
  });

  it('it holds inside each section', () => {
    const v = {
      ...by('relevance'),
      sections: [{ id: 'all', label: 'All', where: 'true' }],
    };
    expect(shape(ok(run(v, [UNDATED, DATED], { timeFields: AT })))).toEqual([
      ['all', ['dated', 'undated']],
    ]);
  });

  it('property: under any of the four scorers no dated row follows an undated one', () => {
    const row = fc.record({
      dated: fc.boolean(),
      kind: fc.constantFrom('task', 'scheduled', 'optional'),
      hours: fc.integer({ min: -10, max: 100 }),
      distance_km: fc.option(fc.double({ min: 0, max: 20, noNaN: true }), { nil: null }),
      priority: fc.option(fc.integer({ min: -2, max: 5 }), { nil: null }),
    });
    fc.assert(
      fc.property(
        fc.constantFrom('relevance', 'time', 'distance', 'priority'),
        fc.array(row, { maxLength: 15 }),
        (scorer, raw) => {
          const rows = raw.map((r, i) => ({
            id: `r${String(i)}`,
            kind: r.kind,
            distance_km: r.distance_km,
            priority: r.priority,
            at: r.dated ? new Date(SCOPE.nowMs + r.hours * 3_600_000).toISOString() : null,
            starts_hours: r.dated ? r.hours : null,
            due_hours: r.dated && r.kind === 'task' ? r.hours : null,
          }));
          const out = ok(run(by(scorer), rows, { timeFields: AT })).flatMap((s) => s.items);
          expect(out).toHaveLength(rows.length);
          const dated = out.map((r) => r['at'] !== null);
          const firstUndated = dated.indexOf(false);
          if (firstUndated >= 0) expect(dated.slice(firstUndated)).not.toContain(true);
        },
      ),
      { numRuns: 60 },
    );
  });
});
