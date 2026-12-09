/**
 * The §8 merge engine (plan v0.1 C4; DESIGN §8, §15 layout; design:D71, design:D72, design:D144;
 * residue C4-01, C4-03 to C4-08).
 *
 * Shapes pinned here, from the residue:
 * - `merge(base, layer, opts?)` returns a new value; `mergeLayers(layers, opts?)` is the left fold
 *   from `{}` (C4-01).
 * - `opts.identity(path)` gives a list's identity fields; `path` is property names from the merge
 *   root with array levels left out (C4-01). `opts.onNotice({code, path, message})` gets the
 *   non-fatal notices `missing-target` and `missing-anchor` (C4-05).
 * - Denials throw `MergeError` with `code` and `path`, a JSON pointer into the layer (C4-07). An
 *   error about one operand item may point at the item (`/w*` then `/0`) or at its key (`/w*`):
 *   both are accepted, since the residue does not say which.
 * - `registerMergeOp({name, affix, symbol, rank, apply})` returns a remover; built-in ranks are
 *   `=` 0, `-` 10, prefix `+` 20, suffix `+` 30, `*` 40, `@` 50 (C4-08).
 */
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { MergeError, merge, mergeLayers, registerMergeOp } from './merge.js';

type Path = readonly string[];
type Identity = (path: Path) => string[] | undefined;
interface Notice {
  code: string;
  path: string;
  message: string;
}

/** Every object list is identified by `id` (DESIGN §15's widget lists). */
const byId: { identity: Identity } = { identity: () => ['id'] };

/** Options with an identity (default `byId`'s) and a notice collector. */
function watched(identity: Identity = byId.identity): {
  notices: Notice[];
  opts: { identity: Identity; onNotice: (n: Notice) => void };
} {
  const notices: Notice[] = [];
  return { notices, opts: { identity, onNotice: (n) => notices.push(n) } };
}

/** The `MergeError` `fn` throws; fails the test when it throws nothing or something else. */
function denial(fn: () => unknown): MergeError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(MergeError);
    expect(err).toBeInstanceOf(Error);
    return err as MergeError;
  }
  throw new Error('expected a MergeError, but nothing was thrown');
}

/** The `id`s of `value[key]`, a list of objects. */
const idsAt = (value: unknown, key: string): unknown[] =>
  ((value as Record<string, { id: unknown }[]>)[key] ?? []).map((x) => x.id);
const w = (...names: string[]): { id: string }[] => names.map((id) => ({ id }));

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

describe('exports (C4-01, C4-08)', () => {
  it('merge, mergeLayers, MergeError and registerMergeOp are re-exported from the package index', () => {
    const api = core as unknown as Record<string, unknown>;
    expect(api['merge']).toBe(merge);
    expect(api['mergeLayers']).toBe(mergeLayers);
    expect(api['MergeError']).toBe(MergeError);
    expect(api['registerMergeOp']).toBe(registerMergeOp);
  });
});

describe('objects and scalars (DESIGN §8 rows 1-3)', () => {
  it('object + object merges recursively, at every depth', () => {
    const base = { a: 1, o: { x: 1, deep: { p: 1, q: 2 } } };
    const layer = { b: 2, o: { y: 2, deep: { q: 3, r: 4 } } };
    expect(merge(base, layer)).toEqual({
      a: 1,
      b: 2,
      o: { x: 1, y: 2, deep: { p: 1, q: 3, r: 4 } },
    });
  });

  it('a scalar on the right replaces a scalar', () => {
    expect(merge({ a: 1, b: true }, { a: 'x', b: false })).toEqual({ a: 'x', b: false });
  });

  it('a scalar on the right replaces an object', () => {
    expect(merge({ a: { b: 1 } }, { a: 2 })).toEqual({ a: 2 });
  });

  it('an object on the right replaces a scalar, merged onto {} so its nulls and operators are processed (C4-07)', () => {
    expect(merge({ a: 2 }, { a: { b: 1, c: null, 'tags+': ['x'] } })).toEqual({
      a: { b: 1, tags: ['x'] },
    });
  });

  it('null deletes a top-level key', () => {
    const out = merge({ a: 1, b: 2 }, { a: null }) as Record<string, unknown>;
    expect(out).toEqual({ b: 2 });
    expect(Object.hasOwn(out, 'a')).toBe(false);
  });

  it('null deletes a nested key', () => {
    expect(merge({ o: { x: 1, y: 2 } }, { o: { x: null } })).toEqual({ o: { y: 2 } });
  });

  it('null on an absent key leaves it absent, not stored as null', () => {
    const out = merge({ a: 1 }, { b: null, o: { c: null } }) as Record<string, unknown>;
    expect(out).toEqual({ a: 1, o: {} });
    expect(Object.hasOwn(out, 'b')).toBe(false);
  });
});

