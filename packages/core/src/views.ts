/**
 * View evaluation (DESIGN §4.3, §15.2, §21 phases 1-2; design:D38, design:D146; plan v0.1 C14,
 * plan v0.2 C26; spec-gate choices `.ai/c14-spec.md` GAP-1..GAP-6 and chunk 47's
 * `.ai/reports/47-stuff-to-do-spec.md` calls 1, 2, 4, 5). A View is a saved query
 * `{source, where, group_by, group_mode, order_by, params, sections}` over a named row source;
 * `evaluateView` gives its rows as sections `[{section, items}]`, or a typed refusal. It never
 * throws. Browser-safe.
 *
 * Phase 2 (chunk 47): `order_by` scorers (records of the `scorers` collection, each a CEL
 * `expression` over `row` and its `params`, with a `dir`); the implicit dated-first key under
 * `params.undated_last` from the source's declared time field; `sections` placed by first match
 * with a trailing `section: null` for the rest; `hidden` (the rows the `where` drops) and
 * `showAll`, which shows them in one more trailing section marked `hidden: true`.
 */
import { celDeclaredNumber, celValue } from './cel.js';
import type { CelScope, Evaluator } from './cel.js';
import type { LoadOk } from './loader.js';
import { paramDefault } from './settings.js';
import type { LoadoutEntry, ResolvedTrip } from './resolve.js';

export type ViewRow = Record<string, unknown>;

export interface ViewSection {
  /** The section's id or group value, or `null` (no `group_by`, rows with no value or no section). */
  section: unknown;
  /** A View section's label, when it declares one. */
  label?: string;
  /** The rows the View's `where` drops, shown under `showAll` (call 2). */
  hidden?: true;
  items: ViewRow[];
}

export type ViewErrorCode =
  | 'invalid-view'
  | 'unknown-source'
  | 'unknown-scorer'
  | 'cel-type'
  | 'cel-result-type'
  | 'cel-eval';

export interface ViewError {
  code: ViewErrorCode;
  message: string;
  /** A JSON pointer into the View. */
  path: string;
}

export type ViewResult =
  | {
      ok: true;
      sections: ViewSection[];
      /** How many of the source's rows the View's `where` drops ("Show all (N)", call 2). */
      hidden: number;
    }
  | { ok: false; error: ViewError };

/**
 * A row source's declared time field (DESIGN §15.2 `registerRowSource(…, {timeField})`): a field
 * name (dotted path allowed) or an accessor. A row whose time is null or missing is undated.
 */
export type TimeField = string | ((row: ViewRow) => unknown);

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
  /** The `scorers` collection's records by id, for `order_by` scorer entries (call 4). */
  scorers?: Readonly<Record<string, unknown>>;
  /** Per scorer id, param values over that scorer's own `params` defaults. */
  scorerParams?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** Row-source name → its declared time field; a source with none gets no dated-first key. */
  timeFields?: Readonly<Record<string, TimeField>>;
  /** Show the rows the `where` drops too, in a trailing section marked `hidden` (call 2). */
  showAll?: boolean;
}

/** One sort key: a value per row (by its index in the filtered rows) and how it orders. */
interface OrderKey {
  value: (row: ViewRow, i: number) => unknown;
  desc: boolean;
  nullsFirst: boolean;
}

/** An `order_by` entry as declared. */
type OrderEntry =
  | { field: string; desc: boolean; nullsFirst: boolean }
  | { scorer: string; at: string; desc?: boolean; nullsFirst: boolean };

interface SectionDef {
  id: string;
  label?: string;
  where: string;
}

