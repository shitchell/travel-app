/**
 * The broker suite's driver (plan v0.2 C21; BUILD §4.5, §5.6 integration row; DESIGN §11.4,
 * §12.3, §13.1; spec C21-01..C21-05, C21-09..C21-11). Bundled by `scripts/bundle.mjs --entry
 * e2e/broker/main.ts` to `dist/broker-suite.mjs`; `scripts/e2e/broker-suite` runs it:
 *
 *   node broker-suite.mjs --cli <trip.mjs> --mosquitto <bin> --toxiproxy <toxiproxy-server>
 *     [--result <file>] [--only <name>[,<name>…]]
 *
 * Runs every sequence (`suite.ts`'s 28) on a fresh harness (broker, proxies, bare repo, pairing,
 * phone), checks the invariant, tallies per fault, prints `broker-suite: run <id>: <fault>
 * assertions <n> bites <n>` and each failing check with its sequence, writes the C21-05 result
 * JSON, and exits 0 only when it passes. A failed sequence's dirs are kept and printed. Every git
 * command (the driver's and the CLI's) runs under the test git env (C21-11). `--only` runs the
 * named sequences alone (local debugging; `sequence-count` then fails the result). Bad usage:
 * exit 2.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isolateGit, testGitEnv } from '../../../../tests/support/relay.js';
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
import type { Harness, RunCli, SequenceResult } from './types.js';

const USAGE =
  'usage: broker-suite --cli <trip.mjs> --mosquitto <bin> --toxiproxy <toxiproxy-server> ' +
  '[--result <file>] [--only <name>[,<name>...]]\n';

interface Args {
  cli: string;
  mosquitto: string;
  toxiproxy: string;
  result: string | undefined;
  only: string[] | undefined;
}

function parseArgs(argv: string[]): Args | string {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] ?? '';
    const value = argv[i + 1];
    if (!['--cli', '--mosquitto', '--toxiproxy', '--result', '--only'].includes(flag)) {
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
  return {
    cli: resolve(cli),
    mosquitto: resolve(mosquitto),
    toxiproxy: resolve(toxiproxy),
    result: result === undefined ? undefined : resolve(result),
    only: only?.split(',').filter((s) => s !== ''),
  };
}

/** `node <trip.mjs> <argv>` under the test git env; never throws on a non-zero exit. */
function cliRunner(cli: string): RunCli {
  return (argv) =>
    new Promise((done, fail) => {
      const child = spawn(process.execPath, [cli, ...argv], {
        env: testGitEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', fail);
      child.on('close', (code) => {
        done({ code: code ?? 1, stdout, stderr });
      });
    });
}

/** The first `<x.y.z>` a binary prints for `flag`, or `unknown`. */
function version(bin: string, flag: string): string {
  const r = spawnSync(bin, [flag], { encoding: 'utf8', timeout: 10_000 });
  return /(\d+\.\d+\.\d+)/.exec(`${r.stdout}${r.stderr}`)?.[1] ?? 'unknown';
}

const log = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/** A sequence whose harness or run threw: one failing `harness` check. */
function crashed(name: string, err: unknown, dirs: string[]): SequenceResult {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  return {
    name,
    steps: [],
    published: 0,
    relayed: 0,
    duplicatesSkipped: 0,
    pulls: 0,
    checks: { harness: { result: 'fail', assertions: 0, detail } },
    result: 'fail',
    keptDirs: dirs,
  };
}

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
  const all = sequences();
  const results: SequenceResult[] = [];
  for (const [index, seq] of all.entries()) {
    if (args.only !== undefined && !args.only.includes(seq.name)) continue;
    const t0 = Date.now();
    let h: Harness | undefined;
    let r: SequenceResult;
    try {
      h = await makeHarness({
        name: seq.name,
        cli,
        proxy: true,
        mosquittoBin: args.mosquitto,
        toxiproxyBin: args.toxiproxy,
        queueLimit: QUEUE_LIMIT,
        autosaveS: AUTOSAVE_S,
      });
      r = await runSequence(h, seq, index);
    } catch (err) {
      r = crashed(seq.name, err, h?.dirs ?? []);
    }
    try {
      await h?.dispose(r.result === 'fail');
    } catch (err) {
      log(`broker-suite: ${seq.name}: dispose failed: ${String(err)}`);
    }
    results.push(r);
    log(
      `broker-suite: ${seq.name} [${seq.steps.join(',')}] ${r.result} in ` +
        `${String(Date.now() - t0)} ms (published ${String(r.published)}, relayed ` +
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
  }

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
