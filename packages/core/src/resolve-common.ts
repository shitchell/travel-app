/**
 * What the resolver's parts share (plan v0.1 C6; residue C6-04, C6-06, C6-08): the per-trip
 * scope, CEL evaluation with findings, relation endpoints and the built-in relation types.
 * `core` acts on relation effects, never on a type name (P10). Browser-safe.
 */
import type { CelScope, Evaluator } from './cel.js';
import type { LoadOk } from './loader.js';
import { isCalendarDate } from './time.js';
import type { Finding } from './validator.js';
import type { Owner, TimeContext } from './zones.js';

export type Obj = Record<string, unknown>;

export function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A record's own field, or undefined (records come from JSON, so no prototype lookups). */
export function own(record: unknown, key: string): unknown {
  return isObject(record) && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** An ID as a JSON Pointer token. */
export function token(id: string): string {
  return id.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** A relation type: whether it is symmetric, and the effects (named handlers) it has (C6-06). */
export interface RelationType {
  symmetric: boolean;
  effects: readonly string[];
}

/** DESIGN §3.3's table of relation types (residue C6-06). */
export const BUILTIN_RELATION_TYPES: Readonly<Record<string, RelationType>> = {
  requires: { symmetric: false, effects: ['requirement', 'auto-include'] },
  alternatives: {
    symmetric: true,
    effects: [
      'warn-if-both',
      'suggest-swap',
      'one-of-source',
      'history-group',
      'wanted-priority',
      'search-link',
    ],
  },
  substitutes_for: { symmetric: false, effects: ['suggest-swap', 'search-link'] },
  pairs_with: { symmetric: true, effects: ['suggest'] },
  consumes: { symmetric: false, effects: ['restock-task'] },
  triggers: { symmetric: false, effects: ['include-task'] },
  depends_on: { symmetric: false, effects: ['blocked-by'] },
  available_at: { symmetric: false, effects: ['candidate-tier:local'] },
};

/** One entity of a relation endpoint (`{role|model|kit|task|activity|location|trip: id, qty?}`). */
export interface Entity {
  kind: 'role' | 'model' | 'kit' | 'task' | 'activity' | 'location' | 'trip';
  id: string;
  raw: Obj;
}

const KINDS: readonly Entity['kind'][] = [
  'role',
  'model',
  'kit',
  'task',
  'activity',
  'location',
  'trip',
];

function entityOf(value: unknown): Entity | undefined {
  if (!isObject(value)) return undefined;
  for (const kind of KINDS) {
    const id = own(value, kind);
    if (typeof id === 'string') return { kind, id, raw: value };
  }
  return undefined;
}

/** An endpoint's entities (a list endpoint gives several), or `capability` for a capability spec. */
export function endpoint(value: unknown): Entity[] | 'capability' | undefined {
  if (Array.isArray(value)) {
    const out = value.map(entityOf).filter((e): e is Entity => e !== undefined);
    return out.length > 0 ? out : undefined;
  }
  if (isObject(value) && typeof own(value, 'cap') === 'string') return 'capability';
  const e = entityOf(value);
  return e === undefined ? undefined : [e];
}

/** What a trip's resolution reads and reports into. */
export interface Scope {
  tripId: string;
  load: LoadOk;
  ctx: TimeContext;
  nowMs: number;
  evaluator: Evaluator;
  roles: Readonly<Obj>;
  models: Readonly<Obj>;
  kits: Readonly<Obj>;
  relations: Readonly<Obj>;
  templates: Readonly<Obj>;
  relationTypes: Readonly<Record<string, RelationType>>;
  /** D11's location list (C6-10). */
  locations: readonly string[];
  /** Activities in `optional_activities` or named by an event in range. */
  activities: ReadonlySet<string>;
  /** The trip's subtree of `state/ticks.json` (C18), if any. */
  ticks?: unknown;
  errors: Finding[];
  warnings: Finding[];
}

/** Whether a time literal names an impossible calendar day (`2026-02-30`; C6-14). */
export function impossibleDay(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (m === null) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && !isCalendarDate(year, month, day);
}

/** The file a record came from, as `load.files` names it. */
export function fileOf(load: LoadOk, collection: string, id: string): string {
  const files = load.files[collection];
  return files !== undefined && Object.hasOwn(files, id) ? (files[id] ?? '') : '';
}

/** Whether a relation's type has `effect`. */
export function hasEffect(s: Scope, relation: unknown, effect: string): boolean {
  const type = own(relation, 'type');
  if (typeof type !== 'string' || !Object.hasOwn(s.relationTypes, type)) return false;
  return s.relationTypes[type]?.effects.includes(effect) ?? false;
}

/** The relation IDs with `effect`, sorted. */
export function relationsWith(s: Scope, effect: string): string[] {
  return Object.keys(s.relations)
    .filter((id) => hasEffect(s, s.relations[id], effect))
    .sort();
}

export interface Where {
  file: string;
  path: string;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Evaluates `expr`; a failure is a `cel-eval` error at `at`. */
export function evalCel(
  s: Scope,
  expr: string,
  at: Where,
  opts: { owner?: Owner; vars?: CelScope['vars'] } = {},
): { ok: true; value: unknown } | { ok: false } {
  try {
    const value = s.evaluator.evaluate(expr, {
      ctx: s.ctx,
      owner: opts.owner ?? { kind: 'place' },
      nowMs: s.nowMs,
      vars: opts.vars,
    });
    return { ok: true, value };
  } catch (err) {
    s.errors.push({
      check: 'resolve',
      code: 'cel-eval',
      ...at,
      message: `${JSON.stringify(expr)} failed to evaluate: ${message(err)}`,
    });
    return { ok: false };
  }
}

/** A `when`: absent is true; anything but `true` (or a failure, reported) is false. */
export function evalWhen(s: Scope, when: unknown, at: Where): boolean {
  if (when === undefined) return true;
  if (typeof when !== 'string') return false;
  const out = evalCel(s, when, at);
  if (!out.ok) return false;
  if (typeof out.value === 'boolean') return out.value;
  s.errors.push({
    check: 'resolve',
    code: 'cel-eval',
    ...at,
    message: `the when ${JSON.stringify(when)} did not give a bool`,
  });
  return false;
}

/**
 * A `qty`: absent is 1; an int as is; a CEL string evaluated, a fraction rounded up (C6-05).
 * A failure is reported and gives 1.
 */
export function evalQty(s: Scope, qty: unknown, at: Where): number {
  if (qty === undefined) return 1;
  if (typeof qty === 'number') return Math.max(0, Math.ceil(qty));
  if (typeof qty !== 'string') return 1;
  const out = evalCel(s, qty, at);
  if (!out.ok) return 1;
  const n = typeof out.value === 'bigint' ? Number(out.value) : out.value;
  if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return Math.ceil(n);
  s.errors.push({
    check: 'resolve',
    code: 'cel-eval',
    ...at,
    message: `the qty ${JSON.stringify(qty)} did not give a number of at least 0`,
  });
  return 1;
}
