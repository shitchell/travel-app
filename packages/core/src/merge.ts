/**
 * The §8 merge engine (plan v0.1 C4; DESIGN §8, §15; design:D70, design:D71, design:D72,
 * design:D144; residue C4-01 to C4-09).
 *
 * `merge(base, layer, opts)` returns a new value and never mutates its inputs: objects merge
 * recursively, scalars and plain lists replace, `null` deletes, and list operators (a registry,
 * `registerMergeOp`) edit lists by identity. Identity comes from `opts.identity(path)`, `path`
 * being the list's property names from the merge root with array levels left out (C4-01). `core`
 * has no per-type rule (P10): every collection and field name comes from the caller. Browser-safe.
 */

/** A list's position: property names from the merge root, array levels left out (C4-01). */
export type ListPath = readonly string[];

/** The identity fields declared for the list at `path`, or `undefined` (C4-01). */
export type IdentityLookup = (path: ListPath) => string[] | undefined;

/** A non-fatal notice: `missing-target` or `missing-anchor` (C4-05). */
export interface MergeNotice {
  code: string;
  /** A JSON pointer into the layer. */
  path: string;
  message: string;
}

export interface MergeOptions {
  identity?: IdentityLookup;
  onNotice?: (notice: MergeNotice) => void;
}

/** A merge denial: `code` names it, `path` is a JSON pointer into the layer (C4-07). */
export class MergeError extends Error {
  readonly code: string;
  readonly path: string;
  constructor(code: string, path: string, message: string) {
    super(message);
    this.name = 'MergeError';
    this.code = code;
    this.path = path;
  }
}

/** What an operator's `apply` gets besides the list and its operand (C4-08). */
export interface MergeOpContext {
  /** The JSON pointer of the operator's key in the layer. */
  path: string;
  /** The list's position (C4-01). */
  listPath: ListPath;
  /** The identity fields declared for this list, or `undefined`. */
  identity: () => readonly string[] | undefined;
  /** An item's identity key; `at` is the operand index for error paths. Throws `no-identity`. */
  identityOf: (item: unknown, at?: number) => string;
  /** The index in `list` of the item `ref` names (an item, an object reference or a bare value). */
  find: (list: readonly unknown[], ref: unknown, at?: number) => number;
  /** §8-merges `layer` onto `base`; `at` is the operand index the layer came from. */
  merge: (base: unknown, layer: unknown, at?: number) => unknown;
  /** Reports a notice; `at` is the operand index it concerns. */
  notice: (code: string, message: string, at?: number) => void;
  /** Throws a `MergeError`; `at` is the operand index it concerns. */
  fail: (code: string, message: string, at?: number) => never;
  /** The list operands of every operator on this key in this layer, by operator name. */
  operands: ReadonlyMap<string, readonly unknown[]>;
  /** The context of another operator on this key in this layer, by name, if it is present. */
  sibling: (name: string) => MergeOpContext | undefined;
}

/** An operator registration (C4-08). */
export interface MergeOp {
  name: string;
  affix: 'prefix' | 'suffix';
  symbol: string;
  /** The within-layer order: lower runs first; a plain key (replace) runs before every operator. */
  rank: number;
  /** Returns the new list, or `undefined` to leave the key absent. */
  apply: (
    current: unknown[] | undefined,
    operand: unknown[],
    context: MergeOpContext,
  ) => unknown[] | undefined;
  /**
   * A replacing operator (`key=`): `null` deletes the key instead of being `bad-operand`, and the
   * current value need not be a list.
   */
  replaces?: boolean;
}

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Sets `key` as an own data property, even `__proto__`. */
function put(target: Obj, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** A deep copy of JSON data. */
function clone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clone);
  if (isObject(value)) {
    const out: Obj = {};
    for (const [k, v] of Object.entries(value)) put(out, k, clone(v));
    return out;
  }
  return value;
}

