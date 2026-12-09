/**
 * The merge engine's properties (BUILD §5.6 "merging twice changes nothing, and layer order";
 * DESIGN §8; residue C4-01, C4-04, C4-06, C4-09).
 *
 * Runs are deterministic (a fixed seed), so a failure reproduces.
 *
 * The idempotence domain is unrestricted: a `key-` naming an item the same layer adds back, and a
 * `key*` anchor on an item the same layer's `key@` moves, are both generated. C4-04 drops such a
 * removal and C4-06 runs the `key*` anchors and `key@` entries as one anchor-first pass, which is
 * what keeps those layers idempotent.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MergeError, merge, mergeLayers, resolvePresets } from './merge.js';

type Path = readonly string[];
type Json = unknown;
type Obj = Record<string, Json>;

const RUNS = { seed: 20261209, numRuns: 400 };

/** Lists named `w` hold objects identified by `id`; every other list holds strings. */
const identity = (path: Path): string[] | undefined => (path.at(-1) === 'w' ? ['id'] : undefined);
const opts = { identity };

const plain = { noNullPrototype: true } as const;

const ID = fc.constantFrom('a', 'b', 'c', 'd', 'e');
const WORD = fc.constantFrom('p', 'q', 'r', 's', 't');
/** Plain data keys: never an operator shape, never a list key the operators use. */
const KEY = fc.constantFrom('k1', 'k2', 'k3', 'size', 'note');
const SCALAR = fc.oneof(fc.string({ maxLength: 3 }), fc.integer({ min: -3, max: 3 }), fc.boolean());

/** Operator-free, null-free JSON. */
const { value: PLAIN_VALUE } = fc.letrec<{ value: Json; object: Obj }>((tie) => ({
  value: fc.oneof(
    { depthSize: 'small' },
    SCALAR,
    fc.array(SCALAR, { maxLength: 3 }),
    tie('object'),
  ),
  object: fc.dictionary(KEY, tie('value'), { maxKeys: 3, ...plain }),
}));

const TAGS = fc.uniqueArray(WORD, { maxLength: 4 });
const ITEM = fc.record(
  { id: ID, n: fc.integer({ min: 0, max: 3 }), t: TAGS },
  { requiredKeys: ['id'], ...plain },
);
const W = fc.uniqueArray(ITEM, { selector: (x) => x.id, maxLength: 4 });

/** A place holding the lists plus plain data: the root, and `nest` inside it. */
function place(depth: number): fc.Arbitrary<Obj> {
  const lists = fc.record({ tags: TAGS, w: W }, { requiredKeys: [], ...plain });
  const data = fc.dictionary(KEY, PLAIN_VALUE, { maxKeys: 3, ...plain });
  const nest = depth > 0 ? fc.option(place(depth - 1), { nil: undefined }) : fc.constant(undefined);
  return fc.tuple(lists, data, nest).map(([l, d, n]) => ({
    ...d,
    ...l,
    ...(n === undefined ? {} : { nest: n }),
  }));
}
const BASE = place(1);

/** A layer's plain-data part: scalars, nulls, scalar lists and nested objects. */
const { value: LAYER_VALUE } = fc.letrec<{ value: Json; object: Obj }>((tie) => ({
  value: fc.oneof(
    { depthSize: 'small' },
    SCALAR,
    fc.constant(null),
    fc.array(SCALAR, { maxLength: 3 }),
    tie('object'),
  ),
  object: fc.dictionary(KEY, tie('value'), { maxKeys: 3, ...plain }),
}));

/** A reference to a `w` item: the bare `id` or an object carrying it (C4-03). */
const REF = fc.oneof(
  ID,
  ID.map((id) => ({ id })),
);
const ANCHOR = fc.oneof(
  REF.map((r): Obj => ({ after: r })),
  REF.map((r): Obj => ({ before: r })),
);
const POSITION = fc.oneof(
  REF.map((r): Obj => ({ after: r })),
  REF.map((r): Obj => ({ before: r })),
  fc.constant<Obj>({ first: true }),
  fc.constant<Obj>({ last: true }),
);

const PATCH = fc.record(
  {
    id: ID,
    n: fc.oneof(fc.integer({ min: 0, max: 3 }), fc.constant(null)),
    't+': fc.array(WORD, { maxLength: 2 }),
    anchor: ANCHOR,
  },
  { requiredKeys: ['id'], ...plain },
);
const UPSERT = fc.uniqueArray(PATCH, { selector: (p) => p.id, maxLength: 3 });
const REORDER = fc
  .uniqueArray(fc.tuple(ID, POSITION), { selector: ([id]) => id, maxLength: 3 })
  .map((entries) => entries.map(([id, where]) => ({ id, ...where })));

/** No replace, `key`, `key=` or `key: null` (as a suffix to add to the list's name). */
const replaceOf = (list: fc.Arbitrary<unknown[]>): fc.Arbitrary<Obj> =>
  fc.oneof(
    fc.constant<Obj>({}),
    list.map((l): Obj => ({ '': l })),
    list.map((l): Obj => ({ '=': l })),
    fc.constant<Obj>({ '': null }),
  );

/** The string-list operators for `tags`. */
const TAG_OPS = fc
  .record(
    {
      replace: replaceOf(TAGS),
      remove: fc.array(WORD, { maxLength: 3 }),
      prepend: fc.array(WORD, { maxLength: 3 }),
      append: fc.array(WORD, { maxLength: 3 }),
    },
    { requiredKeys: ['replace'], ...plain },
  )
  .map(({ replace, remove, prepend, append }): Obj => {
    const out: Obj = {};
    for (const [suffix, v] of Object.entries(replace)) out[`tags${suffix}`] = v;
    if (remove !== undefined) out['tags-'] = remove;
    if (prepend !== undefined) out['+tags'] = prepend;
    if (append !== undefined) out['tags+'] = append;
    return out;
  });

