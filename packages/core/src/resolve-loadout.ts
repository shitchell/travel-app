/**
 * The Loadout (DESIGN §3.2, §3.4; design:D20, design:D21, design:D28; residue C6-02..C6-05;
 * contract pinned items 1-3, 9, 10, 12). Three steps: flatten the trip's kits depth-first, a
 * `one_of` left in place as a choice point; pick each choice point in order against the Loadout so
 * far; then auto-include unmet hard Requirements until a pass adds nothing. Browser-safe.
 */
import {
  endpoint,
  evalQty,
  evalWhen,
  fileOf,
  hasEffect,
  isObject,
  own,
  relationsWith,
  token,
} from './resolve-common.js';
import type { Entity, Scope, Where } from './resolve-common.js';

export interface Via {
  kits?: string[];
  oneOf?: string;
  requires?: string;
}

export interface LoadoutEntry {
  role: string;
  model?: string;
  instance?: string;
  qty: number;
  via: Via[];
}

export interface OneOfPick {
  at: string;
  kits: string[];
  options: string[];
  unmet: Record<string, string[]>;
  picked: string;
}

export interface RequirementState {
  relation: string;
  strength: 'hard' | 'soft';
  active: boolean;
  evaluated: boolean;
  met: boolean | null;
  autoIncluded: boolean;
}

export interface Excluded {
  kits: string[];
  item: unknown;
  reason: 'when' | 'qty-0' | 'one_of';
  oneOf?: string;
}

interface ItemSlot {
  kind: 'item';
  role: string;
  model?: string;
  instance?: string;
  qty: number;
  via: Via;
  at?: Where;
}

interface Option {
  label: string;
  slots: Slot[];
  authored: unknown[];
}

type Slot =
  | ItemSlot
  | { kind: 'kit'; id: string }
  | { kind: 'choice'; at: string; kits: string[]; options: Option[] };

type Plain = Exclude<Slot, { kind: 'choice' }>;

/** The Loadout being built: its entries and the kits resolved into it. */
export interface Packed {
  entries: LoadoutEntry[];
  kits: Set<string>;
}

const sameVia = (a: Via, b: Via): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Adds an item, deduped by `(role, instance)` (C6-05): a repeat keeps the first position and
 * model, takes the larger qty and appends its via. Says whether anything grew, and whether the
 * repeat named a different model.
 */
function addEntry(
  packed: Packed,
  item: Omit<ItemSlot, 'kind' | 'at'>,
): { grew: boolean; conflict: boolean } {
  const found = packed.entries.find((e) => e.role === item.role && e.instance === item.instance);
  if (found === undefined) {
    packed.entries.push({
      role: item.role,
      ...(item.model === undefined ? {} : { model: item.model }),
      ...(item.instance === undefined ? {} : { instance: item.instance }),
      qty: item.qty,
      via: [item.via],
    });
    return { grew: true, conflict: false };
  }
  const grew = item.qty > found.qty;
  if (grew) found.qty = item.qty;
  if (!found.via.some((v) => sameVia(v, item.via))) found.via.push(item.via);
  const conflict =
    item.model !== undefined && found.model !== undefined && item.model !== found.model;
  return { grew, conflict };
}

function modelRoles(s: Scope, model: string | undefined): string[] {
  if (model === undefined || !Object.hasOwn(s.models, model)) return [];
  const roles = own(s.models[model], 'roles');
  return Array.isArray(roles) ? roles.filter((r): r is string => typeof r === 'string') : [];
}

/**
 * A role or model entity as an item; a model alone goes under its first role (C6-04). A model
 * with no roles is a warning `model-no-roles` at `at`, the relation naming it (review round 1).
 */
function entityItem(
  s: Scope,
  e: Entity,
  qty: number,
  via: Via,
  at: Where,
): Omit<ItemSlot, 'kind' | 'at'> | undefined {
  if (e.kind !== 'role' && e.kind !== 'model') return undefined;
  const named = own(e.raw, 'model');
  const model = typeof named === 'string' ? named : undefined;
  const role = e.kind === 'role' ? e.id : modelRoles(s, model)[0];
  if (role === undefined) {
    s.warnings.push({
      check: 'resolve',
      code: 'model-no-roles',
      ...at,
      message: `model ${String(model)} lists no roles, so it can't be packed`,
    });
    return undefined;
  }
  return { role, ...(model === undefined ? {} : { model }), qty, via };
}

// ---- step 1: flatten ----