const escapeToken = (key: string): string => key.replace(/~/g, '~0').replace(/\//g, '~1');

const registry: MergeOp[] = [];

/** Adds an operator and returns a function that removes it (C4-08). */
export function registerMergeOp(op: MergeOp): () => void {
  if (op.symbol.length === 0) throw new Error(`merge operator ${op.name} needs a symbol`);
  const taken = registry.find((o) => o.affix === op.affix && o.symbol === op.symbol);
  if (taken !== undefined) {
    throw new Error(`the ${op.affix} ${op.symbol} is taken by the merge operator ${taken.name}`);
  }
  registry.push(op);
  return () => {
    const i = registry.indexOf(op);
    if (i >= 0) registry.splice(i, 1);
  };
}

/** The operator a key carries and the list name, or `undefined` for a plain key. */
function parseKey(key: string): { op: MergeOp; name: string } | undefined {
  for (const affix of ['suffix', 'prefix'] as const) {
    for (const op of registry) {
      if (op.affix !== affix || key.length <= op.symbol.length) continue;
      if (affix === 'suffix' && key.endsWith(op.symbol)) {
        return { op, name: key.slice(0, -op.symbol.length) };
      }
      if (affix === 'prefix' && key.startsWith(op.symbol)) {
        return { op, name: key.slice(op.symbol.length) };
      }
    }
  }
  return undefined;
}

interface Group {
  plain?: { key: string; value: unknown };
  ops: { op: MergeOp; key: string; operand: unknown }[];
}

/** Merges the layer object `layer` onto the object `base`; `here` is the layer's JSON pointer. */
function mergeObject(
  base: Obj,
  layer: Obj,
  props: readonly string[],
  here: string,
  opts: MergeOptions,
): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(base)) put(out, k, v);

  const groups = new Map<string, Group>();
  const group = (name: string): Group => {
    let g = groups.get(name);
    if (g === undefined) {
      g = { ops: [] };
      groups.set(name, g);
    }
    return g;
  };
  for (const [key, value] of Object.entries(layer)) {
    const parsed = parseKey(key);
    if (parsed === undefined) group(key).plain = { key, value };
    else group(parsed.name).ops.push({ op: parsed.op, key, operand: value });
  }

  for (const [name, g] of groups) {
    const replacing = g.ops.find((o) => o.op.replaces === true);
    if (g.plain !== undefined && replacing !== undefined) {
      throw new MergeError(
        'conflicting-replace',
        `${here}/${escapeToken(replacing.key)}`,
        `${name} is replaced twice in one layer (${g.plain.key} and ${replacing.key})`,
      );
    }
    let present = Object.hasOwn(out, name);
    let current: unknown = present ? out[name] : undefined;
    const set = (value: unknown): void => {
      present = value !== undefined;
      current = value;
    };

    if (g.plain !== undefined) {
      const v = g.plain.value;
      const at = `${here}/${escapeToken(g.plain.key)}`;
      if (v === null) set(undefined);
      else if (isObject(v)) {
        set(mergeObject(isObject(current) ? current : {}, v, [...props, name], at, opts));
      } else set(clone(v));
    }

    const listPath = [...props, name];
    const operands = new Map<string, readonly unknown[]>();
    const contexts = new Map<string, MergeOpContext>();
    for (const o of g.ops) {
      if (Array.isArray(o.operand)) operands.set(o.op.name, o.operand);
      contexts.set(
        o.op.name,
        makeContext(`${here}/${escapeToken(o.key)}`, listPath, opts, operands, contexts),
      );
    }
    const sorted = [...g.ops].sort((a, b) => a.op.rank - b.op.rank);
    for (const { op, key, operand } of sorted) {
      const context = contexts.get(op.name);
      if (context === undefined) continue;
      if (op.replaces === true && operand === null) {
        set(undefined);
        continue;
      }
      if (!Array.isArray(operand)) {
        context.fail('bad-operand', `${key} takes a list, not ${JSON.stringify(operand)}`);
        continue;
      }
      if (present && !Array.isArray(current) && op.replaces !== true) {
        context.fail('bad-operand', `${key} edits a list, but ${name} is not a list`);
      }
      const list = present && Array.isArray(current) ? current : undefined;
      set(op.apply(list, operand, context));
    }

    if (present) put(out, name, current);
    else Reflect.deleteProperty(out, name);
  }
  return out;
}

