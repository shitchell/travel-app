/**
 * The merge engine's properties (BUILD §5.6 "merging twice changes nothing, and layer order";
 * DESIGN §8; residue C4-01, C4-03, C4-04, C4-06, C4-09).
 *
 * Runs are deterministic (a fixed seed), so a failure reproduces.
 *
 * The idempotence domain is unrestricted: a `key-` naming an item the same layer adds back, and a
 * `key*` anchor on an item the same layer's `key@` moves, are both generated. C4-04 drops such a
 * removal and C4-06 runs the `key*` anchors and `key@` entries as one anchor-first pass, which is
 * what keeps those layers idempotent. Base lists may hold duplicate identities (C4-03), `w` mixes
 * scalar items in with its objects, `k` has a two-field identity whose second field is optional,
 * and the loose domain generates objects carrying none of their list's identity fields
 * (`no-identity`, C4-03). Some `key*` targets carry an identity that merging onto `{}` changes (a
 * null inside an object id, an operator beside a list id, a null id), since a patch is matched by
 * its merged identity (C4-04). Each `key*` or `key@` operand names an item once (C4-04), and
 * self-anchors (`reorder-cycle`, C4-05) are drawn rarely, so most layers still merge.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MergeError, merge, mergeLayers, resolvePresets } from './merge.js';

type Path = readonly string[];
type Json = unknown;
type Obj = Record<string, Json>;

const RUNS = { seed: 20261209, numRuns: 400 };

/** `w` lists are identified by `id`, `k` lists by `role` and `instance`; the rest hold strings. */
const identity = (path: Path): string[] | undefined => {
  const last = path.at(-1);
  if (last === 'w') return ['id'];
  if (last === 'k') return ['role', 'instance'];
  return undefined;
};
const opts = { identity };

const plain = { noNullPrototype: true } as const;

const ID = fc.constantFrom('a', 'b', 'c', 'd', 'e');
const WORD = fc.constantFrom('p', 'q', 'r', 's', 't');
const ROLE = fc.constantFrom('example.lamp', 'example.stove');
const INSTANCE = fc.constantFrom(1, 2);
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

/** A string list: duplicates allowed in a base (C4-03). */
const TAGS = fc.array(WORD, { maxLength: 4 });

