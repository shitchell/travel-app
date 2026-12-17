/**
 * The tally and the `--result` JSON (`tally.ts`; plan v0.2 C21 acceptance "per-fault assertion
 * counts (non-zero)"; spec C21-05, C21-10).
 */
import { describe, expect, it } from 'vitest';
import { tally } from './tally.js';
import {
  BITES,
  BUDGET_MS,
  CONSTANTS,
  FAULTS,
  INVARIANT_CHECKS,
  RANDOM_SEQUENCES,
  SEED,
  SEQUENCE_COUNT,
  sequences,
} from './suite.js';
import type {
  CheckResult,
  SuiteResult,
  Fault,
  Sequence,
  SequenceResult,
  StepKind,
  TallyMeta,
} from './types.js';

const META: TallyMeta = {
  run: 'test-run',
  seed: SEED,
  randomSequences: RANDOM_SEQUENCES,
  constants: CONSTANTS,
  versions: { mosquitto: '2.0.22', toxiproxy: '2.13.0' },
  elapsedMs: 1000,
  budgetMs: BUDGET_MS,
  expectedSequences: SEQUENCE_COUNT,
};

/** A passing sequence result: each invariant check with `perCheck` assertions, each bite 1. */
function passed(
  seq: Sequence,
  perCheck = 2,
  biteOk: (f: Fault) => boolean = () => true,
): SequenceResult {
  const checks: Record<string, CheckResult> = {};
  for (const name of INVARIANT_CHECKS) checks[name] = { result: 'pass', assertions: perCheck };
  const steps = seq.steps.map((kind: StepKind) =>
    kind === 'none'
      ? { kind }
      : {
          kind,
          bite: {
            name: BITES[kind],
            result: biteOk(kind) ? ('pass' as const) : ('fail' as const),
            assertions: 1,
          },
        },
  );
  const allBites = steps.every((s) => !('bite' in s) || s.bite.result === 'pass');
  return {
    name: seq.name,
    steps,
    published: 5 * seq.steps.length,
    relayed: 5 * seq.steps.length,
    duplicatesSkipped: 0,
    pulls: 2 + 2 * seq.steps.length,
    checks,
    result: allBites ? 'pass' : 'fail',
    keptDirs: [],
  };
}

const full = (): SequenceResult[] => sequences().map((s) => passed(s));

