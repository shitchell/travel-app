/**
 * The `trip` CLI skeleton (face A; plan v0.1 C0; design:D196, design:D200: the CLI is generic).
 * `run` is the whole CLI in-process; `main.ts` wires it to the process for the `trip` bin.
 */
import { demoDataset, demoText } from './demo.js';
import {
  DEFAULT_SCHEMA_DIR,
  ValidateInputError,
  isTripDataFile,
  validate,
  validateText,
} from './validate.js';
import type { Only, ValidateOptions } from './validate.js';
import { ResolveInputError, resolve, resolveText } from './resolve.js';
import type { ResolveOptions } from './resolve.js';

/** Package identity for `@trip/cli`. */
export const packageName = '@trip/cli';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

type ErrorCode = 'bad-option' | 'bad-input' | 'missing-target' | 'unknown-command';

/** An ISO 8601 date-time with its zone (Z or an offset). */
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/**
 * Parses an ISO date-time with its zone to epoch ms, or `undefined` when it isn't one. The shape
 * must match and every field must be in range, so an impossible value (month 13, day 31 of a
 * 30-day month, hour 24, minute 60, an offset hour over 23) is refused rather than rolled over by
 * `Date.parse`.
 */
function parseIsoDateTime(value: string): number | undefined {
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

const USAGE =
  'usage: trip demo [--json] [--seed N] [--at <iso date-time>]\n' +
  '       trip validate [--json] [--schema-dir <dir>] [--only dialect|data] [--seed N]\n' +
  '                     [--at <iso date-time>] <demo | data dir>\n' +
  '       trip validate [--json] [--schema-dir <dir>] [--only data] --file <path>\n' +
  '       trip resolve [--json] [--explain] [--user ~name] [--seed N] [--at <iso date-time>]\n' +
  '                    [--tz <zone>] <demo | data dir>\n';

class UsageError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

interface DemoOptions {
  seed: number;
  atMs: number;
}

/**
 * Handles `--seed` or `--at` at `args[i]` into `opts`; returns how many arguments it used (0 when
 * `args[i]` is neither).
 */
function parseDemoOption(args: string[], i: number, opts: DemoOptions): number {
  const arg = args[i];
  if (arg !== '--seed' && arg !== '--at') return 0;
  const value = args[i + 1];
  if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
  if (arg === '--seed') {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new UsageError('bad-option', `--seed must be a non-negative integer, not ${value}`);
    }
    opts.seed = Number(value);
  } else {
    const ms = parseIsoDateTime(value);
    if (ms === undefined) {
      throw new UsageError('bad-option', `--at must be an ISO date-time, not ${value}`);
    }
    opts.atMs = ms;
  }
  return 2;
}

function parseDemoOptions(args: string[]): DemoOptions {
  const opts: DemoOptions = { seed: 1, atMs: Date.now() };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') continue;
    const used = parseDemoOption(args, i, opts);
    if (used > 0) {
      i += used - 1;
      continue;
    }
    throw new UsageError('bad-option', `unknown option ${String(args[i])}`);
  }
  return opts;
}

function parseValidateOptions(args: string[]): ValidateOptions {
  const demo: DemoOptions = { seed: 1, atMs: Date.now() };
  let schemaDir = DEFAULT_SCHEMA_DIR;
  let only: Only | undefined;
  let target: string | undefined;
  let file: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') continue;
    const used = parseDemoOption(args, i, demo);
    if (used > 0) {
      i += used - 1;
      continue;
    }
    if (arg === '--schema-dir' || arg === '--only' || arg === '--file') {
      const value = args[i + 1];
      i++;
      if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
      if (arg === '--schema-dir') schemaDir = value;
      else if (arg === '--file') file = value;
      else if (value === 'dialect' || value === 'data') only = value;
      else throw new UsageError('bad-option', `--only must be dialect or data, not ${value}`);
      continue;
    }
    if (arg.startsWith('-')) throw new UsageError('bad-option', `unknown option ${arg}`);
    if (target !== undefined) throw new UsageError('bad-option', `unexpected argument ${arg}`);
    target = arg;
  }
  if (file !== undefined && target !== undefined) {
    throw new UsageError('bad-option', `--file and a target ${target} can't be used together`);
  }
  if (file !== undefined && only === 'dialect') {
    throw new UsageError('bad-option', "--file and --only dialect can't be used together");
  }
  if (target === undefined && file === undefined && only !== 'dialect') {
    throw new UsageError('missing-target', 'validate needs a target: demo or a data dir');
  }
  return { schemaDir, only, seed: demo.seed, atMs: demo.atMs, target, file };
}

