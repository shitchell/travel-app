/**
 * The expression seam (DESIGN §7, §5.5 "Time functions in CEL", §20; design:D58, design:D67,
 * design:D68, design:D160; residue C5-08, C5-12, C5-13). Browser-safe: cel-js uses no `eval`.
 *
 * `CEL_TABLE` is the one table of CEL types, variables, functions and operators (D68): the
 * environment is built from it, and the CEL-types check (`cel-check.ts`) checks against that same
 * environment. `createEvaluator` picks a dialect from a registry with one entry, `cel@1` (C5-13).
 *
 * How handlers see the evaluation's scope: building a cel-js `Environment` is costly, so each
 * evaluator builds its environment once. cel-js calls a function handler with its arguments only,
 * so the handlers that need the scope (`date()` for the owner's zone, `in_location` for the Legs)
 * read it from the evaluator's `current` slot. `evaluate` sets that slot for the synchronous
 * duration of the cel-js call and restores the previous value in `finally`, so a nested or
 * failed evaluation can't leak one scope into another. No handler is async, so no evaluation
 * outlives the slot.
 */
import { Environment } from '@marcbachmann/cel-js';
import type { RegisteredFunctionHandler } from '@marcbachmann/cel-js';
import {
  LocalDate,
  LocalDateTime,
  TimeError,
  daysAfter,
  daysBefore,
  localDateAt,
  parseTime,
  toInstant,
  wallKey,
} from './time.js';
import { ancestry, readTime, resolvedLocation, tripLocationIds, zoneFor } from './zones.js';
import type { Owner, TimeContext } from './zones.js';

/** The data behind the functions C6 and later chunks back (C5-08). */
export interface CelHost {
  owned?(roleId: string): boolean;
  visitCount?(activityId: string): number;
  lastVisit?(activityId: string): Date | null;
  tagged?(id: string, tag: string): boolean;
  during?(tag: string): boolean;
  table?(name: string, key: unknown): unknown;
}

/** What one evaluation sees. */
export interface CelScope {
  ctx: TimeContext;
  /** Whose expression it is, for `date()`'s zone; default `{kind: 'place'}`. */
  owner?: Owner;
  nowMs: number;
  vars?: { params?: unknown; row?: unknown; role?: unknown } | undefined;
  /**
   * The resolved settings, flat by key (`resolvedSettings(stack)`); CEL reads them nested by the
   * dots, `settings.ui.tab_cap` (DESIGN §15.5 "CEL context"; design:D160).
   */
  settings?: Readonly<Record<string, unknown>> | undefined;
  /** The current Location, if known (filled by the Location Service; design:D160). */
  location?: Readonly<Record<string, unknown>> | null | undefined;
}

export interface CheckResult {
  valid: boolean;
  /** The result's cel-js type name (`LocalDate`, `bool`, `dyn`, …). */
  type?: string;
  error?: string;
}

/** The Evaluator seam (DESIGN §20). `check` never throws. */
export interface Evaluator {
  readonly dialect: string;
  check(expr: string): CheckResult;
  evaluate(expr: string, scope: CelScope): unknown;
}

interface TripFields {
  id?: string;
  name?: string;
  start: LocalDate;
  end: LocalDate;
  legs: { location: string; from: LocalDate; to: LocalDate | null }[];
  locations: Record<string, unknown>[];
  countries: string[];
  /** Calendar days from `start` to `end` (CEL `int`). */
  nights: bigint;
  languages: string[];
}

/** The trip as CEL sees it (`Trip`). */
export class CelTrip implements TripFields {
  id?: string;
  name?: string;
  start: LocalDate;
  end: LocalDate;
  legs: TripFields['legs'];
  locations: Record<string, unknown>[];
  countries: string[];
  nights: bigint;
  languages: string[];

  constructor(init: TripFields) {
    if (init.id !== undefined) this.id = init.id;
    if (init.name !== undefined) this.name = init.name;
    this.start = init.start;
    this.end = init.end;
    this.legs = init.legs;
    this.locations = init.locations;
    this.countries = init.countries;
    this.nights = init.nights;
    this.languages = init.languages;
  }
}

