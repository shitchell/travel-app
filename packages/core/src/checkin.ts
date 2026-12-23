/**
 * Check-ins, the pure half (chunk 45, plan C25a, spec S1/S2; DESIGN §16.2, §5.1, §5.4, §15.5;
 * design:D53, design:D119, design:D164; residue R7-03): geometry, the candidates, duration and
 * time match per kind, the trip-day, the detection reducer, and the visit and "Don't ask"
 * intents. Browser-safe and pure: the app's `LocationService` feeds it fixes and its own clock.
 */
import type { ImportOpIntent } from './import.js';
import type { LoadOk } from './loader.js';
import { isObject } from './registry.js';
import { eventsOf, mergedTrip, tripTimeContext } from './resolve.js';
import { parseTime, utcMs, wallMsAt, wallToInstant } from './time.js';
import { zoneFor } from './zones.js';
import type { Owner, TimeContext } from './zones.js';

type Obj = Record<string, unknown>;

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Mean Earth radius (IUGG), metres. */
const EARTH_RADIUS_M = 6_371_008.8;

export interface LatLon {
  lat: number;
  lon: number;
}

/** A place's `geo` (DESIGN §5.1 shared relevance fields). */
export interface Geo extends LatLon {
  radius_m?: number;
}

/** One location fix: where, how accurate (metres), and when (the app's clock). */
export interface Fix extends LatLon {
  acc_m: number;
  atMs: number;
}

/** Something the user may be prompted to check in at. */
export interface CheckinCandidate {
  activity: string;
  /** The trip it comes from (the trip context rule, §15.5); none for a catalog candidate. */
  trip?: string;
  kind: 'optional' | 'scheduled' | 'catalog';
  geo: Geo;
  /** Time literals; a wall-clock one is read in `zone ?? deviceZone`. */
  at?: string;
  end?: string;
  window?: { from?: string; to?: string };
  /** A daily span `"HH:MM-HH:MM"`; anything else is ignored. */
  hours?: string;
  /** The zone its wall-clock values are read in (the zone chain, §5.5). */
  zone?: string;
}

// ---------- geometry ----------

const rad = (deg: number): number => (deg * Math.PI) / 180;

/** The great-circle distance in metres (haversine). */
export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ---------- time ----------

/** The local date (`YYYY-MM-DD`) of an instant in the zone the device reports (§5.5, v25). */
export function tripDay(nowMs: number, deviceZone: string): string {
  return new Date(wallMsAt(nowMs, deviceZone)).toISOString().slice(0, 10);
}

/**
 * A time literal as an instant, a wall-clock one read in `zone`; a date is its local midnight,
 * or with `dayEnd` the next day's (the end of that day, exclusive). Undefined when unparseable.
 */
export function instantOf(text: unknown, zone: string, dayEnd = false): number | undefined {
  if (typeof text !== 'string') return undefined;
  try {
    const p = parseTime(text);
    if (p.kind === 'instant') return p.instant.getTime();
    if (p.kind === 'date') {
      return wallToInstant(zone, utcMs(p.year, p.month, p.day + (dayEnd ? 1 : 0)));
    }
    return wallToInstant(zone, utcMs(p.year, p.month, p.day, p.hour, p.minute));
  } catch {
    return undefined;
  }
}

const isDateOnly = (text: unknown): boolean => {
  if (typeof text !== 'string') return false;
  try {
    return parseTime(text).kind === 'date';
  } catch {
    return false;
  }
};

const HOURS_RE = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/;

/** `"HH:MM-HH:MM"` as minutes of the day, or undefined; `24:00` is allowed as the end. */
function parseHours(hours: unknown): { from: number; to: number } | undefined {
  if (typeof hours !== 'string') return undefined;
  const m = HOURS_RE.exec(hours);
  if (m === null) return undefined;
  const [fh, fm, th, tm] = m.slice(1, 5).map(Number) as [number, number, number, number];
  if (fh > 23 || fm > 59 || tm > 59 || th > 24 || (th === 24 && tm !== 0)) return undefined;
  return { from: fh * 60 + fm, to: th * 60 + tm };
}

