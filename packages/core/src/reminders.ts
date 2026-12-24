/**
 * Reminders (chunk 48, plan-v0.2 C27; DESIGN-v25 §14.1 "What a reminder is", "Reminder time",
 * "How the location half fires"; §5.2 "One-offs and occurrence keys"; residue R7-01). Browser-safe
 * and pure: the clock, zones, location and resolved settings come in.
 *
 * - The location half is the Task field `remind_near`, one key of `location` (a Location id),
 *   `activity` (an Activity id) or `geo` (`{lat, lon, radius_m}`); `where` never gates a reminder.
 *   A Location's or Activity's radius is its own `geo.radius_m`, else `checkin.max_accuracy_m`
 *   (default 100), as check-in detection reads it (`checkin.ts` `detect`).
 * - The reminder time, one rule for every layer: a timed `at` (a due or an occurrence) reminds at
 *   `at − calendar.task_alarm_minutes` (default 15); a date-only due at
 *   `calendar.allday_alarm_time` (default 08:00) on its date, in the zone it resolved in.
 * - States: time-only `fire` once due, else `pending`; location-only `fire` inside the target, else
 *   `pending`, never missed; time-and-location `pending` before its time, then `missed` if its time
 *   fell while the app was closed (`(lastOpenMs, nowMs]`), else `fire` inside the target, else
 *   `passed`.
 */
import { distanceM, geoOf } from './checkin.js';
import type { LatLon } from './checkin.js';
import type { LoadOk } from './loader.js';
import type { Occurrence } from './occurrences.js';
import { isObject } from './registry.js';
import { tripTimeContext } from './resolve.js';
import type { ResolvedTrip } from './resolve.js';
import { relevantFrom, resolvedAll, taskTicked } from './things-to-do.js';
import { utcMs, wallMsAt, wallToInstant } from './time.js';
import type { ResolvedTime } from './time.js';
import { zoneFor } from './zones.js';

const MIN_MS = 60_000;

/** Where a location half points: a centre and the radius that counts as being there. */
export interface RemindTarget {
  lat: number;
  lon: number;
  radius_m: number;
}

const child = (v: unknown, k: string): unknown =>
  isObject(v) && Object.hasOwn(v, k) ? v[k] : undefined;

/** A resolved number setting, or its fallback. */
export function settingNumber(
  settings: Readonly<Record<string, unknown>> | undefined,
  key: string,
  fallback: number,
): number {
  const v = settings?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** `calendar.allday_alarm_time` as minutes of the day; an unreadable value is 08:00. */
export function alldayMinutes(settings: Readonly<Record<string, unknown>> | undefined): number {
  const v = settings?.['calendar.allday_alarm_time'];
  const m = typeof v === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(v) : null;
  if (m !== null) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h <= 23 && mi <= 59) return h * 60 + mi;
  }
  return 8 * 60;
}

const hhmm = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * The target of a `remind_near` value, or null: an unknown id, a record with no `geo`, or a
 * malformed value (not exactly one known key) points nowhere.
 */
export function remindTarget(
  load: LoadOk,
  near: unknown,
  opts: { settings?: Readonly<Record<string, unknown>> | undefined } = {},
): RemindTarget | null {
  if (!isObject(near) || Object.keys(near).length !== 1) return null;
  const fallback = settingNumber(opts.settings, 'checkin.max_accuracy_m', 100);
  const geo = near['geo'];
  if (geo !== undefined) {
    const g = geoOf(geo);
    return g?.radius_m === undefined ? null : { lat: g.lat, lon: g.lon, radius_m: g.radius_m };
  }
  for (const [key, collection] of [
    ['location', 'locations'],
    ['activity', 'activities'],
  ] as const) {
    const id = near[key];
    if (id === undefined) continue;
    if (typeof id !== 'string') return null;
    const records = load.collections[collection] ?? {};
    const g = Object.hasOwn(records, id) ? geoOf(child(records[id], 'geo')) : undefined;
    if (g === undefined) return null;
    return { lat: g.lat, lon: g.lon, radius_m: g.radius_m ?? fallback };
  }
  return null;
}

/**
 * When a time half reminds, as a UTC ISO string: a timed value (a local date-time, an instant or
 * an Occurrence) `calendar.task_alarm_minutes` before it; a date-only value at
 * `calendar.allday_alarm_time` on its date in its zone. Null for no time.
 */
export function reminderTime(
  t: ResolvedTime | Occurrence | null | undefined,
  settings?: Readonly<Record<string, unknown>>,
): string | null {
  const ms = reminderMs(t, settings);
  return ms === undefined ? null : new Date(ms).toISOString();
}

function reminderMs(
  t: ResolvedTime | Occurrence | null | undefined,
  settings: Readonly<Record<string, unknown>> | undefined,
): number | undefined {
  if (t === null || t === undefined) return undefined;
  const instant = Date.parse(t.instant);
  if (Number.isNaN(instant)) return undefined;
  if ('type' in t && t.type === 'date') {
    const minutes = alldayMinutes(settings);
    const wall = typeof t.wall === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(t.wall) : null;
    if (wall === null || t.zone === null) return instant + minutes * MIN_MS;
    const w = utcMs(Number(wall[1]), Number(wall[2]), Number(wall[3])) + minutes * MIN_MS;
    return wallToInstant(t.zone, w);
  }
  return instant - settingNumber(settings, 'calendar.task_alarm_minutes', 15) * MIN_MS;
}

