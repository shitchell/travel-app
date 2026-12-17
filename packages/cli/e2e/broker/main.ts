/**
 * The broker suite's driver (plan v0.2 C21; BUILD §4.5, §5.6 integration row; DESIGN §11.4,
 * §12.3, §13.1; spec C21-01..C21-05, C21-09..C21-11). Bundled by `scripts/bundle.mjs --entry
 * e2e/broker/main.ts` to `dist/broker-suite.mjs`; `scripts/e2e/broker-suite` runs it:
 *
 *   node broker-suite.mjs --cli <trip.mjs> --mosquitto <bin> --toxiproxy <toxiproxy-server>
 *     [--schema-dir <dir>] [--result <file>] [--only '<name>[ <name>…]']
 *
 * Runs every sequence (`suite.ts`'s 28) on a fresh harness (broker, proxies, bare repo, pairing,
 * phone), checks the invariant, tallies per fault, prints `broker-suite: run <id>: <fault>
 * assertions <n> bites <n>` and each failing check with its sequence, writes the C21-05 result
 * JSON, and exits 0 only when it passes. A failed sequence's dirs are kept and printed. Every git
 * command (the driver's and the CLI's) runs under the test git env (C21-11). `--only` runs the
 * space-separated named sequences alone (local debugging; `sequence-count` then fails the result).
 * `--schema-dir` goes to the CLI calls that read the deploy-config schema (`trip pair`, `trip
 * pull`): a bundled `trip.mjs` away from the repo can't find `schema/` beside itself.
 *
 * Bounds (C21-VAC-3): each `trip` call is killed after `CHILD_TIMEOUT_MS` and fails (exit 124);
 * SIGTERM, SIGINT or the `BUDGET_MS` deadline kills the running `trip` calls, disposes the
 * current harness (keeping its dirs), records it as `interrupted` and the rest as `not-run`,
 * writes the result JSON and exits 128 + the signal number (1 at the deadline); a sequence due to
 * start past the budget is recorded `not-run` too. Bad usage: exit 2.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isolateGit } from '../../../../tests/support/relay.js';
import { bounded, cliRunner, crashed, failedSequence, running } from './bounds.js';
import { makeHarness } from './harness.js';
import {
  AUTOSAVE_S,
  BUDGET_MS,
  CONSTANTS,
  FAULTS,
  QUEUE_LIMIT,
  RANDOM_SEQUENCES,
  SEED,
  SEQUENCE_COUNT,
  runSequence,
  sequences,
} from './suite.js';
import { tally } from './tally.js';
import type { Harness, Sequence, SequenceResult } from './types.js';

const USAGE =
  'usage: broker-suite --cli <trip.mjs> --mosquitto <bin> --toxiproxy <toxiproxy-server> ' +
  "[--schema-dir <dir>] [--result <file>] [--only '<name>[ <name>...]']\n";

const FLAGS = ['--cli', '--mosquitto', '--toxiproxy', '--schema-dir', '--result', '--only'];

/** How long a signal's cleanup waits for the harness to dispose. */
const DISPOSE_WAIT_MS = 15_000;

interface Args {
  cli: string;
  mosquitto: string;
  toxiproxy: string;
  schemaDir: string | undefined;
  result: string | undefined;
  only: string[] | undefined;
}

function parseArgs(argv: string[]): Args | string {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] ?? '';
    const value = argv[i + 1];
    if (!FLAGS.includes(flag)) {
      return `unknown argument ${flag}`;
    }
    if (value === undefined) return `${flag} needs a value`;
    values.set(flag, value);
    i++;
  }
  const cli = values.get('--cli');
  const mosquitto = values.get('--mosquitto');
  const toxiproxy = values.get('--toxiproxy');
  if (cli === undefined || mosquitto === undefined || toxiproxy === undefined) {
    return '--cli, --mosquitto and --toxiproxy are required';
  }
  const result = values.get('--result');
  const only = values.get('--only');
  const schemaDir = values.get('--schema-dir');
  return {
    cli: resolve(cli),
    mosquitto: resolve(mosquitto),
    toxiproxy: resolve(toxiproxy),
    schemaDir: schemaDir === undefined ? undefined : resolve(schemaDir),
    result: result === undefined ? undefined : resolve(result),
    only: only?.split(/\s+/).filter((s) => s !== ''),
  };
}

/** The first `<x.y.z>` a binary prints for `flag`, or `unknown`. */
function version(bin: string, flag: string): string {
  const r = spawnSync(bin, [flag], { encoding: 'utf8', timeout: 10_000 });
  return /(\d+\.\d+\.\d+)/.exec(`${r.stdout}${r.stderr}`)?.[1] ?? 'unknown';
}