/** The hours span in ms; one ending before it starts runs past midnight. */
function hoursSpan(h: { from: number; to: number }): number {
  const span = h.to - h.from;
  return (span < 0 ? span + 24 * 60 : span) * MIN_MS;
}

export interface Bounds {
  from?: number;
  to?: number;
  /** A date-only `to` ends at the next midnight, exclusive; an instant `to` is inclusive. */
  toExclusive: boolean;
}

export function windowBounds(window: CheckinCandidate['window'], zone: string): Bounds {
  const from = instantOf(window?.from, zone);
  const to = instantOf(window?.to, zone, true);
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    toExclusive: isDateOnly(window?.to),
  };
}

function durationIn(c: CheckinCandidate, zone: string): number {
  const at = instantOf(c.at, zone);
  if (at !== undefined && c.end !== undefined) {
    const end = instantOf(c.end, zone, true);
    if (end !== undefined) return Math.max(0, end - at);
  }
  const h = parseHours(c.hours);
  if (h !== undefined) return hoursSpan(h);
  const w = windowBounds(c.window, zone);
  if (w.from !== undefined && w.to !== undefined) return Math.max(0, w.to - w.from);
  // A date-only `at` with nothing else spans its day (hypothesis, R7-03).
  if (at !== undefined && isDateOnly(c.at)) {
    const dayEnd = instantOf(c.at, zone, true);
    if (dayEnd !== undefined) return dayEnd - at;
  }
  return 0;
}

/**
 * A candidate's duration in ms (DESIGN §16.2 v25; R7-03): `end − at` when both are present;
 * else the `hours` span when it parses (it wins over `window`); else the `window` span; else 0.
 * Wall-clock values are read in the candidate's zone (UTC when it carries none).
 */
export function duration(candidate: CheckinCandidate): number {
  return durationIn(candidate, candidate.zone ?? 'UTC');
}

/**
 * Whether `nowMs` time-matches a candidate (§16.2): a dated one within
 * `[at − before, at + duration + after]`, both edges inclusive; an undated one at any time,
 * narrowed by its `window` and by a parseable `hours`. Wall-clock values are read in
 * `candidate.zone ?? deviceZone`.
 */
export function timeMatch(
  candidate: CheckinCandidate,
  nowMs: number,
  margins: { beforeH: number; afterH: number },
  deviceZone: string,
): boolean {
  const zone = candidate.zone ?? deviceZone;
  if (candidate.at !== undefined) {
    const at = instantOf(candidate.at, zone);
    if (at === undefined) return false;
    const lo = at - margins.beforeH * HOUR_MS;
    const hi = at + durationIn(candidate, zone) + margins.afterH * HOUR_MS;
    return lo <= nowMs && nowMs <= hi;
  }
  const w = windowBounds(candidate.window, zone);
  if (w.from !== undefined && nowMs < w.from) return false;
  if (w.to !== undefined && (w.toExclusive ? nowMs >= w.to : nowMs > w.to)) return false;
  const h = parseHours(candidate.hours);
  if (h !== undefined) {
    const t = ((wallMsAt(nowMs, zone) % DAY_MS) + DAY_MS) % DAY_MS;
    const from = h.from * MIN_MS;
    const to = h.to * MIN_MS;
    return from <= to ? from <= t && t <= to : t >= from || t <= to;
  }
  return true;
}

/** A visit's `at` as an instant; a wall-clock one is read in the device zone. */
function visitMs(at: unknown, deviceZone: string): number | undefined {
  return instantOf(at, deviceZone);
}

/** Whether `user` has a visit to `activity` whose `at` falls on `day` in the device zone. */
export function visitedOnTripDay(
  visits: readonly Readonly<Obj>[],
  activity: string,
  user: string,
  day: string,
  deviceZone: string,
): boolean {
  return visits.some((v) => {
    if (v['activity'] !== activity || v['user'] !== user) return false;
    const ms = visitMs(v['at'], deviceZone);
    return ms !== undefined && tripDay(ms, deviceZone) === day;
  });
}