interface ParsedView {
  source: string;
  where?: string;
  groupBy?: string;
  groupFirst: boolean;
  order: OrderEntry[];
  sections?: SectionDef[];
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

function parseOrder(raw: unknown): OrderEntry[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw fail('invalid-view', '/order_by', 'order_by must be a list');
  return raw.map((entry: unknown, i): OrderEntry => {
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
    const nullsFirst = nulls === 'first';
    if (typeof scorer === 'string') {
      // An entry's own `dir` wins over the scorer's (a QueryList override flipping a sort).
      return { scorer, at, nullsFirst, ...(dir === undefined ? {} : { desc: dir === 'desc' }) };
    }
    return { field: field as string, desc: dir === 'desc', nullsFirst };
  });
}

function parseSections(raw: unknown): SectionDef[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw fail('invalid-view', '/sections', 'sections must be a list');
  return raw.map((entry: unknown, i): SectionDef => {
    const at = `/sections/${String(i)}`;
    if (!isObj(entry)) throw fail('invalid-view', at, 'a section must be an object');
    const { id, label, where } = entry;
    if (typeof id !== 'string' || id === '') {
      throw fail('invalid-view', `${at}/id`, 'a section needs a string id');
    }
    if (typeof where !== 'string') {
      throw fail('invalid-view', `${at}/where`, 'a section needs a CEL where');
    }
    if (label !== undefined && typeof label !== 'string') {
      throw fail('invalid-view', `${at}/label`, 'label must be a string');
    }
    return { id, where, ...(label === undefined ? {} : { label }) };
  });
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
  const sections = parseSections(view['sections']);
  return {
    source,
    params,
    ...(where === undefined ? {} : { where }),
    ...(groupBy === undefined ? {} : { groupBy }),
    ...(sections === undefined ? {} : { sections }),
    groupFirst: mode === 'first',
    order: parseOrder(view['order_by']),
  };
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Params as CEL sees them: the declared defaults with `values` over them. A param declared with a
 * number default is a CEL double whatever its value (C23b review F1).
 */
function celParamsOf(
  declared: Readonly<Record<string, unknown>>,
  values: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries({ ...declared, ...values }).map(([name, v]) => [
      name,
      typeof declared[name] === 'number' ? celDeclaredNumber(v) : celValue(v),
    ]),
  );
}

/** A CEL expression over `row` and `params`, type-checked once (`kind` names it in messages). */
function compile(
  expr: string,
  path: string,
  kind: string,
  input: ViewInput,
  celParams: Record<string, unknown>,
  want: 'bool' | 'any',
): (row: ViewRow, i: number) => unknown {
  const checked = input.evaluator.check(expr);
  if (!checked.valid) {
    throw fail('cel-type', path, `${kind} ${JSON.stringify(expr)}: ${checked.error ?? ''}`);
  }
  if (
    want === 'bool' &&
    checked.type !== undefined &&
    checked.type !== 'bool' &&
    checked.type !== 'dyn'
  ) {
    throw fail('cel-result-type', path, `${kind} gives ${checked.type}, not bool`);
  }
  return (row, i) => {
    let value: unknown;
    try {
      value = input.evaluator.evaluate(expr, {
        ...input.scope,
        vars: { row: celValue(row), params: celParams },
      });
    } catch (err) {
      throw fail('cel-eval', path, `${kind} failed on row ${String(i)}: ${message(err)}`);
    }
    if (want === 'bool' && typeof value !== 'boolean') {
      throw fail('cel-result-type', path, `${kind} gave a non-bool on row ${String(i)}`);
    }
    return value;
  };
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
  const indexed = rows.map((row, i) => ({
    row,
    i,
    keys: order.map((key) => key.value(row, i)),
  }));
  indexed.sort((x, y) => {
    for (const [k, key] of order.entries()) {
      const a = x.keys[k];
      const b = y.keys[k];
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

/** A CEL result as a sort value: ints as numbers, NaN as null. */
function sortValue(v: unknown): unknown {
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number' && Number.isNaN(v)) return null;
  return v;
}

/** The `order_by` entries as sort keys; a scorer entry evaluates its record's expression. */
function orderKeys(order: readonly OrderEntry[], input: ViewInput): OrderKey[] {
  return order.map((entry): OrderKey => {
    if ('field' in entry) {
      const { field } = entry;
      return { value: (row) => at(row, field), desc: entry.desc, nullsFirst: entry.nullsFirst };
    }
    const scorers = input.scorers ?? {};
    const record = Object.hasOwn(scorers, entry.scorer) ? scorers[entry.scorer] : undefined;
    if (!isObj(record) || typeof record['expression'] !== 'string') {
      throw fail(
        'unknown-scorer',
        entry.at,
        `no scorer ${JSON.stringify(entry.scorer)} with an expression (known: ${Object.keys(scorers).join(', ')})`,
      );
    }
    const declared: Record<string, unknown> = {};
    const own = record['params'];
    for (const [name, p] of Object.entries(isObj(own) ? own : {})) {
      declared[name] = paramDefault(p);
    }
    const celParams = celParamsOf(declared, input.scorerParams?.[entry.scorer]);
    const score = compile(
      record['expression'],
      entry.at,
      `scorer ${entry.scorer}`,
      input,
      celParams,
      'any',
    );
    return {
      value: (row, i) => sortValue(score(row, i)),
      desc: entry.desc ?? record['dir'] === 'desc',
      nullsFirst: entry.nullsFirst,
    };
  });
}

/** The implicit dated-first key (call 5), when the source declares a time field. */
function datedFirst(field: TimeField | undefined): OrderKey[] {
  if (field === undefined) return [];
  const time = typeof field === 'function' ? field : (row: ViewRow) => at(row, field);
  return [{ value: (row) => (isNull(time(row)) ? 1 : 0), desc: false, nullsFirst: false }];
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

function group(
  filtered: readonly ViewRow[],
  sorted: readonly ViewRow[],
  view: ParsedView,
): ViewSection[] {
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

/**
 * Sections by first match (call 1; design decision recorded in `.gvp/`): each row in the first
 * section whose `where` holds, in the View's order; the rest in a trailing `section: null`.
 * Sections left empty are omitted.
 */
function place(
  sorted: readonly ViewRow[],
  defs: readonly SectionDef[],
  input: ViewInput,
  celParams: Record<string, unknown>,
): ViewSection[] {
  const tests = defs.map((d, k) =>
    compile(d.where, `/sections/${String(k)}/where`, `section ${d.id}`, input, celParams, 'bool'),
  );
  const out: ViewSection[] = defs.map((d) => ({
    section: d.id,
    ...(d.label === undefined ? {} : { label: d.label }),
    items: [],
  }));
  const rest: ViewSection = { section: null, items: [] };
  sorted.forEach((row, i) => {
    const k = tests.findIndex((test) => test(row, i) === true);
    (k < 0 ? rest : (out[k] as ViewSection)).items.push(row);
  });
  return [...out, rest].filter((s) => s.items.length > 0);
}

/** Evaluates `view` over `input.sources` (GAP-1, GAP-4..GAP-6; chunk 47). Never throws. */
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
    const celParams = celParamsOf(parsed.params, input.params);
    const values = { ...parsed.params, ...input.params };
    const timeFields = input.timeFields ?? {};
    const order = [
      ...(values['undated_last'] === false
        ? []
        : datedFirst(
            Object.hasOwn(timeFields, parsed.source) ? timeFields[parsed.source] : undefined,
          )),
      ...orderKeys(parsed.order, input),
    ];
    let filtered = [...rows];
    let dropped: ViewRow[] = [];
    if (parsed.where !== undefined) {
      const keep = compile(parsed.where, '/where', 'where', input, celParams, 'bool');
      const kept = new Set<ViewRow>();
      rows.forEach((row, i) => {
        if (keep(row, i) === true) kept.add(row);
      });
      filtered = rows.filter((row) => kept.has(row));
      dropped = rows.filter((row) => !kept.has(row));
    }
    const sorted = sortRows(filtered, order);
    let sections: ViewSection[];
    if (parsed.sections !== undefined) {
      sections = place(sorted, parsed.sections, input, celParams);
    } else if (parsed.groupBy !== undefined) {
      sections = group(filtered, sorted, parsed);
    } else {
      sections = [{ section: null, items: sorted }];
    }
    if (input.showAll === true && dropped.length > 0) {
      sections.push({ section: null, hidden: true, items: sortRows(dropped, order) });
    }
    return { ok: true, sections, hidden: dropped.length };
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