describe('list replace: key and key= (DESIGN §8)', () => {
  it('a plain list key replaces the list', () => {
    expect(merge({ tags: ['a', 'b'] }, { tags: ['c'] })).toEqual({ tags: ['c'] });
  });

  it('key= replaces the list explicitly and stores it under the plain key', () => {
    expect(merge({ tags: ['a', 'b'] }, { 'tags=': ['c'] })).toEqual({ tags: ['c'] });
  });

  it('key= with null deletes the key, like key: null (C4-04)', () => {
    const out = merge({ tags: ['a'], k: 1 }, { 'tags=': null }) as Record<string, unknown>;
    expect(out).toEqual({ k: 1 });
    expect(Object.hasOwn(out, 'tags')).toBe(false);
  });

  it('a replaced list stores its items verbatim, nulls inside items included (C4-07)', () => {
    expect(merge({}, { w: [{ id: 'a', due: null }] }, byId)).toEqual({
      w: [{ id: 'a', due: null }],
    });
  });
});

describe('key+ append, deduped by identity (DESIGN §8; C4-03, C4-04)', () => {
  it('appends strings not already present, in operand order', () => {
    expect(merge({ tags: ['a', 'b'] }, { 'tags+': ['b', 'c', 'd'] })).toEqual({
      tags: ['a', 'b', 'c', 'd'],
    });
  });

  it('skips an item appearing earlier in the same operand', () => {
    expect(merge({ tags: ['a'] }, { 'tags+': ['c', 'c', 'a'] })).toEqual({ tags: ['a', 'c'] });
  });

  it('numbers and booleans are identified by value with type: 1 is not "1", true is not "true"', () => {
    expect(merge({ v: [1, true] }, { 'v+': ['1', 1, 'true', true, 2] })).toEqual({
      v: [1, true, '1', 'true', 2],
    });
  });

  it('objects are deduped by the declared identity, and the existing item is kept unchanged', () => {
    const out = merge(
      { w: [{ id: 'a', n: 1 }] },
      {
        'w+': [
          { id: 'a', n: 2 },
          { id: 'b', n: 3 },
          { id: 'b', n: 9 },
        ],
      },
      byId,
    );
    expect(out).toEqual({
      w: [
        { id: 'a', n: 1 },
        { id: 'b', n: 3 },
      ],
    });
  });

  it('a multi-field identity matches only when every field matches', () => {
    const kit = { identity: (): string[] => ['role', 'instance'] };
    const out = merge(
      { items: [{ role: 'example.lamp', instance: 1 }] },
      {
        'items+': [
          { role: 'example.lamp', instance: 1, note: 'dup' },
          { role: 'example.lamp', instance: 2 },
        ],
      },
      kit,
    );
    expect(out).toEqual({
      items: [
        { role: 'example.lamp', instance: 1 },
        { role: 'example.lamp', instance: 2 },
      ],
    });
  });

  it('on an absent list, starts from []', () => {
    expect(merge({}, { 'tags+': ['a'] })).toEqual({ tags: ['a'] });
  });

  it('appended items keep nulls inside them as data (C4-07)', () => {
    expect(merge({ w: [] }, { 'w+': [{ id: 'a', due: null }] }, byId)).toEqual({
      w: [{ id: 'a', due: null }],
    });
  });
});

describe('key- remove by identity (DESIGN §8; C4-03, C4-05)', () => {
  it('removes a string by its value', () => {
    expect(merge({ tags: ['a', 'b', 'c'] }, { 'tags-': ['b'] })).toEqual({ tags: ['a', 'c'] });
  });

  it('removes an object by a bare value when the identity has one field', () => {
    expect(merge({ w: w('a', 'b') }, { 'w-': ['a'] }, byId)).toEqual({ w: w('b') });
  });

  it('removes an object by an object reference carrying the identity fields', () => {
    expect(merge({ w: w('a', 'b') }, { 'w-': [{ id: 'b' }] }, byId)).toEqual({ w: w('a') });
  });

  it('removes by a multi-field identity, a missing field counting as null', () => {
    const kit = { identity: (): string[] => ['role', 'instance'] };
    const base = {
      items: [
        { role: 'example.lamp' },
        { role: 'example.lamp', instance: 2 },
        { role: 'example.stove', instance: 2 },
      ],
    };
    const out = merge(
      base,
      { 'items-': [{ role: 'example.lamp' }, { role: 'example.stove', instance: 2 }] },
      kit,
    );
    expect(out).toEqual({ items: [{ role: 'example.lamp', instance: 2 }] });
  });

  it('a target not in the list skips that entry with a missing-target notice', () => {
    const { notices, opts } = watched();
    expect(merge({ tags: ['a'] }, { 'tags-': ['zz', 'a'] }, opts)).toEqual({ tags: [] });
    expect(notices.map((n) => n.code)).toEqual(['missing-target']);
    expect(typeof notices[0]?.message).toBe('string');
  });

  it('on an absent list, leaves the key absent', () => {
    const out = merge({ a: 1 }, { 'tags-': ['a'] }) as Record<string, unknown>;
    expect(Object.hasOwn(out, 'tags')).toBe(false);
  });
});

