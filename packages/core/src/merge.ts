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
  /**
   * The index in `list` of the first item `ref` names (an item, an object reference or a bare
   * value). A bare value in a one-field identity list names the objects carrying it if any are
   * present, else the scalars equal to it (C4-12).
   */
  find: (list: readonly unknown[], ref: unknown, at?: number) => number;
  /**
   * The indices in `list` of every item `ref` names, ascending (C4-03); a bare value names both
   * the objects carrying it and the scalars equal to it.
   */
  findAll: (list: readonly unknown[], ref: unknown, at?: number) => number[];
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

/**
 * Adds an operator and returns a function that removes it (C4-08). A taken affix and symbol, or a
 * taken name, throws: the engine keys operands by name and the built-ins look each other up by it.
 */
export function registerMergeOp(op: MergeOp): () => void {
  if (op.symbol.length === 0) throw new Error(`merge operator ${op.name} needs a symbol`);
  const named = registry.find((o) => o.name === op.name);
  if (named !== undefined) throw new Error(`the merge operator name ${op.name} is taken`);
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

/**
 * The operator a key carries and the list name, or `undefined` for a plain key. The longest
 * matching symbol wins (C4-08); at equal length a suffix beats a prefix (C4-12).
 */
function parseKey(key: string): { op: MergeOp; name: string } | undefined {
  let best: { op: MergeOp; name: string } | undefined;
  for (const op of registry) {
    const n = op.symbol.length;
    if (key.length <= n) continue;
    const matches = op.affix === 'suffix' ? key.endsWith(op.symbol) : key.startsWith(op.symbol);
    if (!matches) continue;
    const longer = best === undefined || n > best.op.symbol.length;
    const tieToSuffix =
      best !== undefined &&
      n === best.op.symbol.length &&
      op.affix === 'suffix' &&
      best.op.affix === 'prefix';
    if (longer || tieToSuffix) {
      best = { op, name: op.affix === 'suffix' ? key.slice(0, -n) : key.slice(n) };
    }
  }
  return best;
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
    // An object carrying none of the fields would share one identity with every other such
    // object; a missing field counts as null only beside a present one (C4-03).
    if (!declared.some((k) => Object.hasOwn(item, k))) {
      return fail(
        'no-identity',
        `an item in ${listPath.join('.')} carries none of its identity fields (${declared.join(', ')})`,
        at,
      );
    }
    return `o:${JSON.stringify(declared.map((k) => (Object.hasOwn(item, k) ? item[k] : null)))}`;
  };
  const identityOf = (item: unknown, at?: number): string =>
    isObject(item) ? objectKey(item, at) : `s:${JSON.stringify(item)}`;
  /**
   * The keys a reference may name, the object key first: an object's, or a bare value's as a
   * one-field object and as a scalar.
   */
  const refKeys = (ref: unknown, at?: number): string[] => {
    if (isObject(ref)) return [objectKey(ref, at)];
    const scalar = `s:${JSON.stringify(ref)}`;
    return identity()?.length === 1 ? [`o:${JSON.stringify([ref])}`, scalar] : [scalar];
  };
  const findAll = (list: readonly unknown[], ref: unknown, at?: number): number[] => {
    const keys = refKeys(ref, at);
    const out: number[] = [];
    list.forEach((item, i) => {
      if (keys.includes(identityOf(item, at))) out.push(i);
    });
    return out;
  };
  const find = (list: readonly unknown[], ref: unknown, at?: number): number => {
    const keys = list.map((item) => identityOf(item, at));
    for (const key of refKeys(ref, at)) {
      const i = keys.indexOf(key);
      if (i >= 0) return i;
    }
    return -1;
  };
  return {
    path,
    listPath,
    identity,
    identityOf,
    find,
    findAll,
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

/** Throws `no-identity` for a reference naming no identity, whether or not anything is searched. */
function checkRef(context: MergeOpContext, ref: unknown, at: number): void {
  context.find([], ref, at);
}

/**
 * Checks an anchor as a reference (`no-identity`), and throws `reorder-cycle` when it names the
 * entry's own target, a one-item cycle (C4-05), whatever the list holds.
 */
function checkAnchor(context: MergeOpContext, target: Obj, anchor: unknown, at: number): void {
  if (context.find([target], anchor, at) === 0) {
    context.fail('reorder-cycle', 'a positional entry is anchored on its own item', at);
  }
}

/** A `key*` item without its `after`/`before`. */
function withoutAnchor(item: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(item)) if (k !== 'after' && k !== 'before') put(out, k, v);
  return out;
}

/**
 * A `key*` item as stored when new: its patch §8-merged onto `{}`. Its identity is the one the
 * item is matched by (C4-04).
 */
function upsertTarget(item: Obj, context: MergeOpContext, at?: number): Obj {
  return context.merge({}, withoutAnchor(item), at) as Obj;
}

/** A `key*` operand's anchored items as moves (the upsert has validated them). */
function upsertMoves(operand: readonly unknown[], context: MergeOpContext): Move[] {
  const moves: Move[] = [];
  operand.forEach((item, at) => {
    if (!isObject(item)) return;
    for (const where of ['after', 'before'] as const) {
      if (Object.hasOwn(item, where)) {
        const target = upsertTarget(item, context, at);
        moves.push({ target, where, anchor: item[where], context, at });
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
    if (where === 'after' || where === 'before') {
      move.anchor = entry[where];
      checkAnchor(context, target, move.anchor, at);
    }
    return move;
  });
}

interface Planned {
  move: Move;
  target: string;
  /** The move's position; `last` for a missing anchor (C4-05). */
  where: Where;
  anchor?: string;
}

/**
 * The positional pass (C4-06): each move removes every item with its target's identity and
 * reinserts them, as one block in their relative order (C4-03), next to its anchor's first match,
 * or at the front or end. Moves apply in dependency order (one anchored on another move's item
 * applies after it), else in pass order. A missing target skips the move, and a missing anchor
 * places the item last, each with a notice (C4-05); a dependency cycle is `reorder-cycle` (a
 * self-anchor was denied when the entry was read).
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
      planned.push({ move: m, target, where: m.where });
      continue;
    }
    const anchorIndex = m.context.find(out, m.anchor, m.at);
    const anchor = anchorIndex < 0 ? undefined : keyOf(m, out[anchorIndex]);
    if (anchor === undefined) {
      m.context.notice(
        'missing-anchor',
        `the ${m.where} anchor is not in the list, so the item goes last`,
        m.at,
      );
      planned.push({ move: m, target, where: 'last' });
      continue;
    }
    planned.push({ move: m, target, where: m.where, anchor });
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
    if (first !== undefined) visit(first);
    state.set(p, 'done');
    order.push(p);
  };
  for (const p of planned) visit(p);

  for (const p of order) {
    const block: unknown[] = [];
    const rest: unknown[] = [];
    for (const item of out) (keyOf(p.move, item) === p.target ? block : rest).push(item);
    let at = rest.length;
    if (p.where === 'first') at = 0;
    else if (p.where === 'after' || p.where === 'before') {
      const anchorIndex = rest.findIndex((item) => keyOf(p.move, item) === p.anchor);
      at = p.where === 'after' ? anchorIndex + 1 : anchorIndex;
    }
    rest.splice(at, 0, ...block);
    out.splice(0, out.length, ...rest);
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
    // Every reference is checked (no-identity) even when there is nothing to search, so a layer
    // that merges once merges again (C4-03).
    operand.forEach((ref, at) => {
      checkRef(context, ref, at);
    });
    if (current === undefined) return undefined;
    // A removal of an item the same layer adds back is dropped, so the layer stays idempotent
    // (C4-04). Items the adding operators would reject are left to them, so the denial names
    // their key.
    // A key* item counts by its merged identity, as the upsert matches it (C4-04).
    const upsert = context.sibling('upsert') ?? context;
    const added = new Set<string>();
    for (const name of ['prepend', 'append', 'upsert']) {
      for (const item of context.operands.get(name) ?? []) {
        if (!isObject(item) && name === 'upsert') continue;
        try {
          const keyed = name === 'upsert' && isObject(item) ? upsertTarget(item, upsert) : item;
          added.add(context.identityOf(keyed));
        } catch (err) {
          if (err instanceof MergeError) continue;
          throw err;
        }
      }
    }
    let out = [...current];
    operand.forEach((ref, at) => {
      const matches = context.findAll(out, ref, at);
      if (matches.length === 0) {
        context.notice('missing-target', 'the item to remove is not in the list', at);
        return;
      }
      // Every match goes (C4-03), but not one the same layer adds back.
      const gone = new Set(matches.filter((i) => !added.has(context.identityOf(out[i], at))));
      out = out.filter((_, i) => !gone.has(i));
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
    const seen = new Set<string>();
    operand.forEach((item, at) => {
      if (!isObject(item)) return context.fail('bad-operand', 'an upsert item is an object', at);
      if (Object.hasOwn(item, 'after') && Object.hasOwn(item, 'before')) {
        return context.fail('bad-position', 'an upsert item has after or before, not both', at);
      }
      const patch = withoutAnchor(item);
      // Matched by the identity of the patch merged onto {}, the item it stores (C4-04).
      const stored = upsertTarget(item, context, at);
      const key = context.identityOf(stored, at);
      if (seen.has(key)) return context.fail('bad-operand', 'an upsert names one item twice', at);
      seen.add(key);
      // Every anchor is checked, even one a key@ entry replaces (C4-04, C4-05).
      for (const where of ['after', 'before'] as const) {
        if (Object.hasOwn(item, where)) checkAnchor(context, stored, item[where], at);
      }
      // The patch goes into every item with its identity (C4-03), or is stored as a new one.
      const matches = context.findAll(out, stored, at);
      for (const i of matches) out[i] = context.merge(out[i], patch, at);
      if (matches.length === 0) out.push(stored);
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
  const expanded = expandPresets(trip, presets);
  return mergeLayers([...expanded.map((p) => p.layer), trip], opts);
}

/**
 * A trip's presets in merge order, each with its layer (`extends` stripped), as `resolvePresets`
 * applies them; for `--explain`'s attribution (residue C6-12). Throws as `resolvePresets` does.
 */
export function expandPresets(
  trip: unknown,
  presets: Readonly<Record<string, unknown>>,
): { id: string; layer: unknown }[] {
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
  return order.map((name) => {
    const preset = presets[name];
    if (!isObject(preset)) return { id: name, layer: preset };
    const out: Obj = {};
    for (const [k, v] of Object.entries(preset)) if (k !== 'extends') put(out, k, v);
    return { id: name, layer: out };
  });
}