describe('tally', () => {
  it('a full passing run passes with non-zero assertions and bites for every fault', () => {
    const r: SuiteResult = tally(full(), META);
    expect(r.result).toBe('pass');
    for (const f of FAULTS) {
      expect(r.faults[f].assertions).toBeGreaterThan(0);
      expect(r.faults[f].bites).toBeGreaterThan(0);
      expect(r.faults[f].failed).toBe(0);
    }
    expect(r.checks['sequence-count']).toBe('pass');
    expect(r.checks['counts-nonzero']).toBe('pass');
    expect(r.checks['within-budget']).toBe('pass');
  });

  it("attributes per fault: its steps' bites plus every invariant assertion of each sequence containing it, once per sequence", () => {
    const perCheck = 3;
    const seqs = [
      passed({ name: 'pair:restart,restart', steps: ['restart', 'restart'] }, perCheck),
      passed({ name: 'pair:restart,cut', steps: ['restart', 'cut'] }, perCheck),
    ];
    const r: SuiteResult = tally(seqs, { ...META, expectedSequences: 2 });
    const inv = INVARIANT_CHECKS.length * perCheck;
    expect(r.faults.restart).toEqual({
      steps: 3,
      sequences: 2,
      assertions: 2 * inv + 3,
      bites: 3,
      failed: 0,
    });
    expect(r.faults.cut).toEqual({
      steps: 1,
      sequences: 1,
      assertions: inv + 1,
      bites: 1,
      failed: 0,
    });
    expect(r.faults.overflow).toEqual({
      steps: 0,
      sequences: 0,
      assertions: 0,
      bites: 0,
      failed: 0,
    });
  });

  it('a fault with 0 assertions fails counts-nonzero and the result', () => {
    const noLatency = full().filter((s) => !s.steps.some((st) => st.kind === 'latency'));
    const r: SuiteResult = tally(noLatency, { ...META, expectedSequences: noLatency.length });
    expect(r.faults.latency.assertions).toBe(0);
    expect(r.checks['counts-nonzero']).toBe('fail');
    expect(r.result).toBe('fail');
  });

  it('a fault with 0 passing bites fails counts-nonzero even with invariant assertions', () => {
    const seqs = sequences().map((s) => passed(s, 2, (f) => f !== 'cut'));
    const r: SuiteResult = tally(seqs, META);
    expect(r.faults.cut.assertions).toBeGreaterThan(0);
    expect(r.faults.cut.bites).toBe(0);
    expect(r.checks['counts-nonzero']).toBe('fail');
    expect(r.result).toBe('fail');
  });

  it('fewer sequences than expected fails sequence-count', () => {
    const r: SuiteResult = tally(full().slice(0, 27), META);
    expect(r.checks['sequence-count']).toBe('fail');
    expect(r.result).toBe('fail');
  });

  it('over budget fails within-budget', () => {
    const r: SuiteResult = tally(full(), { ...META, elapsedMs: BUDGET_MS + 1 });
    expect(r.checks['within-budget']).toBe('fail');
    expect(r.result).toBe('fail');
  });

  it('a failing invariant check in one sequence fails that check, the fault tallies and the result', () => {
    const seqs = full();
    const target = seqs.find((s) => s.name === 'single:overflow');
    if (target === undefined) throw new Error('no single:overflow');
    target.checks['published-in-git-b'] = { result: 'fail', assertions: 2, detail: 'missing' };
    target.result = 'fail';
    const r: SuiteResult = tally(seqs, META);
    expect(r.checks['published-in-git-b']).toBe('fail');
    expect(r.checks['published-in-git-a']).toBe('pass');
    expect(r.faults.overflow.failed).toBe(1);
    expect(r.faults.restart.failed).toBe(0);
    expect(r.result).toBe('fail');
  });

  it('the result JSON has the C21-05 keys, and each sequence record its checks with bites', () => {
    const r: SuiteResult = tally(full(), META);
    expect(Object.keys(r).sort()).toEqual(
      [
        'budgetMs',
        'checks',
        'constants',
        'elapsedMs',
        'faults',
        'randomSequences',
        'result',
        'run',
        'seed',
        'sequences',
        'suite',
        'versions',
      ].sort(),
    );
    expect(r).toMatchObject({
      suite: 'broker',
      run: 'test-run',
      seed: 37,
      randomSequences: 8,
      budgetMs: BUDGET_MS,
    });
    expect(r.constants).toMatchObject({
      SEED: 37,
      RANDOM_SEQUENCES: 8,
      STEP_OPS: 5,
      QUEUE_LIMIT: 20,
      OVERFLOW_EXTRA: 5,
      LATENCY_MS: 200,
      JITTER_MS: 50,
      AUTOSAVE_S: 1,
    });
    expect(r.versions).toEqual({ mosquitto: '2.0.22', toxiproxy: '2.13.0' });
    expect(Object.keys(r.faults).sort()).toEqual([...FAULTS].sort());
    expect(r.sequences).toHaveLength(28);
    const pair = r.sequences.find((s) => s.name === 'pair:restart,restart');
    expect(pair).toMatchObject({ steps: ['restart', 'restart'], published: 10, result: 'pass' });
    expect(pair?.checks['restart-queue-survived']).toEqual({ result: 'pass', assertions: 2 });
    expect(pair?.checks['fold-equals-published-a']).toEqual({ result: 'pass', assertions: 2 });
    for (const key of ['relayed', 'duplicatesSkipped', 'pulls']) expect(pair).toHaveProperty(key);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it('suite-level checks include every invariant check and every bite by name', () => {
    const r: SuiteResult = tally(full(), META);
    for (const name of [...INVARIANT_CHECKS, ...Object.values(BITES)])
      expect(r.checks[name]).toBe('pass');
  });
});