describe('+key prepend, deduped (DESIGN §8; C4-04)', () => {
  it('prepends items in operand order', () => {
    expect(merge({ tags: ['b'] }, { '+tags': ['x', 'y'] })).toEqual({ tags: ['x', 'y', 'b'] });
  });

  it('skips items already present or earlier in the operand', () => {
    expect(merge({ tags: ['b'] }, { '+tags': ['a', 'b', 'a'] })).toEqual({ tags: ['a', 'b'] });
  });

  it('dedupes objects by the declared identity, keeping the existing item', () => {
    expect(merge({ w: [{ id: 'a', n: 1 }] }, { '+w': [{ id: 'a', n: 2 }] }, byId)).toEqual({
      w: [{ id: 'a', n: 1 }],
    });
  });

  it('on an absent list, starts from []', () => {
    expect(merge({}, { '+tags': ['a'] })).toEqual({ tags: ['a'] });
  });
});

describe('key* upsert by identity (DESIGN §8, §15; C4-04, C4-05)', () => {
  it('merges into an existing item, keeping its position', () => {
    const base = { w: [{ id: 'a', p: { x: 1, y: 2 } }, { id: 'b' }] };
    expect(merge(base, { 'w*': [{ id: 'a', p: { y: 3 } }] }, byId)).toEqual({
      w: [{ id: 'a', p: { x: 1, y: 3 } }, { id: 'b' }],
    });
  });

  it('inserts a new item at the end', () => {
    expect(merge({ w: w('a', 'b') }, { 'w*': [{ id: 'c', n: 1 }] }, byId)).toEqual({
      w: [{ id: 'a' }, { id: 'b' }, { id: 'c', n: 1 }],
    });
  });

  it('on an absent list, starts from []', () => {
    expect(merge({}, { 'w*': [{ id: 'c' }] }, byId)).toEqual({ w: w('c') });
  });

  it('a new item with after goes right after its anchor', () => {
    const out = merge({ w: w('a', 'b') }, { 'w*': [{ id: 'c', after: 'a' }] }, byId);
    expect(idsAt(out, 'w')).toEqual(['a', 'c', 'b']);
  });

  it('a new item with before goes right before its anchor', () => {
    const out = merge({ w: w('a', 'b') }, { 'w*': [{ id: 'c', before: 'a' }] }, byId);
    expect(idsAt(out, 'w')).toEqual(['c', 'a', 'b']);
  });

  it('an anchor may be an object reference', () => {
    const out = merge({ w: w('a', 'b') }, { 'w*': [{ id: 'c', after: { id: 'a' } }] }, byId);
    expect(idsAt(out, 'w')).toEqual(['a', 'c', 'b']);
  });

  it('an existing item with after moves right after its anchor', () => {
    const out = merge({ w: w('a', 'b', 'c') }, { 'w*': [{ id: 'a', after: 'c' }] }, byId);
    expect(idsAt(out, 'w')).toEqual(['b', 'c', 'a']);
  });

  it('an existing item with before moves right before its anchor', () => {
    const out = merge({ w: w('a', 'b', 'c') }, { 'w*': [{ id: 'c', before: 'a' }] }, byId);
    expect(idsAt(out, 'w')).toEqual(['c', 'a', 'b']);
  });

  it('after and before are stripped from the stored item', () => {
    const out = merge(
      { w: w('a', 'b') },
      {
        'w*': [
          { id: 'c', after: 'a', n: 1 },
          { id: 'b', before: 'a' },
        ],
      },
      byId,
    );
    expect(out).toEqual({ w: [{ id: 'b' }, { id: 'a' }, { id: 'c', n: 1 }] });
  });

  it('nested nulls and operators inside the patch are processed, not stored', () => {
    const base = { w: [{ id: 'a', x: 1, tags: ['t'], o: { k: 1, j: 2 } }] };
    const out = merge(base, { 'w*': [{ id: 'a', x: null, 'tags+': ['u'], o: { k: null } }] }, byId);
    expect(out).toEqual({ w: [{ id: 'a', tags: ['t', 'u'], o: { j: 2 } }] });
  });

  it('a new item anchored on an absent item is appended, with a missing-anchor notice', () => {
    const { notices, opts } = watched();
    const out = merge({ w: w('a', 'b') }, { 'w*': [{ id: 'c', after: 'zz' }] }, opts);
    expect(out).toEqual({ w: w('a', 'b', 'c') });
    expect(notices.map((n) => n.code)).toEqual(['missing-anchor']);
  });

  it('an existing item anchored on an absent item stays where it is, with a missing-anchor notice', () => {
    const { notices, opts } = watched();
    const out = merge({ w: w('a', 'b', 'c') }, { 'w*': [{ id: 'a', before: 'zz', n: 1 }] }, opts);
    expect(out).toEqual({ w: [{ id: 'a', n: 1 }, { id: 'b' }, { id: 'c' }] });
    expect(notices.map((n) => n.code)).toEqual(['missing-anchor']);
  });

  it('anchored items apply anchor-first (C4-06): an item anchored on another new item lands after it', () => {
    const out = merge(
      { w: w('a') },
      {
        'w*': [
          { id: 'd', after: 'c' },
          { id: 'c', after: 'a' },
        ],
      },
      byId,
    );
    expect(idsAt(out, 'w')).toEqual(['a', 'c', 'd']);
  });
});

