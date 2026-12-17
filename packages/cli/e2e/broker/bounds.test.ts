/**
 * The driver's bounds (C21-VAC-3): a `trip` call past its timeout is killed and fails, and a
 * sequence that didn't run to its end is a failed result that names why and keeps its faults.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cliRunner, failedSequence, running } from './bounds.js';
import { tally } from './tally.js';
import { CONSTANTS } from './suite.js';

const dir = mkdtempSync(join(tmpdir(), 'trip-c21-bounds-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in `trip.mjs` that echoes its argv, or hangs when the first argument is `hang`. */
const stub = join(dir, 'trip.mjs');
writeFileSync(
  stub,
  "if (process.argv[2] === 'hang') setInterval(() => {}, 1000);\n" +
    'else { process.stdout.write(JSON.stringify(process.argv.slice(2))); process.exit(3); }\n',
);

describe('cliRunner', () => {
  it('passes argv and the exit code through', async () => {
    const res = await cliRunner(stub)(['pull', '--json']);
    expect(res.code).toBe(3);
    expect(JSON.parse(res.stdout)).toEqual(['pull', '--json']);
    expect(running.size).toBe(0);
  });

  it('kills a call past its timeout: exit 124 and a stderr line naming the command', async () => {
    const t0 = Date.now();
    const res = await cliRunner(stub, 300)(['hang']);
    expect(res.code).toBe(124);
    expect(res.stderr).toContain('trip hang timed out after 300 ms');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(running.size).toBe(0);
  });
});

describe('failedSequence', () => {
  it('fails with one check naming why, keeping the steps so the fault tally counts it failed', () => {
    const r = failedSequence(
      { name: 'pair:cut,latency', steps: ['cut', 'latency'] },
      'not-run',
      'x',
    );
    expect(r.result).toBe('fail');
    expect(r.checks).toEqual({ 'not-run': { result: 'fail', assertions: 0, detail: 'x' } });
    const suite = tally([r], {
      run: 'local',
      seed: 1,
      randomSequences: 0,
      constants: CONSTANTS,
      versions: { mosquitto: 'x', toxiproxy: 'x' },
      elapsedMs: 0,
      budgetMs: 1,
      expectedSequences: 1,
    });
    expect(suite.result).toBe('fail');
    expect(suite.faults.cut.failed).toBe(1);
    expect(suite.faults.latency.failed).toBe(1);
    expect(suite.checks['not-run']).toBe('fail');
  });
});