/** The generators for one domain; `loose` lets objects lack every identity field. */
function domain(loose: boolean): { base: fc.Arbitrary<Obj>; layer: fc.Arbitrary<Obj> } {
  /** A generator that, in the loose domain, is now and then an id-less object instead. */
  const maybeLoose = <T>(gen: fc.Arbitrary<T>): fc.Arbitrary<T | Obj> =>
    loose
      ? fc.oneof(
          { arbitrary: gen, weight: 99 },
          { arbitrary: fc.constant<Obj>({ label: 'x' }), weight: 1 },
        )
      : gen;

  const W_OBJECT = fc.record(
    { id: ID, n: fc.integer({ min: 0, max: 3 }), t: TAGS },
    { requiredKeys: ['id'], ...plain },
  );
  /** A `w` item: mostly objects, some scalars (an identity list mixing scalars in). */
  const W_ITEM = maybeLoose(
    fc.oneof({ arbitrary: W_OBJECT, weight: 4 }, { arbitrary: ID, weight: 1 }),
  );
  /** Duplicate identities allowed (C4-03). */
  const W = fc.array(W_ITEM, { maxLength: 4 });

  const K_ITEM = maybeLoose(
    fc.record(
      { role: ROLE, instance: INSTANCE, n: fc.integer({ min: 0, max: 3 }) },
      { requiredKeys: ['role'], ...plain },
    ),
  );
  const K = fc.array(K_ITEM, { maxLength: 4 });

  /** A place holding the lists plus plain data: the root, and `nest` inside it. */
  const place = (depth: number): fc.Arbitrary<Obj> => {
    const lists = fc.record({ tags: TAGS, w: W, k: K }, { requiredKeys: [], ...plain });
    const data = fc.dictionary(KEY, PLAIN_VALUE, { maxKeys: 3, ...plain });
    const nest =
      depth > 0 ? fc.option(place(depth - 1), { nil: undefined }) : fc.constant(undefined);
    return fc.tuple(lists, data, nest).map(([l, d, n]) => ({
      ...d,
      ...l,
      ...(n === undefined ? {} : { nest: n }),
    }));
  };

  /** A reference to a `w` item: the bare `id` or an object carrying it (C4-03). */
  const W_REF = maybeLoose(
    fc.oneof(
      ID,
      ID.map((id): Obj => ({ id })),
    ),
  );
  /** A reference to a `k` item: an object carrying `role`, and `instance` or not. */
  const K_REF = maybeLoose(
    fc.record({ role: ROLE, instance: INSTANCE }, { requiredKeys: ['role'], ...plain }),
  );

  const anchorOf = (ref: fc.Arbitrary<Json>): fc.Arbitrary<Obj> =>
    fc.oneof(
      ref.map((r): Obj => ({ after: r })),
      ref.map((r): Obj => ({ before: r })),
    );
  const positionOf = (ref: fc.Arbitrary<Json>): fc.Arbitrary<Obj> =>
    fc.oneof(anchorOf(ref), fc.constant<Obj>({ first: true }), fc.constant<Obj>({ last: true }));

  /** No replace, `key`, `key=` or `key: null` (as a suffix to add to the list's name). */
  const replaceOf = (list: fc.Arbitrary<unknown[]>): fc.Arbitrary<Obj> =>
    fc.oneof(
      fc.constant<Obj>({}),
      list.map((l): Obj => ({ '': l })),
      list.map((l): Obj => ({ '=': l })),
      fc.constant<Obj>({ '': null }),
    );

  /** The six operators on the list `name`, from its generators. */
  const opsOf = (
    name: string,
    g: {
      list: fc.Arbitrary<unknown[]>;
      item: fc.Arbitrary<Json>;
      ref: fc.Arbitrary<Json>;
      /** A target: an identity object, as `key*` and `key@` entries carry. */
      target: fc.Arbitrary<Obj>;
      /** A `key*` target: `target`, or one whose identity changes when merged onto `{}`. */
      upsertTarget?: fc.Arbitrary<Obj>;
      patch: fc.Arbitrary<Obj>;
      /** A target's identity after it is merged onto `{}` (C4-04). */
      targetKey: (t: Obj) => string;
    },
  ): fc.Arbitrary<Obj> => {
    /** Whether a position names its own target, a one-item cycle (`reorder-cycle`, C4-05). */
    const isSelf = (t: Obj, position: Obj | undefined): boolean => {
      const ref = position?.['after'] ?? position?.['before'];
      if (ref === undefined) return false;
      const key =
        typeof ref === 'object' && ref !== null && !Array.isArray(ref)
          ? g.targetKey(ref as Obj)
          : JSON.stringify(ref);
      return key === g.targetKey(t);
    };
    /**
     * An entry that names its own target only now and then (1 draw in 20 skips the filter), so
     * self-anchors stay in the domain without making most layers throw.
     */
    const rarelySelf = <T extends [Obj, ...unknown[]]>(
      gen: fc.Arbitrary<T>,
      position: (entry: T) => Obj | undefined,
    ): fc.Arbitrary<T> =>
      fc.oneof(
        { arbitrary: gen.filter((e) => !isSelf(e[0], position(e))), weight: 19 },
        { arbitrary: gen, weight: 1 },
      );
    return fc
      .record(
        {
          replace: replaceOf(g.list),
          remove: fc.array(g.ref, { maxLength: 3 }),
          prepend: fc.array(g.item, { maxLength: 2 }),
          append: fc.array(g.item, { maxLength: 2 }),
          // One key* operand names each item once (C4-04): unique by merged identity.
          upsert: fc.uniqueArray(
            rarelySelf(
              fc.tuple(
                g.upsertTarget ?? g.target,
                g.patch,
                fc.option(anchorOf(g.ref), { nil: undefined }),
              ),
              (e) => e[2],
            ),
            { selector: ([t]) => g.targetKey(t), maxLength: 3 },
          ),
          reorder: fc.uniqueArray(
            rarelySelf(fc.tuple(g.target, positionOf(g.ref)), (e) => e[1]),
            { selector: ([t]) => g.targetKey(t), maxLength: 3 },
          ),
        },
        { requiredKeys: ['replace'], ...plain },
      )
      .map(({ replace, remove, prepend, append, upsert, reorder }): Obj => {
        const out: Obj = {};
        for (const [suffix, v] of Object.entries(replace)) out[`${name}${suffix}`] = v;
        if (remove !== undefined) out[`${name}-`] = remove;
        if (prepend !== undefined) out[`+${name}`] = prepend;
        if (append !== undefined) out[`${name}+`] = append;
        if (upsert !== undefined) {
          out[`${name}*`] = upsert.map(([t, p, anchor]) => ({ ...p, ...t, ...(anchor ?? {}) }));
        }
        if (reorder !== undefined) {
          out[`${name}@`] = reorder.map(([t, where]) => ({ ...t, ...where }));
        }
        return out;
      });
  };

  const W_TARGET = maybeLoose(ID.map((id): Obj => ({ id })));
  /**
   * A `key*` target whose raw identity differs from its merged one (review CR2-1): an object id
   * with a null inside, a list id with an operator beside it, and, in the loose domain, a null id
   * (merged, it carries no identity field: `no-identity`).
   */
  const W_UPSERT_TARGET = fc.oneof(
    { arbitrary: W_TARGET, weight: 12 },
    { arbitrary: ID.map((id): Obj => ({ id: { v: id, k: null } })), weight: 1 },
    { arbitrary: fc.constant<Obj>({ id: { k: null } }), weight: 1 },
    { arbitrary: ID.map((id): Obj => ({ id: [id], 'id+': ['b'] })), weight: 1 },
    ...(loose ? [{ arbitrary: fc.constant<Obj>({ id: null }), weight: 1 }] : []),
  );
  /** A `w` target's identity after merging onto `{}`, by hand (C4-04). */
  const wTargetKey = (t: Obj): string => {
    const id = t['id'];
    const more = t['id+'];
    if (Array.isArray(id) && Array.isArray(more)) {
      const list: unknown[] = id;
      const added: unknown[] = more;
      return JSON.stringify([...list, ...added.filter((x) => !list.includes(x))]);
    }
    if (typeof id === 'object' && id !== null && !Array.isArray(id)) {
      return JSON.stringify(Object.fromEntries(Object.entries(id).filter(([, v]) => v !== null)));
    }
    return JSON.stringify(id ?? null);
  };
  const W_OPS = opsOf('w', {
    list: W,
    item: W_ITEM,
    ref: W_REF,
    target: W_TARGET,
    upsertTarget: W_UPSERT_TARGET,
    patch: fc.record(
      {
        n: fc.oneof(fc.integer({ min: 0, max: 3 }), fc.constant(null)),
        't+': fc.array(WORD, { maxLength: 2 }),
      },
      { requiredKeys: [], ...plain },
    ),
    targetKey: wTargetKey,
  });
  const K_OPS = opsOf('k', {
    list: K,
    item: K_ITEM,
    ref: K_REF,
    target: K_REF,
    patch: fc.record(
      { n: fc.oneof(fc.integer({ min: 0, max: 3 }), fc.constant(null)) },
      { requiredKeys: [], ...plain },
    ),
    targetKey: (t) => JSON.stringify([t['role'] ?? null, t['instance'] ?? null]),
  });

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

  /** A layer: plain data, the list operators, and maybe a nested `nest` (or its delete). */
  const layerPlace = (depth: number): fc.Arbitrary<Obj> => {
    const data = fc.dictionary(KEY, LAYER_VALUE, { maxKeys: 3, ...plain });
    const nest =
      depth > 0
        ? fc.oneof(fc.constant(undefined), fc.constant(null), layerPlace(depth - 1))
        : fc.constant(undefined);
    return fc.tuple(data, TAG_OPS, W_OPS, K_OPS, nest).map(([d, t, wo, ko, n]) => ({
      ...d,
      ...t,
      ...wo,
      ...ko,
      ...(n === undefined ? {} : { nest: n }),
    }));
  };

  return { base: place(1), layer: layerPlace(1) };
}

