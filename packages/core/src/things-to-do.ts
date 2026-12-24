/**
 * Stuff To Do's row source, `things-to-do` (chunk 47, plan-v0.2 C26; spec
 * `.ai/reports/47-stuff-to-do-spec.md` call 3 and amendment "Row sources"; DESIGN-v25 §5.2
 * task-relevant trips, §15.2 row sources, §15.4; residue R7-05). Tasks come from every
 * task-relevant trip, Scheduled and Optional Activities from the active trips. Each row says how
 * far away in time and distance it is, so the `now` View's CEL `where`, its sections and the
 * scorers read plain numbers. Browser-safe and pure: the clock, zone and location come in.
 *
 * The row (a Decision, recorded in `.gvp/`):
 * - `id` (`<trip>/task/<task>`, `<trip>/scheduled/<entry>`, `<trip>/optional/<activity>`), `trip`,
 *   `trip_name`, `kind` (`task` | `scheduled` | `optional`), `title`;
 * - `at`: the row's time as a UTC ISO instant (a Task's `due` or next open occurrence, a date-only
 *   due at its local midnight; a Scheduled Activity's `at`; an Optional Activity's Activity's
 *   `at`), null when undated; it is the source's declared time field;
 * - `due_hours` (Tasks) and `starts_hours` (Activities): hours from the clock to `at`, negative
 *   when past, null when undated or of the other kind;
 * - `days_away`: device-local calendar days from today to `at` (0 today, 1 tomorrow), null undated;
 * - `distance_km`: from the location to the row's place (a calendar entry's `geo`, else its
 *   Location's, else its Activity's; an Activity's `geo`, else its `where` Locations'; a Task's
 *   `where` Locations'; the nearest when several), null when either is unknown;
 * - `in_window`: whether an Activity's `window` overlaps today, null when it has none;
 * - `priority` (a number or null), `done` (a Task's tick; Activities false), `activity` (the
 *   Activity id or null), `record` (`{collection, id}` a row opens; a Task's is its trip).
 */
import {
  distanceM,
  geoOf,
  instantOf,
  ownerOf,
  tripDay,
  windowBounds,
  windowOf,
  zoneOf,
} from './checkin.js';
import { activeTripIds } from './checkin.js';
import type { LatLon } from './checkin.js';
import type { LoadOk } from './loader.js';
import { isObject } from './registry.js';
import { eventsOf, mergedTrip, resolveTrips, tripTimeContext } from './resolve.js';
import type { ResolvedTask, ResolvedTrip } from './resolve.js';
import type { TimeField, ViewRow } from './views.js';
import type { TimeContext } from './zones.js';

type Obj = Record<string, unknown>;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** `todo.prep_horizon_days`'s built-in default (DESIGN §5.2, §15.5). */
export const DEFAULT_PREP_HORIZON_DAYS = 30;

/** The row sources' declared time fields (DESIGN §15.2 `timeField`); `loadout` declares none. */
export const ROW_SOURCE_TIME_FIELDS: Readonly<Record<string, TimeField>> = Object.freeze({
  'things-to-do': 'at',
});

export interface ThingsToDoOptions {
  nowMs: number;
  deviceZone: string;
  /** The resolved `calendar.home_tz`, the zone chain's home step (design:D164). */
  homeTz?: string | undefined;
  /** The current (or manually overridden) location; null or absent when unknown. */
  location?: LatLon | null | undefined;
  /** `todo.prep_horizon_days`; default 30. */
  prepHorizonDays?: number | undefined;
  /** `defaults/tasks.json`'s records, the resolver's lowest Task template layer. */
  builtinTasks?: Record<string, unknown> | undefined;
}

export interface ThingRow extends ViewRow {
  id: string;
  trip: string;
  trip_name: string;
  kind: 'task' | 'scheduled' | 'optional';
  title: string;
  at: string | null;
  due_hours: number | null;
  starts_hours: number | null;
  days_away: number | null;
  distance_km: number | null;
  in_window: boolean | null;
  priority: number | null;
  done: boolean;
  activity: string | null;
  record: { collection: string; id: string };
}

const collectionOf = (load: LoadOk, name: string): Obj => load.collections[name] ?? {};
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const child = (v: unknown, k: string): unknown =>
  isObject(v) && Object.hasOwn(v, k) ? v[k] : undefined;