function makeContext(
  path: string,
  listPath: ListPath,
  opts: MergeOptions,
  operands: ReadonlyMap<string, readonly unknown[]>,
  contexts: ReadonlyMap<string, MergeOpContext>,
): MergeOpContext {
  let looked = false;
  let fields: readonly string[] | undefined;
  const identity = (): readonly string[] | undefined => {
    if (!looked) {
      fields = opts.identity?.(listPath);
      looked = true;
    }
    return fields;
  };
  const where = (at?: number): string => (at === undefined ? path : `${path}/${String(at)}`);
  const fail = (code: string, message: string, at?: number): never => {
    throw new MergeError(code, where(at), message);
  };
  const objectKey = (item: Obj, at?: number): string => {
    const declared = identity();
    if (declared === undefined) {
      return fail('no-identity', `${listPath.join('.')} has object items but no identity`, at);
    }
    return `o:${JSON.stringify(declared.map((k) => (Object.hasOwn(item, k) ? item[k] : null)))}`;
  };
  const identityOf = (item: unknown, at?: number): string =>
    isObject(item) ? objectKey(item, at) : `s:${JSON.stringify(item)}`;
  /** The keys a reference may name: an object's, or a bare value's as a scalar or one-field object. */
  const refKeys = (ref: unknown, at?: number): string[] => {
    if (isObject(ref)) return [objectKey(ref, at)];
    const keys = [`s:${JSON.stringify(ref)}`];
    if (identity()?.length === 1) keys.push(`o:${JSON.stringify([ref])}`);
    return keys;
  };
  const find = (list: readonly unknown[], ref: unknown, at?: number): number => {
    const keys = refKeys(ref, at);
    return list.findIndex((item) => keys.includes(identityOf(item, at)));
  };
  return {
    path,
    listPath,
    identity,
    identityOf,
    find,
    merge: (base, layer, at) =>
      isObject(layer)
        ? mergeObject(isObject(base) ? base : {}, layer, listPath, where(at), opts)
        : clone(layer),
    notice: (code, message, at) => opts.onNotice?.({ code, path: where(at), message }),
    fail,
    operands,
    sibling: (name) => contexts.get(name),
  };
}

/** Merges `layer` onto `base` (DESIGN §8; C4-01): a new value, the inputs untouched. */
export function merge(base: unknown, layer: unknown, opts: MergeOptions = {}): unknown {
  if (!isObject(layer)) return clone(layer);
  return mergeObject(isObject(base) ? base : {}, layer, [], '', opts);
}

/** The left fold from `{}`: `merge(…merge(merge({}, L1), L2)…, Ln)` (C4-01). */
export function mergeLayers(layers: readonly unknown[], opts: MergeOptions = {}): unknown {
  let acc: unknown = {};
  for (const layer of layers) acc = merge(acc, layer, opts);
  return acc;
}

// ---- built-in operators (C4-04 to C4-06, C4-08) ----

const POSITION_KEYS: readonly string[] = ['after', 'before', 'first', 'last'];

type Where = 'after' | 'before' | 'first' | 'last';

/** One move in the positional pass (C4-06). */
interface Move {
  target: unknown;
  where: Where;
  anchor?: unknown;
  /** The context and operand index of the entry, for notices and errors. */
  context: MergeOpContext;
  at: number;
}

/** A `key*` item without its `after`/`before`. */
function withoutAnchor(item: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(item)) if (k !== 'after' && k !== 'before') put(out, k, v);
  return out;
}

/** A `key*` operand's anchored items as moves (the upsert has validated them). */
function upsertMoves(operand: readonly unknown[], context: MergeOpContext): Move[] {
  const moves: Move[] = [];
  operand.forEach((item, at) => {
    if (!isObject(item)) return;
    for (const where of ['after', 'before'] as const) {
      if (Object.hasOwn(item, where)) {
        moves.push({ target: withoutAnchor(item), where, anchor: item[where], context, at });
      }
    }
  });
  return moves;
}

/** A `key@` operand as moves, validated (C4-04). */
function reorderMoves(operand: readonly unknown[], context: MergeOpContext): Move[] {
  const seen = new Set<string>();
  return operand.map((entry, at) => {
    if (!isObject(entry)) return context.fail('bad-operand', 'a reorder entry is an object', at);
    const given = POSITION_KEYS.filter((k) => Object.hasOwn(entry, k));
    const where = given[0] as Where | undefined;
    if (given.length !== 1 || where === undefined) {
      return context.fail(
        'bad-position',
        'a reorder entry has exactly one of after, before, first: true or last: true',
        at,
      );
    }
    if ((where === 'first' || where === 'last') && entry[where] !== true) {
      return context.fail('bad-position', `${where} must be true`, at);
    }
    const target: Obj = {};
    for (const [k, v] of Object.entries(entry)) if (!POSITION_KEYS.includes(k)) put(target, k, v);
    const key = context.identityOf(target, at);
    if (seen.has(key)) return context.fail('bad-operand', 'a reorder names one item twice', at);
    seen.add(key);
    const move: Move = { target, where, context, at };
    if (where === 'after' || where === 'before') move.anchor = entry[where];
    return move;
  });
}

interface Planned {
  move: Move;
  target: string;
  anchor?: string;
}