const STRICT = domain(false);
const LOOSE = domain(true);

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

/** Runs the idempotence property over a domain; returns how often each outcome came up. */
function idempotence(d: {
  base: fc.Arbitrary<Obj>;
  layer: fc.Arbitrary<Obj>;
}): Map<string, number> {
  const outcomes = new Map<string, number>();
  fc.assert(
    fc.property(d.base, d.layer, (base, layer) => {
      const once = attempt(() => merge(base, layer, opts));
      const label = once.ok ? 'merged' : once.code;
      outcomes.set(label, (outcomes.get(label) ?? 0) + 1);
      if (!once.ok) return;
      expect(merge(once.value, layer, opts)).toEqual(once.value);
    }),
    RUNS,
  );
  return outcomes;
}

describe('merging is idempotent (BUILD §5.6; C4-03, C4-04, C4-06)', () => {
  it('merge(merge(b, L), L) deep-equals merge(b, L) whenever merge(b, L) does not throw, every object identified', () => {
    const outcomes = idempotence(STRICT);
    const seen = JSON.stringify([...outcomes]);
    // Not vacuous: a clear majority of generated layers merge.
    expect(outcomes.get('merged') ?? 0, seen).toBeGreaterThan(RUNS.numRuns * 0.75);
    expect(outcomes.has('no-identity'), seen).toBe(false);
  });

  it('the same, with objects that may carry none of their identity fields (no-identity)', () => {
    const outcomes = idempotence(LOOSE);
    const seen = JSON.stringify([...outcomes]);
    expect(outcomes.get('merged') ?? 0, seen).toBeGreaterThan(RUNS.numRuns / 2);
    // The id-less objects are generated and denied, not silently merged.
    expect(outcomes.get('no-identity') ?? 0, seen).toBeGreaterThan(0);
  });

  it('merge(x, x) deep-equals x for operator-free, null-free x', () => {
    fc.assert(
      fc.property(STRICT.base, (x) => {
        expect(merge(x, x, opts)).toEqual(x);
      }),
      RUNS,
    );
  });
});

