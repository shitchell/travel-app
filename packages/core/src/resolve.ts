/**
 * The resolver (plan v0.1 C6; DESIGN §2.4, §3.2-§3.4, §5.2, §5.5, §7, §8; design:D11, D20, D21,
 * D22, D28, D42-D45, D51, D73, D79; residue C6-01..C6-15; test-results/c6/contract.md).
 *
 * `resolveTrip` turns a loaded trip into its merged record (presets, then the trip), the derived
 * fields (nights, locations, countries, languages, events), the Loadout and the Tasks, with the
 * `--explain` record of each choice and the findings only the resolver can see.
 * `findResolveFindings` is what `trip validate` adds: every trip's findings, the `repeat` of every
 * Task template, and impossible calendar days. Browser-safe.
 */
import { createEvaluator, distinctValues, nightsBetween } from './cel.js';
import type { CelHost } from './cel.js';
import type { LoadOk } from './loader.js';
import { MergeError, expandPresets, identityFor, merge } from './merge.js';
import { checkRepeat } from './repeat.js';
import {
  BUILTIN_RELATION_TYPES,
  fileOf,
  impossibleDay,
  isObject,
  own,
  token,
} from './resolve-common.js';
import type { Obj, RelationType, Scope } from './resolve-common.js';
import { buildLoadout } from './resolve-loadout.js';
import type { Excluded, LoadoutEntry, OneOfPick, RequirementState } from './resolve-loadout.js';
import { assembleTasks } from './resolve-tasks.js';
import type { ResolvedTask, TaskOff } from './resolve-tasks.js';
import { parseTime, utcMs } from './time.js';
import type { Finding } from './validator.js';
import { isUnder, resolvedLocation, tripLocationIds } from './zones.js';
import type { TimeContext } from './zones.js';

export { BUILTIN_RELATION_TYPES };
export type { RelationType };
export type { Excluded, LoadoutEntry, OneOfPick, RequirementState, ResolvedTask, TaskOff };

export interface ResolveInput {
  load: LoadOk;
  nowMs: number;
  deviceZone: string;
  /**
   * The resolved `calendar.home_tz` (design:D164; DESIGN §5.5), `zoneFor`'s step before the
   * device zone; absent when the setting is unset.
   */
  homeTz?: string;
  /** `defaults/tasks.json`'s records (without `$schema`): the lowest Task template layer. */
  builtinTasks?: Record<string, unknown>;
}

export interface ResolvedTrip {
  id: string;
  trip: Obj;
  derived: {
    nights: number;
    locations: string[];
    countries: string[];
    languages: string[];
    events: string[];
    loadout: LoadoutEntry[];
    tasks: ResolvedTask[];
  };
  explain: {
    layers: string[];
    fields: Record<string, string>;
    oneOf: OneOfPick[];
    requirements: RequirementState[];
    excluded: Excluded[];
    tasksOff: TaskOff[];
  };
  findings: { errors: Finding[]; warnings: Finding[] };
}

function collection(load: LoadOk, name: string): Obj {
  return load.collections[name] ?? {};
}

// ---- the CEL host (C6-11) ----

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** A visit's `at` as an instant; a wall-clock value is read as UTC. */
function visitMs(at: unknown): number | undefined {
  if (typeof at !== 'string') return undefined;
  try {
    const p = parseTime(at);
    if (p.kind === 'instant') return p.instant.getTime();
    const [hour, minute] = p.kind === 'local-datetime' ? [p.hour, p.minute] : [0, 0];
    return utcMs(p.year, p.month, p.day, hour, minute);
  } catch {
    return undefined;
  }
}