describe('key@ reorder by identity (DESIGN §8, §15; C4-05, C4-06)', () => {
  const home = (): { widgets: { id: string }[] } => ({
    widgets: w('lang-peek', 'clock', 'todo-main', 'weather'),
  });

  it("DESIGN §15's example: widgets@ lang-peek after todo-main", () => {
    const out = merge(home(), { 'widgets@': [{ id: 'lang-peek', after: 'todo-main' }] }, byId);
    expect(idsAt(out, 'widgets')).toEqual(['clock', 'todo-main', 'lang-peek', 'weather']);
  });

  it('before moves the item right before its anchor', () => {
    const out = merge(home(), { 'widgets@': [{ id: 'weather', before: 'clock' }] }, byId);
    expect(idsAt(out, 'widgets')).toEqual(['lang-peek', 'weather', 'clock', 'todo-main']);
  });

  it('first: true moves the item to the front', () => {
    const out = merge(home(), { 'widgets@': [{ id: 'todo-main', first: true }] }, byId);
    expect(idsAt(out, 'widgets')).toEqual(['todo-main', 'lang-peek', 'clock', 'weather']);
  });

  it('last: true moves the item to the end', () => {
    const out = merge(home(), { 'widgets@': [{ id: 'lang-peek', last: true }] }, byId);
    expect(idsAt(out, 'widgets')).toEqual(['clock', 'todo-main', 'weather', 'lang-peek']);
  });

  it('only moves: the items themselves are unchanged and none is added or removed', () => {
    const base = {
      widgets: [
        { id: 'a', n: 1 },
        { id: 'b', n: 2 },
      ],
    };
    expect(merge(base, { 'widgets@': [{ id: 'a', last: true }] }, byId)).toEqual({
      widgets: [
        { id: 'b', n: 2 },
        { id: 'a', n: 1 },
      ],
    });
  });

  it('chained anchors apply anchor-first (C4-06): [a after b, b after c] on [a,b,c,d] gives [c,b,a,d], and again the same', () => {
    const layer = {
      'w@': [
        { id: 'a', after: 'b' },
        { id: 'b', after: 'c' },
      ],
    };
    const once = merge({ w: w('a', 'b', 'c', 'd') }, layer, byId);
    expect(idsAt(once, 'w')).toEqual(['c', 'b', 'a', 'd']);
    expect(merge(once, layer, byId)).toEqual(once);
  });

  it('a target not in the list is skipped with a missing-target notice', () => {
    const { notices, opts } = watched();
    const out = merge({ w: w('a', 'b') }, { 'w@': [{ id: 'zz', first: true }] }, opts);
    expect(out).toEqual({ w: w('a', 'b') });
    expect(notices.map((n) => n.code)).toEqual(['missing-target']);
  });

  it('an absent anchor leaves the entry where it is, with a missing-anchor notice', () => {
    const { notices, opts } = watched();
    const out = merge({ w: w('a', 'b') }, { 'w@': [{ id: 'a', after: 'zz' }] }, opts);
    expect(out).toEqual({ w: w('a', 'b') });
    expect(notices.map((n) => n.code)).toEqual(['missing-anchor']);
  });

  it('an entry anchored on itself counts as a missing anchor', () => {
    const { notices, opts } = watched();
    const out = merge({ w: w('a', 'b', 'c') }, { 'w@': [{ id: 'b', before: 'b' }] }, opts);
    expect(out).toEqual({ w: w('a', 'b', 'c') });
    expect(notices.map((n) => n.code)).toEqual(['missing-anchor']);
  });

  it('on an absent list, leaves the key absent', () => {
    const out = merge({}, { 'w@': [{ id: 'a', first: true }] }, byId) as Record<string, unknown>;
    expect(Object.hasOwn(out, 'w')).toBe(false);
  });
});