/** The list (or data key) a layer key edits: its operator symbols stripped. */
const nameOf = (key: string): string => key.replace(/^\+/, '').replace(/[=+\-*@]$/, '');

/** A permutation of `0 … n-1`. */
const permutation = (n: number): fc.Arbitrary<number[]> =>
  fc.shuffledSubarray(
    Array.from({ length: n }, (_, i) => i),
    { minLength: n, maxLength: n },
  );

describe('layer order (BUILD §5.6; DESIGN §8; C4-01, C4-09)', () => {
  it('layers editing disjoint top-level keys give the same result in any order', () => {
    const CASE = fc
      .tuple(STRICT.base, fc.array(STRICT.layer, { minLength: 2, maxLength: 4 }))
      .map(([base, raw]) => {
        // Each top-level name belongs to the first layer that edits it.
        const claimed = new Set<string>();
        const layers = raw.map((layer) => {
          const mine = new Set<string>();
          const out: Obj = {};
          for (const [k, v] of Object.entries(layer)) {
            const name = nameOf(k);
            if (claimed.has(name)) continue;
            mine.add(name);
            out[k] = v;
          }
          for (const name of mine) claimed.add(name);
          return out;
        });
        return { base, layers };
      })
      .chain(({ base, layers }) =>
        fc.tuple(fc.constant(base), fc.constant(layers), permutation(layers.length)),
      );
    let merged = 0;
    fc.assert(
      fc.property(CASE, ([base, layers, order]) => {
        const fold = (ls: readonly Obj[]): Attempt =>
          attempt(() => ls.reduce<Json>((acc, l) => merge(acc, l, opts), base));
        const forward = fold(layers);
        const permuted = fold(order.map((i) => layers[i] as Obj));
        expect(permuted.ok).toBe(forward.ok);
        if (forward.ok && permuted.ok) {
          merged++;
          expect(permuted.value).toEqual(forward.value);
        }
      }),
      RUNS,
    );
    expect(merged).toBeGreaterThan(RUNS.numRuns / 2);
  });

  it("a scalar key set in several layers takes the last layer's value", () => {
    const SETS = fc.array(fc.tuple(STRICT.layer, fc.option(fc.integer(), { nil: undefined })), {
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

  it('resolvePresets over a permuted presets list: each scalar is the trip value, else the last preset setting it in the expanded order (C4-09)', () => {
    const SCALAR_KEYS = ['x', 'y', 'z'] as const;
    const names = Array.from({ length: 5 }, (_, i) => `example-p${String(i)}`);
    const VALUES = fc.record(
      { x: fc.integer(), y: fc.integer(), z: fc.integer() },
      { requiredKeys: [], ...plain },
    );
    /** A preset: some scalar keys, and `extends` naming only lower-numbered presets (no cycles). */
    const presetAt = (i: number): fc.Arbitrary<Obj> =>
      fc
        .tuple(
          VALUES,
          i === 0
            ? fc.constant(undefined)
            : fc.oneof(
                fc.constant(undefined),
                fc.constantFrom(...names.slice(0, i)),
                fc.shuffledSubarray(names.slice(0, i), { maxLength: Math.min(i, 2) }),
              ),
        )
        .map(([values, ext]): Obj => (ext === undefined ? values : { ...values, extends: ext }));
    const CASE = fc.tuple(
      fc.tuple(...names.map((_, i) => presetAt(i))),
      fc.shuffledSubarray(names, { minLength: 1 }),
      VALUES,
    );
    fc.assert(
      fc.property(CASE, ([list, listed, own]) => {
        const presets: Record<string, Obj> = {};
        list.forEach((p, i) => {
          presets[names[i] ?? ''] = p;
        });
        // The expanded order (C4-09): extends first, depth-first, each preset once.
        const order: string[] = [];
        const expand = (name: string): void => {
          if (order.includes(name)) return;
          const ext = presets[name]?.['extends'];
          const parents: unknown[] =
            typeof ext === 'string' ? [ext] : Array.isArray(ext) ? ext : [];
          for (const parent of parents) expand(String(parent));
          if (!order.includes(name)) order.push(name);
        };
        for (const name of listed) expand(name);
        const trip: Obj = { presets: listed, ...own };
        const out = resolvePresets(trip, presets, opts) as Obj;
        for (const key of SCALAR_KEYS) {
          const setting = order.filter((n) => Object.hasOwn(presets[n] ?? {}, key));
          const last = setting.at(-1);
          const fromPresets = last === undefined ? undefined : presets[last]?.[key];
          expect(out[key], key).toBe(Object.hasOwn(own, key) ? own[key] : fromPresets);
        }
        expect(Object.hasOwn(out, 'extends')).toBe(false);
      }),
      RUNS,
    );
  });
});
