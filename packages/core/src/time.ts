/**
 * The time values and calendar arithmetic (DESIGN §5.5; design:D54, design:D57). Browser-safe.
 *
 * - `LocalDate` and `LocalDateTime` are wall-clock values with the IANA zone they were read in;
 *   a `Date` is an instant (cel-js's `google.protobuf.Timestamp`).
 * - UTC offsets come from the platform's `Intl.DateTimeFormat`, which carries the tzdb in browsers
 *   and Node alike; no polyfill or vendored table (residue C5-01).
 * - A wall time in a DST gap or overlap resolves as Temporal's `compatible` (residue C5-02): a
 *   skipped time moves forward by the gap, a repeated time takes the earlier instant.
 */

/** A value that can't be read or resolved as a time. */
export class TimeError extends Error {
  override name = 'TimeError';
}

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  return [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

/** Whether year/month/day name a real calendar date. */
export function isCalendarDate(year: number, month: number, day: number): boolean {
  return (
    Number.isInteger(year) &&
    Number.isInteger(month) &&
    Number.isInteger(day) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}

/** The UTC milliseconds of a wall-clock reading taken as if it were UTC (any year, 0..9999). */
export function utcMs(year: number, month: number, day: number, hour = 0, minute = 0, second = 0) {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, second, 0);
  return d.getTime();
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
        era: 'short',
      });
    } catch {
      throw new TimeError(`unknown time zone ${zone}`);
    }
    formatters.set(zone, f);
  }
  return f;
}

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The wall clock in `zone` at the instant `ms`. */
function wallAt(ms: number, zone: string): Wall {
  const parts: Record<string, string> = {};
  for (const p of formatter(zone).formatToParts(new Date(ms))) parts[p.type] = p.value;
  const n = (k: string): number => Number(parts[k] ?? NaN);
  const year = parts['era'] === 'BC' ? 1 - n('year') : n('year');
  return {
    year,
    month: n('month'),
    day: n('day'),
    hour: n('hour'),
    minute: n('minute'),
    second: n('second'),
  };
}

/** The wall clock in `zone` at the instant `ms`, as `utcMs` reads a wall clock (C18). */
export function wallMsAt(ms: number, zone: string): number {
  const w = wallAt(ms, zone);
  return utcMs(w.year, w.month, w.day, w.hour, w.minute, w.second);
}

/** The UTC offset of `zone` at the instant `ms`, in milliseconds (local − UTC). */
function offsetAt(ms: number, zone: string): number {
  const w = wallAt(ms, zone);
  const floored = Math.floor(ms / 1000) * 1000;
  return utcMs(w.year, w.month, w.day, w.hour, w.minute, w.second) - floored;
}

/**
 * The instant of a wall-clock reading in `zone`, by Temporal's `compatible` rule (C5-02). The
 * offsets a day either side bracket any one transition: each that reproduces itself at its
 * candidate instant is valid; of two (an overlap) the earlier instant wins; with none (a gap)
 * the pre-transition offset is used, which moves the time forward by the gap.
 */
export function wallToInstant(zone: string, wall: number): number {
  const before = offsetAt(wall - MS_PER_DAY, zone);
  const after = offsetAt(wall + MS_PER_DAY, zone);
  const valid = [before, after]
    .map((off) => wall - off)
    .filter((t) => offsetAt(t, zone) === wall - t);
  if (valid.length > 0) return Math.min(...valid);
  return wall - before;
}

/** A calendar date at a place (DESIGN §5.5 `date`). */
export class LocalDate {
  /** The discriminant, so a `LocalDateTime` is never structurally a `LocalDate`. */
  readonly kind = 'date' as const;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly zone: string;

  constructor(year: number, month: number, day: number, zone: string) {
    if (!isCalendarDate(year, month, day)) {
      throw new TimeError(`${pad(year, 4)}-${pad(month)}-${pad(day)} is not a calendar date`);
    }
    this.year = year;
    this.month = month;
    this.day = day;
    this.zone = zone;
  }

  /** `YYYY-MM-DD`. */
  wall(): string {
    return `${pad(this.year, 4)}-${pad(this.month)}-${pad(this.day)}`;
  }

  toString(): string {
    return `${this.wall()}[${this.zone}]`;
  }
}

/** A wall-clock date and time at a place (DESIGN §5.5 `local-datetime`). */
export class LocalDateTime {
  /** The discriminant, so a `LocalDateTime` is never structurally a `LocalDate`. */
  readonly kind = 'local-datetime' as const;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly zone: string;

  constructor(
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
    zone: string,
  ) {
    if (!isCalendarDate(year, month, day)) {
      throw new TimeError(`${pad(year, 4)}-${pad(month)}-${pad(day)} is not a calendar date`);
    }
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      throw new TimeError(`bad hour ${String(hour)}`);
    }
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
      throw new TimeError(`bad minute ${String(minute)}`);
    }
    this.year = year;
    this.month = month;
    this.day = day;
    this.hour = hour;
    this.minute = minute;
    this.zone = zone;
  }

  /** `YYYY-MM-DDTHH:MM`. */
  wall(): string {
    return `${pad(this.year, 4)}-${pad(this.month)}-${pad(this.day)}T${pad(this.hour)}:${pad(this.minute)}`;
  }

  toString(): string {
    return `${this.wall()}[${this.zone}]`;
  }
}

