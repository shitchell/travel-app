/**
 * The broker suite's baseline in the CLI tier (plan v0.2 C21; spec C21-09): one no-fault sequence
 * through the real harness (`harness.ts`, `phone.ts`: the app's `Live` over core's
 * `MqttTransport`) against a real local Mosquitto, proxies off (no toxiproxy), with the in-process
 * `trip` CLI. Harness rot shows in every `ci-checks`. Mosquitto missing is a fail, never a skip
 * (`tests/support/mosquitto.ts`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MOSQUITTO_BIN } from '../../../../tests/support/mosquitto.js';
import { isolateGit } from '../../../../tests/support/relay.js';
import * as cli from '../../src/index.js';
import { processIo } from '../../src/pair.js';
import { makeHarness } from './harness.js';
import {
  AUTOSAVE_S,
  BASELINE,
  INVARIANT_CHECKS,
  QUEUE_LIMIT,
  STEP_OPS,
  runSequence,
} from './suite.js';
import type { Harness, RunCli, SequenceResult } from './types.js';

const run: RunCli = (argv) =>
  (cli.run as (a: string[], io: unknown) => ReturnType<RunCli>)(argv, processIo);

let restoreGit: () => void = () => undefined;
let h: Harness | undefined;
let result: SequenceResult;

beforeAll(async () => {
  restoreGit = isolateGit();
  const made: Harness = await makeHarness({
    name: 'baseline',
    cli: run,
    proxy: false,
    mosquittoBin: MOSQUITTO_BIN,
    queueLimit: QUEUE_LIMIT,
    autosaveS: AUTOSAVE_S,
  });
  h = made;
  result = await runSequence(made, BASELINE, 0);
}, 120_000);

afterAll(async () => {
  await h?.dispose(false);
  restoreGit();
}, 30_000);

describe('broker suite baseline (no fault, proxies off)', () => {
  it('the sequence passes', () => {
    expect(result.result, JSON.stringify(result.checks, null, 2)).toBe('pass');
  });

  it('carries every invariant check, each passing with non-zero assertions', () => {
    for (const name of INVARIANT_CHECKS) {
      const c = result.checks[name];
      expect(c, name).toBeDefined();
      expect(c?.result, `${name}: ${c?.detail ?? ''}`).toBe('pass');
      expect(c?.assertions, name).toBeGreaterThan(0);
    }
  });

  it('checkpoint A and B each compared every published op', () => {
    expect(result.published).toBe(STEP_OPS);
    for (const s of ['a', 'b']) {
      expect(result.checks[`published-in-git-${s}`]?.assertions).toBe(STEP_OPS);
      expect(result.checks[`fold-equals-published-${s}`]?.assertions).toBeGreaterThan(STEP_OPS);
    }
  });

  it('the relay carried the ops: each relayed exactly once into relayed-*', () => {
    expect(result.relayed).toBe(STEP_OPS);
    expect(result.checks['relay-complete']?.assertions).toBeGreaterThanOrEqual(1 + 2 * STEP_OPS);
  });

  it('every pull succeeded: the priming pull, the step pull and the settle pulls', () => {
    expect(result.pulls).toBeGreaterThanOrEqual(4);
    expect(result.checks['pull-ok']?.assertions).toBe(result.pulls);
  });

  it('a no-fault step has no bite, and nothing was kept', () => {
    expect(result.steps).toEqual([{ kind: 'none' }]);
    expect(result.keptDirs).toEqual([]);
  });

  it('an unproxied harness refuses a toxic', async () => {
    if (h === undefined) throw new Error('no harness');
    await expect(
      h.addToxic('phone', { type: 'latency', stream: 'downstream', attributes: { latency: 1 } }),
    ).rejects.toThrow();
  });
});
