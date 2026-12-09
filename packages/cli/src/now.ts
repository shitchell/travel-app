/**
 * `trip now` (plan v0.1 C8; residue C8-08, C8-09; DESIGN §5.5; BUILD-v2 §5.1 "evaluates anything
 * as of a time and place").
 *
 *   trip now [--json] [--at <iso>] [--tz <zone>] [--seed N] [--user ~name] [--trip <id>]
 *            [--cel <expr>] [<demo | data dir>]
 *
 * Prints `now`, `tz`, `today`, `wall` and `offset`; with a target, each trip's start, end and
 * state (wall dates compared in `--tz`); with `--cel`, one `cel@1` expression evaluated with the
 * resolver's own evaluator and host (`tripEvaluator`) and time context (`tripTimeContext`), so no
 * zone or host logic is rebuilt here (`travel-app:P24`). `--at` may also be a local date-time
 * with no zone, read as wall time in `--tz` (C8-14).
 */
import {
  LocalDate,
  LocalDateTime,
  describeTime,
  isCalendarDate,
  localDateAt,
  tripEvaluator,
  tripTimeContext,
  utcMs,
  wallToInstant,
} from '@trip/core';
import type { Finding, LoadOk, Refusal } from '@trip/core';
import { meta } from '@trip/core-plugins';
import { UsageError, parseAt, parseFlags, parseSeed, parseTz } from './options.js';
import { dataset, loadDataset, pickUser, targetFiles } from './resolve.js';

export interface NowOptions {
  atMs: number;
  tz: string;
  seed: number;
  user: string | undefined;
  trip: string | undefined;
  cel: string | undefined;
  target: string | undefined;
}

export type TripState = 'upcoming' | 'current' | 'past';

export interface NowOk {
  ok: true;
  now: string;
  tz: string;
  today: string;
  wall: string;
  offset: string;
  trips?: Record<string, { start: string; end: string; state: TripState }>;
  cel?: { expr: string; value: unknown };
}

export type NowOutput =
  | NowOk
  | { ok: false; errors: (Finding | { check: 'cel'; message: string })[] }
  | { ok: false; refusal: Refusal };

/** A local date-time with no zone: `YYYY-MM-DDTHH:MM[:SS]` (C8-14, SF1). */
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * `now --at`: an ISO date-time with its zone, or a local date-time with none, read as wall time
 * in `zone` by core's time model (`wallToInstant`: a time in a DST gap moves forward by the gap,
 * a repeated one takes the earlier instant; residue C5-02, C8-14). An impossible value is a usage
 * error. Only `now` takes the form with no zone; every other `--at` needs one (R4-02).
 */
function parseNowAt(value: string, zone: string): number {
  const m = LOCAL_DATE_TIME.exec(value);
  if (m === null) return parseAt(value);
  const n = (i: number): number => Number(m[i] ?? '0');
  const [year, month, day, hour, minute, second] = [n(1), n(2), n(3), n(4), n(5), n(6)];
  if (!isCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    throw new UsageError('bad-option', `--at must be a real date-time, not ${value}`);
  }
  return wallToInstant(zone, utcMs(year, month, day, hour, minute, second));
}

export function parseNowOptions(args: readonly string[]): NowOptions {
  const parsed = parseFlags(args, {
    '--at': 'value',
    '--tz': 'value',
    '--seed': 'value',
    '--user': 'value',
    '--trip': 'value',
    '--cel': 'value',
  });
  const [target, extra] = parsed.positionals;
  if (extra !== undefined) throw new UsageError('bad-option', `unexpected argument ${extra}`);
  const v = (flag: string): string | undefined => parsed.values.get(flag);
  const at = v('--at');
  const tz = v('--tz');
  const seed = v('--seed');
  const cel = v('--cel');
  if (cel !== undefined && target === undefined) {
    throw new UsageError('missing-target', '--cel needs a target: demo or a data dir');
  }
  // The process's zone by default (residue C6-13, C8-08).
  const zone = tz === undefined ? Intl.DateTimeFormat().resolvedOptions().timeZone : parseTz(tz);
  return {
    atMs: at === undefined ? Date.now() : parseNowAt(at, zone),
    tz: zone,
    seed: seed === undefined ? 1 : parseSeed(seed),
    user: v('--user'),
    trip: v('--trip'),
    cel,
    target,
  };
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** The wall clock (seconds kept) and the UTC offset of `zone` at the instant `ms`. */
function wallAndOffset(ms: number, zone: string): { wall: string; offset: string } {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const parts: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) parts[p.type] = Number(p.value);
  const n = (k: string): number => parts[k] ?? 0;
  const local = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  const minutes = Math.round((local - Math.floor(ms / 1000) * 1000) / 60_000);
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return {
    wall: `${pad(n('year'), 4)}-${pad(n('month'))}-${pad(n('day'))}T${pad(n('hour'))}:${pad(n('minute'))}:${pad(n('second'))}`,
    offset: `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`,
  };
}

