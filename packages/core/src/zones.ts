/**
 * The zone chain (DESIGN §5.5 "Which zone applies"; design:D55, design:D56; residue C5-03..C5-07).
 * Browser-safe, and generic: the caller (the resolver, C6) builds the `TimeContext` from the
 * loaded data and says which owner each value has, so no collection name appears here (P10).
 */
import type { CelScope, Evaluator } from './cel.js';
import {
  LocalDate,
  LocalDateTime,
  TimeError,
  describeTime,
  localDateAt,
  parseTime,
  utcMs,
  wallToInstant,
} from './time.js';
import type { ResolvedTime, TimeValue } from './time.js';

export interface TimeContext {
  trip: {
    id?: string;
    name?: string;
    start: string;
    end: string;
    legs?: readonly { location: string; from: string; to?: string }[];
  };
  locations: Readonly<
    Record<
      string,
      { tz?: string; parent?: string; member_of?: readonly string[]; [k: string]: unknown }
    >
  >;
  scheduled?: Readonly<Record<string, { at?: string; location?: string; [k: string]: unknown }>>;
  /** The `calendar.home_tz` setting. */
  homeTz?: string;
  /** The zone the device reports. */
  deviceZone: string;
}

/** Whose value it is (C5-06): a place's (with its own location, if any), or no place's. */
export type Owner = { kind: 'place'; location?: string | readonly string[] } | { kind: 'none' };

type Location = TimeContext['locations'][string];

/** A location and its ancestors up `parent`, nearest first; cycle-safe. */
export function ancestry(ctx: TimeContext, id: string): [string, Location][] {
  const out: [string, Location][] = [];
  const seen = new Set<string>();
  let at: string | undefined = id;
  while (at !== undefined && !seen.has(at) && Object.hasOwn(ctx.locations, at)) {
    seen.add(at);
    const loc: Location | undefined = ctx.locations[at];
    if (loc === undefined) break;
    out.push([at, loc]);
    at = typeof loc.parent === 'string' ? loc.parent : undefined;
  }
  return out;
}

/** Chain step 1: the `tz` of a location, inherited up `parent`. */
function tzOf(ctx: TimeContext, id: string): string | undefined {
  for (const [, loc] of ancestry(ctx, id)) if (typeof loc.tz === 'string') return loc.tz;
  return undefined;
}

/** Whether `id` is `ancestor` or under it through `parent` (not `member_of`). */
export function isUnder(ctx: TimeContext, id: string, ancestor: string): boolean {
  return id === ancestor || ancestry(ctx, id).some(([at]) => at === ancestor);
}

/** `id`, then its ancestors up `parent` (nearest first); `id` is kept even when not loaded. */
function chain(ctx: TimeContext, id: string): string[] {
  return [id, ...ancestry(ctx, id).map(([at]) => at)].filter((at, i) => i === 0 || at !== id);
}

/**
 * The trip's locations (design:D11; residue C6-10, contract pinned item 8): each Leg's location
 * then its ancestors, in Leg order; then each `member_of` target of a location on that list, in
 * list order, followed by its ancestors. First occurrence kept.
 */
export function tripLocationIds(ctx: TimeContext): string[] {
  const out: string[] = [];
  const add = (ids: readonly string[]): void => {
    for (const id of ids) if (!out.includes(id)) out.push(id);
  };
  for (const leg of ctx.trip.legs ?? []) add(chain(ctx, leg.location));
  for (const id of [...out]) {
    const loc = Object.hasOwn(ctx.locations, id) ? ctx.locations[id] : undefined;
    const targets = Array.isArray(loc?.member_of) ? loc.member_of : [];
    for (const target of targets) if (typeof target === 'string') add(chain(ctx, target));
  }
  return out;
}

/** A location with its attributes inherited down `parent`, and its `id`. */
export function resolvedLocation(ctx: TimeContext, id: string): Record<string, unknown> {
  const inherited: Record<string, unknown> = {};
  for (const [, loc] of ancestry(ctx, id).reverse()) Object.assign(inherited, loc);
  return { ...inherited, id };
}

interface Span {
  location: string;
  from: string;
  /** The last date covered, inclusive (C5-03). */
  through: string;
}

/** The Legs ordered by `from` (list order on ties), each with its covered span (C5-03). */
function spans(ctx: TimeContext): Span[] {
  const sorted = [...(ctx.trip.legs ?? [])].sort((a, b) =>
    a.from < b.from ? -1 : a.from > b.from ? 1 : 0,
  );
  return sorted.map((leg, i) => ({
    location: leg.location,
    from: leg.from,
    through: leg.to ?? sorted[i + 1]?.from ?? ctx.trip.end,
  }));
}

/**
 * A literal with a time: its date and instant, a wall clock read in `zone`. A date-only or
 * unreadable literal gives undefined. `schema/calendar.json` refuses an `at` of the wrong shape
 * or with an out-of-range field (month, day 01-31, hour, minute, second, offset; design:D54), so
 * `trip validate` reports those as data errors. An impossible calendar day (`2026-02-30`,
 * `2026-04-31`) is the one value the schema can't catch; `timedAt` skips it here, and a later
 * chunk that reads calendar entries reports it.
 */
function timedAt(text: string, zone: string): { date: string; instant: number } | undefined {
  let parsed;
  try {
    parsed = parseTime(text);
  } catch {
    return undefined;
  }
  if (parsed.kind === 'date') return undefined;
  if (parsed.kind === 'instant') {
    return { date: localDateAt(parsed.instant, zone).wall(), instant: parsed.instant.getTime() };
  }
  const wall = utcMs(parsed.year, parsed.month, parsed.day, parsed.hour, parsed.minute);
  return { date: parsed.date, instant: wallToInstant(zone, wall) };
}