/** `day` (`YYYY-MM-DD`) moved by `days`. */
const addDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const dayDiff = (a: string, b: string): number =>
  Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);

/** Every trip resolved as of the options' clock and zones (shared with `reminders.ts`). */
export function resolvedAll(load: LoadOk, opts: ThingsToDoOptions): Record<string, ResolvedTrip> {
  return resolveTrips({
    load,
    nowMs: opts.nowMs,
    deviceZone: opts.deviceZone,
    ...(opts.homeTz === undefined ? {} : { homeTz: opts.homeTz }),
    ...(opts.builtinTasks === undefined ? {} : { builtinTasks: opts.builtinTasks }),
  });
}

/** One Task's dues (its own, or its occurrences'), each as an instant and whether it is ticked. */
function duesOf(task: ResolvedTask, ticks: unknown): { ms: number; done: boolean; key?: string }[] {
  const occ = task['occurrences'];
  if (Array.isArray(occ)) {
    return occ.flatMap((o: unknown) => {
      const ms = Date.parse(String(child(o, 'instant')));
      if (Number.isNaN(ms)) return [];
      return [{ ms, done: child(o, 'ticked') === true, key: String(child(o, 'key')) }];
    });
  }
  const instant = task.due?.instant;
  if (typeof instant !== 'string') return [];
  const ms = Date.parse(instant);
  if (Number.isNaN(ms)) return [];
  return [{ ms, done: taskTicked(ticks, task.id) }];
}

/** The tick of the Task itself (no instance, no occurrence): `/<trip>/task/<id>/_/_/done`. */
export function taskTicked(ticks: unknown, id: string): boolean {
  return child(child(child(child(child(ticks, 'task'), id), '_'), '_'), 'done') === true;
}

/**
 * Whether a trip is task-relevant on `today` (DESIGN §5.2): from its earliest Task due, or
 * `start − horizon` when earlier, until the later of its `end` and its latest open Task due.
 */
function isTaskRelevant(
  ctx: TimeContext,
  resolved: ResolvedTrip,
  ticks: unknown,
  today: string,
  horizon: number,
  deviceZone: string,
): boolean {
  const { start, end } = ctx.trip;
  if (start === '' || end === '') return false;
  let lo = addDays(start, -horizon);
  let hi = end;
  for (const task of resolved.derived.tasks) {
    for (const due of duesOf(task, ticks)) {
      const day = tripDay(due.ms, deviceZone);
      if (day < lo) lo = day;
      if (!due.done && day > hi) hi = day;
    }
  }
  return lo <= today && today <= hi;
}

/** The trips whose Tasks Stuff To Do shows (DESIGN §5.2 "task-relevant"), sorted. */
export function taskRelevantTrips(load: LoadOk, opts: ThingsToDoOptions): string[] {
  return relevantFrom(load, opts, resolvedAll(load, opts));
}

/** `taskRelevantTrips` over trips already resolved (shared with `reminders.ts`). */
export function relevantFrom(
  load: LoadOk,
  opts: ThingsToDoOptions,
  resolved: Record<string, ResolvedTrip>,
): string[] {
  const today = tripDay(opts.nowMs, opts.deviceZone);
  const horizon = opts.prepHorizonDays ?? DEFAULT_PREP_HORIZON_DAYS;
  const ticks = collectionOf(load, 'ticks');
  return Object.keys(resolved)
    .sort()
    .filter((id) => {
      const trip = resolved[id] as ResolvedTrip;
      const ctx = tripTimeContext(load, id, opts.deviceZone, opts.homeTz);
      return isTaskRelevant(ctx, trip, child(ticks, id), today, horizon, opts.deviceZone);
    });
}

/** A Location's own `geo`, if any. */
function locationGeo(load: LoadOk, id: unknown): LatLon | undefined {
  return typeof id === 'string'
    ? geoOf(child(collectionOf(load, 'locations')[id], 'geo'))
    : undefined;
}

/** The `geo`s of a `where` (one Location id or a list). */
function whereGeos(load: LoadOk, where: unknown): LatLon[] {
  const ids = Array.isArray(where) ? where : [where];
  return ids.flatMap((id) => {
    const g = locationGeo(load, id);
    return g === undefined ? [] : [g];
  });
}

