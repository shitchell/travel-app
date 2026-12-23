/**
 * View evaluation (DESIGN §4.3, §15.2, §21 phase 1; design:D38, design:D146; plan v0.1 C14;
 * spec-gate choices `.ai/c14-spec.md` GAP-1..GAP-6). A View is a saved query
 * `{source, where, group_by, group_mode, order_by}` over a named row source; `evaluateView` gives
 * its rows as sections `[{section, items}]`, or a typed refusal. It never throws. Browser-safe.
 */
import { celDeclaredNumber, celValue } from './cel.js';
import type { CelScope, Evaluator } from './cel.js';
import type { LoadOk } from './loader.js';
import { paramDefault } from './settings.js';
import type { LoadoutEntry, ResolvedTrip } from './resolve.js';

export type ViewRow = Record<string, unknown>;

export interface ViewSection {
  /** The group value, or `null` (no `group_by`, or rows with no value). */
  section: unknown;
  items: ViewRow[];
}

export type ViewErrorCode =
  | 'invalid-view'
  | 'unknown-source'
  | 'cel-type'
  | 'cel-result-type'
  | 'cel-eval'
  | 'unsupported-scorer';

export interface ViewError {
  code: ViewErrorCode;
  message: string;
  /** A JSON pointer into the View. */
  path: string;
}

export type ViewResult = { ok: true; sections: ViewSection[] } | { ok: false; error: ViewError };

export interface ViewInput {
  /** Row-source name → its rows, in source order. */
  sources: Readonly<Record<string, readonly ViewRow[]>>;
  evaluator: Evaluator;
  /** The scope the `where` runs in; the View binds `row`. */
  scope: Omit<CelScope, 'vars'>;
  /**
   * Param values over the View's own `params` defaults, per param (`paramValues` of the settings
   * stack; DESIGN §15.5; design:D146, design:D159). `where` reads them as `params.<name>`.
   */
  params?: Readonly<Record<string, unknown>>;
}

interface OrderKey {
  field: string;
  desc: boolean;
  nullsFirst: boolean;
}

interface ParsedView {
  source: string;
  where?: string;
  groupBy?: string;
  groupFirst: boolean;
  order: OrderKey[];
  /** The View's declared params' defaults (a bare value or `{default, …}`). */
  params: Record<string, unknown>;
}

/** A refusal in flight; `evaluateView` turns it into its result. */
class Refusal extends Error {
  constructor(readonly error: ViewError) {
    super(error.message);
  }
}

