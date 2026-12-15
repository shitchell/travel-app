/**
 * What every command's argument parsing shares (plan v0.1 C0, C8): the usage error (exit 2), ISO
 * date-time and zone checks, and a small flag parser for the C8 commands (residue C8-01, C8-04,
 * C8-08, C8-10).
 */
import { statSync } from 'node:fs';

export type ErrorCode =
  | 'bad-option'
  | 'bad-input'
  | 'missing-target'
  | 'unknown-command'
  | 'unknown-trip'
  | 'unknown-task';

/** A problem with the command's arguments or inputs: exit 2 with `{error: {code, message}}`. */
export class UsageError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** An ISO 8601 date-time with its zone (Z or an offset). */
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/**
 * Parses an ISO date-time with its zone to epoch ms, or `undefined` when it isn't one. The shape
 * must match and every field must be in range, so an impossible value (month 13, day 31 of a
 * 30-day month, hour 24, minute 60, an offset hour over 23) is refused rather than rolled over by
 * `Date.parse`.
 */
export function parseIsoDateTime(value: string): number | undefined {
  const m = ISO_DATE_TIME.exec(value);
  if (m === null) return undefined;
  const n = (i: number): number => Number(m[i] ?? '0');
  const [year, month, day] = [n(1), n(2), n(3)];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const inRange =
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    n(4) <= 23 &&
    n(5) <= 59 &&
    n(6) <= 59 &&
    n(7) <= 23 &&
    n(8) <= 59;
  if (!inRange) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

/** `--at`'s value as epoch ms, or a usage error. */
export function parseAt(value: string): number {
  const ms = parseIsoDateTime(value);
  if (ms === undefined)
    throw new UsageError('bad-option', `--at must be an ISO date-time, not ${value}`);
  return ms;
}

/** Whether `zone` is an IANA zone this runtime knows. */
export function isZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** `--tz`'s value, or a usage error. */
export function parseTz(value: string): string {
  if (!isZone(value)) {
    throw new UsageError('bad-option', `--tz must be an IANA time zone, not ${value}`);
  }
  return value;
}

/** `--seed`'s value, or a usage error. */
export function parseSeed(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new UsageError('bad-option', `--seed must be a non-negative integer, not ${value}`);
  }
  return Number(value);
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export interface Parsed {
  /** Each value flag given, with its value. */
  values: Map<string, string>;
  /** Each boolean flag given (`--json` included). */
  flags: Set<string>;
  /** Each repeatable value flag given, with its values in order (C9-01's `--input`). */
  lists: Map<string, string[]>;
  positionals: string[];
}

/**
 * Parses `args` by `spec` (flag → `value`, `list` or `bool`); `--json` is always a known boolean.
 * An unknown option, a repeated flag (other than a `list` one) or a value flag with no value is a
 * usage error. A value or list flag takes the next argument whatever it looks like (`--value -3`).
 */
export function parseFlags(
  args: readonly string[],
  spec: Record<string, 'value' | 'list' | 'bool'>,
): Parsed {
  const out: Parsed = { values: new Map(), flags: new Set(), lists: new Map(), positionals: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    const kind = arg === '--json' ? 'bool' : Object.hasOwn(spec, arg) ? spec[arg] : undefined;
    if (kind === undefined) {
      // A negative number (`-1`) is a positional value, not an option (`trip settings set`).
      if (arg.startsWith('-') && !/^-\d/.test(arg)) {
        throw new UsageError('bad-option', `unknown option ${arg}`);
      }
      out.positionals.push(arg);
      continue;
    }
    if (out.values.has(arg) || (out.flags.has(arg) && arg !== '--json')) {
      throw new UsageError('bad-option', `${arg} is given more than once`);
    }
    if (kind === 'bool') {
      out.flags.add(arg);
      continue;
    }
    const value = args[i + 1];
    if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
    if (kind === 'list') out.lists.set(arg, [...(out.lists.get(arg) ?? []), value]);
    else out.values.set(arg, value);
    i++;
  }
  return out;
}

/** The one positional target, or a usage error naming what the command needs. */
export function oneTarget(parsed: Parsed, command: string, what: string): string {
  const [target, extra] = parsed.positionals;
  if (extra !== undefined) throw new UsageError('bad-option', `unexpected argument ${extra}`);
  if (target === undefined) {
    throw new UsageError('missing-target', `${command} needs a target: ${what}`);
  }
  return target;
}

/** A data dir target (not `demo`), or a usage error. */
export function dataDirTarget(parsed: Parsed, command: string): string {
  const target = oneTarget(parsed, command, 'a data dir');
  if (target === 'demo') {
    throw new UsageError('bad-input', `${command} needs a data dir; demo has nothing to change`);
  }
  if (!isDirectory(target))
    throw new UsageError('bad-input', `target ${target} is not a directory`);
  return target;
}