interface Flatten {
  s: Scope;
  excluded: Excluded[];
  /** Each kit flattened outside a `one_of` option, with the chain of its first reference. */
  first: Map<string, readonly string[]>;
  /** A later reference to such a kit: its first chain and the later one (review round 2, SF2-1). */
  again: { first: readonly string[]; later: readonly string[] }[];
}

function viaOf(chain: readonly string[], oneOf: string | undefined): Via {
  return oneOf === undefined ? { kits: [...chain] } : { kits: [...chain], oneOf };
}

interface ItemPlace {
  kitId: string;
  index: number;
  at: Where;
  chain: readonly string[];
  oneOf: string | undefined;
  /** A `one_of` directly inside a `one_of` option: its `at` (review round 1, CR7). */
  nestedAt?: string;
}

function flattenKit(
  f: Flatten,
  kitId: string,
  chain: readonly string[],
  oneOf: string | undefined,
  out: Slot[],
): void {
  const kit = Object.hasOwn(f.s.kits, kitId) ? f.s.kits[kitId] : undefined;
  if (!isObject(kit)) return;
  out.push({ kind: 'kit', id: kitId });
  const items = own(kit, 'items');
  if (!Array.isArray(items)) return;
  const file = fileOf(f.s.load, 'kits', kitId);
  items.forEach((item: unknown, i) => {
    const at = { file, path: `/${token(kitId)}/items/${String(i)}` };
    flattenItem(f, item, { kitId, index: i, at, chain, oneOf }, out);
  });
}

/**
 * A kit reference outside any `one_of` option. A kit is flattened once per trip, at its first
 * reference (depth-first); a later reference adds no entries or choice points, only its chain as a
 * via on that kit's entries (review round 2, SF2-1). Inside an option a kit is flattened as before,
 * since an unpicked option packs nothing.
 */
function referenceKit(f: Flatten, kit: string, chain: readonly string[], out: Slot[]): void {
  const first = f.first.get(kit);
  if (first !== undefined) {
    f.again.push({ first, later: chain });
    return;
  }
  f.first.set(kit, chain);
  flattenKit(f, kit, chain, undefined, out);
}

/** The vias later references add to a slot flattened under a kit's first reference (SF2-1). */
function laterVias(f: Flatten, via: Via): Via[] {
  const kits = via.kits;
  if (kits === undefined) return [];
  return f.again.flatMap(({ first, later }) => {
    if (first.length > kits.length || first.some((k, i) => kits[i] !== k)) return [];
    return [{ ...via, kits: [...later, ...kits.slice(first.length)] }];
  });
}

/** Whether `kit` is already being flattened on this chain: a `kit-cycle` error at the item. */
function cycles(s: Scope, p: ItemPlace, kit: string): boolean {
  if (!p.chain.includes(kit)) return false;
  s.errors.push({
    check: 'resolve',
    code: 'kit-cycle',
    ...p.at,
    message: `kit ${kit} is already being flattened here (${[...p.chain, kit].join(' → ')})`,
  });
  return true;
}

function flattenItem(f: Flatten, item: unknown, p: ItemPlace, out: Slot[]): void {
  const { s } = f;
  const exclude = (reason: Excluded['reason']): void => {
    f.excluded.push({
      kits: [...p.chain],
      item,
      reason,
      ...(p.oneOf === undefined ? {} : { oneOf: p.oneOf }),
    });
  };
  if (typeof item === 'string') {
    out.push({ kind: 'item', role: item, qty: 1, via: viaOf(p.chain, p.oneOf), at: p.at });
    return;
  }
  if (!isObject(item)) return;
  if (Object.hasOwn(item, 'one_of')) {
    out.push(choice(f, own(item, 'one_of'), p));
    return;
  }
  const kit = own(item, 'kit');
  if (typeof kit === 'string') {
    if (!evalWhen(s, own(item, 'when'), p.at)) {
      exclude('when');
      return;
    }
    if (cycles(s, p, kit)) return;
    if (p.oneOf === undefined) referenceKit(f, kit, [...p.chain, kit], out);
    else flattenKit(f, kit, [...p.chain, kit], p.oneOf, out);
    return;
  }
  const role = own(item, 'role');
  if (typeof role !== 'string') return;
  if (!evalWhen(s, own(item, 'when'), p.at)) {
    exclude('when');
    return;
  }
  const qty = evalQty(s, own(item, 'qty'), p.at);
  if (qty === 0) {
    exclude('qty-0');
    return;
  }
  const model = own(item, 'model');
  const instance = own(item, 'instance');
  out.push({
    kind: 'item',
    role,
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof instance === 'string' ? { instance } : {}),
    qty,
    via: viaOf(p.chain, p.oneOf),
    at: p.at,
  });
}