/** A time value: a wall-clock value at a place, or an instant. */
export type TimeValue = LocalDate | LocalDateTime | Date;

/** The instant of a wall-clock value; a `LocalDate` is its 00:00 (C5-02). */
export function toInstant(v: LocalDate | LocalDateTime): Date {
  const hour = v instanceof LocalDateTime ? v.hour : 0;
  const minute = v instanceof LocalDateTime ? v.minute : 0;
  return new Date(wallToInstant(v.zone, utcMs(v.year, v.month, v.day, hour, minute)));
}

/** A number that orders wall-clock values of one type (the zone is ignored). */
export function wallKey(v: LocalDate | LocalDateTime): number {
  const date = (v.year * 100 + v.month) * 100 + v.day;
  return v instanceof LocalDateTime ? date * 10_000 + v.hour * 100 + v.minute : date;
}

function shift<T extends LocalDate | LocalDateTime>(v: T, days: number): T {
  if (!Number.isInteger(days))
    throw new TimeError(`a day count must be an integer, not ${String(days)}`);
  const d = new Date(utcMs(v.year, v.month, v.day) + days * MS_PER_DAY);
  const [y, m, day] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
  if (v instanceof LocalDateTime) {
    return new LocalDateTime(y, m, day, v.hour, v.minute, v.zone) as T;
  }
  return new LocalDate(y, m, day, v.zone) as T;
}

/** `n` calendar days earlier, wall clock and zone kept (DESIGN §5.5 `days_before`). */
export function daysBefore<T extends LocalDate | LocalDateTime>(v: T, n: number): T {
  return shift(v, -n);
}

/** `n` calendar days later, wall clock and zone kept (DESIGN §5.5 `days_after`). */
export function daysAfter<T extends LocalDate | LocalDateTime>(v: T, n: number): T {
  return shift(v, n);
}

/** The wall date of an instant in a zone. */
export function localDateAt(instant: Date, zone: string): LocalDate {
  const w = wallAt(instant.getTime(), zone);
  return new LocalDate(w.year, w.month, w.day, zone);
}

/** A resolved time as JSON: its type, wall clock and zone (null for an instant), and instant. */
export interface ResolvedTime {
  type: 'date' | 'local-datetime' | 'instant';
  wall: string | null;
  zone: string | null;
  instant: string;
}

export function describeTime(v: TimeValue): ResolvedTime {
  if (v instanceof Date)
    return { type: 'instant', wall: null, zone: null, instant: v.toISOString() };
  return {
    type: v instanceof LocalDateTime ? 'local-datetime' : 'date',
    wall: v.wall(),
    zone: v.zone,
    instant: toInstant(v).toISOString(),
  };
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
/** Seconds optional; a fraction (1-9 digits, kept to the millisecond) only after seconds. */
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/;

/** A time literal, parsed but not yet zoned. */
export type ParsedTime =
  | { kind: 'date'; year: number; month: number; day: number; date: string }
  | {
      kind: 'local-datetime';
      year: number;
      month: number;
      day: number;
      hour: number;
      minute: number;
      date: string;
      time: string;
    }
  | { kind: 'instant'; instant: Date };

/**
 * Parses `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM`, or an ISO instant (`:SS` and `.fraction` optional)
 * with `Z` or `±HH:MM`.
 */
export function parseTime(text: string): ParsedTime {
  const nums = (m: RegExpExecArray): number[] => m.slice(1, 6).map(Number);
  let m = DATE.exec(text);
  if (m !== null) {
    const [year = 0, month = 0, day = 0] = nums(m);
    if (!isCalendarDate(year, month, day)) throw new TimeError(`${text} is not a calendar date`);
    return { kind: 'date', year, month, day, date: text };
  }
  m = DATE_TIME.exec(text);
  if (m !== null) {
    const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = nums(m);
    if (!isCalendarDate(year, month, day)) throw new TimeError(`${text} is not a calendar date`);
    if (hour > 23 || minute > 59) throw new TimeError(`${text} is not a time of day`);
    return {
      kind: 'local-datetime',
      year,
      month,
      day,
      hour,
      minute,
      date: text.slice(0, 10),
      time: text.slice(11, 16),
    };
  }
  m = INSTANT.exec(text);
  if (m !== null) {
    const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = nums(m);
    const second = Number(m[6] ?? 0);
    const ms = Number((m[7] ?? '').padEnd(3, '0').slice(0, 3));
    const zone = m[8] ?? 'Z';
    if (!isCalendarDate(year, month, day)) throw new TimeError(`${text} is not a calendar date`);
    if (hour > 23 || minute > 59 || second > 59)
      throw new TimeError(`${text} is not a time of day`);
    let offset = 0;
    if (zone !== 'Z') {
      const oh = Number(zone.slice(1, 3));
      const om = Number(zone.slice(4, 6));
      if (oh > 23 || om > 59) throw new TimeError(`${text} has a bad offset`);
      offset = (zone.startsWith('-') ? -1 : 1) * (oh * 60 + om) * MS_PER_MINUTE;
    }
    return {
      kind: 'instant',
      instant: new Date(utcMs(year, month, day, hour, minute, second) + ms - offset),
    };
  }
  throw new TimeError(`${JSON.stringify(text)} is not a date, local-datetime or instant`);
}