/** The distinct string values of `key` over `records`, in order; a list value adds each entry. */
export function distinctValues(records: readonly Record<string, unknown>[], key: string): string[] {
  const out: string[] = [];
  for (const record of records) {
    const value = record[key];
    const values: unknown[] = Array.isArray(value) ? value : [value];
    for (const v of values) if (typeof v === 'string' && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Calendar days from `start` to `end` (`YYYY-MM-DD` each); 0 when either can't be read. */
export function nightsBetween(start: string, end: string): number {
  const day = (text: string): number | undefined => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    return m === null ? undefined : Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  };
  const a = day(start);
  const b = day(end);
  return a === undefined || b === undefined ? 0 : Math.round((b - a) / 86_400_000);
}

/** What a handler factory gets: the scope of the evaluation in progress, and the host. */
interface Runtime {
  scope(): CelScope;
  host: CelHost | undefined;
}

interface FunctionEntry {
  signature: string;
  handler: (rt: Runtime) => RegisteredFunctionHandler;
}

const TIMESTAMP = 'google.protobuf.Timestamp';

type Num = number | bigint;

function numbers(fn: string, list: unknown): Num[] {
  if (!Array.isArray(list)) throw new Error(`${fn}() takes a list`);
  if (list.length === 0) throw new Error(`${fn}() of an empty list`);
  return list.map((x: unknown) => {
    if (typeof x === 'number' || typeof x === 'bigint') return x;
    throw new Error(`${fn}() takes a list of numbers`);
  });
}

/**
 * -1, 0 or 1 as `a` is below, equal to or above `b`, exactly: two BigInts compare as BigInts, a
 * BigInt against an integral double compares as BigInts too, and only a fractional double (or a
 * non-finite one) compares as a number, where the BigInt's rounding can't cross it.
 */
function compare(a: Num, b: Num): number {
  const exact = (x: Num): bigint | undefined =>
    typeof x === 'bigint' ? x : Number.isInteger(x) ? BigInt(x) : undefined;
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    const ea = exact(a);
    const eb = exact(b);
    if (ea !== undefined && eb !== undefined) return ea < eb ? -1 : ea > eb ? 1 : 0;
  }
  const na = Number(a);
  const nb = Number(b);
  return na < nb ? -1 : na > nb ? 1 : 0;
}

function pick(fn: string, list: unknown, better: (order: number) => boolean): Num {
  const xs = numbers(fn, list);
  return xs.reduce((best, x) => (better(compare(x, best)) ? x : best));
}

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/**
 * All-BigInt → BigInt, with CEL's int64 overflow check after each addition (as a chain of `+`
 * has); else a double.
 */
function sum(list: Num[]): Num {
  if (list.every((x) => typeof x === 'bigint')) {
    return list.reduce((a, b) => {
      const total = a + b;
      if (total < INT64_MIN || total > INT64_MAX) throw new Error('sum(): integer overflow');
      return total;
    }, 0n);
  }
  return list.reduce<number>((a, b) => a + Number(b), 0);
}

/** The host, when it provides `key`; else an evaluation error naming the CEL function. */
function hosted(rt: Runtime, key: keyof CelHost, cel: string): Required<CelHost> {
  const { host } = rt;
  if (host?.[key] === undefined) {
    throw new Error(`${cel}() has no data behind it here (no host provides it)`);
  }
  return host as Required<CelHost>;
}

/** `in_location(id)`: some Leg's location is `id`, under it, or lists it in `member_of`. */
function inLocation(ctx: TimeContext, id: string): boolean {
  // The Leg's own location is compared first: `ancestry` stops at once on an ID missing from
  // `ctx.locations`, and such a Leg still is at `id`.
  return (ctx.trip.legs ?? []).some(
    (leg) =>
      leg.location === id ||
      ancestry(ctx, leg.location).some(
        ([at, loc]) => at === id || (Array.isArray(loc.member_of) && loc.member_of.includes(id)),
      ),
  );
}

/** Marks a handler's typed parameters as what cel-js passes for the signature. */
const handler = (fn: RegisteredFunctionHandler): RegisteredFunctionHandler => fn;

const COMPARISONS = {
  '==': (a: number, b: number) => a === b,
  '<': (a: number, b: number) => a < b,
  '<=': (a: number, b: number) => a <= b,
  '>': (a: number, b: number) => a > b,
  '>=': (a: number, b: number) => a >= b,
} as const;

type Local = LocalDate | LocalDateTime;

function instantMs(v: Local | Date): number {
  return v instanceof Date ? v.getTime() : toInstant(v).getTime();
}

const wall = (v: Local | Date): number => (v instanceof Date ? v.getTime() : wallKey(v));

/** Each operand pair: same-type pairs compare wall clocks, a pair with a timestamp instants. */
const OPERAND_PAIRS: readonly (readonly [string, string, (v: Local | Date) => number])[] = [
  ['LocalDate', 'LocalDate', wall],
  ['LocalDateTime', 'LocalDateTime', wall],
  ['LocalDate', TIMESTAMP, instantMs],
  [TIMESTAMP, 'LocalDate', instantMs],
  ['LocalDateTime', TIMESTAMP, instantMs],
  [TIMESTAMP, 'LocalDateTime', instantMs],
];

const FUNCTIONS: readonly FunctionEntry[] = [
  {
    signature: 'date(string): LocalDate',
    handler: (rt) =>
      handler((text: string) => {
        const p = parseTime(text);
        if (p.kind !== 'date') throw new TimeError(`date() takes YYYY-MM-DD, not ${text}`);
        const { ctx, owner } = rt.scope();
        const zone = zoneFor(ctx, owner ?? { kind: 'place' }, p.date);
        return new LocalDate(p.year, p.month, p.day, zone);
      }),
  },
  { signature: `instant(LocalDate): ${TIMESTAMP}`, handler: () => handler(toInstant) },
  { signature: `instant(LocalDateTime): ${TIMESTAMP}`, handler: () => handler(toInstant) },
  {
    signature: 'days_before(LocalDate, int): LocalDate',
    handler: () => handler((d: LocalDate, n: bigint) => daysBefore(d, Number(n))),
  },
  {
    signature: 'days_before(LocalDateTime, int): LocalDateTime',
    handler: () => handler((d: LocalDateTime, n: bigint) => daysBefore(d, Number(n))),
  },
  {
    signature: 'days_after(LocalDate, int): LocalDate',
    handler: () => handler((d: LocalDate, n: bigint) => daysAfter(d, Number(n))),
  },
  {
    signature: 'days_after(LocalDateTime, int): LocalDateTime',
    handler: () => handler((d: LocalDateTime, n: bigint) => daysAfter(d, Number(n))),
  },
  {
    signature: 'least(list<dyn>): dyn',
    handler: () => handler((l: unknown) => pick('least', l, (order) => order < 0)),
  },
  {
    signature: 'greatest(list<dyn>): dyn',
    handler: () => handler((l: unknown) => pick('greatest', l, (order) => order > 0)),
  },
  {
    signature: 'sum(list<dyn>): dyn',
    handler: () => handler((l: unknown) => sum(numbers('sum', l))),
  },
  {
    signature: 'avg(list<dyn>): double',
    handler: () =>
      handler((l: unknown) => {
        const xs = numbers('avg', l);
        return xs.reduce<number>((a, b) => a + Number(b), 0) / xs.length;
      }),
  },
  {
    signature: 'in_location(string): bool',
    handler: (rt) => handler((id: string) => inLocation(rt.scope().ctx, id)),
  },
  {
    signature: 'owned(string): bool',
    handler: (rt) => handler((id: string) => hosted(rt, 'owned', 'owned').owned(id)),
  },
  {
    signature: 'visit_count(string): int',
    handler: (rt) =>
      handler((id: string) =>
        BigInt(Math.trunc(hosted(rt, 'visitCount', 'visit_count').visitCount(id))),
      ),
  },
  {
    signature: 'last_visit(string): dyn',
    handler: (rt) => handler((id: string) => hosted(rt, 'lastVisit', 'last_visit').lastVisit(id)),
  },
  {
    signature: 'tagged(string, string): bool',
    handler: (rt) =>
      handler((id: string, tag: string) => hosted(rt, 'tagged', 'tagged').tagged(id, tag)),
  },
  {
    signature: 'during(string): bool',
    handler: (rt) => handler((tag: string) => hosted(rt, 'during', 'during').during(tag)),
  },
  {
    signature: 'table(string, dyn): dyn',
    handler: (rt) =>
      handler(
        (name: string, key: unknown) => hosted(rt, 'table', 'table').table(name, key) ?? null,
      ),
  },
];

/**
 * The one table (D68): types, variables, functions (signature and handler factory) and the
 * comparison operators (`==` only; cel-js derives `!=`, and registering it too throws).
 */
export const CEL_TABLE = {
  types: {
    LocalDate: { ctor: LocalDate },
    LocalDateTime: { ctor: LocalDateTime },
    Trip: {
      ctor: CelTrip,
      fields: {
        id: 'string',
        name: 'string',
        start: 'LocalDate',
        end: 'LocalDate',
        legs: 'list<dyn>',
        locations: 'list<dyn>',
        countries: 'list<string>',
        nights: 'int',
        languages: 'list<string>',
      },
    },
  },
  /**
   * `location` and `settings` (D160): reserved in phase 1, populated from the scope since C23b.
   * Both stay `dyn` here: the evaluator is built without the settings registry, so `settings`
   * is typed at run time rather than check time: a `number` setting is always a double (and a
   * `number` param likewise), a boolean a bool, a string a string (`nestedSettings`; C23b review F1).
   */
  variables: {
    trip: 'Trip',
    today: 'LocalDate',
    now: TIMESTAMP,
    location: 'dyn',
    settings: 'dyn',
    params: 'dyn',
    row: 'dyn',
    role: 'dyn',
  },
  functions: FUNCTIONS,
  // cel-js registers `A == B` for `B == A` too, so `==` is listed once per unordered pair.
  operators: OPERAND_PAIRS.flatMap(([left, right, key]) =>
    Object.entries(COMPARISONS)
      .filter(([op]) => !(op === '==' && left === TIMESTAMP))
      .map(([op, cmp]) => ({
        signature: `${left} ${op} ${right}`,
        handler: (a: Local | Date, b: Local | Date) => cmp(key(a), key(b)),
      })),
  ),
} as const;

/** The trip value CEL sees (contract "Evaluation values"). */
function tripValue(ctx: TimeContext): CelTrip {
  const date = (owner: Owner, text: string): LocalDate => {
    const v = readTime(ctx, owner, text);
    if (!(v instanceof LocalDate)) throw new TimeError(`${text} is not a date`);
    return v;
  };
  const legs = (ctx.trip.legs ?? []).map((leg) => {
    const at: Owner = { kind: 'place', location: leg.location };
    return {
      location: leg.location,
      from: date(at, leg.from),
      to: leg.to === undefined ? null : date(at, leg.to),
    };
  });
  // D11's list: each Leg's location and its ancestors, then the member_of targets (C6-10).
  const locations = tripLocationIds(ctx).map((id) => resolvedLocation(ctx, id));
  const place: Owner = { kind: 'place' };
  return new CelTrip({
    ...(ctx.trip.id === undefined ? {} : { id: ctx.trip.id }),
    ...(ctx.trip.name === undefined ? {} : { name: ctx.trip.name }),
    start: date(place, ctx.trip.start),
    end: date(place, ctx.trip.end),
    legs,
    locations,
    countries: distinctValues(locations, 'country'),
    nights: BigInt(nightsBetween(ctx.trip.start, ctx.trip.end)),
    languages: distinctValues(locations, 'languages'),
  });
}

/** A JSON value as CEL sees it: integers become CEL ints; everything else as is. */
export function celValue(v: unknown): unknown {
  if (typeof v === 'number') return Number.isInteger(v) ? BigInt(v) : v;
  if (Array.isArray(v)) return v.map(celValue);
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, celValue(x)]));
  }
  return v;
}