export interface DueRemindersOptions {
  nowMs: number;
  deviceZone: string;
  /** The resolved `calendar.home_tz`. */
  homeTz?: string | undefined;
  /** The current fix; null when unknown. */
  location: LatLon | null;
  /**
   * The instant up to which the app is known to have been open and checking location; the app was
   * closed over `(lastOpenMs, nowMs]`. Absent: open throughout, nothing is missed.
   */
  lastOpenMs?: number | undefined;
  /** Resolved settings by full key (`calendar.*`, `checkin.max_accuracy_m`, `todo.*`). */
  settings?: Readonly<Record<string, unknown>> | undefined;
  /** `defaults/tasks.json`'s records. */
  builtinTasks?: Record<string, unknown> | undefined;
}

export type ReminderKind = 'time' | 'location' | 'both';
export type ReminderState = 'fire' | 'missed' | 'pending' | 'passed';

export interface DueReminder {
  /** `<trip>.<task>.<occurrence>`: the notification tag, one per occurrence. */
  id: string;
  /** A series: its occurrence key; a one-off: its due's local date-time; location-only: `_`. */
  occurrence: string;
  kind: ReminderKind;
  remindAt: string | null;
  near: RemindTarget | null;
  state: ReminderState;
}

/**
 * A one-off due's dedupe key (§5.2): its local date-time; a date at `allday_alarm_time`. An
 * instant due is read in a zone that doesn't move with the device (§5.5, §14.1 "One occurrence
 * fires once"; design:D241): its place's zone when the Task has a `where` (the place chain, with
 * UTC where the device would close it), else UTC.
 */
function oneOffKey(due: ResolvedTime, allday: number, keyZone: () => string): string {
  if (due.type === 'date' && due.wall !== null) return `${due.wall}T${hhmm(allday)}`;
  if (due.type === 'local-datetime' && due.wall !== null) return due.wall.slice(0, 16);
  const ms = Date.parse(due.instant);
  return new Date(wallMsAt(ms, keyZone())).toISOString().slice(0, 16);
}

/** The zone an instant due of `task` on trip `tripId` is keyed in (design:D241). */
function instantKeyZone(
  load: LoadOk,
  tripId: string,
  task: Record<string, unknown>,
  due: ResolvedTime,
  homeTz: string | undefined,
): string {
  const where = task['where'];
  const list = (Array.isArray(where) ? where : typeof where === 'string' ? [where] : []).filter(
    (w): w is string => typeof w === 'string',
  );
  if (list.length === 0) return 'UTC';
  const ctx = tripTimeContext(load, tripId, 'UTC', homeTz);
  return zoneFor(ctx, { kind: 'place', location: list }, due.instant.slice(0, 10));
}

function stateOf(
  kind: ReminderKind,
  remindMs: number | undefined,
  inside: boolean,
  opts: DueRemindersOptions,
): ReminderState {
  if (kind === 'location') return inside ? 'fire' : 'pending';
  if (remindMs === undefined || remindMs > opts.nowMs) return 'pending';
  if (kind === 'time') return 'fire';
  if (opts.lastOpenMs !== undefined && remindMs > opts.lastOpenMs) return 'missed';
  return inside ? 'fire' : 'passed';
}

/**
 * The reminders of every Task of every task-relevant trip (DESIGN §5.2), with their state now:
 * one per unticked occurrence of a series (skips dropped, overrides applied), one per unticked
 * one-off with a due, one per unticked location-only Task. Trips in id order, Tasks in the
 * resolver's order, occurrences in key order.
 */
export function dueReminders(load: LoadOk, opts: DueRemindersOptions): DueReminder[] {
  const horizon = opts.settings?.['todo.prep_horizon_days'];
  const thingsOpts = {
    nowMs: opts.nowMs,
    deviceZone: opts.deviceZone,
    homeTz: opts.homeTz,
    builtinTasks: opts.builtinTasks,
    ...(typeof horizon === 'number' ? { prepHorizonDays: horizon } : {}),
  };
  const resolved = resolvedAll(load, thingsOpts);
  const relevant = relevantFrom(load, thingsOpts, resolved);
  const allday = alldayMinutes(opts.settings);
  const here = opts.location;
  const out: DueReminder[] = [];
  for (const tripId of relevant) {
    const trip = resolved[tripId] as ResolvedTrip;
    const ticks = child(load.collections['ticks'] ?? {}, tripId);
    for (const task of trip.derived.tasks) {
      const rawNear = task['remind_near'];
      const hasNear = rawNear !== undefined && rawNear !== null;
      const near = hasNear ? remindTarget(load, rawNear, { settings: opts.settings }) : null;
      const inside = near !== null && here !== null && distanceM(here, near) <= near.radius_m;
      const push = (occurrence: string, kind: ReminderKind, remindMs: number | undefined): void => {
        out.push({
          id: `${tripId}.${task.id}.${occurrence}`,
          occurrence,
          kind,
          remindAt: remindMs === undefined ? null : new Date(remindMs).toISOString(),
          near,
          state: stateOf(kind, remindMs, inside, opts),
        });
      };
      const kind: ReminderKind = hasNear ? 'both' : 'time';
      const occ = task['occurrences'];
      if (Array.isArray(occ)) {
        for (const o of occ as Occurrence[]) {
          if (!o.ticked) push(o.key, kind, reminderMs(o, opts.settings));
        }
        continue;
      }
      if (taskTicked(ticks, task.id)) continue;
      const due = task.due;
      if (due !== undefined && due !== null) {
        const key = oneOffKey(due, allday, () =>
          instantKeyZone(load, tripId, task, due, opts.homeTz),
        );
        push(key, kind, reminderMs(due, opts.settings));
      } else if (hasNear) {
        push('_', 'location', undefined);
      }
    }
  }
  return out;
}