// ---------- candidates ----------

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function geoOf(value: unknown): Geo | undefined {
  if (!isObject(value)) return undefined;
  const { lat, lon, radius_m } = value;
  if (!finite(lat) || !finite(lon)) return undefined;
  return finite(radius_m) ? { lat, lon, radius_m } : { lat, lon };
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export function windowOf(value: unknown): CheckinCandidate['window'] {
  if (!isObject(value)) return undefined;
  const from = str(value['from']);
  const to = str(value['to']);
  if (from === undefined && to === undefined) return undefined;
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

/** The owner of an Activity or a calendar entry for the zone chain (§5.5). */
export function ownerOf(record: Obj, field: 'where' | 'location'): Owner {
  const loc = record[field];
  if (typeof loc === 'string') return { kind: 'place', location: loc };
  if (Array.isArray(loc)) {
    const list = loc.filter((l): l is string => typeof l === 'string');
    return { kind: 'place', location: list };
  }
  return { kind: 'place' };
}

/** The zone a candidate's wall-clock values are read in: by `at`'s date and time, else today. */
export function zoneOf(
  ctx: TimeContext,
  owner: Owner,
  at: string | undefined,
  today: string,
): string {
  if (at !== undefined) {
    try {
      const p = parseTime(at);
      if (p.kind === 'date') return zoneFor(ctx, owner, p.date);
      if (p.kind === 'local-datetime') return zoneFor(ctx, owner, p.date, p.time);
    } catch {
      // Unparseable: zoned by today, and never time-matches.
    }
  }
  return zoneFor(ctx, owner, today);
}

/** An Activity's own time fields (`at`, `window`, `hours`; §5.1). */
function activityTimes(record: Obj): Pick<CheckinCandidate, 'at' | 'window' | 'hours'> {
  const at = str(record['at']);
  const window = windowOf(record['window']);
  const hours = str(record['hours']);
  return {
    ...(at === undefined ? {} : { at }),
    ...(window === undefined ? {} : { window }),
    ...(hours === undefined ? {} : { hours }),
  };
}

const collectionOf = (load: LoadOk, name: string): Obj => load.collections[name] ?? {};

/**
 * The active trips' time contexts: those whose `[start, end]` (inclusive) holds `day`, the
 * device-local date (DESIGN §15.3 "Active trips"; one rule for check-ins and Stuff To Do, chunk 47).
 */
function activeTrips(
  load: LoadOk,
  day: string,
  deviceZone: string,
  homeTz: string | undefined,
): TimeContext[] {
  return Object.keys(collectionOf(load, 'trips'))
    .sort()
    .map((id) => tripTimeContext(load, id, deviceZone, homeTz))
    .filter((ctx) => ctx.trip.start !== '' && ctx.trip.start <= day && day <= ctx.trip.end);
}

/** The ids of the trips active on the device-local date of `nowMs`, sorted (chunk 47). */
export function activeTripIds(
  load: LoadOk,
  opts: { nowMs: number; deviceZone: string; homeTz?: string | undefined },
): string[] {
  const day = tripDay(opts.nowMs, opts.deviceZone);
  return activeTrips(load, day, opts.deviceZone, opts.homeTz).map((ctx) => ctx.trip.id ?? '');
}

function tripCandidates(load: LoadOk, ctx: TimeContext, today: string): CheckinCandidate[] {
  const tripId = ctx.trip.id ?? '';
  const activities = collectionOf(load, 'activities');
  const out: CheckinCandidate[] = [];
  // The preset-merged trip, as the resolver reads it (COR-2).
  const optional = mergedTrip(load, tripId)['optional_activities'];
  for (const entry of Array.isArray(optional) ? optional : []) {
    const id: unknown = isObject(entry) ? entry['activity'] : entry;
    if (typeof id !== 'string' || !Object.hasOwn(activities, id)) continue;
    const record = activities[id];
    if (!isObject(record)) continue;
    const geo = geoOf(record['geo']);
    if (geo === undefined) continue;
    const times = activityTimes(record);
    out.push({
      activity: id,
      trip: tripId,
      kind: 'optional',
      geo,
      ...times,
      zone: zoneOf(ctx, ownerOf(record, 'where'), times.at, today),
    });
  }
  for (const eventId of eventsOf(ctx)) {
    const entry = ctx.scheduled?.[eventId];
    if (entry === undefined) continue;
    // A visit needs an Activity id: an entry with no `activity` is no candidate (L0).
    const activity = str(entry['activity']);
    if (activity === undefined) continue;
    const record = Object.hasOwn(activities, activity) ? activities[activity] : undefined;
    const geo = geoOf(entry['geo']) ?? (isObject(record) ? geoOf(record['geo']) : undefined);
    if (geo === undefined) continue;
    const at = str(entry.at);
    const end = str(entry['end']);
    out.push({
      activity,
      trip: tripId,
      kind: 'scheduled',
      geo,
      ...(at === undefined ? {} : { at }),
      ...(end === undefined ? {} : { end }),
      zone: zoneOf(ctx, ownerOf(entry, 'location'), at, today),
    });
  }
  return out;
}

/**
 * The check-in candidates (§16.2): with `scope: 'trip'`, the active trips' Optional Activities
 * (the Activity's `geo`) and Scheduled Activities in range (their own `geo`, else their
 * Activity's); with `'catalog'`, those plus every other catalog Activity with `geo` (one per
 * activity, the trip-scoped entry kept). Entries with no `geo` are dropped. Each carries the zone
 * its wall-clock values are read in (the zone chain, §5.5).
 */
export function checkinCandidates(
  load: LoadOk,
  opts: {
    scope: 'trip' | 'catalog';
    nowMs: number;
    deviceZone: string;
    /** The resolved `calendar.home_tz` (chunk 46; design:D164), the zone chain's home step. */
    homeTz?: string | undefined;
  },
): CheckinCandidate[] {
  const today = tripDay(opts.nowMs, opts.deviceZone);
  const out = activeTrips(load, today, opts.deviceZone, opts.homeTz).flatMap((ctx) =>
    tripCandidates(load, ctx, today),
  );
  if (opts.scope === 'catalog') {
    const seen = new Set(out.map((c) => c.activity));
    const bare: TimeContext = {
      trip: { start: '', end: '' },
      locations: collectionOf(load, 'locations') as TimeContext['locations'],
      deviceZone: opts.deviceZone,
      ...(opts.homeTz === undefined ? {} : { homeTz: opts.homeTz }),
    };
    const activities = collectionOf(load, 'activities');
    for (const id of Object.keys(activities).sort()) {
      const record = activities[id];
      if (seen.has(id) || !isObject(record)) continue;
      const geo = geoOf(record['geo']);
      if (geo === undefined) continue;
      const times = activityTimes(record);
      out.push({
        activity: id,
        kind: 'catalog',
        geo,
        ...times,
        zone: zoneOf(bare, ownerOf(record, 'where'), times.at, today),
      });
    }
  }
  return out;
}

// ---------- detection ----------

interface Run {
  startMs: number;
  count: number;
  prompted: boolean;
}

/** The reducer's state: the current run of matching fixes per candidate. */
export interface DetectState {
  readonly runs: Readonly<Record<string, Readonly<Run>>>;
}

/** What `detect` reads besides the fix; it reads no globals. */
export interface DetectContext {
  candidates: readonly CheckinCandidate[];
  /** The resolved settings for a candidate (the trip context rule), flat by key. */
  settingsFor: (candidate: CheckinCandidate) => Readonly<Obj>;
  nowMs: number;
  deviceZone: string;
  user: string;
  /** Visit records (`schema/visits.json` shape). */
  visits: readonly Readonly<Obj>[];
  /** Per activity, the instant (ms) a "Not now" snooze runs until. */
  snoozes: Readonly<Record<string, number>>;
  /** The activities set to "Don't ask for this place". */
  dontAsk: readonly string[];
}

export function initialDetectState(): DetectState {
  return { runs: {} };
}

const candidateKey = (c: CheckinCandidate): string =>
  JSON.stringify([c.activity, c.trip ?? null, c.kind, c.at ?? null]);

function num(settings: Readonly<Obj>, key: string, fallback: number): number {
  const v = settings[key];
  return finite(v) ? v : fallback;
}

/**
 * The detection reducer (§16.2), pure: per candidate, a fix place-matches when
 * `distance ≤ radius_m` and `acc_m ≤ max(radius_m, max_accuracy_m)`; a run of matching fixes
 * starts at its first and a miss ends it. A candidate is due when its run has `min_fixes` fixes
 * spanning `dwell_min` minutes, it time-matches, it hasn't been prompted in this run, and it is
 * not suppressed (prompts off, visited this trip-day by this user, snoozed past now, "don't
 * ask"). The prompt is the nearest due candidate, at most one per fix.
 */
export function detect(
  state: DetectState,
  fix: Fix,
  ctx: DetectContext,
): { state: DetectState; prompt?: CheckinCandidate } {
  const runs: Record<string, Run> = {};
  const due: { key: string; candidate: CheckinCandidate; dist: number }[] = [];
  const today = tripDay(ctx.nowMs, ctx.deviceZone);
  for (const candidate of ctx.candidates) {
    const key = candidateKey(candidate);
    if (Object.hasOwn(runs, key)) continue;
    const s = ctx.settingsFor(candidate);
    const maxAcc = num(s, 'checkin.max_accuracy_m', 100);
    const radius = candidate.geo.radius_m ?? maxAcc;
    const dist = distanceM(fix, candidate.geo);
    if (!(dist <= radius && fix.acc_m <= Math.max(radius, maxAcc))) continue;
    const prev = Object.hasOwn(state.runs, key) ? state.runs[key] : undefined;
    const run: Run =
      prev === undefined
        ? { startMs: fix.atMs, count: 1, prompted: false }
        : { ...prev, count: prev.count + 1 };
    runs[key] = run;
    if (run.prompted) continue;
    if (run.count < num(s, 'checkin.min_fixes', 2)) continue;
    if (fix.atMs - run.startMs < num(s, 'checkin.dwell_min', 5) * MIN_MS) continue;
    if (s['checkin.prompts'] === false) continue;
    const margins = {
      beforeH: num(s, 'checkin.dated_before_h', 1),
      afterH: num(s, 'checkin.dated_after_h', 1),
    };
    if (!timeMatch(candidate, ctx.nowMs, margins, ctx.deviceZone)) continue;
    const { activity } = candidate;
    if (ctx.dontAsk.includes(activity)) continue;
    const until = Object.hasOwn(ctx.snoozes, activity) ? ctx.snoozes[activity] : undefined;
    if (until !== undefined && until > ctx.nowMs) continue;
    if (visitedOnTripDay(ctx.visits, activity, ctx.user, today, ctx.deviceZone)) continue;
    due.push({ key, candidate, dist });
  }
  let best: (typeof due)[number] | undefined;
  for (const d of due) if (best === undefined || d.dist < best.dist) best = d;
  if (best === undefined) return { state: { runs } };
  // Once prompted, no candidate for the same activity is prompted again in its run.
  for (const c of ctx.candidates) {
    const key = candidateKey(c);
    const run = runs[key];
    if (c.activity === best.candidate.activity && run !== undefined) {
      runs[key] = { ...run, prompted: true };
    }
  }
  return { state: { runs }, prompt: best.candidate };
}

// ---------- intents ----------

/** One visit (`schema/visits.json`), with its ULID id. */
export interface VisitInput {
  id: string;
  activity: string;
  user: string;
  at: string;
  trip?: string;
  source: 'manual' | 'geo-prompt' | 'push' | 'import' | (string & {});
  fix?: { lat: number; lon: number; acc_m?: number };
  enjoyment?: number;
  note?: string;
}

const VISIT_FIELDS = [
  'activity',
  'user',
  'at',
  'trip',
  'source',
  'fix',
  'enjoyment',
  'note',
] as const;

/** The `set` intents for one visit: one per present field, all on the visit's ULID key. */
export function visitIntents(visit: VisitInput): ImportOpIntent[] {
  return VISIT_FIELDS.flatMap((field) => {
    const value = visit[field];
    if (value === undefined) return [];
    return [{ target: { collection: 'visits', key: { id: visit.id } }, field, op: 'set', value }];
  });
}

/** "Don't ask for this place" on (a `set` of `true`) or off ("Ask again": an `unset`; S2). */
export function dontAskIntent(user: string, activity: string, on: boolean): ImportOpIntent {
  const target = { collection: 'state/checkin', key: { user, activity } };
  return on
    ? { target, field: 'dont_ask', op: 'set', value: true }
    : { target, field: 'dont_ask', op: 'unset' };
}
