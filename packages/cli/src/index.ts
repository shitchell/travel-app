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
import { applyOps, applyOpsText, parseApplyOpsOptions } from './apply-ops.js';
import { build, buildText, parseBuildOptions } from './build.js';
import { fmt, fmtText, parseFmtOptions } from './fmt.js';
import { importData, importText, parseImportOptions } from './import.js';
import { now, nowText, parseNowOptions } from './now.js';
import { occurrencesCommand, occurrencesText, parseOccurrencesOptions } from './occurrences.js';
import { UsageError, isZone, parseIsoDateTime } from './options.js';
import type { ErrorCode } from './options.js';
import { noIo, pair, parsePairOptions } from './pair.js';
import type { PairIo } from './pair.js';
import { parsePullOptions, pull } from './pull.js';
import { parsePushOptions, push } from './push.js';
import { processRemindersIo, reminders } from './reminders.js';
import { parseSetOptions, setField, setText } from './set.js';
import { parseSettingsOptions, settingsCommand, settingsText } from './settings.js';

/** Package identity for `@trip/cli`. */
export const packageName = '@trip/cli';
export { readPushOperator, PUSH_OPERATOR_FILE } from './push-operator.js';
export type { PushOperatorRead } from './push-operator.js';
export { SENDER_ENV, SenderConfigError, startSender } from './sender/server.js';
export type { RunningSender, SenderFetch, SenderOptions } from './sender/server.js';
export { manualClock, realClock } from './sender/clock.js';
export type { ManualClock, SenderClock } from './sender/clock.js';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const USAGE =
  'usage: trip demo [--json] [--seed N] [--at <iso date-time>]\n' +
  '       trip validate [--json] [--schema-dir <dir>] [--only dialect|data] [--seed N]\n' +
  '                     [--at <iso date-time>] <demo | data dir>\n' +
  '       trip validate [--json] [--schema-dir <dir>] [--only data] --file <path>\n' +
  '       trip resolve [--json] [--explain] [--user ~name] [--seed N] [--at <iso date-time>]\n' +
  '                    [--tz <zone>] <demo | data dir>\n' +
  '       trip now [--json] [--at <iso date-time>] [--tz <zone>] [--seed N] [--user ~name]\n' +
  '                [--trip <id>] [--cel <expr>] [<demo | data dir>]\n' +
  '       trip occurrences [--json] [--user ~name] [--seed N] [--at <iso date-time>]\n' +
  '                        [--tz <zone>] <trip> <task> <demo | data dir>\n' +
  '       trip fmt [--json] [--write] <data dir>\n' +
  '       trip set [--json] [--user ~name] [--at <iso date-time>] [--config-dir <dir>]\n' +
  '                --collection <name> --key <json object> --field <name>\n' +
  '                (--value <json> | --unset) <data dir>\n' +
  '       trip apply-ops [--json] [--dry-run | --write] [--user ~name] [--at <iso date-time>]\n' +
  '                      <data dir>\n' +
  '       trip import [--json] [--dry-run] [--user ~name] [--at <iso date-time>]\n' +
  '                   [--input <path>]... <adapter module> <data dir>\n' +
  '       trip build [--json] [--out <file>] [--at <iso date-time>] <data dir>\n' +
  '       trip settings (list | diff) [--json] [--user ~name] [--trip <id>] <data dir>\n' +
  '       trip settings get [--json] [--user ~name] [--trip <id>] <key> <data dir>\n' +
  '       trip settings set [--json] [--user ~name] [--at <iso date-time>] [--config-dir <dir>]\n' +
  '                         [--level user|catalog|trip|device] <key> <json value> <data dir>\n' +
  '       trip settings reset [--json] [--user ~name] [--at <iso date-time>] [--config-dir <dir>]\n' +
  '                           [--level user|catalog|trip|device] <key> <data dir>\n' +
  '       trip pair [--config-dir <dir>] [--schema-dir <dir>] [--json]   (makes a join code)\n' +
  '       trip pair --github [--app <url>] [--json]   (reads the PAT from stdin)\n' +
  '       trip push [--json] [--config-dir <dir>] [--schema-dir <dir>] <data dir>\n' +
  '       trip pull [--json] [--config-dir <dir>] [--schema-dir <dir>] [--at <iso date-time>]\n' +
  '                 [--idle-ms <n>] <data dir>\n' +
  '       trip reminders serve --state-dir <dir> --port <n> [--host <addr>] [--origin <url>]...\n' +
  '                            [--coalesce-minutes <n>] [--test-mode]\n' +
  '                            (env: TRIP_VAPID_PRIVATE_KEY, TRIP_VAPID_SUBJECT,\n' +
  '                             TRIP_SENDER_OPERATOR_SHA256)\n' +
  '       trip reminders keygen [--json]\n' +
  '       trip reminders operator-init [--json] [--config-dir <dir>]\n';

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