describe('within one layer: replace → - → +key → key+ → * → @ (DESIGN §8; C4-04)', () => {
  it('replace then append', () => {
    expect(merge({ tags: ['x'] }, { tags: ['a'], 'tags+': ['b'] })).toEqual({ tags: ['a', 'b'] });
  });

  it('a key- entry naming an item the same layer appends is dropped, so the item stays put (C4-04)', () => {
    expect(merge({ tags: ['a', 'b', 'c'] }, { 'tags+': ['a'], 'tags-': ['a'] })).toEqual({
      tags: ['a', 'b', 'c'],
    });
  });

  it('a removal the same layer adds back is dropped, and applying the layer again changes nothing (C4-04)', () => {
    const layer = { 'tags-': ['x'], 'tags+': ['x', 'c'] };
    const once = merge({ tags: ['a', 'x'] }, layer);
    expect(once).toEqual({ tags: ['a', 'x', 'c'] });
    expect(merge(once, layer)).toEqual(once);
  });

  it('a removal dropped for +key or key* adds the item if absent (C4-04)', () => {
    expect(merge({ tags: ['a'] }, { 'tags-': ['z'], '+tags': ['z'] })).toEqual({
      tags: ['z', 'a'],
    });
    const out = merge({ w: w('a', 'b') }, { 'w-': ['b', 'c'], 'w*': [{ id: 'b', n: 1 }] }, byId);
    expect(out).toEqual({ w: [{ id: 'a' }, { id: 'b', n: 1 }] });
  });

  it('a key* anchor and key@ entries form one positional pass, applied anchor-first (C4-06)', () => {
    // Positional entries: c after a (from w*), a last (from w@). c depends on a, so a moves
    // first: [a,x,c] → a last → [x,c,a] → c after a → [x,a,c].
    const layer = { 'w*': [{ id: 'c', after: 'a' }], 'w@': [{ id: 'a', last: true }] };
    const once = merge({ w: w('a', 'x') }, layer, byId);
    expect(idsAt(once, 'w')).toEqual(['x', 'a', 'c']);
    expect(merge(once, layer, byId)).toEqual(once);
  });

  it('an item with both a key* anchor and a key@ entry takes the key@ one (C4-06)', () => {
    const layer = { 'w*': [{ id: 'b', before: 'a', n: 1 }], 'w@': [{ id: 'b', last: true }] };
    const once = merge({ w: w('a', 'b', 'c') }, layer, byId);
    expect(once).toEqual({ w: [{ id: 'a' }, { id: 'c' }, { id: 'b', n: 1 }] });
    expect(merge(once, layer, byId)).toEqual(once);
  });

  it('prepend and append of the same item end with it at the front', () => {
    expect(merge({ tags: ['x'] }, { 'tags+': ['a'], '+tags': ['a'] })).toEqual({
      tags: ['a', 'x'],
    });
  });

  it('upsert then reorder', () => {
    const out = merge(
      { w: w('a', 'b') },
      { 'w@': [{ id: 'c', first: true }], 'w*': [{ id: 'c', n: 1 }] },
      byId,
    );
    expect(out).toEqual({ w: [{ id: 'c', n: 1 }, { id: 'a' }, { id: 'b' }] });
  });

  it('replace with null deletes, and the operators then start from an absent list', () => {
    expect(merge({ tags: ['x'] }, { tags: null, 'tags+': ['a'] })).toEqual({ tags: ['a'] });
    const gone = merge({ tags: ['x'] }, { tags: null, 'tags-': ['x'] }) as Record<string, unknown>;
    expect(Object.hasOwn(gone, 'tags')).toBe(false);
  });

  it('all six groups in one layer apply in order, whatever the key order in the layer object', () => {
    const groups: [string, unknown][] = [
      ['w', w('p', 'q')],
      ['w-', ['p']],
      ['+w', w('z')],
      ['w+', w('p')],
      ['w*', [{ id: 'q', n: 1 }]],
      ['w@', [{ id: 'z', last: true }]],
    ];
    // w- p is dropped, since w+ adds p back (C4-04): [p,q] → +z → [z,p,q] → * → z last.
    const expected = { w: [{ id: 'p' }, { id: 'q', n: 1 }, { id: 'z' }] };
    const forward = Object.fromEntries(groups);
    const backward = Object.fromEntries([...groups].reverse());
    expect(merge({ w: w('a', 'b') }, forward, byId)).toEqual(expected);
    expect(merge({ w: w('a', 'b') }, backward, byId)).toEqual(expected);
  });

  it('string lists: replace, remove, prepend and append in one layer', () => {
    const layer = { 'tags+': ['q'], '+tags': ['z'], 'tags-': ['q'], tags: ['p', 'q', 'r'] };
    // tags- q is dropped, since tags+ adds q back (C4-04).
    expect(merge({ tags: ['a'] }, layer)).toEqual({ tags: ['z', 'p', 'q', 'r'] });
  });
});

