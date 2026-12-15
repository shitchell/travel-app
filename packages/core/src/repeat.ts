/**
 * The `repeat` checks (DESIGN §5.2 "Recurrence"; design:D51, design:D42; residue C6-09).
 * Browser-safe.
 *
 * - `checkRepeat(rule)` accepts the `CH1` subset of RFC 5545 RRULE: `;`-separated `NAME=VALUE`
 *   parts, names and values case-insensitive, no `RRULE:` prefix; `FREQ` (DAILY or WEEKLY) is
 *   required; `INTERVAL` a positive integer; `BYHOUR` a comma list of 0-23; `BYDAY` a comma list of
 *   MO..SU with no ordinal; `UNTIL` a date, a floating date-time or a UTC one, naming a real day and
 *   time. Anything else is refused with a message.
 * - `readRule(rule)` reads a rule in the subset into its parts, for `occurrences()` (C18).
 * - `untilAfterEnd(rule, end, zone)` says whether an authored `UNTIL` falls after the trip's end:
 *   a date or floating `UNTIL` by wall clock against `end` 23:59:59, a UTC one against the instant
 *   of `end` 23:59:59 in `zone`.
 */
import { isCalendarDate, utcMs, wallToInstant } from './time.js';

const PARTS = new Set(['FREQ', 'INTERVAL', 'BYHOUR', 'BYDAY', 'UNTIL']);
const WEEKDAYS = new Set(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);
const UNTIL = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/;

/** An `UNTIL` value, read. */
export interface Until {
  utc: boolean;
  /** A date with no time (C18 reads it as 23:59:59 that day). */
  dateOnly: boolean;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function readUntil(value: string): Until | undefined {
  const m = UNTIL.exec(value.toUpperCase());
  if (m === null) return undefined;
  const n = (i: number): number => Number(m[i] ?? 0);
  const out: Until = {
    utc: m[7] === 'Z',
    dateOnly: m[4] === undefined,
    year: n(1),
    month: n(2),
    day: n(3),
    hour: n(4),
    minute: n(5),
    second: n(6),
  };
  if (!isCalendarDate(out.year, out.month, out.day)) return undefined;
  if (out.hour > 23 || out.minute > 59 || out.second > 59) return undefined;
  return out;
}

type Parsed = { ok: true; parts: Map<string, string> } | { ok: false; message: string };

function parse(rule: string): Parsed {
  const fail = (message: string): Parsed => ({ ok: false, message });
  if (rule.trim() === '') return fail('a repeat rule is empty');
  if (/^rrule:/i.test(rule)) return fail('a repeat rule has no RRULE: prefix');
  const parts = new Map<string, string>();
  for (const part of rule.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) return fail(`${JSON.stringify(part)} is not NAME=VALUE`);
    const name = part.slice(0, eq).toUpperCase();
    const value = part.slice(eq + 1);
    if (name === '') return fail(`${JSON.stringify(part)} has no name`);
    if (value === '') return fail(`${name} has an empty value`);
    if (!PARTS.has(name)) {
      return fail(`${name} is outside the supported subset (FREQ, INTERVAL, BYHOUR, BYDAY, UNTIL)`);
    }
    if (parts.has(name)) return fail(`${name} is given twice`);
    parts.set(name, value);
  }
  return { ok: true, parts };
}

function checkPart(name: string, value: string): string | undefined {
  const upper = value.toUpperCase();
  switch (name) {
    case 'FREQ':
      return upper === 'DAILY' || upper === 'WEEKLY'
        ? undefined
        : `FREQ=${value} is not DAILY or WEEKLY`;
    case 'INTERVAL':
      return /^\d+$/.test(value) && Number(value) > 0
        ? undefined
        : `INTERVAL=${value} is not a positive integer`;
    case 'BYHOUR':
      return value.split(',').every((h) => /^\d{1,2}$/.test(h) && Number(h) <= 23)
        ? undefined
        : `BYHOUR=${value} is not a comma list of hours 0-23`;
    case 'BYDAY':
      return upper.split(',').every((d) => WEEKDAYS.has(d))
        ? undefined
        : `BYDAY=${value} is not a comma list of MO..SU without an ordinal`;
    case 'UNTIL':
      return readUntil(value) === undefined
        ? `UNTIL=${value} is not a real date, floating date-time or UTC date-time`
        : undefined;
    default:
      return `${name} is outside the supported subset`;
  }
}

/** Whether `rule` is in the `CH1` subset (C6-09); a refusal says why. */
export function checkRepeat(rule: string): { ok: true } | { ok: false; message: string } {
  const parsed = parse(rule);
  if (!parsed.ok) return parsed;
  if (!parsed.parts.has('FREQ')) return { ok: false, message: 'a repeat rule needs FREQ' };
  for (const [name, value] of parsed.parts) {
    const message = checkPart(name, value);
    if (message !== undefined) return { ok: false, message };
  }
  return { ok: true };
}

/**
 * Whether a valid rule's `UNTIL` falls after `end` (`YYYY-MM-DD`) 23:59:59 (C6-09): by wall clock
 * for a date or floating `UNTIL`, by instant in `zone` for a UTC one. No `UNTIL`, or a rule
 * outside the subset, is never after.
 */
export function untilAfterEnd(rule: string, end: string, zone: string): boolean {
  const parsed = parse(rule);
  if (!parsed.ok || !checkRepeat(rule).ok) return false;
  const value = parsed.parts.get('UNTIL');
  const until = value === undefined ? undefined : readUntil(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(end);
  if (until === undefined || m === null) return false;
  const endWall = utcMs(Number(m[1]), Number(m[2]), Number(m[3]), 23, 59, 59);
  const untilWall = utcMs(
    until.year,
    until.month,
    until.day,
    until.hour,
    until.minute,
    until.second,
  );
  if (!until.utc) return untilWall > endWall;
  return untilWall > wallToInstant(zone, endWall);
}

/** A rule in the `CH1` subset, read (C18). Weekdays are 0 (MO) to 6 (SU). */
export interface Rule {
  freq: 'DAILY' | 'WEEKLY';
  interval: number;
  byhour?: number[];
  byday?: number[];
  until?: Until;
}

const DAY_ORDER = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** A rule in the `CH1` subset, read into its parts; `undefined` for one `checkRepeat` refuses. */
export function readRule(rule: string): Rule | undefined {
  const parsed = parse(rule);
  if (!parsed.ok || !checkRepeat(rule).ok) return undefined;
  const get = (name: string): string | undefined => parsed.parts.get(name);
  const out: Rule = {
    freq: get('FREQ')?.toUpperCase() === 'WEEKLY' ? 'WEEKLY' : 'DAILY',
    interval: Number(get('INTERVAL') ?? 1),
  };
  const byhour = get('BYHOUR');
  if (byhour !== undefined) {
    out.byhour = [...new Set(byhour.split(',').map(Number))].sort((a, b) => a - b);
  }
  const byday = get('BYDAY');
  if (byday !== undefined) {
    out.byday = [
      ...new Set(
        byday
          .toUpperCase()
          .split(',')
          .map((d) => DAY_ORDER.indexOf(d)),
      ),
    ];
  }
  const until = get('UNTIL');
  const read = until === undefined ? undefined : readUntil(until);
  if (read !== undefined) out.until = read;
  return out;
}