/**
 * A relation-form option's slots: its endpoint's entities (C6-03). A kit already on the chain is a
 * `kit-cycle` at the `one_of` item and is skipped; an entity whose `qty` is 0 is excluded as
 * `qty-0` (review round 1, CR1, CR8).
 */
function relationOption(f: Flatten, entities: readonly Entity[], p: ItemPlace, v: Via, at: Where) {
  const slots: Slot[] = [];
  for (const e of entities) {
    if (e.kind === 'kit') {
      if (!cycles(f.s, p, e.id)) flattenKit(f, e.id, [...p.chain, e.id], v.oneOf, slots);
      continue;
    }
    const qty = evalQty(f.s, own(e.raw, 'qty'), at);
    if (qty === 0 && (e.kind === 'role' || e.kind === 'model')) {
      f.excluded.push({
        kits: [...p.chain],
        item: e.raw,
        reason: 'qty-0',
        ...(v.oneOf === undefined ? {} : { oneOf: v.oneOf }),
      });
      continue;
    }
    const item = entityItem(f.s, e, qty, v, at);
    if (item !== undefined) slots.push({ kind: 'item', ...item, at });
  }
  return slots;
}

/**
 * A `one_of` as a choice point (C6-03): list form labelled `0`, `1`, …; relation form by `prefer`.
 * Its `at` is `<kit>#<item index>`, or for a `one_of` that is itself an option of a `one_of`,
 * `<parent at>:<option label>/<index within the option>` (review round 1, CR7). A relation form
 * with no options is a warning `one-of-empty` at the kit item (review round 1, CR9).
 */
function choice(f: Flatten, oneOf: unknown, p: ItemPlace): Slot {
  const at = p.nestedAt ?? `${p.kitId}#${String(p.index)}`;
  const options: Option[] = [];
  if (Array.isArray(oneOf)) {
    oneOf.forEach((opt: unknown, j) => {
      const label = String(j);
      const slots: Slot[] = [];
      const where = { ...p.at, path: `${p.at.path}/one_of/${String(j)}` };
      const place = { ...p, at: where, oneOf: `${at}:${label}`, nestedAt: `${at}:${label}/0` };
      flattenItem(f, opt, place, slots);
      options.push({ label, slots, authored: [opt] });
    });
  } else if (isObject(oneOf)) {
    const relId = own(oneOf, 'relation');
    const rel =
      typeof relId === 'string' && Object.hasOwn(f.s.relations, relId)
        ? f.s.relations[relId]
        : undefined;
    const prefer = own(oneOf, 'prefer');
    const labels = Array.isArray(prefer)
      ? prefer.filter((l): l is string => typeof l === 'string')
      : ['a', 'b'];
    if (typeof relId === 'string' && hasEffect(f.s, rel, 'one-of-source')) {
      const relAt = { file: fileOf(f.s.load, 'relations', relId), path: `/${token(relId)}` };
      for (const label of labels) {
        const entities = endpoint(own(rel, label));
        if (!Array.isArray(entities)) continue;
        const v = viaOf(p.chain, `${at}:${label}`);
        const slots = relationOption(f, entities, p, v, relAt);
        options.push({ label, slots, authored: entities.map((e) => e.raw) });
      }
    }
    if (options.length === 0) {
      f.s.warnings.push({
        check: 'resolve',
        code: 'one-of-empty',
        ...p.at,
        message: `the one_of over ${String(relId)} has no options, so nothing is packed here`,
      });
    }
  }
  return { kind: 'choice', at, kits: [...p.chain], options };
}

// ---- requirements ----

/** A Relation with the `requirement` effect, read once per trip. */
interface Requirement {
  id: string;
  strength: 'hard' | 'soft';
  autoInclude: boolean;
  whenOk: boolean;
  source: Entity[] | undefined;
  target: Entity[] | 'capability' | undefined;
  /** The summed qty each target entity needs. */
  need: number[];
}