/** The object-list operators for `w`. */
const W_OPS = fc
  .record(
    {
      replace: replaceOf(W),
      remove: fc.array(REF, { maxLength: 3 }),
      prepend: fc.array(ITEM, { maxLength: 2 }),
      append: fc.array(ITEM, { maxLength: 2 }),
      upsert: UPSERT,
      reorder: REORDER,
    },
    { requiredKeys: ['replace'], ...plain },
  )
  .map(({ replace, remove, prepend, append, upsert, reorder }): Obj => {
    const out: Obj = {};
    for (const [suffix, v] of Object.entries(replace)) out[`w${suffix}`] = v;
    if (remove !== undefined) out['w-'] = remove;
    if (prepend !== undefined) out['+w'] = prepend;
    if (append !== undefined) out['w+'] = append;
    if (upsert !== undefined) {
      out['w*'] = upsert.map(({ anchor, ...patch }) =>
        anchor === undefined ? patch : { ...patch, ...anchor },
      );
    }
    if (reorder !== undefined) out['w@'] = reorder;
    return out;
  });

/** A layer: plain data, the `tags` and `w` operators, and maybe a nested `nest` (or its delete). */
function layerPlace(depth: number): fc.Arbitrary<Obj> {
  const data = fc.dictionary(KEY, LAYER_VALUE, { maxKeys: 3, ...plain });
  const nest =
    depth > 0
      ? fc.oneof(fc.constant(undefined), fc.constant(null), layerPlace(depth - 1))
      : fc.constant(undefined);
  return fc.tuple(data, TAG_OPS, W_OPS, nest).map(([d, t, wo, n]) => ({
    ...d,
    ...t,
    ...wo,
    ...(n === undefined ? {} : { nest: n }),
  }));
}
const LAYER = layerPlace(1);

type Attempt = { ok: true; value: Json } | { ok: false; code: string };

/** `fn()`'s value, or the code of the `MergeError` it throws (anything else is thrown again). */
function attempt(fn: () => Json): Attempt {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    if (err instanceof MergeError) return { ok: false, code: err.code };
    throw err;
  }
}

describe('merging is idempotent (BUILD §5.6; C4-04, C4-06)', () => {
  it('merge(merge(b, L), L) deep-equals merge(b, L) whenever merge(b, L) does not throw', () => {
    let merged = 0;
    fc.assert(
      fc.property(BASE, LAYER, (base, layer) => {
        const once = attempt(() => merge(base, layer, opts));
        if (!once.ok) return;
        merged++;
        expect(merge(once.value, layer, opts)).toEqual(once.value);
      }),
      RUNS,
    );
    // Not vacuous: most generated layers merge.
    expect(merged).toBeGreaterThan(RUNS.numRuns / 2);
  });

  it('merge(x, x) deep-equals x for operator-free, null-free x', () => {
    fc.assert(
      fc.property(BASE, (x) => {
        expect(merge(x, x, opts)).toEqual(x);
      }),
      RUNS,
    );
  });
});

describe('layer order (BUILD §5.6; DESIGN §8; C4-01, C4-09)', () => {
  it('mergeLayers(Ls) equals the left fold from {}, error code included', () => {
    fc.assert(
      fc.property(fc.array(LAYER, { maxLength: 4 }), (layers) => {
        const fold = attempt(() => layers.reduce<Json>((acc, l) => merge(acc, l, opts), {}));
        expect(attempt(() => mergeLayers(layers, opts))).toEqual(fold);
      }),
      RUNS,
    );
  });

  it("a scalar key set in several layers takes the last layer's value", () => {
    const SETS = fc.array(fc.tuple(LAYER, fc.option(fc.integer(), { nil: undefined })), {
      minLength: 1,
      maxLength: 5,
    });
    let checked = 0;
    fc.assert(
      fc.property(SETS, (pairs) => {
        const layers = pairs.map(([l, v]) => (v === undefined ? l : { ...l, winner: v }));
        const res = attempt(() => mergeLayers(layers, opts));
        if (!res.ok) return;
        checked++;
        const set = pairs.map(([, v]) => v).filter((v) => v !== undefined);
        expect((res.value as Obj)['winner']).toBe(set.at(-1));
      }),
      RUNS,
    );
    expect(checked).toBeGreaterThan(RUNS.numRuns / 4);
  });

  it("resolvePresets applies presets left to right with the trip last: the trip's scalar wins, else the later preset's", () => {
    const VALUES = fc.array(fc.option(fc.integer(), { nil: undefined }), {
      minLength: 1,
      maxLength: 4,
    });
    fc.assert(
      fc.property(VALUES, fc.option(fc.integer(), { nil: undefined }), (values, mine) => {
        const names = values.map((_, i) => `example-p${String(i)}`);
        const presets: Record<string, Obj> = {};
        values.forEach((v, i) => {
          presets[`example-p${String(i)}`] =
            v === undefined ? { other: i } : { level: v, other: i };
        });
        const trip: Obj = { presets: names, ...(mine === undefined ? {} : { level: mine }) };
        const out = resolvePresets(trip, presets, opts) as Obj;
        expect(out['level']).toBe(mine ?? values.filter((v) => v !== undefined).at(-1));
        expect(out['other']).toBe(values.length - 1);
        expect(out['presets']).toEqual(names);
      }),
      RUNS,
    );
  });
});