/** The km from `here` to the nearest of `places`, or null. */
function distanceKm(here: LatLon | null | undefined, places: readonly LatLon[]): number | null {
  if (here === null || here === undefined || places.length === 0) return null;
  return Math.min(...places.map((p) => distanceM(here, p))) / 1000;
}

interface Timing {
  at: string | null;
  hours: number | null;
  days_away: number | null;
}

function timing(ms: number | undefined, opts: ThingsToDoOptions, today: string): Timing {
  if (ms === undefined) return { at: null, hours: null, days_away: null };
  return {
    at: new Date(ms).toISOString(),
    hours: (ms - opts.nowMs) / HOUR_MS,
    days_away: dayDiff(tripDay(ms, opts.deviceZone), today),
  };
}

/** Whether an Activity's `window` overlaps today in `zone`; null when it has none. */
function inWindow(record: Obj, zone: string, today: string): boolean | null {
  const w = windowOf(record['window']);
  if (w === undefined) return null;
  const b = windowBounds(w, zone);
  const dayStart = instantOf(today, zone) ?? 0;
  const dayEnd = instantOf(today, zone, true) ?? 0;
  return (b.from === undefined || b.from < dayEnd) && (b.to === undefined || b.to > dayStart);
}

function taskRows(
  load: LoadOk,
  trip: ResolvedTrip,
  tripName: string,
  opts: ThingsToDoOptions,
  today: string,
): ThingRow[] {
  const ticks = child(collectionOf(load, 'ticks'), trip.id);
  return trip.derived.tasks.map((task): ThingRow => {
    const dues = duesOf(task, ticks);
    const repeating = Array.isArray(task['occurrences']);
    // A series shows its earliest unticked occurrence, an overdue one included, so a missed
    // occurrence doesn't silently drop out (DESIGN §5.2; C26-COR-02). It is done only once every
    // occurrence is ticked: an empty series (a rule with none) is never done.
    // Earliest by instant (an override can move an occurrence past a later key).
    const open = dues.filter((d) => !d.done).sort((a, b) => a.ms - b.ms);
    const next = repeating ? open[0] : dues[0];
    const t = timing(next?.ms, opts, today);
    const done = repeating ? dues.length > 0 && next === undefined : taskTicked(ticks, task.id);
    return {
      id: `${trip.id}/task/${task.id}${next?.key === undefined ? '' : `@${next.key}`}`,
      trip: trip.id,
      trip_name: tripName,
      kind: 'task',
      title: typeof task.text === 'string' && task.text !== '' ? task.text : task.id,
      at: t.at,
      due_hours: t.hours,
      starts_hours: null,
      days_away: t.days_away,
      distance_km: distanceKm(opts.location, whereGeos(load, task['where'])),
      in_window: null,
      priority: num(task['priority']),
      done,
      activity: null,
      record: { collection: 'trips', id: trip.id },
    };
  });
}

function activityRows(
  load: LoadOk,
  ctx: TimeContext,
  trip: ResolvedTrip,
  tripName: string,
  opts: ThingsToDoOptions,
  today: string,
): ThingRow[] {
  const activities = collectionOf(load, 'activities');
  const recordOf = (id: string | undefined): Obj =>
    id !== undefined && isObject(activities[id]) ? activities[id] : {};
  const activityPlaces = (record: Obj): LatLon[] => {
    const g = geoOf(record['geo']);
    return g === undefined ? whereGeos(load, record['where']) : [g];
  };
  const out: ThingRow[] = [];
  for (const eventId of eventsOf(ctx)) {
    const entry = ctx.scheduled?.[eventId];
    if (entry === undefined) continue;
    const activity = str(entry['activity']);
    const record = recordOf(activity);
    const at = str(entry.at);
    const zone = zoneOf(ctx, ownerOf(entry, 'location'), at, today);
    const t = timing(instantOf(at, zone), opts, today);
    const own = geoOf(entry['geo']) ?? locationGeo(load, entry['location']);
    out.push({
      id: `${trip.id}/scheduled/${eventId}`,
      trip: trip.id,
      trip_name: tripName,
      kind: 'scheduled',
      title: str(entry['name']) ?? str(record['name']) ?? activity ?? eventId,
      at: t.at,
      due_hours: null,
      starts_hours: t.hours,
      days_away: t.days_away,
      distance_km: distanceKm(opts.location, own === undefined ? activityPlaces(record) : [own]),
      in_window: null,
      priority: num(entry['priority']) ?? num(record['priority']),
      done: false,
      activity: activity ?? null,
      record: { collection: 'calendar', id: eventId },
    });
  }
  const optional = trip.trip['optional_activities'];
  const seen = new Set<string>();
  for (const e of Array.isArray(optional) ? optional : []) {
    const id = isObject(e) ? str(e['activity']) : str(e);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const record = recordOf(id);
    const at = str(record['at']);
    const zone = zoneOf(ctx, ownerOf(record, 'where'), at, today);
    const t = timing(instantOf(at, zone), opts, today);
    out.push({
      id: `${trip.id}/optional/${id}`,
      trip: trip.id,
      trip_name: tripName,
      kind: 'optional',
      title: str(record['name']) ?? id,
      at: t.at,
      due_hours: null,
      starts_hours: t.hours,
      days_away: t.days_away,
      distance_km: distanceKm(opts.location, activityPlaces(record)),
      in_window: inWindow(record, zone, today),
      priority: num(record['priority']),
      done: false,
      activity: id,
      record: { collection: 'activities', id },
    });
  }
  return out;
}