/** A command's JSON or text result: text on stdout when ok, else on stderr (C8-13). */
function printed<T extends { ok: boolean }>(
  json: boolean,
  out: T,
  text: (out: T) => string,
): RunResult {
  const code = out.ok ? 0 : 1;
  if (json) return { code, stdout: `${JSON.stringify(out, null, 2)}\n`, stderr: '' };
  return out.ok ? { code, stdout: text(out), stderr: '' } : { code, stdout: '', stderr: text(out) };
}

const COMMANDS = [
  'demo',
  'validate',
  'resolve',
  'now',
  'occurrences',
  'fmt',
  'set',
  'apply-ops',
  'import',
  'build',
  'settings',
  'pair',
  'push',
  'pull',
  'reminders',
] as const;
type Command = (typeof COMMANDS)[number];
const isCommand = (value: string | undefined): value is Command =>
  (COMMANDS as readonly (string | undefined)[]).includes(value);

async function runCommand(
  command: Command,
  json: boolean,
  rest: string[],
  io: PairIo,
): Promise<RunResult> {
  switch (command) {
    case 'demo':
      return runDemo(json, rest);
    case 'validate':
      return runValidate(json, rest);
    case 'resolve':
      return runResolve(json, rest);
    case 'now':
      return printed(json, await now(parseNowOptions(rest)), nowText);
    case 'occurrences':
      return printed(
        json,
        await occurrencesCommand(parseOccurrencesOptions(rest)),
        occurrencesText,
      );
    case 'fmt':
      return printed(json, await fmt(parseFmtOptions(rest)), fmtText);
    case 'set':
      return printed(json, setField(parseSetOptions(rest)), setText);
    case 'apply-ops':
      return printed(json, applyOps(parseApplyOpsOptions(rest)), applyOpsText);
    case 'import':
      return printed(json, await importData(parseImportOptions(rest)), importText);
    case 'build':
      return printed(json, await build(parseBuildOptions(rest)), buildText);
    case 'settings':
      return printed(json, await settingsCommand(parseSettingsOptions(rest)), settingsText);
    case 'pair':
      return pair(json, io, parsePairOptions(rest));
    case 'push':
      return push(json, io, parsePushOptions(rest));
    case 'pull':
      return pull(json, io, parsePullOptions(rest));
    case 'reminders':
      return reminders(json, rest, processRemindersIo(io.fetch));
  }
}

function fail(json: boolean, code: ErrorCode, message: string): RunResult {
  if (json) {
    return { code: 2, stdout: `${JSON.stringify({ error: { code, message } })}\n`, stderr: '' };
  }
  return { code: 2, stdout: '', stderr: `trip: ${message}\n${USAGE}` };
}

/**
 * Runs the CLI on `argv` (the arguments after `trip`) and returns its exit code and output. `io` is
 * what `trip pair` reads (stdin, GitHub); `main.ts` passes the process's, and without it there is
 * no stdin and no network.
 */
export async function run(argv: string[], io: PairIo = noIo): Promise<RunResult> {
  const json = argv.includes('--json');
  const [command, ...rest] = argv;
  if (!isCommand(command)) {
    const message =
      command === undefined || command.startsWith('-')
        ? 'no command given'
        : `unknown command ${command}`;
    return fail(json, 'unknown-command', message);
  }
  try {
    return await runCommand(command, json, rest, io);
  } catch (err) {
    if (err instanceof UsageError) return fail(json, err.code, err.message);
    if (err instanceof ResolveInputError) return fail(json, 'bad-input', err.message);
    throw err;
  }
}