const fail = (code: ViewErrorCode, path: string, message: string): Refusal =>
  new Refusal({ code, message, path });

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function optString(view: Record<string, unknown>, key: string): string | undefined {
  const v = view[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw fail('invalid-view', `/${key}`, `${key} must be a string`);
  return v;
}

function parseOrder(raw: unknown): OrderKey[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw fail('invalid-view', '/order_by', 'order_by must be a list');
  let scorerAt: number | undefined;
  const keys = raw.map((entry: unknown, i): OrderKey => {
    const at = `/order_by/${String(i)}`;
    if (!isObj(entry)) throw fail('invalid-view', at, 'an order_by entry must be an object');
    const { field, scorer, dir, nulls } = entry;
    if ((field === undefined) === (scorer === undefined)) {
      throw fail('invalid-view', at, 'an order_by entry needs exactly one of field and scorer');
    }
    if (field !== undefined && typeof field !== 'string') {
      throw fail('invalid-view', `${at}/field`, 'field must be a string');
    }
    if (scorer !== undefined && typeof scorer !== 'string') {
      throw fail('invalid-view', `${at}/scorer`, 'scorer must be a string');
    }
    if (dir !== undefined && dir !== 'asc' && dir !== 'desc') {
      throw fail('invalid-view', `${at}/dir`, 'dir must be asc or desc');
    }
    if (nulls !== undefined && nulls !== 'first' && nulls !== 'last') {
      throw fail('invalid-view', `${at}/nulls`, 'nulls must be first or last');
    }
    if (scorer !== undefined) scorerAt ??= i;
    return { field: field ?? '', desc: dir === 'desc', nullsFirst: nulls === 'first' };
  });
  if (scorerAt !== undefined) {
    throw fail(
      'unsupported-scorer',
      `/order_by/${String(scorerAt)}`,
      'order_by scorers are not supported yet (phase 2); order by a field',
    );
  }
  return keys;
}

function parseView(view: unknown): ParsedView {
  if (!isObj(view)) throw fail('invalid-view', '', 'a View must be an object');
  if (view['source'] === undefined) throw fail('invalid-view', '/source', 'a View needs a source');
  const source = optString(view, 'source') as string;
  const where = optString(view, 'where');
  const groupBy = optString(view, 'group_by');
  const mode = view['group_mode'];
  if (mode !== undefined && mode !== 'each' && mode !== 'first') {
    throw fail('invalid-view', '/group_mode', 'group_mode must be each or first');
  }
  const declared = view['params'];
  if (declared !== undefined && !isObj(declared)) {
    throw fail('invalid-view', '/params', 'params must be an object');
  }
  const params: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(declared ?? {})) params[name] = paramDefault(p);
  return {
    source,
    params,
    ...(where === undefined ? {} : { where }),
    ...(groupBy === undefined ? {} : { groupBy }),
    groupFirst: mode === 'first',
    order: parseOrder(view['order_by']),
  };
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function filter(
  rows: readonly ViewRow[],
  where: string,
  input: ViewInput,
  params: Record<string, unknown>,
): ViewRow[] {
  const checked = input.evaluator.check(where);
  if (!checked.valid) {
    throw fail('cel-type', '/where', `where ${JSON.stringify(where)}: ${checked.error ?? ''}`);
  }
  if (checked.type !== undefined && checked.type !== 'bool' && checked.type !== 'dyn') {
    throw fail('cel-result-type', '/where', `where gives ${checked.type}, not bool`);
  }
  // A param declared with a number default is a CEL double whatever its value (C23b review F1).
  const celParams = Object.fromEntries(
    Object.entries({ ...params, ...input.params }).map(([name, v]) => [
      name,
      typeof params[name] === 'number' ? celDeclaredNumber(v) : celValue(v),
    ]),
  );
  return rows.filter((row, i) => {
    let value: unknown;
    try {
      value = input.evaluator.evaluate(where, {
        ...input.scope,
        vars: { row: celValue(row), params: celParams },
      });
    } catch (err) {
      throw fail('cel-eval', '/where', `where failed on row ${String(i)}: ${message(err)}`);
    }
    if (typeof value !== 'boolean') {
      throw fail('cel-result-type', '/where', `where gave a non-bool on row ${String(i)}`);
    }
    return value;
  });
}

/** The value at a dotted path, or undefined. */
function at(row: unknown, path: string): unknown {
  let v: unknown = row;
  for (const key of path.split('.')) {
    if (!isObj(v) || !Object.hasOwn(v, key)) return undefined;
    v = v[key];
  }
  return v;
}

const isNull = (v: unknown): boolean => v === undefined || v === null;

/** Type rank for mixed-type keys, so the order stays total. */
function rank(v: unknown): number {
  if (typeof v === 'boolean') return 0;
  if (typeof v === 'number') return 1;
  if (typeof v === 'string') return 2;
  return 3;
}

function compare(a: unknown, b: unknown): number {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = typeof a === 'string' ? a : JSON.stringify(a);
  const sb = typeof b === 'string' ? b : JSON.stringify(b);
  if (typeof a === 'boolean') return Number(a) - Number(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function sortRows(rows: readonly ViewRow[], order: readonly OrderKey[]): ViewRow[] {
  const indexed = rows.map((row, i) => ({ row, i }));
  indexed.sort((x, y) => {
    for (const key of order) {
      const a = at(x.row, key.field);
      const b = at(y.row, key.field);
      const na = isNull(a);
      const nb = isNull(b);
      if (na || nb) {
        if (na && nb) continue;
        return (na ? -1 : 1) * (key.nullsFirst ? 1 : -1);
      }
      const c = compare(a, b);
      if (c !== 0) return key.desc ? -c : c;
    }
    return x.i - y.i;
  });
  return indexed.map((x) => x.row);
}

/** The group values of a row (none means the null section). */
function groupValues(row: ViewRow, path: string, first: boolean): unknown[] {
  const v = at(row, path);
  if (isNull(v)) return [];
  if (!Array.isArray(v)) return [v];
  const values = v.filter((x) => !isNull(x));
  return first ? values.slice(0, 1) : values;
}

const groupKey = (v: unknown): string => JSON.stringify(v);

function group(filtered: readonly ViewRow[], sorted: readonly ViewRow[], view: ParsedView) {
  const path = view.groupBy as string;
  const sections = new Map<string, ViewSection>();
  const nulls: ViewSection = { section: null, items: [] };
  for (const row of filtered) {
    for (const v of groupValues(row, path, view.groupFirst)) {
      const k = groupKey(v);
      if (!sections.has(k)) sections.set(k, { section: v, items: [] });
    }
  }
  for (const row of sorted) {
    const values = groupValues(row, path, view.groupFirst);
    if (values.length === 0) nulls.items.push(row);
    const seen = new Set<string>();
    for (const v of values) {
      const k = groupKey(v);
      if (seen.has(k)) continue;
      seen.add(k);
      sections.get(k)?.items.push(row);
    }
  }
  const out = [...sections.values()];
  if (nulls.items.length > 0) out.push(nulls);
  return out;
}

/** Evaluates `view` over `input.sources` (GAP-1, GAP-4..GAP-6). Never throws. */
export function evaluateView(view: unknown, input: ViewInput): ViewResult {
  try {
    const parsed = parseView(view);
    if (!Object.hasOwn(input.sources, parsed.source)) {
      throw fail(
        'unknown-source',
        '/source',
        `no row source ${JSON.stringify(parsed.source)} (known: ${Object.keys(input.sources).join(', ')})`,
      );
    }
    const rows = input.sources[parsed.source] ?? [];
    const filtered =
      parsed.where === undefined ? [...rows] : filter(rows, parsed.where, input, parsed.params);
    const sorted = sortRows(filtered, parsed.order);
    if (parsed.groupBy === undefined)
      return { ok: true, sections: [{ section: null, items: sorted }] };
    return { ok: true, sections: group(filtered, sorted, parsed) };
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, error: err.error };
    return { ok: false, error: { code: 'invalid-view', message: message(err), path: '' } };
  }
}

/** A Loadout entry as a row: its fields plus `kit`, the innermost kit of each via (GAP-3). */
export type LoadoutRow = LoadoutEntry & { kit: string[] } & ViewRow;

/** The `loadout` row source: one row per Loadout entry, in the resolver's order (GAP-3). */
export function loadoutRows(trip: ResolvedTrip): LoadoutRow[] {
  return trip.derived.loadout.map((entry) => {
    const kit: string[] = [];
    for (const via of entry.via) {
      const inner = via.kits?.at(-1);
      if (inner !== undefined && !kit.includes(inner)) kit.push(inner);
    }
    return { ...entry, kit };
  });
}

/**
 * The row sources for a load (GAP-2): every loaded collection as `{id, ...record}` rows in record
 * order, plus `loadout` when a resolved trip is given.
 */
export function viewSources(load: LoadOk, trip?: ResolvedTrip): Record<string, ViewRow[]> {
  const out: Record<string, ViewRow[]> = {};
  for (const [collection, records] of Object.entries(load.collections)) {
    out[collection] = Object.entries(records).map(([id, record]) => ({
      id,
      ...(isObj(record) ? record : {}),
    }));
  }
  if (trip !== undefined) out['loadout'] = loadoutRows(trip);
  return out;
}