/**
 * The `things-to-do` rows (call 3): Tasks of every task-relevant trip, then the Scheduled and
 * Optional Activities of every active trip, trips in id order.
 */
export function thingsToDoRows(load: LoadOk, opts: ThingsToDoOptions): ThingRow[] {
  const resolved = resolvedAll(load, opts);
  const relevant = new Set(relevantFrom(load, opts, resolved));
  const active = new Set(activeTripIds(load, opts));
  const today = tripDay(opts.nowMs, opts.deviceZone);
  const out: ThingRow[] = [];
  for (const id of Object.keys(resolved).sort()) {
    const trip = resolved[id] as ResolvedTrip;
    const name = str(trip.trip['name']) ?? id;
    if (relevant.has(id)) out.push(...taskRows(load, trip, name, opts, today));
    if (active.has(id)) {
      const ctx = tripTimeContext(load, id, opts.deviceZone, opts.homeTz);
      out.push(...activityRows(load, ctx, trip, name, opts, today));
    }
  }
  return out;
}

/** A capture's plan (C26-COR-01): the `set` to enqueue, or why there is none. */
export type CapturePlan =
  | {
      ok: true;
      /** The trip's merged list (presets applied) plus the Activity. */
      value: unknown[];
      /** The trip record's own plain list, the field's value the op saw; absent when it has none. */
      base?: unknown;
    }
  | {
      ok: false;
      /** `listed`: the merged list has it; `operators`: the record edits the list with list
       * operators, which a `set` would bypass; `no-trip`: the load has no such trip. */
      reason: 'listed' | 'operators' | 'no-trip';
    };

const LIST_OPERATOR_KEY = /^(\+optional_activities|optional_activities[+*@=-])$/;

/**
 * Capture's one `set` of a trip's `optional_activities` (chunk 47 spec call 8; C26-COR-01). A plain
 * list replaces in the merge, so the value is the trip's merged list (its presets' lists included
 * when the record has no plain list of its own) plus the Activity, deduped by `activity`. A record
 * that edits the list with operators (`optional_activities+`, …) is refused: a plain `set` would
 * replace what they add.
 */
export function captureOptional(load: LoadOk, tripId: string, activity: string): CapturePlan {
  const trips = collectionOf(load, 'trips');
  const rec = trips[tripId];
  if (!Object.hasOwn(trips, tripId) || !isObject(rec)) return { ok: false, reason: 'no-trip' };
  if (Object.keys(rec).some((k) => LIST_OPERATOR_KEY.test(k))) {
    return { ok: false, reason: 'operators' };
  }
  const list = mergedTrip(load, tripId)['optional_activities'];
  const current = Array.isArray(list) ? (list as unknown[]) : [];
  const idOf = (e: unknown): unknown => (isObject(e) ? e['activity'] : e);
  if (current.some((e) => idOf(e) === activity)) return { ok: false, reason: 'listed' };
  const own = rec['optional_activities'];
  return {
    ok: true,
    value: [...current, { activity }],
    ...(own === undefined ? {} : { base: own }),
  };
}