function stateOf(today: string, start: string, end: string): TripState {
  if (today < start) return 'upcoming';
  return today > end ? 'past' : 'current';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A CEL result as JSON (C8-09): time values as `describeTime`, an int as a number. */
function celJson(value: unknown): unknown {
  if (value instanceof LocalDate || value instanceof LocalDateTime || value instanceof Date) {
    return describeTime(value);
  }
  if (typeof value === 'bigint') return Number(value);
  if (Array.isArray(value)) return value.map(celJson);
  if (value instanceof Map) {
    return Object.fromEntries([...value].map(([k, v]) => [String(k), celJson(v)]));
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, celJson(v)]));
  }
  return value;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The trip `--cel` runs against: `--trip`, or else the only trip (C8-09). */
function celTrip(load: LoadOk, trip: string | undefined): string {
  const ids = Object.keys(load.collections['trips'] ?? {}).sort();
  if (trip !== undefined) {
    if (!ids.includes(trip)) throw new UsageError('bad-input', `--trip ${trip}: no such trip`);
    return trip;
  }
  const [only, other] = ids;
  if (only === undefined) throw new UsageError('bad-input', '--cel needs a trip; none is loaded');
  if (other !== undefined) {
    throw new UsageError(
      'bad-input',
      `several trips are loaded (${ids.join(', ')}): pick one with --trip`,
    );
  }
  return only;
}

function evaluateCel(load: LoadOk, opts: NowOptions, expr: string): NowOutput | { value: unknown } {
  const ctx = tripTimeContext(load, celTrip(load, opts.trip), opts.tz);
  try {
    // The resolver's own evaluator and host, with the built-in Task templates as `trip resolve`
    // passes them (C8-14, CR4).
    const evaluator = tripEvaluator(load, meta.tasks);
    const checked = evaluator.check(expr);
    if (!checked.valid) {
      return {
        ok: false,
        errors: [{ check: 'cel', message: checked.error ?? 'invalid expression' }],
      };
    }
    return { value: celJson(evaluator.evaluate(expr, { ctx, nowMs: opts.atMs })) };
  } catch (err) {
    return { ok: false, errors: [{ check: 'cel', message: message(err) }] };
  }
}

/** Runs `trip now` and returns what it prints as JSON. */
export async function now(opts: NowOptions): Promise<NowOutput> {
  const date = new Date(opts.atMs);
  const out: NowOk = {
    ok: true,
    now: date.toISOString(),
    tz: opts.tz,
    today: localDateAt(date, opts.tz).wall(),
    ...wallAndOffset(opts.atMs, opts.tz),
  };
  if (opts.target === undefined) return out;

  const { files, symlinks } = targetFiles(opts.target, opts.seed, opts.atMs);
  const data = dataset(files);
  for (const link of symlinks) {
    data.problems.push({
      check: 'load',
      code: 'symlink',
      file: link,
      path: '',
      message: `${link} is a symlink; symlinks in a data dir are not followed`,
    });
  }
  const res = await loadDataset(data, pickUser(data, opts.user));
  if (!res.ok) {
    return res.refusal !== undefined
      ? { ok: false, refusal: res.refusal }
      : { ok: false, errors: res.errors };
  }
  const trips: NonNullable<NowOk['trips']> = {};
  for (const id of Object.keys(res.collections['trips'] ?? {}).sort()) {
    const { start, end } = tripTimeContext(res, id, opts.tz).trip;
    trips[id] = { start, end, state: stateOf(out.today, start, end) };
  }
  out.trips = trips;
  if (opts.cel === undefined) return out;
  const cel = evaluateCel(res, opts, opts.cel);
  if (!('value' in cel)) return cel;
  out.cel = { expr: opts.cel, value: cel.value };
  return out;
}

/** The output as human text. */
export function nowText(out: NowOutput): string {
  if (out.ok) {
    const lines = [`now ${out.now} (${out.tz}: ${out.wall} ${out.offset}, today ${out.today})`];
    for (const [id, t] of Object.entries(out.trips ?? {})) {
      lines.push(`  ${id}: ${t.start} to ${t.end}, ${t.state}`);
    }
    if (out.cel !== undefined) lines.push(`  ${out.cel.expr} = ${JSON.stringify(out.cel.value)}`);
    return `${lines.join('\n')}\n`;
  }
  if ('refusal' in out) return `refused: ${out.refusal.message}\n`;
  const lines = ['errors:'];
  for (const e of out.errors)
    lines.push(`  ${'file' in e ? `${e.file}#${e.path}: ` : ''}${e.message}`);
  return `${lines.join('\n')}\n`;
}