const log = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === 'string') {
    process.stderr.write(`broker-suite: ${args}\n${USAGE}`);
    return 2;
  }
  const restoreGit = isolateGit();
  const started = Date.now();
  const run =
    process.env['GITHUB_RUN_ID'] !== undefined
      ? `${process.env['GITHUB_RUN_ID']}/${process.env['GITHUB_RUN_ATTEMPT'] ?? '1'}`
      : `local-${new Date(started).toISOString()}`;
  const versions = {
    mosquitto: version(args.mosquitto, '-h'),
    toxiproxy: version(args.toxiproxy, '--version'),
  };
  log(
    `broker-suite: run ${run}: mosquitto ${versions.mosquitto}, toxiproxy ${versions.toxiproxy}, ` +
      `seed ${String(SEED)}`,
  );
  const cli = cliRunner(args.cli);
  const selected = sequences()
    .map((seq, index) => ({ seq, index }))
    .filter(({ seq }) => args.only === undefined || args.only.includes(seq.name));
  const results: SequenceResult[] = [];

  /** Logs one sequence's outcome. */
  const report = (seq: Sequence, r: SequenceResult, ms: number): void => {
    log(
      `broker-suite: ${seq.name} [${seq.steps.join(',')}] ${r.result} in ` +
        `${String(ms)} ms (published ${String(r.published)}, relayed ` +
        `${String(r.relayed)}, duplicates ${String(r.duplicatesSkipped)}, pulls ${String(r.pulls)})`,
    );
    for (const [name, c] of Object.entries(r.checks)) {
      if (c.result === 'fail') log(`broker-suite: FAIL ${name} in ${seq.name}: ${c.detail ?? ''}`);
    }
    for (const s of r.steps) {
      if (s.bite?.result === 'fail') {
        log(`broker-suite: FAIL ${s.bite.name} in ${seq.name}: ${s.bite.detail ?? ''}`);
      }
    }
    if (r.keptDirs.length > 0) log(`broker-suite: ${seq.name}: kept ${r.keptDirs.join(' ')}`);
  };

  /** Tallies, logs and writes the result JSON; returns the exit status. */
  const finish = (): number => {
    const suite = tally(results, {
      run,
      seed: SEED,
      randomSequences: RANDOM_SEQUENCES,
      constants: CONSTANTS,
      versions,
      elapsedMs: Date.now() - started,
      budgetMs: BUDGET_MS,
      expectedSequences: SEQUENCE_COUNT,
    });
    for (const f of FAULTS) {
      const t = suite.faults[f];
      log(
        `broker-suite: run ${run}: ${f} assertions ${String(t.assertions)} bites ${String(t.bites)}`,
      );
    }
    for (const [name, state] of Object.entries(suite.checks)) {
      if (state === 'fail') log(`broker-suite: run ${run}: check ${name} fail`);
    }
    log(
      `broker-suite: run ${run}: ${suite.result} (${String(results.length)} sequences, ` +
        `${String(suite.elapsedMs)} ms)`,
    );
    if (args.result !== undefined) {
      mkdirSync(dirname(args.result), { recursive: true });
      writeFileSync(args.result, `${JSON.stringify(suite, null, 2)}\n`);
    }
    restoreGit();
    return suite.result === 'pass' ? 0 : 1;
  };

  // The sequence running now, for a signal's cleanup.
  let current: { seq: Sequence; h: Harness | undefined } | undefined;
  let next = 0;
  const stop = { requested: false };
  const stopped = (): boolean => stop.requested;
  /** Stops the run for `why` (a signal or the deadline), writes the result, exits `status`. */
  const stopRun = (why: string, status: number): void => {
    if (stop.requested) return;
    stop.requested = true;
    log(`broker-suite: ${why}: stopping`);
    void (async () => {
      for (const child of running) child.kill('SIGKILL');
      if (current !== undefined) {
        const { seq, h } = current;
        try {
          await bounded(h?.dispose(true) ?? Promise.resolve(), DISPOSE_WAIT_MS);
        } catch (err) {
          log(`broker-suite: ${seq.name}: dispose failed: ${String(err)}`);
        }
        const r = failedSequence(seq, 'interrupted', `stopped by ${why}`, h?.dirs ?? []);
        results.push(r);
        report(seq, r, 0);
      }
      for (const { seq } of selected.slice(next)) {
        results.push(failedSequence(seq, 'not-run', `not started: the run was stopped by ${why}`));
      }
      finish();
      process.exit(status);
    })();
  };
  process.once('SIGTERM', () => {
    stopRun('SIGTERM', 128 + 15);
  });
  process.once('SIGINT', () => {
    stopRun('SIGINT', 128 + 2);
  });
  // The whole-suite deadline: a sequence still running at the budget is interrupted.
  setTimeout(() => {
    stopRun(`the ${String(BUDGET_MS)} ms budget`, 1);
  }, BUDGET_MS).unref();

  while (next < selected.length && !stopped()) {
    const { seq, index } = selected[next] as { seq: Sequence; index: number };
    next++;
    if (Date.now() - started >= BUDGET_MS) {
      const r = failedSequence(
        seq,
        'not-run',
        `not started: the suite's ${String(BUDGET_MS)} ms budget ran out`,
      );
      results.push(r);
      report(seq, r, 0);
      continue;
    }
    const t0 = Date.now();
    current = { seq, h: undefined };
    let r: SequenceResult;
    try {
      current.h = await makeHarness({
        name: seq.name,
        cli,
        proxy: true,
        mosquittoBin: args.mosquitto,
        toxiproxyBin: args.toxiproxy,
        queueLimit: QUEUE_LIMIT,
        autosaveS: AUTOSAVE_S,
        ...(args.schemaDir === undefined ? {} : { schemaDir: args.schemaDir }),
      });
      r = await runSequence(current.h, seq, index);
    } catch (err) {
      r = crashed(seq, err, current.h?.dirs ?? []);
    }
    if (stopped()) return new Promise<number>(() => undefined); // the signal handler finishes
    try {
      await current.h?.dispose(r.result === 'fail');
    } catch (err) {
      log(`broker-suite: ${seq.name}: dispose failed: ${String(err)}`);
    }
    current = undefined;
    results.push(r);
    report(seq, r, Date.now() - t0);
  }
  if (stopped()) return new Promise<number>(() => undefined);
  return finish();
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(
      `broker-suite: ${err instanceof Error ? (err.stack ?? '') : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