/**
 * The positional pass (C4-06): each move removes its item and reinserts it next to its anchor, or
 * at the front or end. Moves apply in dependency order (one anchored on another move's item
 * applies after it), else in pass order. A missing target or anchor skips the move with a notice
 * (C4-05); a dependency cycle is `reorder-cycle`.
 */
function positionalPass(list: readonly unknown[], moves: readonly Move[]): unknown[] {
  const out = [...list];
  const keyOf = (m: Move, item: unknown): string => m.context.identityOf(item, m.at);
  const planned: Planned[] = [];
  for (const m of moves) {
    const targetIndex = m.context.find(out, m.target, m.at);
    if (targetIndex < 0) {
      m.context.notice('missing-target', 'the item to move is not in the list', m.at);
      continue;
    }
    const target = keyOf(m, out[targetIndex]);
    if (m.where === 'first' || m.where === 'last') {
      planned.push({ move: m, target });
      continue;
    }
    const anchorIndex = m.context.find(out, m.anchor, m.at);
    if (anchorIndex < 0 || anchorIndex === targetIndex) {
      m.context.notice('missing-anchor', `the ${m.where} anchor is not in the list`, m.at);
      continue;
    }
    planned.push({ move: m, target, anchor: keyOf(m, out[anchorIndex]) });
  }

  const byTarget = new Map<string, Planned>();
  for (const p of planned) byTarget.set(p.target, p);
  const order: Planned[] = [];
  const state = new Map<Planned, 'visiting' | 'done'>();
  const visit = (p: Planned): void => {
    const s = state.get(p);
    if (s === 'done') return;
    if (s === 'visiting') {
      p.move.context.fail('reorder-cycle', 'positional entries anchor on each other', p.move.at);
    }
    state.set(p, 'visiting');
    const first = p.anchor === undefined ? undefined : byTarget.get(p.anchor);
    if (first !== undefined && first !== p) visit(first);
    state.set(p, 'done');
    order.push(p);
  };
  for (const p of planned) visit(p);

  const indexOf = (p: Planned, key: string): number =>
    out.findIndex((item) => keyOf(p.move, item) === key);
  for (const p of order) {
    const [item] = out.splice(indexOf(p, p.target), 1);
    if (p.move.where === 'first') out.splice(0, 0, item);
    else if (p.move.where === 'last') out.push(item);
    else {
      const anchorIndex = indexOf(p, p.anchor ?? '');
      out.splice(p.move.where === 'after' ? anchorIndex + 1 : anchorIndex, 0, item);
    }
  }
  return out;
}

/** Items to add, deduped against `existing` and earlier operand items, deep-copied (C4-04). */
function fresh(
  existing: readonly unknown[],
  operand: readonly unknown[],
  context: MergeOpContext,
): unknown[] {
  const seen = new Set(existing.map((item) => context.identityOf(item)));
  const out: unknown[] = [];
  operand.forEach((item, at) => {
    const key = context.identityOf(item, at);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clone(item));
  });
  return out;
}

registerMergeOp({
  name: 'replace',
  affix: 'suffix',
  symbol: '=',
  rank: 0,
  replaces: true,
  apply: (_current, operand) => operand.map(clone),
});

registerMergeOp({
  name: 'remove',
  affix: 'suffix',
  symbol: '-',
  rank: 10,
  apply: (current, operand, context) => {
    if (current === undefined) return undefined;
    // A removal of an item the same layer adds back is dropped, so the layer stays idempotent
    // (C4-04). Items the adding operators would reject are left to them.
    const added = new Set<string>();
    for (const name of ['prepend', 'append', 'upsert']) {
      for (const item of context.operands.get(name) ?? []) {
        if (isObject(item) && context.identity() === undefined) continue;
        if (!isObject(item) && name === 'upsert') continue;
        added.add(context.identityOf(isObject(item) ? withoutAnchor(item) : item));
      }
    }
    const out = [...current];
    operand.forEach((ref, at) => {
      const i = context.find(out, ref, at);
      if (i < 0) {
        context.notice('missing-target', 'the item to remove is not in the list', at);
        return;
      }
      if (!added.has(context.identityOf(out[i], at))) out.splice(i, 1);
    });
    return out;
  },
});

registerMergeOp({
  name: 'prepend',
  affix: 'prefix',
  symbol: '+',
  rank: 20,
  apply: (current, operand, context) => {
    const list = current ?? [];
    return [...fresh(list, operand, context), ...list];
  },
});