/** Whether every entity of a source is present (C6-04). */
export function present(s: Scope, packed: Packed, entities: readonly Entity[]): boolean {
  return entities.every((e) => {
    switch (e.kind) {
      case 'role':
        return packed.entries.some((x) => x.role === e.id || modelRoles(s, x.model).includes(e.id));
      case 'model':
        return packed.entries.some((x) => x.model === e.id);
      case 'kit':
        return packed.kits.has(e.id);
      case 'location':
        return s.locations.includes(e.id);
      case 'activity':
        return s.activities.has(e.id);
      case 'trip':
        return e.id === '*' || e.id === s.tripId;
      default:
        return false;
    }
  });
}

/** The summed qty filling a role or model target (C6-04: a model target is strict). */
function supplied(s: Scope, packed: Packed, e: Entity): number {
  return packed.entries
    .filter((x) =>
      e.kind === 'model'
        ? x.model === e.id
        : x.role === e.id || modelRoles(s, x.model).includes(e.id),
    )
    .reduce((sum, x) => sum + x.qty, 0);
}

/** Whether a target is role/model entities, the ones phase 1 evaluates (C6-02). */
const roleTargets = (target: Requirement['target']): target is Entity[] =>
  Array.isArray(target) && target.every((e) => e.kind === 'role' || e.kind === 'model');

function readRequirements(s: Scope): Requirement[] {
  return relationsWith(s, 'requirement').map((id) => {
    const rel = s.relations[id];
    const at = { file: fileOf(s.load, 'relations', id), path: `/${token(id)}` };
    const source = endpoint(own(rel, 'from'));
    const target = endpoint(own(rel, 'to'));
    return {
      id,
      strength: own(rel, 'strength') === 'soft' ? 'soft' : 'hard',
      autoInclude: hasEffect(s, rel, 'auto-include'),
      whenOk: evalWhen(s, own(rel, 'when'), at),
      source: Array.isArray(source) ? source : undefined,
      target,
      need: Array.isArray(target) ? target.map((e) => evalQty(s, own(e.raw, 'qty'), at)) : [],
    };
  });
}

function active(s: Scope, packed: Packed, r: Requirement): boolean {
  return r.whenOk && r.source !== undefined && present(s, packed, r.source);
}

function met(s: Scope, packed: Packed, r: Requirement): boolean {
  if (!roleTargets(r.target)) return false;
  return r.target.every((e, i) => supplied(s, packed, e) >= (r.need[i] ?? 1));
}

/** The active, unmet, hard role/model Requirements, sorted (C6-03). */
function unmetHard(s: Scope, packed: Packed, reqs: readonly Requirement[]): string[] {
  return reqs
    .filter(
      (r) =>
        r.strength === 'hard' &&
        roleTargets(r.target) &&
        active(s, packed, r) &&
        !met(s, packed, r),
    )
    .map((r) => r.id)
    .sort();
}

// ---- step 2: choice points ----

function packOf(slots: readonly Plain[]): Packed {
  const packed: Packed = { entries: [], kits: new Set() };
  for (const slot of slots) {
    if (slot.kind === 'kit') packed.kits.add(slot.id);
    else addEntry(packed, slot);
  }
  return packed;
}

interface Picking {
  s: Scope;
  reqs: readonly Requirement[];
  picks: OneOfPick[];
  excluded: Excluded[];
}

/**
 * The slots with each choice point replaced by its pick's items (C6-03, pinned item 1): the
 * Loadout so far is `outer`, every non-choice slot of this level and the earlier picks. The first
 * option with the fewest unmet Requirements wins, so a clean one in preference order if any.
 */
function decide(
  k: Picking,
  slots: readonly Slot[],
  outer: readonly Plain[],
  record: boolean,
): Plain[] {
  const plain = slots.filter((x): x is Plain => x.kind !== 'choice');
  const picked: Plain[] = [];
  const out: Plain[] = [];
  for (const slot of slots) {
    if (slot.kind !== 'choice') {
      out.push(slot);
      continue;
    }
    const soFar = [...outer, ...plain, ...picked];
    const tried = slot.options.map((opt) => {
      const items = decide(k, opt.slots, soFar, false);
      return { opt, items, unmet: unmetHard(k.s, packOf([...soFar, ...items]), k.reqs) };
    });
    let best = tried[0];
    for (const t of tried) if (best === undefined || t.unmet.length < best.unmet.length) best = t;
    if (best === undefined) continue;
    const items = record ? decide(k, best.opt.slots, soFar, true) : best.items;
    picked.push(...items);
    out.push(...items);
    if (!record) continue;
    k.picks.push({
      at: slot.at,
      kits: slot.kits,
      options: slot.options.map((o) => o.label),
      unmet: Object.fromEntries(tried.map((t) => [t.opt.label, t.unmet])),
      picked: best.opt.label,
    });
    for (const t of tried) {
      if (t === best) continue;
      for (const item of t.opt.authored) {
        k.excluded.push({
          kits: slot.kits,
          item,
          reason: 'one_of',
          oneOf: `${slot.at}:${t.opt.label}`,
        });
      }
    }
  }
  return out;
}

