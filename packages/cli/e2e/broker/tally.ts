/**
 * The broker suite's tally and `--result` JSON (plan v0.2 C21 acceptance "per-fault assertion
 * counts (non-zero)"; BUILD §4.5; DESIGN §12.3, §13.1; spec C21-05, C21-10).
 *
 * Per fault: `steps` of it, `sequences` containing it, `assertions` = its steps' bite assertions
 * plus every invariant assertion of each sequence containing it (once per sequence), `bites` = its
 * passing bite checks, `failed` = failed sequences containing it. Suite-level checks: every
 * sequence check and bite by name (fail if any sequence failed it), `sequence-count`,
 * `counts-nonzero` (a fault with 0 assertions or 0 bites fails, so green is never vacuous) and
 * `within-budget`.
 */
import type {
  CheckState,
  Fault,
  FaultTally,
  SequenceRecord,
  SequenceResult,
  SuiteResult,
  TallyMeta,
} from './types.js';

const FAULT_NAMES: readonly Fault[] = ['restart', 'overflow', 'cut', 'latency'];

function record(s: SequenceResult): SequenceRecord {
  const checks: SequenceRecord['checks'] = {};
  for (const [name, c] of Object.entries(s.checks)) {
    checks[name] = { result: c.result, assertions: c.assertions };
  }
  for (const step of s.steps) {
    const b = step.bite;
    if (b === undefined) continue;
    const prev = checks[b.name];
    checks[b.name] = {
      result: prev?.result === 'fail' || b.result === 'fail' ? 'fail' : 'pass',
      assertions: (prev?.assertions ?? 0) + b.assertions,
    };
  }
  return {
    name: s.name,
    steps: s.steps.map((st) => st.kind),
    published: s.published,
    relayed: s.relayed,
    duplicatesSkipped: s.duplicatesSkipped,
    pulls: s.pulls,
    checks,
    result: s.result,
  };
}

export function tally(results: SequenceResult[], meta: TallyMeta): SuiteResult {
  const faults = {} as Record<Fault, FaultTally>;
  for (const f of FAULT_NAMES) {
    faults[f] = { steps: 0, sequences: 0, assertions: 0, bites: 0, failed: 0 };
  }
  for (const s of results) {
    const invariant = Object.values(s.checks).reduce((n, c) => n + c.assertions, 0);
    const present = new Set<Fault>();
    for (const step of s.steps) {
      if (step.kind === 'none') continue;
      const t = faults[step.kind];
      present.add(step.kind);
      t.steps++;
      if (step.bite !== undefined) {
        t.assertions += step.bite.assertions;
        if (step.bite.result === 'pass') t.bites++;
      }
    }
    for (const f of present) {
      faults[f].sequences++;
      faults[f].assertions += invariant;
      if (s.result === 'fail') faults[f].failed++;
    }
  }

  const sequences = results.map(record);
  const checks: Record<string, CheckState> = {};
  for (const r of sequences) {
    for (const [name, c] of Object.entries(r.checks)) {
      checks[name] = checks[name] === 'fail' || c.result === 'fail' ? 'fail' : 'pass';
    }
  }
  checks['sequence-count'] = results.length >= meta.expectedSequences ? 'pass' : 'fail';
  checks['counts-nonzero'] = FAULT_NAMES.every(
    (f) => faults[f].assertions > 0 && faults[f].bites > 0,
  )
    ? 'pass'
    : 'fail';
  checks['within-budget'] = meta.elapsedMs <= meta.budgetMs ? 'pass' : 'fail';

  const pass =
    Object.values(checks).every((c) => c === 'pass') && sequences.every((r) => r.result === 'pass');
  return {
    suite: 'broker',
    run: meta.run,
    seed: meta.seed,
    randomSequences: meta.randomSequences,
    constants: { ...meta.constants },
    versions: { ...meta.versions },
    elapsedMs: meta.elapsedMs,
    budgetMs: meta.budgetMs,
    faults,
    sequences,
    checks,
    result: pass ? 'pass' : 'fail',
  };
}