function runDemo(json: boolean, rest: string[]): RunResult {
  const { seed, atMs } = parseDemoOptions(rest);
  const doc = demoDataset(seed, atMs);
  const stdout = json ? `${JSON.stringify(doc, null, 2)}\n` : demoText(doc);
  return { code: 0, stdout, stderr: '' };
}

async function runValidate(json: boolean, rest: string[]): Promise<RunResult> {
  const opts = parseValidateOptions(rest);
  // `--file` on something that isn't trip data (the hook's every edited JSON file): say nothing.
  if (opts.file !== undefined && !isTripDataFile(opts.file)) {
    return { code: 0, stdout: '', stderr: '' };
  }
  let report;
  try {
    report = await validate(opts);
  } catch (err) {
    if (err instanceof ValidateInputError || err instanceof ResolveInputError) {
      throw new UsageError('bad-input', err.message);
    }
    throw err;
  }
  const stdout = json ? `${JSON.stringify(report, null, 2)}\n` : validateText(report);
  return { code: report.ok ? 0 : 1, stdout, stderr: '' };
}

/** Whether `zone` is an IANA zone this runtime knows. */
function isZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function parseResolveOptions(args: string[]): ResolveOptions {
  const demo: DemoOptions = { seed: 1, atMs: Date.now() };
  let user: string | undefined;
  let target: string | undefined;
  // The process's zone by default (residue C6-13).
  let tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let explain = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') continue;
    if (arg === '--explain') {
      explain = true;
      continue;
    }
    const used = parseDemoOption(args, i, demo);
    if (used > 0) {
      i += used - 1;
      continue;
    }
    if (arg === '--user' || arg === '--tz') {
      const value = args[i + 1];
      i++;
      if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
      if (arg === '--user') {
        user = value;
      } else {
        if (!isZone(value)) {
          throw new UsageError('bad-option', `--tz must be an IANA time zone, not ${value}`);
        }
        tz = value;
      }
      continue;
    }
    if (arg.startsWith('-')) throw new UsageError('bad-option', `unknown option ${arg}`);
    if (target !== undefined) throw new UsageError('bad-option', `unexpected argument ${arg}`);
    target = arg;
  }
  if (target === undefined) {
    throw new UsageError('missing-target', 'resolve needs a target: demo or a data dir');
  }
  return { target, user, seed: demo.seed, atMs: demo.atMs, tz, explain };
}

async function runResolve(json: boolean, rest: string[]): Promise<RunResult> {
  const opts = parseResolveOptions(rest);
  let out;
  try {
    out = await resolve(opts);
  } catch (err) {
    if (err instanceof ResolveInputError) throw new UsageError('bad-input', err.message);
    throw err;
  }
  const code = out.ok ? 0 : 1;
  if (json) return { code, stdout: `${JSON.stringify(out, null, 2)}\n`, stderr: '' };
  const text = resolveText(out);
  return out.ok ? { code, stdout: text, stderr: '' } : { code, stdout: '', stderr: text };
}

function fail(json: boolean, code: ErrorCode, message: string): RunResult {
  if (json) {
    return { code: 2, stdout: `${JSON.stringify({ error: { code, message } })}\n`, stderr: '' };
  }
  return { code: 2, stdout: '', stderr: `trip: ${message}\n${USAGE}` };
}

/** Runs the CLI on `argv` (the arguments after `trip`) and returns its exit code and output. */
export async function run(argv: string[]): Promise<RunResult> {
  const json = argv.includes('--json');
  const [command, ...rest] = argv;
  if (command !== 'demo' && command !== 'validate' && command !== 'resolve') {
    const message =
      command === undefined || command.startsWith('-')
        ? 'no command given'
        : `unknown command ${command}`;
    return fail(json, 'unknown-command', message);
  }
  try {
    if (command === 'demo') return runDemo(json, rest);
    if (command === 'validate') return await runValidate(json, rest);
    return await runResolve(json, rest);
  } catch (err) {
    if (err instanceof UsageError) return fail(json, err.code, err.message);
    throw err;
  }
}