// ---- the whole Loadout ----

export interface LoadoutResult {
  packed: Packed;
  oneOf: OneOfPick[];
  requirements: RequirementState[];
  excluded: Excluded[];
}

/**
 * Adds an auto-included item. A model target over an existing `(role, no instance)` entry with no
 * model adopts the model; over one with a different model it adds nothing and is a warning
 * `requires-model-conflict` at the relation (review round 1, SF4). Says whether anything grew.
 */
function includeItem(s: Scope, packed: Packed, item: Omit<ItemSlot, 'kind' | 'at'>, at: Where) {
  const i = packed.entries.findIndex((e) => e.role === item.role && e.instance === undefined);
  const found = packed.entries[i];
  if (item.model === undefined || found === undefined) return addEntry(packed, item).grew;
  if (found.model === undefined) {
    const via = found.via.some((v) => sameVia(v, item.via)) ? found.via : [...found.via, item.via];
    packed.entries[i] = {
      role: found.role,
      model: item.model,
      qty: Math.max(found.qty, item.qty),
      via,
    };
    return true;
  }
  if (found.model !== item.model) {
    s.warnings.push({
      check: 'resolve',
      code: 'requires-model-conflict',
      ...at,
      message: `${item.role} is packed as ${found.model}, not the required ${item.model}`,
    });
    return false;
  }
  return addEntry(packed, item).grew;
}

/** Step 3 (pinned items 2, 9): passes in relation ID order until one adds nothing. */
function autoInclude(s: Scope, packed: Packed, reqs: readonly Requirement[]): Set<string> {
  const added = new Set<string>();
  for (let changed = true; changed;) {
    changed = false;
    for (const r of reqs) {
      if (r.strength !== 'hard' || !r.autoInclude || !roleTargets(r.target)) continue;
      if (!active(s, packed, r) || met(s, packed, r)) continue;
      const at = { file: fileOf(s.load, 'relations', r.id), path: `/${token(r.id)}` };
      r.target.forEach((e, i) => {
        const item = entityItem(s, e, r.need[i] ?? 1, { requires: r.id }, at);
        if (item !== undefined && includeItem(s, packed, item, at)) {
          changed = true;
          added.add(r.id);
        }
      });
    }
  }
  return added;
}

/** The trip's Loadout from its `kits` (C6-03..C6-05). */
export function buildLoadout(s: Scope, kits: unknown): LoadoutResult {
  const f: Flatten = { s, excluded: [], first: new Map(), again: [] };
  const slots: Slot[] = [];
  const listed = Array.isArray(kits) ? kits.filter((k): k is string => typeof k === 'string') : [];
  for (const kit of listed) referenceKit(f, kit, [kit], slots);

  const reqs = readRequirements(s);
  const picking: Picking = { s, reqs, picks: [], excluded: f.excluded };
  const decided = decide(picking, slots, [], true);

  const packed: Packed = { entries: [], kits: new Set() };
  for (const slot of decided) {
    if (slot.kind === 'kit') {
      packed.kits.add(slot.id);
      continue;
    }
    if (addEntry(packed, slot).conflict && slot.at !== undefined) {
      s.warnings.push({
        check: 'resolve',
        code: 'loadout-model-conflict',
        ...slot.at,
        message: `${slot.role} is already packed with another model; the first model is kept`,
      });
    }
    for (const via of laterVias(f, slot.via)) addEntry(packed, { ...slot, via });
  }

  const added = autoInclude(s, packed, reqs);
  const requirements = reqs.map((r): RequirementState => {
    const isActive = active(s, packed, r);
    const evaluated = roleTargets(r.target);
    return {
      relation: r.id,
      strength: r.strength,
      active: isActive,
      evaluated,
      met: isActive && evaluated ? met(s, packed, r) : null,
      autoIncluded: added.has(r.id),
    };
  });
  return { packed, oneOf: picking.picks, requirements, excluded: f.excluded };
}
