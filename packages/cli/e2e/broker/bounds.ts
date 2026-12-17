/**
 * The broker suite driver's bounds (C21-VAC-3): `trip` calls killed after a timeout, the calls
 * running now (a signal kills them), and the result of a sequence that didn't run to its end.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { testGitEnv } from '../../../../tests/support/relay.js';
import { CHILD_TIMEOUT_MS } from './suite.js';
import type { RunCli, Sequence, SequenceResult } from './types.js';

/** The `trip` calls running now (a signal kills them). */
export const running = new Set<ChildProcess>();

/**
 * `node <trip.mjs> <argv>` under the test git env; never throws on a non-zero exit. A call still
 * running after `timeoutMs` is killed and fails with exit 124 and a stderr line saying so.
 */
export function cliRunner(cli: string, timeoutMs = CHILD_TIMEOUT_MS): RunCli {
  return (argv) =>
    new Promise((done, fail) => {
      const child = spawn(process.execPath, [cli, ...argv], {
        env: testGitEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      running.add(child);
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (err) => {
        clearTimeout(timer);
        running.delete(child);
        fail(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        running.delete(child);
        if (timedOut) {
          const line = `broker-suite: trip ${argv[0] ?? ''} timed out after ${String(timeoutMs)} ms\n`;
          done({ code: 124, stdout, stderr: `${stderr}${line}` });
          return;
        }
        done({ code: code ?? 1, stdout, stderr });
      });
    });
}

/** A sequence that didn't run to its end: one failing `check` naming why. */
export function failedSequence(
  seq: Sequence,
  check: 'harness' | 'not-run' | 'interrupted',
  detail: string,
  dirs: string[] = [],
): SequenceResult {
  return {
    name: seq.name,
    steps: seq.steps.map((kind) => ({ kind })),
    published: 0,
    relayed: 0,
    duplicatesSkipped: 0,
    pulls: 0,
    checks: { [check]: { result: 'fail', assertions: 0, detail } },
    result: 'fail',
    keptDirs: dirs,
  };
}

/** A sequence whose harness or run threw: one failing `harness` check. */
export function crashed(seq: Sequence, err: unknown, dirs: string[]): SequenceResult {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  return failedSequence(seq, 'harness', detail, dirs);
}

/** `p`, or undefined once `ms` have passed. */
export async function bounded<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<undefined>((r) => {
        timer = setTimeout(() => {
          r(undefined);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