describe('identity lookup by list path (C4-01, C4-03)', () => {
  const nested = (): unknown => ({
    pages: [{ id: 'home', widgets: w('lang-peek', 'clock', 'todo-main') }, { id: 'other' }],
  });
  const layer = {
    'pages*': [{ id: 'home', 'widgets@': [{ id: 'lang-peek', after: 'todo-main' }] }],
  };

  it('a list inside a list is looked up by property names with array levels left out: ["pages","widgets"]', () => {
    const seen: string[][] = [];
    const identity: Identity = (path) => {
      seen.push([...path]);
      const key = path.join('.');
      return key === 'pages' || key === 'pages.widgets' ? ['id'] : undefined;
    };
    const out = merge(nested(), layer, { identity });
    expect(out).toEqual({
      pages: [{ id: 'home', widgets: w('clock', 'todo-main', 'lang-peek') }, { id: 'other' }],
    });
    expect(seen).toContainEqual(['pages']);
    expect(seen).toContainEqual(['pages', 'widgets']);
  });

  it('an identity declared only for a top-level ["widgets"] does not cover ["pages","widgets"]: no-identity', () => {
    const identity: Identity = (path) => {
      const key = path.join('.');
      return key === 'pages' || key === 'widgets' ? ['id'] : undefined;
    };
    expect(denial(() => merge(nested(), layer, { identity })).code).toBe('no-identity');
  });

  it('operators work at nested object depth', () => {
    const out = merge(
      { a: { b: { tags: ['x'], keep: 1 } } },
      { a: { b: { 'tags+': ['y'], '+tags': ['w'] } } },
    );
    expect(out).toEqual({ a: { b: { tags: ['w', 'x', 'y'], keep: 1 } } });
  });

  it('strings need no declared identity, even under every identity operator', () => {
    const out = merge(
      { tags: ['a', 'b'] },
      { 'tags-': ['a'], '+tags': ['c'], 'tags+': ['d'] },
      { identity: () => undefined },
    );
    expect(out).toEqual({ tags: ['c', 'b', 'd'] });
  });
});

describe('purity (C4-01, C4-07)', () => {
  it('never mutates the base or the layer', () => {
    const base = { tags: ['a'], w: [{ id: 'a', p: { x: 1 } }], o: { k: 1 } };
    const layer = {
      'tags+': ['b'],
      'w*': [
        { id: 'a', p: { y: 2 } },
        { id: 'b', after: 'a' },
      ],
      'w@': [{ id: 'a', last: true }],
      o: { k: null, j: 2 },
    };
    const baseCopy = structuredClone(base);
    const layerCopy = structuredClone(layer);
    merge(deepFreeze(base), deepFreeze(layer), byId);
    expect(base).toEqual(baseCopy);
    expect(layer).toEqual(layerCopy);
  });

  it("the result shares no list items with the layer: changing the result leaves the layer's items alone", () => {
    const item = { id: 'a', p: { x: 1 } };
    const out = merge({}, { 'w+': [item] }, byId) as { w: { id: string; p: { x: number } }[] };
    expect(out.w[0]).toEqual(item);
    expect(out.w[0]).not.toBe(item);
    expect(out.w[0]?.p).not.toBe(item.p);
  });
});