/**
 * A value declared `number` (a setting, or a param whose default is a number) as CEL sees it: always
 * a double, so a whole number a user sets still mixes with double arithmetic (C23b review F1).
 * Anything else goes through `celValue`.
 */
export function celDeclaredNumber(v: unknown): unknown {
  return typeof v === 'number' ? v : celValue(v);
}

/**
 * Flat dotted settings keys as nested maps (`{'ui.tab_cap': 4}` → `{ui: {tab_cap: 4.0}}`), values as
 * CEL sees them. A top-level number is a double: `number` is the registry's one numeric type, and
 * the stack admits a number only for a `number` declaration, so that is converting by the
 * declaration (C23b review F1). Numbers inside an `array` or `object` value have no declared type
 * and go through `celValue`. Where a key is also another key's prefix, the shorter key's value
 * stands: no deeper key is written into it.
 */
export function nestedSettings(flat: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  /** The objects that are some key's value, not maps the walk made: closed to deeper keys. */
  const values = new Set<unknown>();
  const keys = Object.keys(flat).sort((a, b) => a.split('.').length - b.split('.').length);
  for (const key of keys) {
    const parts = key.split('.');
    const leaf = parts.pop() as string;
    let node: Record<string, unknown> | undefined = out;
    for (const part of parts) {
      const next: unknown = node[part];
      if (next === undefined) {
        const fresh: Record<string, unknown> = {};
        node[part] = fresh;
        node = fresh;
      } else if (typeof next === 'object' && next !== null && !values.has(next)) {
        node = next as Record<string, unknown>;
      } else {
        node = undefined;
        break;
      }
    }
    if (node !== undefined && !Object.hasOwn(node, leaf)) {
      const value = celDeclaredNumber(flat[key]);
      node[leaf] = value;
      values.add(value);
    }
  }
  return out;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function createCel1(host: CelHost | undefined): Evaluator {
  let current: CelScope | undefined;
  const rt: Runtime = {
    host,
    scope() {
      if (current === undefined) throw new Error('a scoped CEL function ran outside evaluate()');
      return current;
    },
  };
  const env = new Environment({ unlistedVariablesAreDyn: false });
  for (const [name, def] of Object.entries(CEL_TABLE.types)) env.registerType(name, def);
  for (const [name, type] of Object.entries(CEL_TABLE.variables)) env.registerVariable(name, type);
  for (const f of CEL_TABLE.functions) env.registerFunction(f.signature, f.handler(rt));
  for (const o of CEL_TABLE.operators) env.registerOperator(o.signature, o.handler);

  return {
    dialect: 'cel@1',
    check(expr) {
      try {
        const r = env.check(expr);
        if (!r.valid) return { valid: false, error: message(r.error ?? 'invalid expression') };
        return r.type === undefined ? { valid: true } : { valid: true, type: r.type };
      } catch (err) {
        return { valid: false, error: message(err) };
      }
    },
    evaluate(expr, scope) {
      const { ctx, nowMs, vars, settings, location } = scope;
      const now = new Date(nowMs);
      const context = {
        trip: tripValue(ctx),
        today: localDateAt(now, ctx.deviceZone),
        now,
        location: location === undefined || location === null ? null : celValue(location),
        settings: settings === undefined ? null : nestedSettings(settings),
        params: vars?.params ?? null,
        row: vars?.row ?? null,
        role: vars?.role ?? null,
      };
      const previous = current;
      current = scope;
      try {
        return env.evaluate(expr, context) as unknown;
      } finally {
        current = previous;
      }
    },
  };
}

/** The expression dialects (C5-13): only `cel@1`, cel-js 8.0.0 with `CEL_TABLE`. */
const DIALECTS: Readonly<Record<string, (host: CelHost | undefined) => Evaluator>> = {
  'cel@1': createCel1,
};

/** An evaluator for `dialect` (a manifest's `expr`); an unregistered one throws. */
export function createEvaluator(dialect = 'cel@1', host?: CelHost): Evaluator {
  const make = Object.hasOwn(DIALECTS, dialect) ? DIALECTS[dialect] : undefined;
  if (make === undefined) {
    throw new Error(`unknown expression dialect ${JSON.stringify(dialect)} (known: cel@1)`);
  }
  return make(host);
}