/**
 * The transfer Event's instant on a boundary day (DESIGN §5.5; C5-04): the earliest entry of
 * `ctx.scheduled` with a timed `at`, at or under the arriving Leg's location, on `date` as read in
 * its own location's zone (the arriving zone when its chain has none). Entries are visited in ID
 * order, so on a tie the ID sorting first wins.
 */
function transferInstant(
  ctx: TimeContext,
  arriving: Span,
  arrivingZone: string,
  date: string,
): number | undefined {
  let best: number | undefined;
  for (const id of Object.keys(ctx.scheduled ?? {}).sort()) {
    const entry = ctx.scheduled?.[id];
    if (entry === undefined || typeof entry.at !== 'string') continue;
    if (typeof entry.location !== 'string') continue;
    if (!isUnder(ctx, entry.location, arriving.location)) continue;
    const read = timedAt(entry.at, tzOf(ctx, entry.location) ?? arrivingZone);
    if (read === undefined || read.date !== date) continue;
    if (best === undefined || read.instant < best) best = read.instant;
  }
  return best;
}

/** Chain step 2: the zone of the Leg covering `date`, with the boundary rule (C5-03..C5-05). */
function legZone(ctx: TimeContext, date: string, time: string | undefined): string | undefined {
  const covering = spans(ctx).filter((s) => s.from <= date && date <= s.through);
  const departing = covering[0];
  const arriving = covering[covering.length - 1];
  if (departing === undefined || arriving === undefined) return undefined;
  const departingZone = tzOf(ctx, departing.location);
  if (covering.length === 1 || time === undefined) return departingZone;
  const arrivingZone = tzOf(ctx, arriving.location);
  if (arrivingZone === undefined) return departingZone;
  const transfer = transferInstant(ctx, arriving, arrivingZone, date);
  if (transfer === undefined) return departingZone;
  const read = timedAt(`${date}T${time}`, arrivingZone);
  return read !== undefined && read.instant >= transfer ? arrivingZone : departingZone;
}

/** The owner's own location: a `where` list's first entry; an empty list is none. */
function ownLocation(owner: Owner): string | undefined {
  if (owner.kind !== 'place') return undefined;
  const { location } = owner;
  if (typeof location === 'string') return location;
  return location?.[0];
}

/**
 * The zone a value on `date` (at `time`, `HH:MM`, if it has one) is read in (DESIGN §5.5): a
 * no-place value takes the device's zone; a place value goes through the chain: its own
 * location, the covering Leg, the first Leg, `homeTz`, the device.
 */
export function zoneFor(ctx: TimeContext, owner: Owner, date: string, time?: string): string {
  if (owner.kind === 'none') return ctx.deviceZone;
  const own = ownLocation(owner);
  const ownZone = own === undefined ? undefined : tzOf(ctx, own);
  if (ownZone !== undefined) return ownZone;
  const first = ctx.trip.legs?.[0];
  return (
    legZone(ctx, date, time) ??
    (first === undefined ? undefined : tzOf(ctx, first.location)) ??
    ctx.homeTz ??
    ctx.deviceZone
  );
}

/** Reads a time literal, zoning a wall-clock value through `zoneFor`; anything else throws. */
export function readTime(ctx: TimeContext, owner: Owner, text: string): TimeValue {
  const p = parseTime(text);
  if (p.kind === 'instant') return p.instant;
  if (p.kind === 'date') return new LocalDate(p.year, p.month, p.day, zoneFor(ctx, owner, p.date));
  const zone = zoneFor(ctx, owner, p.date, p.time);
  return new LocalDateTime(p.year, p.month, p.day, p.hour, p.minute, zone);
}

/** A wall-clock value read again in the zone its owner gives it, wall clock kept (C5-07). */
function inOwnerZone(
  ctx: TimeContext,
  owner: Owner,
  v: LocalDate | LocalDateTime,
): LocalDate | LocalDateTime {
  const date = v.wall().slice(0, 10);
  if (v instanceof LocalDateTime) {
    const zone = zoneFor(ctx, owner, date, v.wall().slice(11));
    return new LocalDateTime(v.year, v.month, v.day, v.hour, v.minute, zone);
  }
  return new LocalDate(v.year, v.month, v.day, zoneFor(ctx, owner, date));
}

/**
 * A record's `due`, resolved (design:D56; C5-06, C5-07): a non-empty `where` makes it a place
 * value, else a no-place value. A literal is read through `readTime`; a `{cel}` is evaluated and
 * a wall-clock result keeps its wall clock in the owner's zone, an instant is kept. `vars` are
 * the CEL variables the expression sees (`role` for a restock Task; residue C6-07).
 */
export function resolveDue(
  ctx: TimeContext,
  record: { due?: unknown; where?: readonly string[] },
  evaluator: Evaluator,
  nowMs: number,
  vars?: CelScope['vars'],
): ResolvedTime | undefined {
  const { due, where } = record;
  if (due === undefined) return undefined;
  const owner: Owner =
    where !== undefined && where.length > 0 ? { kind: 'place', location: where } : { kind: 'none' };
  if (typeof due === 'string') return describeTime(readTime(ctx, owner, due));
  const cel =
    typeof due === 'object' && due !== null ? (due as Record<string, unknown>)['cel'] : undefined;
  if (typeof cel !== 'string') throw new TimeError('a due is a time literal or {"cel": "…"}');
  const value = evaluator.evaluate(cel, { ctx, owner, nowMs, vars });
  if (value instanceof Date) return describeTime(value);
  if (value instanceof LocalDate || value instanceof LocalDateTime) {
    return describeTime(inOwnerZone(ctx, owner, value));
  }
  throw new TimeError(`the due expression ${JSON.stringify(cel)} did not return a time`);
}