describe('denials: MergeError with code and a JSON-pointer path (C4-04, C4-06, C4-07)', () => {
  it('bad-operand: a list operator whose value is not an array', () => {
    const e = denial(() => merge({ tags: ['a'] }, { 'tags+': 'b' }));
    expect(e.code).toBe('bad-operand');
    expect(e.path).toBe('/tags+');
  });

  it('bad-operand: a null operand', () => {
    const e = denial(() => merge({ tags: ['a'] }, { 'tags-': null }));
    expect(e.code).toBe('bad-operand');
    expect(e.path).toBe('/tags-');
  });

  it('bad-operand: a list operator on a present base value that is not a list (C4-04)', () => {
    for (const key of ['tags+', '+tags', 'tags-', 'tags*', 'tags@']) {
      const e = denial(() => merge({ tags: 'a' }, { [key]: [] }, byId));
      expect(e.code, key).toBe('bad-operand');
      expect(e.path, key).toBe(`/${key}`);
    }
    const e = denial(() => merge({ tags: { a: 1 } }, { 'tags+': ['b'] }));
    expect(e.code).toBe('bad-operand');
  });

  it('bad-operand: the path points into a nested layer', () => {
    const e = denial(() => merge({}, { o: { deep: { '+tags': 5 } } }));
    expect(e.code).toBe('bad-operand');
    expect(e.path).toBe('/o/deep/+tags');
  });

  it('bad-operand: a scalar item in key*', () => {
    const e = denial(() => merge({ w: w('a') }, { 'w*': ['a'] }, byId));
    expect(e.code).toBe('bad-operand');
    expect(e.path).toMatch(/^\/w\*(\/0)?$/);
  });

  it('bad-operand: the same item named twice in one key@', () => {
    const e = denial(() =>
      merge(
        { w: w('a', 'b') },
        {
          'w@': [
            { id: 'a', first: true },
            { id: 'a', last: true },
          ],
        },
        byId,
      ),
    );
    expect(e.code).toBe('bad-operand');
    expect(e.path).toMatch(/^\/w@(\/1)?$/);
  });

  it('no-identity: object items under key+ in a list with no declared identity', () => {
    const e = denial(() => merge({ w: w('a') }, { 'w+': w('b') }));
    expect(e.code).toBe('no-identity');
    expect(e.path).toMatch(/^\/w\+(\/0)?$/);
  });

  it('no-identity: under key-, +key, key* and key@ too', () => {
    const none: { identity: Identity } = { identity: () => undefined };
    const layers: [string, Record<string, unknown>][] = [
      ['w-', { 'w-': [{ id: 'a' }] }],
      ['+w', { '+w': w('b') }],
      ['w*', { 'w*': w('b') }],
      ['w@', { 'w@': [{ id: 'a', first: true }] }],
    ];
    for (const [key, layer] of layers) {
      const e = denial(() => merge({ w: w('a') }, layer, none));
      expect(e.code, key).toBe('no-identity');
      expect(e.path.startsWith(`/${key}`), key).toBe(true);
    }
  });

  it('bad-position: a key@ entry with no position', () => {
    const e = denial(() => merge({ w: w('a', 'b') }, { 'w@': [{ id: 'a' }] }, byId));
    expect(e.code).toBe('bad-position');
    expect(e.path).toMatch(/^\/w@(\/0)?$/);
  });

  it('bad-position: a key@ entry with several positions', () => {
    const e = denial(() =>
      merge({ w: w('a', 'b') }, { 'w@': [{ id: 'a', after: 'b', first: true }] }, byId),
    );
    expect(e.code).toBe('bad-position');
    expect(e.path).toMatch(/^\/w@(\/0)?$/);
  });

  it('bad-position: first: false', () => {
    const e = denial(() => merge({ w: w('a', 'b') }, { 'w@': [{ id: 'b', first: false }] }, byId));
    expect(e.code).toBe('bad-position');
    expect(e.path).toMatch(/^\/w@(\/0)?$/);
  });

  it('bad-position: a key* item with both after and before', () => {
    const e = denial(() =>
      merge({ w: w('a', 'b') }, { 'w*': [{ id: 'c', after: 'a', before: 'b' }] }, byId),
    );
    expect(e.code).toBe('bad-position');
    expect(e.path).toMatch(/^\/w\*(\/0)?$/);
  });

  it('conflicting-replace: key and key= in one layer', () => {
    const e = denial(() => merge({ tags: ['a'] }, { tags: ['b'], 'tags=': ['c'] }));
    expect(e.code).toBe('conflicting-replace');
    expect(e.path).toMatch(/^\/tags=?$/);
  });

  it('reorder-cycle: a after b and b after a in one key@', () => {
    const e = denial(() =>
      merge(
        { w: w('a', 'b', 'c') },
        {
          'w@': [
            { id: 'a', after: 'b' },
            { id: 'b', after: 'a' },
          ],
        },
        byId,
      ),
    );
    expect(e.code).toBe('reorder-cycle');
    expect(e.path).toMatch(/^\/w@/);
  });

  it('reorder-cycle: a dependency cycle among anchored key* items', () => {
    const e = denial(() =>
      merge(
        { w: w('a') },
        {
          'w*': [
            { id: 'c', after: 'd' },
            { id: 'd', before: 'c' },
          ],
        },
        byId,
      ),
    );
    expect(e.code).toBe('reorder-cycle');
    expect(e.path).toMatch(/^\/w\*/);
  });
});