registerMergeOp({
  name: 'append',
  affix: 'suffix',
  symbol: '+',
  rank: 30,
  apply: (current, operand, context) => {
    const list = current ?? [];
    return [...list, ...fresh(list, operand, context)];
  },
});

registerMergeOp({
  name: 'upsert',
  affix: 'suffix',
  symbol: '*',
  rank: 40,
  apply: (current, operand, context) => {
    const out = [...(current ?? [])];
    operand.forEach((item, at) => {
      if (!isObject(item)) return context.fail('bad-operand', 'an upsert item is an object', at);
      if (Object.hasOwn(item, 'after') && Object.hasOwn(item, 'before')) {
        return context.fail('bad-position', 'an upsert item has after or before, not both', at);
      }
      const patch = withoutAnchor(item);
      const i = context.find(out, patch, at);
      if (i >= 0) out[i] = context.merge(out[i], patch, at);
      else out.push(context.merge({}, patch, at));
    });
    // With a key@ on this list in the same layer, its pass covers these anchors (C4-06).
    if (context.operands.has('reorder')) return out;
    return positionalPass(out, upsertMoves(operand, context));
  },
});

registerMergeOp({
  name: 'reorder',
  affix: 'suffix',
  symbol: '@',
  rank: 50,
  apply: (current, operand, context) => {
    const moves = reorderMoves(operand, context);
    if (current === undefined) return undefined;
    // One pass: the key* anchors, then the key@ entries; an item with both takes its key@ entry.
    const upsert = context.sibling('upsert');
    const reordered = new Set(moves.map((m) => context.identityOf(m.target, m.at)));
    const anchored =
      upsert === undefined
        ? []
        : upsertMoves(context.operands.get('upsert') ?? [], upsert).filter(
            (m) => !reordered.has(context.identityOf(m.target, m.at)),
          );
    return positionalPass(current, [...anchored, ...moves]);
  },
});

// ---- identity from a registration, and presets ----

/** The part of a collection's registration `identityFor` reads (C4-02). */
export interface IdentitySource {
  identity?: readonly string[] | Readonly<Record<string, readonly string[]>>;
}

/**
 * A registration's identity as `opts.identity` (C4-02): an array applies to every list in the
 * collection; a map gives the list at each dotted path its own fields.
 */
export function identityFor(registration: IdentitySource | undefined): IdentityLookup {
  const declared: unknown = registration?.identity;
  if (Array.isArray(declared)) {
    const fields = declared.filter((f): f is string => typeof f === 'string');
    return () => fields;
  }
  if (isObject(declared)) {
    const map = declared as Readonly<Record<string, string[]>>;
    return (path) => {
      const key = path.join('.');
      return Object.hasOwn(map, key) ? map[key] : undefined;
    };
  }
  return () => undefined;
}

/**
 * Applies a trip's presets (DESIGN §8; C4-09): the trip's `presets` list, each entry preceded by
 * its `extends` (depth-first, left to right), each preset once at its first position, then the
 * trip. `extends` is stripped; `extends-cycle` and `unknown-preset` are `MergeError`s.
 */
export function resolvePresets(
  trip: unknown,
  presets: Readonly<Record<string, unknown>>,
  opts: MergeOptions = {},
): unknown {
  const listed = isObject(trip) && Array.isArray(trip['presets']) ? trip['presets'] : [];
  const order: string[] = [];
  const placed = new Set<string>();
  const expand = (name: unknown, stack: readonly string[]): void => {
    if (typeof name !== 'string') return;
    if (stack.includes(name)) {
      throw new MergeError(
        'extends-cycle',
        '/presets',
        `preset ${name} extends itself: ${[...stack, name].join(' → ')}`,
      );
    }
    if (placed.has(name)) return;
    const preset = Object.hasOwn(presets, name) ? presets[name] : undefined;
    if (preset === undefined) {
      throw new MergeError('unknown-preset', '/presets', `there is no preset ${name}`);
    }
    const ext = isObject(preset) ? preset['extends'] : undefined;
    const parents: unknown[] = typeof ext === 'string' ? [ext] : Array.isArray(ext) ? ext : [];
    for (const parent of parents) expand(parent, [...stack, name]);
    if (!placed.has(name)) {
      placed.add(name);
      order.push(name);
    }
  };
  for (const name of listed) expand(name, []);
  const layers = order.map((name) => {
    const preset = presets[name];
    if (!isObject(preset)) return preset;
    const out: Obj = {};
    for (const [k, v] of Object.entries(preset)) if (k !== 'extends') put(out, k, v);
    return out;
  });
  return mergeLayers([...layers, trip], opts);
}
