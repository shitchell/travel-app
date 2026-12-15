/**
 * A recurring Task's occurrences (plan-v0.2 C18; DESIGN-v25 §5.2 "Recurrence is bounded by the
 * trip", §5.5 "Which zone applies", "Occurrence key"; design:D46..D48, design:D51, design:D61).
 * Browser-safe.
 *
 * The `CH1` subset (DAILY/WEEKLY, BYHOUR/BYDAY, INTERVAL, UNTIL) is expanded in wall-clock time in
 * the series' zone: the device's for a floating series (no `where`), the place chain's for a TZID
 * one (a `where`; the chain read at the trip's start). The trip's dates and the Task's `window`
 * are read in that same zone:
 *
 * - the lower bound is max(trip.start 00:00, `window.from`); DTSTART is the first wall time on or
 *   after it that the rule allows;
 * - the upper bound is min(trip.end, `window.to`), a date-only end compared as 23:59:59 that day,
 *   so the last evening is kept; an authored `UNTIL` narrows it (a date or floating one by wall
 *   clock, a date as 23:59:59; a UTC one by instant);
 * - with no BYHOUR an occurrence is at DTSTART's time; WEEKLY with no BYDAY is on DTSTART's
 *   weekday; INTERVAL counts days (DAILY) or Monday-start weeks (WEEKLY) from DTSTART; BYHOUR
 *   occurrences are at minute 00 (L0's readings H1..H3, H5).
 *
 * Overrides are keyed by occurrence key (`YYYY-MM-DDTHH:MM`, the original local date-time): a skip
 * drops the occurrence; `at` moves it (read in the series zone), `zone` reads its wall time in
 * another zone, `text` rewords it. An occurrence an override moves outside the bound is dropped
 * (L0's H7), so no reminder layer gets an unbounded path; the validator rejects such an override.
 * A key matching no generated occurrence (an orphan) changes nothing.
 *
 * Data `occurrences()` can't read is ignored there and rejected by the validator (`checkSeries`,
 * C18 fix round): an override `at` that is a bare date or doesn't parse leaves the occurrence at
 * its original time, an override `zone` this platform doesn't know leaves it in the series zone,
 * and a `window.from` / `window.to` that doesn't parse leaves that bound at the trip's edge.
 */
import { readRule } from './repeat.js';
import type { Rule } from './repeat.js';
import { parseTime, utcMs, wallMsAt, wallToInstant } from './time.js';
import { zoneFor } from './zones.js';
import type { Owner, TimeContext } from './zones.js';

type Obj = Record<string, unknown>;

/** One occurrence of a recurring Task. */
export interface Occurrence {
  /** The original local date-time, `YYYY-MM-DDTHH:MM` (the occurrence key, design:D61). */
  key: string;
  /** The local date-time it is at, after any override, in `zone`. */
  at: string;
  zone: string;
  /** `at` in `zone`, as a UTC ISO string. */
  instant: string;
  text: string | null;
  overridden: boolean;
  ticked: boolean;
}

/** A tick with no occurrence (`_`) on a recurring Task (SQ7-08). */
export interface StaleTick {
  trip: string;
  type: 'task';
  id: string;
  instance: string;
  occurrence: '_';
}

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const LAST_SECOND = MS_PER_DAY - 1000;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: unknown, k: string): unknown =>
  isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined;

/** A wall reading (`utcMs` form) as `YYYY-MM-DDTHH:MM`. */
const wallText = (wall: number): string => new Date(wall).toISOString().slice(0, 16);

/** Monday 0 .. Sunday 6. */
const weekday = (wall: number): number => (new Date(wall).getUTCDay() + 6) % 7;

const dayOf = (wall: number): number => Math.floor(wall / MS_PER_DAY) * MS_PER_DAY;

function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * A time literal as a wall reading in `zone`: a date is its 00:00 (`end` false) or 23:59:59
 * (`end` true), a local date-time is exact, an instant is read in `zone`. Anything else is
 * undefined.
 */
function wallOf(text: unknown, zone: string, end: boolean): number | undefined {
  if (typeof text !== 'string') return undefined;
  let p;
  try {
    p = parseTime(text);
  } catch {
    return undefined;
  }
  if (p.kind === 'instant') return wallMsAt(p.instant.getTime(), zone);
  if (p.kind === 'date') return utcMs(p.year, p.month, p.day) + (end ? LAST_SECOND : 0);
  return utcMs(p.year, p.month, p.day, p.hour, p.minute);
}