function makeHost(load: LoadOk, templates: Obj): CelHost {
  const roles = collection(load, 'roles');
  const models = collection(load, 'models');
  const record = (c: Obj, id: string): unknown => (Object.hasOwn(c, id) ? c[id] : undefined);
  const visits = Object.values(collection(load, 'visits'));
  const tagsOf = (id: string): string[] | undefined => {
    if (Object.hasOwn(roles, id)) return strings(own(roles[id], 'tags'));
    if (Object.hasOwn(models, id)) {
      const roleTags = strings(own(models[id], 'roles')).flatMap((r) =>
        strings(own(record(roles, r), 'tags')),
      );
      return [...strings(own(models[id], 'tags')), ...roleTags];
    }
    for (const c of [collection(load, 'kits'), templates, collection(load, 'activities')]) {
      if (Object.hasOwn(c, id)) return strings(own(c[id], 'tags'));
    }
    return undefined;
  };
  const tables = own(collection(load, 'vocab'), 'tables');
  return {
    owned: (role) =>
      Object.values(collection(load, 'owned')).some((unit) => {
        if (own(unit, 'status') !== 'active') return false;
        const model = own(unit, 'model');
        return (
          typeof model === 'string' && strings(own(record(models, model), 'roles')).includes(role)
        );
      }),
    tagged: (id, tag) => tagsOf(id)?.includes(tag) ?? false,
    table: (name, key) => {
      const table = own(tables, name);
      const k =
        typeof key === 'string'
          ? key
          : typeof key === 'number' || typeof key === 'bigint'
            ? String(key)
            : undefined;
      return k === undefined ? null : (own(table, k) ?? null);
    },
    visitCount: (activity) => visits.filter((v) => own(v, 'activity') === activity).length,
    lastVisit: (activity) => {
      const times = visits
        .filter((v) => own(v, 'activity') === activity)
        .map((v) => visitMs(own(v, 'at')))
        .filter((t): t is number => t !== undefined);
      return times.length === 0 ? null : new Date(Math.max(...times));
    },
  };
}

/** The built-in relation types, with `vocab.json#relations` replacing or adding entries (C6-06). */
function relationTypes(load: LoadOk): Record<string, RelationType> {
  const out: Record<string, RelationType> = { ...BUILTIN_RELATION_TYPES };
  const declared = own(collection(load, 'vocab'), 'relations');
  if (isObject(declared)) {
    for (const [name, def] of Object.entries(declared)) {
      out[name] = {
        symmetric: own(def, 'symmetric') === true,
        effects: strings(own(def, 'effects')),
      };
    }
  }
  return out;
}

// ---- presets and attribution (C6-12) ----

/** Every leaf of `value` (a scalar, an array, or an empty object), as JSON pointers. */
function leaves(value: unknown, at = ''): string[] {
  if (!isObject(value) || Object.keys(value).length === 0) return at === '' ? [] : [at];
  return Object.entries(value).flatMap(([k, v]) => leaves(v, `${at}/${token(k)}`));
}