describe('registerMergeOp (DESIGN §8 "Operators are a registry"; C4-08)', () => {
  /** A suffix `~` that appends its operand and reverses the result. */
  const reverseAppend = (rank: number) => ({
    name: 'example-reverse-append',
    affix: 'suffix' as const,
    symbol: '~',
    rank,
    apply: (current: unknown[] | undefined, operand: unknown[]): unknown[] =>
      [...(current ?? []), ...operand].reverse(),
  });

  it('a registered operator applies to its key', () => {
    const remove = registerMergeOp(reverseAppend(35));
    try {
      expect(merge({ tags: ['a', 'b'] }, { 'tags~': ['c'] })).toEqual({ tags: ['c', 'b', 'a'] });
    } finally {
      remove();
    }
  });

  it('runs in rank order relative to the built-ins: 35 after key+ (30), 25 before it', () => {
    const layer = { 'tags~': ['c'], 'tags+': ['b'] };
    const late = registerMergeOp(reverseAppend(35));
    try {
      expect(merge({ tags: ['a'] }, layer)).toEqual({ tags: ['c', 'b', 'a'] });
    } finally {
      late();
    }
    const early = registerMergeOp(reverseAppend(25));
    try {
      expect(merge({ tags: ['a'] }, layer)).toEqual({ tags: ['c', 'a', 'b'] });
    } finally {
      early();
    }
  });

  it('apply sees undefined for an absent list, and returning undefined leaves the key absent', () => {
    const seen: unknown[] = [];
    const remove = registerMergeOp({
      name: 'example-drop',
      affix: 'prefix',
      symbol: '!',
      rank: 60,
      apply: (current: unknown[] | undefined): undefined => {
        seen.push(current);
        return undefined;
      },
    });
    try {
      const out = merge({ tags: ['a'] }, { '!tags': [], '!gone': [] }) as Record<string, unknown>;
      expect(seen).toContainEqual(['a']);
      expect(seen).toContain(undefined);
      expect(Object.hasOwn(out, 'tags')).toBe(false);
      expect(Object.hasOwn(out, 'gone')).toBe(false);
    } finally {
      remove();
    }
  });

  it('after the returned remover runs, the operator is gone and its key is ordinary data', () => {
    const remove = registerMergeOp(reverseAppend(35));
    remove();
    expect(merge({ tags: ['a'] }, { 'tags~': ['c'] })).toEqual({ tags: ['a'], 'tags~': ['c'] });
  });

  it('registering a taken affix and symbol throws', () => {
    const apply = (current: unknown[] | undefined): unknown[] => current ?? [];
    expect(() =>
      registerMergeOp({ name: 'example-plus', affix: 'suffix', symbol: '+', rank: 99, apply }),
    ).toThrow();
    expect(() =>
      registerMergeOp({ name: 'example-front', affix: 'prefix', symbol: '+', rank: 99, apply }),
    ).toThrow();
    const remove = registerMergeOp(reverseAppend(35));
    try {
      expect(() => registerMergeOp(reverseAppend(36))).toThrow();
    } finally {
      remove();
    }
  });
});

describe('mergeLayers (C4-01)', () => {
  it('equals the left fold from {}', () => {
    const layers = [
      { a: 1, tags: ['x'], o: { k: 1 } },
      { 'tags+': ['y'], o: { j: 2 } },
      { a: null, '+tags': ['w'], o: { k: 3 } },
    ];
    const fold = layers.reduce<unknown>((acc, l) => merge(acc, l), {});
    expect(mergeLayers(layers)).toEqual(fold);
    expect(mergeLayers(layers)).toEqual({ tags: ['w', 'x', 'y'], o: { k: 3, j: 2 } });
  });

  it('passes its options to every step', () => {
    const layers = [{ w: w('a', 'b') }, { 'w@': [{ id: 'a', last: true }] }];
    expect(mergeLayers(layers, byId)).toEqual({ w: w('b', 'a') });
  });

  it('no layers gives {}', () => {
    expect(mergeLayers([])).toEqual({});
  });
});