/** An override's moved `at`: a local date-time or an instant, never a bare date. */
function movedAt(text: unknown, zone: string): number | undefined {
  if (typeof text !== 'string' || /^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  return wallOf(text, zone, false);
}

function ownerOf(where: unknown): Owner {
  const list = Array.isArray(where) ? where.filter((w): w is string => typeof w === 'string') : [];
  return list.length > 0 ? { kind: 'place', location: list } : { kind: 'none' };
}

/** A series expanded before its overrides. */
interface Series {
  zone: string;
  /** The lower bound, max(trip.start, window.from), as a wall reading. */
  lo: number;
  /** The upper bound, min(trip.end 23:59:59, window.to), as a wall reading. */
  bound: number;
  /** The original occurrences, in key order. */
  originals: { key: string; wall: number }[];
}

/** The rule's wall times on `day` (BYHOUR at minute 00, else `minuteOfDay`). */
function timesOn(rule: Rule, day: number, minuteOfDay: number): number[] {
  const minutes = rule.byhour === undefined ? [minuteOfDay] : rule.byhour.map((h) => h * 60);
  return minutes.map((m) => day + m * MS_PER_MINUTE);
}

/**
 * DTSTART: the first wall time on or after `lo`, and no later than `hi`, the rule allows. With no
 * BYHOUR that is `lo` itself raised to the next whole minute (occurrences are minute-precise), so a
 * `window.from` with seconds keeps its own day (C18-COR-3).
 */
function dtstart(rule: Rule, lo: number, hi: number): number | undefined {
  const minuteOfDay = Math.ceil((lo - dayOf(lo)) / MS_PER_MINUTE);
  for (let day = dayOf(lo); day <= hi; day += MS_PER_DAY) {
    if (rule.byday !== undefined && !rule.byday.includes(weekday(day))) continue;
    for (const t of timesOn(rule, day, minuteOfDay)) {
      if (t < lo) continue;
      return t <= hi ? t : undefined;
    }
  }
  return undefined;
}

/** The days the rule allows from DTSTART's day through `hi`, in order. */
function days(rule: Rule, first: number, hi: number): number[] {
  const out: number[] = [];
  const d0 = dayOf(first);
  if (rule.freq === 'DAILY') {
    for (let day = d0; day <= hi; day += rule.interval * MS_PER_DAY) {
      if (rule.byday === undefined || rule.byday.includes(weekday(day))) out.push(day);
    }
    return out;
  }
  const weekdays = [...(rule.byday ?? [weekday(d0)])].sort((a, b) => a - b);
  for (
    let week = d0 - weekday(d0) * MS_PER_DAY;
    week <= hi;
    week += rule.interval * 7 * MS_PER_DAY
  ) {
    for (const wd of weekdays) out.push(week + wd * MS_PER_DAY);
  }
  return out;
}

function expand(task: Obj, ctx: TimeContext): Series | undefined {
  const repeat = own(task, 'repeat');
  const rule = typeof repeat === 'string' ? readRule(repeat) : undefined;
  if (rule === undefined) return undefined;
  const owner = ownerOf(own(task, 'where'));
  const zone = owner.kind === 'none' ? ctx.deviceZone : zoneFor(ctx, owner, ctx.trip.start);
  const start = wallOf(ctx.trip.start, zone, false);
  const end = wallOf(ctx.trip.end, zone, true);
  if (start === undefined || end === undefined) return undefined;
  const window = own(task, 'window');
  const from = wallOf(own(window, 'from'), zone, false);
  const to = wallOf(own(window, 'to'), zone, true);
  const lo = Math.max(start, from ?? start);
  const bound = Math.min(end, to ?? end);
  let hi = bound;
  let untilInstant: number | undefined;
  const until = rule.until;
  if (until !== undefined) {
    const wall = utcMs(until.year, until.month, until.day, until.hour, until.minute, until.second);
    if (until.utc) untilInstant = wall;
    else hi = Math.min(hi, until.dateOnly ? wall + LAST_SECOND : wall);
  }
  const series: Series = { zone, lo, bound, originals: [] };
  const first = dtstart(rule, lo, hi);
  if (first === undefined) return series;
  const minuteOfDay = Math.round((first - dayOf(first)) / MS_PER_MINUTE);
  for (const day of days(rule, first, hi)) {
    for (const wall of timesOn(rule, day, minuteOfDay)) {
      if (wall < first || wall > hi) continue;
      if (untilInstant !== undefined && wallToInstant(zone, wall) > untilInstant) continue;
      series.originals.push({ key: wallText(wall), wall });
    }
  }
  return series;
}

/** Whether the trip's tick table ticks `id` at `key` (instance `_`). */
function isTicked(ticks: unknown, id: unknown, key: string): boolean {
  if (typeof id !== 'string') return false;
  const done = own(own(own(own(own(ticks, 'task'), id), '_'), key), 'done');
  return done === true;
}

/**
 * The occurrences of a recurring Task (a rule outside the subset has none), in key order: skips
 * dropped, overrides applied, each ticked by its occurrence key in `opts.ticks` (the trip's
 * subtree of `state/ticks.json`). A tick without an occurrence (`_`) ticks none (SQ7-08).
 */
export function occurrences(
  task: Obj,
  ctx: TimeContext,
  opts: { ticks?: unknown } = {},
): Occurrence[] {
  const series = expand(task, ctx);
  if (series === undefined) return [];
  const overrides = own(task, 'overrides');
  const baseText = own(task, 'text');
  const out: Occurrence[] = [];
  for (const { key, wall: original } of series.originals) {
    const ov = own(overrides, key);
    if (own(ov, 'skip') === true) continue;
    let zone = series.zone;
    let wall = original;
    let text = typeof baseText === 'string' ? baseText : null;
    let overridden = false;
    const z = own(ov, 'zone');
    if (typeof z === 'string' && knownZone(z)) {
      zone = z;
      overridden = true;
    }
    const at = movedAt(own(ov, 'at'), zone);
    if (at !== undefined) {
      wall = at;
      overridden = true;
    }
    const t = own(ov, 'text');
    if (typeof t === 'string') {
      text = t;
      overridden = true;
    }
    if (wall < series.lo || wall > series.bound) continue;
    out.push({
      key,
      at: wallText(wall),
      zone,
      instant: new Date(wallToInstant(zone, wall)).toISOString(),
      text,
      overridden,
      ticked: isTicked(opts.ticks, own(task, 'id'), key),
    });
  }
  return out;
}

/** What the validator says about a series (C18): whether it occurs, orphan and outside keys. */
export interface SeriesCheck {
  /** `window` bounds present but unreadable (`occurrences()` ignores them). */
  badWindow: ('from' | 'to')[];
  /** Override keys whose `at` is present but a bare date or unreadable (ignored there). */
  badAt: string[];
  /** Override keys whose `zone` is present but not a zone this platform knows (ignored there). */
  badZone: string[];
  /** Whether the rule, bounded, generates any occurrence (before skips). */
  occurs: boolean;
  /** Override keys matching no generated occurrence. */
  orphans: string[];
  /** Override keys whose `at` falls outside [trip.start, trip.end] ∩ the window. */
  outside: string[];
}

/** The validator's view of a recurring Task (undefined when its rule is outside the subset). */
export function checkSeries(task: Obj, ctx: TimeContext): SeriesCheck | undefined {
  const series = expand(task, ctx);
  if (series === undefined) return undefined;
  const keys = new Set(series.originals.map((o) => o.key));
  const overrides = own(task, 'overrides');
  const window = own(task, 'window');
  const badWindow = (['from', 'to'] as const).filter((b) => {
    const v = own(window, b);
    return v !== undefined && wallOf(v, series.zone, b === 'to') === undefined;
  });
  const orphans: string[] = [];
  const outside: string[] = [];
  const badAt: string[] = [];
  const badZone: string[] = [];
  for (const key of isObj(overrides) ? Object.keys(overrides) : []) {
    if (!keys.has(key)) orphans.push(key);
    const ov = own(overrides, key);
    const z = own(ov, 'zone');
    const zoneOk = typeof z === 'string' && knownZone(z);
    if (z !== undefined && !zoneOk) badZone.push(key);
    const zone = zoneOk ? z : series.zone;
    const rawAt = own(ov, 'at');
    const at = movedAt(rawAt, zone);
    if (rawAt !== undefined && at === undefined) badAt.push(key);
    if (at !== undefined && (at < series.lo || at > series.bound)) outside.push(key);
  }
  return { occurs: series.originals.length > 0, orphans, outside, badWindow, badAt, badZone };
}

/**
 * The ticks without an occurrence (`_`) on the recurring Tasks among `tasks` (SQ7-08): each ticks
 * no occurrence and is listed as stale. `ticks` is the trip's subtree of `state/ticks.json`.
 */
export function staleTicks(trip: string, tasks: readonly Obj[], ticks: unknown): StaleTick[] {
  const out: StaleTick[] = [];
  const table = own(ticks, 'task');
  for (const task of tasks) {
    const id = own(task, 'id');
    if (typeof id !== 'string' || typeof own(task, 'repeat') !== 'string') continue;
    const instances = own(table, id);
    if (!isObj(instances)) continue;
    for (const instance of Object.keys(instances).sort()) {
      if (own(own(instances[instance], '_'), 'done') !== true) continue;
      out.push({ trip, type: 'task', id, instance, occurrence: '_' });
    }
  }
  return out;
}