function valueAt(value: unknown, pointer: string): unknown {
  let current = value;
  for (const raw of pointer.split('/').slice(1)) {
    current = own(current, raw.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  return current;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Merged {
  trip: Obj;
  layers: string[];
  fields: Record<string, string>;
}

/** The trip-list keys whose entries name Tasks: `tasks` and its merge operators. */
const TASK_KEYS = ['tasks', 'tasks=', 'tasks+', '+tasks', 'tasks*', 'tasks-', 'tasks@'];

/** An entry or anchor with a `template` and no `id`, given `id: <template>`. */
function withTaskId(entry: unknown): unknown {
  return isObject(entry) && typeof entry['template'] === 'string' && !Object.hasOwn(entry, 'id')
    ? { id: entry['template'], ...entry }
    : entry;
}

/**
 * A layer with every Task entry that has a `template` and no `id` given `id: <template>` (DESIGN:
 * the id defaults to the template), so the merge can key it (review round 1, CR2); so are the
 * object anchors (`after`, `before`) of `tasks@` and `tasks*` entries (review round 2, CR2-3).
 */
function withTaskIds(layer: unknown): unknown {
  if (!isObject(layer)) return layer;
  const out: Obj = { ...layer };
  for (const key of TASK_KEYS) {
    const list = out[key];
    if (!Array.isArray(list)) continue;
    const anchored = key === 'tasks@' || key === 'tasks*';
    out[key] = list.map((entry: unknown) => {
      const withId = withTaskId(entry);
      if (!anchored || !isObject(withId)) return withId;
      const copy: Obj = { ...withId };
      for (const where of ['after', 'before']) {
        if (Object.hasOwn(copy, where)) copy[where] = withTaskId(copy[where]);
      }
      return copy;
    });
  }
  return out;
}

/** A layer's plain keys only, recursively through objects: no merge operator can fail on it. */
function plainOnly(layer: unknown): unknown {
  if (!isObject(layer)) return layer;
  const out: Obj = {};
  for (const [k, v] of Object.entries(layer)) {
    if (/^[+]|[-+=*@]$/.test(k)) continue;
    out[k] = plainOnly(v);
  }
  return out;
}

/**
 * The trip with its presets applied, and which layer set each leaf (C6-12). A layer whose merge
 * fails is reported and skipped, so the others still apply; the trip's own layer then applies
 * its plain keys only, and the result never carries an operator key (review round 1, CR2).
 */
function mergeTrip(load: LoadOk, id: string, raw: unknown, errors: Finding[]): Merged {
  const tripFile = fileOf(load, 'trips', id);
  const opts = { identity: identityFor(load.manifest.collections['trips']) };
  const report = (err: MergeError, file: string, record: string): void => {
    errors.push({
      check: 'resolve',
      code: err.code,
      file,
      path: `/${token(record)}${err.path}`,
      message: err.message,
    });
  };
  let presets: { id: string; layer: unknown }[] = [];
  try {
    presets = expandPresets(raw, collection(load, 'presets'));
  } catch (err) {
    if (!(err instanceof MergeError)) throw err;
    report(err, tripFile, id);
  }
  const named = [
    ...presets.map((p) => ({ name: `preset:${p.id}`, record: p.id, layer: withTaskIds(p.layer) })),
    { name: 'trip', record: id, layer: withTaskIds(raw) },
  ];
  const applied: string[] = [];
  const steps: unknown[] = [{}];
  let acc: unknown = {};
  for (const { name, record, layer } of named) {
    try {
      acc = merge(acc, layer, opts);
    } catch (err) {
      if (!(err instanceof MergeError)) throw err;
      const isTrip = name === 'trip';
      report(err, isTrip ? tripFile : fileOf(load, 'presets', record), record);
      if (!isTrip) continue;
      acc = merge(acc, plainOnly(layer), opts);
    }
    applied.push(name);
    steps.push(acc);
  }
  const trip = isObject(acc) ? acc : {};
  const fields: Record<string, string> = {};
  for (const pointer of leaves(trip).sort()) {
    applied.forEach((name, i) => {
      if (!same(valueAt(steps[i], pointer), valueAt(steps[i + 1], pointer))) fields[pointer] = name;
    });
  }
  return { trip, layers: applied, fields };
}

// ---- one trip ----

interface Env {
  input: ResolveInput;
  evaluator: ReturnType<typeof createEvaluator>;
  templates: Obj;
  relationTypes: Record<string, RelationType>;
}

function templatesOf(load: LoadOk, builtinTasks: Record<string, unknown> | undefined): Obj {
  return { ...(builtinTasks ?? {}), ...collection(load, 'tasks') };
}

function evaluatorFor(load: LoadOk, templates: Obj): ReturnType<typeof createEvaluator> {
  const dialect = typeof load.manifest['expr'] === 'string' ? load.manifest['expr'] : 'cel@1';
  return createEvaluator(dialect, makeHost(load, templates));
}

/**
 * The resolver's own CEL evaluator for a load: its dialect and its host (`owned`, `tagged`,
 * `visit_count`, `last_visit`, `table`; C6-11), so a caller evaluating CEL outside the resolver,
 * such as `trip now --cel`, gets the same functions (residue C8-14, CR4; `travel-app:P24`).
 */
export function tripEvaluator(
  load: LoadOk,
  builtinTasks?: Record<string, unknown>,
): ReturnType<typeof createEvaluator> {
  return evaluatorFor(load, templatesOf(load, builtinTasks));
}

function makeEnv(input: ResolveInput): Env {
  const { load } = input;
  const templates = templatesOf(load, input.builtinTasks);
  return {
    input,
    evaluator: evaluatorFor(load, templates),
    templates,
    relationTypes: relationTypes(load),
  };
}

function timeContext(
  load: LoadOk,
  id: string,
  trip: Obj,
  deviceZone: string,
  homeTz?: string,
): TimeContext {
  const legs = (Array.isArray(trip['legs']) ? trip['legs'] : []).flatMap((leg: unknown) => {
    const location = own(leg, 'location');
    const from = own(leg, 'from');
    const to = own(leg, 'to');
    if (typeof location !== 'string' || typeof from !== 'string') return [];
    return [{ location, from, ...(typeof to === 'string' ? { to } : {}) }];
  });
  const name = own(trip, 'name');
  return {
    trip: {
      id,
      ...(typeof name === 'string' ? { name } : {}),
      start: typeof trip['start'] === 'string' ? trip['start'] : '',
      end: typeof trip['end'] === 'string' ? trip['end'] : '',
      legs,
    },
    locations: collection(load, 'locations') as TimeContext['locations'],
    scheduled: collection(load, 'calendar') as NonNullable<TimeContext['scheduled']>,
    deviceZone,
    ...(homeTz === undefined ? {} : { homeTz }),
  };
}

/**
 * The resolver's own time context for one trip (its presets applied), for a caller evaluating
 * CEL as of a time and place, such as `trip now --cel` (residue C8-09; `travel-app:P24`). Throws
 * when the load has no such trip.
 */
export function tripTimeContext(
  load: LoadOk,
  tripId: string,
  deviceZone: string,
  homeTz?: string,
): TimeContext {
  return timeContext(load, tripId, mergedTrip(load, tripId), deviceZone, homeTz);
}

/**
 * One trip with its presets applied, as the resolver merges it (merge findings dropped), for a
 * caller reading the trip's own fields, such as check-in candidates (COR-2). Throws when the
 * load has no such trip.
 */
export function mergedTrip(load: LoadOk, tripId: string): Obj {
  const trips = collection(load, 'trips');
  if (!Object.hasOwn(trips, tripId)) throw new Error(`there is no trip ${tripId}`);
  return mergeTrip(load, tripId, trips[tripId], []).trip;
}

/** Calendar entries dated in `[start, end]`, under a Leg's location or with none; by `at`, ID. */
export function eventsOf(ctx: TimeContext): string[] {
  const legs = (ctx.trip.legs ?? []).map((l) => l.location);
  const entries = Object.entries(ctx.scheduled ?? {}).flatMap(([id, entry]) => {
    const at = entry.at;
    if (typeof at !== 'string') return [];
    const date = at.slice(0, 10);
    if (date < ctx.trip.start || date > ctx.trip.end) return [];
    const loc = entry.location;
    if (typeof loc === 'string' && !legs.some((leg) => isUnder(ctx, loc, leg))) return [];
    return [{ id, at }];
  });
  entries.sort((a, b) => (a.at !== b.at ? (a.at < b.at ? -1 : 1) : a.id < b.id ? -1 : 1));
  return entries.map((e) => e.id);
}

function activitiesOf(trip: Obj, ctx: TimeContext, events: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const a of Array.isArray(trip['optional_activities']) ? trip['optional_activities'] : []) {
    const id = typeof a === 'string' ? a : own(a, 'activity');
    if (typeof id === 'string') out.add(id);
  }
  for (const id of events) {
    const activity = own(ctx.scheduled?.[id], 'activity');
    if (typeof activity === 'string') out.add(activity);
  }
  return out;
}

/** The whole finding, message included, as the CLI dedupes (review round 2, CR2-5). */
const findingKey = (f: Finding): string =>
  JSON.stringify([f.check, f.code, f.file, f.path, f.message]);

function dedupe(list: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  return list.filter((f) => {
    const key = findingKey(f);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function resolveOne(env: Env, id: string): ResolvedTrip {
  const { load, nowMs, deviceZone, homeTz } = env.input;
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  const raw = collection(load, 'trips')[id];
  const merged = mergeTrip(load, id, raw, errors);
  const { trip } = merged;
  const ctx = timeContext(load, id, trip, deviceZone, homeTz);
  const locationIds = tripLocationIds(ctx);
  const resolved = locationIds.map((l) => resolvedLocation(ctx, l));
  const events = eventsOf(ctx);
  const s: Scope = {
    tripId: id,
    load,
    ctx,
    nowMs,
    evaluator: env.evaluator,
    roles: collection(load, 'roles'),
    models: collection(load, 'models'),
    kits: collection(load, 'kits'),
    relations: collection(load, 'relations'),
    templates: env.templates,
    relationTypes: env.relationTypes,
    locations: locationIds,
    activities: activitiesOf(trip, ctx, events),
    ticks: collection(load, 'ticks')[id],
    errors,
    warnings,
  };
  const loadout = buildLoadout(s, trip['kits']);
  const tasks = assembleTasks(s, loadout.packed, trip['tasks'], fileOf(load, 'trips', id));
  return {
    id,
    trip,
    derived: {
      nights: nightsBetween(ctx.trip.start, ctx.trip.end),
      locations: locationIds,
      countries: distinctValues(resolved, 'country'),
      languages: distinctValues(resolved, 'languages'),
      events,
      loadout: loadout.packed.entries,
      tasks: tasks.tasks,
    },
    explain: {
      layers: merged.layers,
      fields: merged.fields,
      oneOf: loadout.oneOf,
      requirements: loadout.requirements,
      excluded: loadout.excluded,
      tasksOff: tasks.tasksOff,
    },
    findings: { errors: dedupe(errors), warnings: dedupe(warnings) },
  };
}

/**
 * `resolveOne`, guarded: no exception from data escapes. An unexpected one gives the trip with no
 * Loadout or Tasks and one `resolve`/`internal` error naming its message (review round 1, CR5).
 */
function resolveSafely(env: Env, id: string): ResolvedTrip {
  try {
    return resolveOne(env, id);
  } catch (err) {
    return {
      id,
      trip: {},
      derived: {
        nights: 0,
        locations: [],
        countries: [],
        languages: [],
        events: [],
        loadout: [],
        tasks: [],
      },
      explain: { layers: [], fields: {}, oneOf: [], requirements: [], excluded: [], tasksOff: [] },
      findings: {
        errors: [
          {
            check: 'resolve',
            code: 'internal',
            file: fileOf(env.input.load, 'trips', id),
            path: `/${token(id)}`,
            message: `resolving ${id} failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        warnings: [],
      },
    };
  }
}

/** One trip, resolved (contract "Core API"). */
export function resolveTrip(input: ResolveInput, tripId: string): ResolvedTrip {
  if (!Object.hasOwn(collection(input.load, 'trips'), tripId)) {
    throw new Error(`there is no trip ${tripId}`);
  }
  return resolveSafely(makeEnv(input), tripId);
}

/** Every trip, resolved with one evaluator, keyed by ID in sorted order. */
export function resolveTrips(input: ResolveInput): Record<string, ResolvedTrip> {
  const env = makeEnv(input);
  const out: Record<string, ResolvedTrip> = {};
  for (const id of Object.keys(collection(input.load, 'trips')).sort()) {
    out[id] = resolveSafely(env, id);
  }
  return out;
}

// ---- trip validate's view (C6-08, C6-09, C6-14) ----

/** Whether `Intl` knows the zone. */
function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * What `trip validate` adds (contract "Core API"; pinned item 13): every trip's findings, then
 * `repeat-unsupported` on each Task template's `repeat`, then `impossible-date` on calendar
 * entries' `at`/`end` and trip Tasks' literal `due`. Deduped, in the order found.
 */
export function findResolveFindings(input: ResolveInput): {
  errors: Finding[];
  warnings: Finding[];
} {
  const { load } = input;
  const trips = resolveTrips(input);
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  for (const trip of Object.values(trips)) {
    errors.push(...trip.findings.errors);
    warnings.push(...trip.findings.warnings);
  }
  const templates = collection(load, 'tasks');
  for (const id of Object.keys(templates)) {
    const rule = own(templates[id], 'repeat');
    if (typeof rule !== 'string') continue;
    const check = checkRepeat(rule);
    if (check.ok) continue;
    errors.push({
      check: 'repeat',
      code: 'repeat-unsupported',
      file: fileOf(load, 'tasks', id),
      path: `/${token(id)}/repeat`,
      message: check.message,
    });
  }
  const impossible = (file: string, path: string, value: string): void => {
    errors.push({
      check: 'time',
      code: 'impossible-date',
      file,
      path,
      message: `${value} is not a calendar date`,
    });
  };
  const locations = collection(load, 'locations');
  for (const id of Object.keys(locations)) {
    const tz = own(locations[id], 'tz');
    if (typeof tz === 'string' && !knownZone(tz)) {
      errors.push({
        check: 'resolve',
        code: 'unknown-zone',
        file: fileOf(load, 'locations', id),
        path: `/${token(id)}/tz`,
        message: `${tz} is not a time zone this platform knows`,
      });
    }
  }
  const calendar = collection(load, 'calendar');
  for (const id of Object.keys(calendar)) {
    for (const field of ['at', 'end']) {
      const value = own(calendar[id], field);
      if (typeof value === 'string' && impossibleDay(value)) {
        impossible(fileOf(load, 'calendar', id), `/${token(id)}/${field}`, value);
      }
    }
  }
  for (const trip of Object.values(trips)) {
    const list = Array.isArray(trip.trip['tasks']) ? trip.trip['tasks'] : [];
    list.forEach((task: unknown, i) => {
      const value = own(task, 'due');
      if (typeof value === 'string' && impossibleDay(value)) {
        const path = `/${token(trip.id)}/tasks/${String(i)}/due`;
        impossible(fileOf(load, 'trips', trip.id), path, value);
      }
    });
  }
  return { errors: dedupe(errors), warnings: dedupe(warnings) };
}
