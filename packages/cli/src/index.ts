/**
 * The `trip` CLI skeleton (face A; plan v0.1 C0; design:D196, design:D200: the CLI is generic).
 * `run` is the whole CLI in-process; `main.ts` wires it to the process for the `trip` bin.
 */
import { demoDataset, demoText } from './demo.js';

/** Package identity for `@trip/cli`. */
export const packageName = '@trip/cli';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

type ErrorCode = 'bad-option' | 'unknown-command';

/** An ISO 8601 date-time with its zone (Z or an offset). */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const USAGE = 'usage: trip demo [--json] [--seed N] [--at <iso date-time>]\n';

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

function parseDemoOptions(args: string[]): DemoOptions {
  let seed = 1;
  let atMs = Date.now();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') continue;
    if (arg === '--seed' || arg === '--at') {
      const value = args[i + 1];
      i++;
      if (value === undefined) throw new UsageError('bad-option', `${arg} needs a value`);
      if (arg === '--seed') {
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
          throw new UsageError('bad-option', `--seed must be a non-negative integer, not ${value}`);
        }
        seed = Number(value);
      } else {
        const ms = Date.parse(value);
        if (!ISO_DATE_TIME.test(value) || Number.isNaN(ms)) {
          throw new UsageError('bad-option', `--at must be an ISO date-time, not ${value}`);
        }
        atMs = ms;
      }
      continue;
    }
    throw new UsageError('bad-option', `unknown option ${String(arg)}`);
  }
  return { seed, atMs };
}

function fail(json: boolean, code: ErrorCode, message: string): RunResult {
  if (json) {
    return { code: 2, stdout: `${JSON.stringify({ error: { code, message } })}\n`, stderr: '' };
  }
  return { code: 2, stdout: '', stderr: `trip: ${message}\n${USAGE}` };
}

/** Runs the CLI on `argv` (the arguments after `trip`) and returns its exit code and output. */
export function run(argv: string[]): Promise<RunResult> {
  const json = argv.includes('--json');
  const [command, ...rest] = argv;
  if (command !== 'demo') {
    const message =
      command === undefined || command.startsWith('-')
        ? 'no command given'
        : `unknown command ${command}`;
    return Promise.resolve(fail(json, 'unknown-command', message));
  }
  try {
    const { seed, atMs } = parseDemoOptions(rest);
    const doc = demoDataset(seed, atMs);
    const stdout = json ? `${JSON.stringify(doc, null, 2)}\n` : demoText(doc);
    return Promise.resolve({ code: 0, stdout, stderr: '' });
  } catch (err) {
    if (err instanceof UsageError) return Promise.resolve(fail(json, err.code, err.message));
    throw err;
  }
}
