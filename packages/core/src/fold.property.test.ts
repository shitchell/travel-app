/**
 * The fold's properties (BUILD §5.6 unit + property row; plan C7 acceptance: "convergence +
 * retirement properties; the bound, just inside and just past; a re-run importer's ops over set
 * fields leave the quarantine empty"; residue C7-01, C7-02, C7-05, C7-08, C7-09).
 *
 * Runs are deterministic (a fixed seed), so a failure reproduces.
 *
 * Generated ops in (a)-(e) touch four fields (two ticks, two ratings' `v`; a rating's `note` is
 * not registered in v0.1, C7-13), from two people's devices, a synthetic importer device
 * (machine-made by device, C7-02) and a seeder (machine-made by `seeded_from`). People set and
 * unset; machines only set. HLCs fall in a 5-second window with counters 0-1, so equal HLCs
 * (ordered by op id) come up. (f) adds the authored trips fields and folds across runs (review
 * SF3); (g) checks every output against the collection schemas (review CR3, C7-13).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type {
  ClockFile,
  FoldFilesResult,
  FoldState,
  OpOutcome,
  QuarantineFile,
  WatermarkFile,
} from './index.js';
import { CLOCK_SKEW_BOUND_MS, createAjv, foldFiles, foldOps } from './index.js';

type Obj = Record<string, unknown>;

const RUNS = { seed: 20261209, numRuns: 200 };

const USER = '~demo';
const DEV_A = '01J0000000000000000000000A';
const DEV_B = '01J0000000000000000000000B';
const CLI = '01J0000000000000000000000C';
const IMPORTER = '01J0000000000000000000000D';
const IMPORTER_2 = '01J0000000000000000000000E';
const TRIP = '2026-11-demo-trip';
const TICKS = 'state/ticks.json';
const USAGE = 'ratings/usage.json';
const T0 = Date.UTC(2026, 10, 23, 8, 0, 0, 0);
const NOW = T0 + 3_600_000;
/** C7-01's bound, from the export (its value is asserted once, in hlc.test.ts; review SF4). */
const BOUND = CLOCK_SKEW_BOUND_MS;
const MACHINE = new Set([IMPORTER]);

const ALPHABET = [
  ...Array.from({ length: 10 }, (_, i) => String(i)),
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).filter(
    (c) => !['I', 'L', 'O', 'U'].includes(c),
  ),
].join('');

function base32(n: number, width: number): string {
  let out = '';
  let rest = n;
  for (let i = 0; i < width; i++) {
    out = (ALPHABET[rest % 32] ?? '?') + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

const id = (n: number): string => `01JE${'0'.repeat(14)}${base32(n, 8)}`;
const hlc = (ms: number, counter: number, dev: string): string =>
  `${new Date(ms).toISOString()}/${String(counter).padStart(4, '0')}/${dev}`;

const tickTarget = (task: string): Obj => ({
  collection: 'state/ticks',
  key: { trip: TRIP, item: { type: 'task', id: task } },
});
const ratingTarget = (model: string): Obj => ({
  collection: 'ratings/usage',
  key: { trip: TRIP, role: 'power.bank.small', model },
});

const emptyState = (): FoldState => ({
  tables: {},
  clock: { $schema: 'urn:trip:schema:clock', fields: {} },
});

const fold = (
  state: FoldState,
  ops: readonly unknown[],
  nowMs = NOW,
): { state: FoldState; outcomes: OpOutcome[] } =>
  foldOps(state, ops, { user: USER, nowMs, machineDevices: MACHINE });

/** Tables, minus any left holding only `$schema` (an unset can leave one, or never create it). */
const normalize = (tables: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(tables).filter(
      ([, t]) => !(typeof t === 'object' && t !== null && Object.keys(t).join() === '$schema'),
    ),
  );

/** The value at a JSON pointer (no escapes in these fixtures), or undefined. */
function at(doc: unknown, pointer: string): unknown {
  let node: unknown = doc;
  for (const part of pointer.split('/').slice(1)) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Obj)[part];
  }
  return node;
}

const opFile = (dev: string, name = '2026-11'): string => `ops/${dev}/${name}.jsonl`;
const jsonl = (ops: readonly unknown[]): string =>
  ops.map((o) => `${JSON.stringify(o)}\n`).join('');

function carry(files: Record<string, string>, result: FoldFilesResult): Record<string, string> {
  const out = { ...files };
  for (const [path, value] of Object.entries(result.files))
    out[path] = `${JSON.stringify(value)}\n`;
  return out;
}

const quarantineOf = (r: FoldFilesResult): QuarantineFile =>
  r.files['state/quarantine.json'] as QuarantineFile;
const EMPTY_QUARANTINE = { $schema: 'urn:trip:schema:quarantine', ops: {}, lines: {} };

/** A permutation of `0 … n-1`. */
const permutation = (n: number): fc.Arbitrary<number[]> =>
  fc.shuffledSubarray(
    Array.from({ length: n }, (_, i) => i),
    { minLength: n, maxLength: n },
  );

// ---------- the op generator ----------

type Who = 'a' | 'b' | 'importer' | 'seeder';

const FIELDS: readonly { target: Obj; field: string; value: (n: number) => unknown }[] = [
  { target: tickTarget('demo-task-a'), field: 'done', value: (n) => n % 2 === 0 },
  { target: tickTarget('demo-task-b'), field: 'done', value: (n) => n % 2 === 0 },
  { target: ratingTarget('demo.model'), field: 'v', value: (n) => 1 + (n % 5) },
  { target: ratingTarget('demo.other'), field: 'v', value: (n) => 2 + (n % 3) },
];

interface Spec {
  field: number;
  who: Who;
  unset: boolean;
  second: number;
  counter: number;
  n: number;
}

const SPEC: fc.Arbitrary<Spec> = fc.record({
  field: fc.nat({ max: FIELDS.length - 1 }),
  who: fc.constantFrom<Who>('a', 'b', 'importer', 'seeder'),
  unset: fc.oneof(
    { arbitrary: fc.constant(false), weight: 3 },
    { arbitrary: fc.constant(true), weight: 1 },
  ),
  second: fc.nat({ max: 4 }),
  counter: fc.nat({ max: 1 }),
  n: fc.nat({ max: 5 }),
});

function build(spec: Spec, num: number): Obj {
  const f = FIELDS[spec.field];
  if (f === undefined) throw new Error(`no field ${String(spec.field)}`);
  const dev = spec.who === 'b' ? DEV_B : spec.who === 'importer' ? IMPORTER : DEV_A;
  const person = spec.who === 'a' || spec.who === 'b';
  const op: Obj = {
    v: 1,
    id: id(num),
    dev,
    actor: USER,
    hlc: hlc(T0 + spec.second * 1000, spec.counter, dev),
    target: f.target,
    field: f.field,
    op: person && spec.unset ? 'unset' : 'set',
  };
  if (op['op'] === 'set') op['value'] = f.value(spec.n);
  if (spec.who === 'seeder') op['seeded_from'] = { source: 'demo-seed' };
  return op;
}

/** 1-12 ops with distinct ids (id order unrelated to HLC order). */
const OPS: fc.Arbitrary<Obj[]> = fc
  .array(SPEC, { minLength: 1, maxLength: 12 })
  .chain((specs) =>
    fc.tuple(
      fc.constant(specs),
      fc.uniqueArray(fc.nat({ max: 999 }), {
        minLength: specs.length,
        maxLength: specs.length,
      }),
    ),
  )
  .map(([specs, nums]) => specs.map((s, i) => build(s, nums[i] ?? i)));

/** Ops, plus exact copies of some of them (the same op arriving twice). */
const WITH_DUPLICATES: fc.Arbitrary<Obj[]> = OPS.chain((ops) =>
  fc.subarray(ops).map((again) => [...ops, ...again]),
);

/** Splits `ops` into successive batches, cutting after each index whose flag is set. */
function batches<T>(ops: readonly T[], cuts: readonly boolean[]): T[][] {
  const out: T[][] = [[]];
  ops.forEach((op, i) => {
    out[out.length - 1]?.push(op);
    if (cuts[i] === true && i < ops.length - 1) out.push([]);
  });
  return out;
}

// ---------- (a) convergence ----------

describe('(a) LWW/HLC convergence and fold order-independence (BUILD §5.6; C7-05)', () => {
  it('any permutation, in any split into successive foldOps batches, gives equal tables and clock', () => {
    const CASE = WITH_DUPLICATES.chain((ops) =>
      fc.tuple(
        fc.constant(ops),
        permutation(ops.length),
        fc.array(fc.boolean(), { minLength: ops.length, maxLength: ops.length }),
      ),
    );
    const seen = new Map<string, number>();
    fc.assert(
      fc.property(CASE, ([ops, order, cuts]) => {
        const base = fold(emptyState(), ops);
        for (const o of base.outcomes) seen.set(o.outcome, (seen.get(o.outcome) ?? 0) + 1);
        const permuted = order.map((i) => ops[i]);
        const once = fold(emptyState(), permuted).state;
        expect(normalize(once.tables)).toEqual(normalize(base.state.tables));
        expect(once.clock).toEqual(base.state.clock);
        // One fold from empty applies in (hlc, id) order, so 'lost' only arises across batches:
        // tally the batched folds' outcomes too.
        const split = batches(permuted, cuts).reduce<FoldState>((s, b) => {
          const r = fold(s, b);
          for (const o of r.outcomes) seen.set(o.outcome, (seen.get(o.outcome) ?? 0) + 1);
          return r.state;
        }, emptyState());
        expect(normalize(split.tables)).toEqual(normalize(base.state.tables));
        expect(split.clock).toEqual(base.state.clock);
      }),
      RUNS,
    );
    // Not vacuous: every outcome the table names comes up.
    const tally = JSON.stringify([...seen]);
    for (const outcome of ['applied', 'lost', 'skipped', 'duplicate']) {
      expect(seen.get(outcome) ?? 0, tally).toBeGreaterThan(0);
    }
  });
});

// ---------- (b) dedupe ----------

describe('(b) dedupe by op id (BUILD §5.6; DESIGN §11.4)', () => {
  it('folding ops ++ (a subset of ops again) equals folding ops; the repeats are duplicates', () => {
    const CASE = OPS.chain((ops) => fc.tuple(fc.constant(ops), fc.subarray(ops)));
    fc.assert(
      fc.property(CASE, ([ops, again]) => {
        const plain = fold(emptyState(), ops);
        const twice = fold(emptyState(), [...ops, ...again]);
        expect(twice.state).toEqual(plain.state);
        expect(twice.outcomes.slice(0, ops.length)).toEqual(plain.outcomes);
        expect(twice.outcomes.slice(ops.length).map((o) => o.outcome)).toEqual(
          again.map(() => 'duplicate'),
        );
      }),
      RUNS,
    );
  });

  it('through foldFiles: relayed copies of some ops (in the CLI relayed-* file) change no table or clock', () => {
    const CASE = OPS.chain((ops) => fc.tuple(fc.constant(ops), fc.subarray(ops)));
    fc.assert(
      fc.property(CASE, ([ops, relayed]) => {
        const own: Record<string, string> = {};
        for (const dev of [DEV_A, DEV_B, IMPORTER]) {
          const mine = ops.filter((o) => o['dev'] === dev);
          if (mine.length === 0) continue;
          own[opFile(dev, dev === IMPORTER ? 'import-2026-11' : '2026-11')] = jsonl(mine);
        }
        const plain = foldFiles({ user: USER, nowMs: NOW, files: own });
        const withRelay = foldFiles({
          user: USER,
          nowMs: NOW,
          files: { ...own, [opFile(CLI, 'relayed-2026-11')]: jsonl(relayed) },
        });
        const strip = (r: FoldFilesResult): Obj =>
          Object.fromEntries(Object.entries(r.files).filter(([p]) => p !== 'state/watermark.json'));
        expect(strip(withRelay)).toEqual(strip(plain));
        expect(withRelay.diagnostics.applied).toBe(plain.diagnostics.applied);
        expect(quarantineOf(withRelay)).toEqual(EMPTY_QUARANTINE);
      }),
      RUNS,
    );
  });
});

// ---------- (c) idempotence ----------

describe('(c) idempotence (BUILD §5.6; DESIGN §11.4 "the fold is idempotent")', () => {
  it('folding the same batch twice leaves the state unchanged and applies nothing new', () => {
    fc.assert(
      fc.property(WITH_DUPLICATES, (ops) => {
        const first = fold(emptyState(), ops).state;
        const second = fold(first, ops);
        expect(second.state).toEqual(first);
        expect(second.outcomes.filter((o) => o.outcome === 'applied')).toEqual([]);
      }),
      RUNS,
    );
  });
});

// ---------- (d) the clock-skew bound ----------

describe('(d) the clock-skew bound, just inside and just past (BUILD §5.6; R-01; C7-01)', () => {
  const NOW_MS = fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 0, 1) });
  const tickAt = (ms: number): Obj => ({
    v: 1,
    id: id(1),
    dev: DEV_A,
    actor: USER,
    hlc: hlc(ms, 0, DEV_A),
    target: tickTarget('demo-task-a'),
    field: 'done',
    op: 'set',
    value: true,
  });
  const POINTER = `/${TRIP}/task/demo-task-a/_/_/done`;

  it('hlc ms = nowMs + bound applies; nowMs + bound + 1 is quarantined clock-skew', () => {
    fc.assert(
      fc.property(NOW_MS, (now) => {
        const inside = fold(emptyState(), [tickAt(now + BOUND)], now);
        expect(inside.outcomes[0]).toMatchObject({ outcome: 'applied' });
        expect(at(inside.state.tables[TICKS], POINTER)).toBe(true);
        const past = fold(emptyState(), [tickAt(now + BOUND + 1)], now);
        expect(past.outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'clock-skew' });
        expect(normalize(past.state.tables)).toEqual({});
      }),
      { ...RUNS, numRuns: 100 },
    );
  });

  it('through foldFiles: held in state/quarantine.json past the watermark, applied once nowMs catches up', () => {
    fc.assert(
      fc.property(NOW_MS, (now) => {
        const file = opFile(DEV_A);
        const files = { [file]: jsonl([tickAt(now + BOUND + 1)]) };
        const r1 = foldFiles({ user: USER, nowMs: now, files });
        expect(quarantineOf(r1).ops).toEqual({ [id(1)]: { reason: 'clock-skew', file, line: 1 } });
        expect((r1.files['state/watermark.json'] as WatermarkFile).files[file]).toBe(1);

        const files2 = carry(files, r1);
        const still = foldFiles({ user: USER, nowMs: now, files: files2 });
        expect(quarantineOf(still).ops).toEqual({
          [id(1)]: { reason: 'clock-skew', file, line: 1 },
        });

        const r2 = foldFiles({ user: USER, nowMs: now + 1, files: files2 });
        expect(quarantineOf(r2)).toEqual(EMPTY_QUARANTINE);
        expect(r2.diagnostics.applied).toBe(1);
        expect(at(r2.files[TICKS], POINTER)).toBe(true);
      }),
      { ...RUNS, numRuns: 100 },
    );
  });
});

// ---------- (e) a re-run importer ----------

describe('(e) a re-run importer over set fields leaves the quarantine empty (plan C7; C7-02, C7-05, C7-09)', () => {
  const MODELS = ['demo.model.a', 'demo.model.b', 'demo.model.c', 'demo.model.d', 'demo.model.e'];
  const PERSON_V = 5;
  const FIRST_RUN_V = 1;
  const SECOND_RUN_V = 2;
  const pointer = (m: string): string => `/${TRIP}/power.bank.small/${m}/_/v`;
  const rate = (num: number, dev: string, ms: number, model: string, v: number): Obj => ({
    v: 1,
    id: id(num),
    dev,
    actor: USER,
    hlc: hlc(ms, 0, dev),
    target: ratingTarget(model),
    field: 'v',
    op: 'set',
    value: v,
  });
  const FLAGS = fc.array(fc.boolean(), { minLength: MODELS.length, maxLength: MODELS.length });

  it('person-set fields keep their values, unset ones take the importer values, skips are counted', () => {
    fc.assert(
      fc.property(FLAGS, FLAGS, FLAGS, fc.boolean(), (bySelf, byFirst, bySecond, sameRun) => {
        const pick = (flags: boolean[], base: number, dev: string, ms: number, v: number): Obj[] =>
          MODELS.flatMap((m, i) => (flags[i] === true ? [rate(base + i, dev, ms, m, v)] : []));
        const person = pick(bySelf, 100, DEV_A, T0, PERSON_V);
        const first = pick(byFirst, 200, IMPORTER, T0 + 1000, FIRST_RUN_V);
        const second = pick(bySecond, 300, IMPORTER_2, T0 + 2000, SECOND_RUN_V);
        const secondFile = opFile(IMPORTER_2, 'import-2026-11');
        const files1: Record<string, string> = {};
        if (person.length > 0) files1[opFile(DEV_A)] = jsonl(person);
        if (first.length > 0) files1[opFile(IMPORTER, 'import-2026-10')] = jsonl(first);
        const withSecond = (files: Record<string, string>): Record<string, string> =>
          second.length > 0 ? { ...files, [secondFile]: jsonl(second) } : files;

        let last: FoldFilesResult;
        let input: Record<string, string>;
        if (sameRun) {
          input = withSecond(files1);
          last = foldFiles({ user: USER, nowMs: NOW, files: input });
        } else {
          const r1 = foldFiles({ user: USER, nowMs: NOW, files: files1 });
          expect(quarantineOf(r1)).toEqual(EMPTY_QUARANTINE);
          input = withSecond(carry(files1, r1));
          last = foldFiles({ user: USER, nowMs: NOW, files: input });
        }

        expect(quarantineOf(last)).toEqual(EMPTY_QUARANTINE);
        expect(last.diagnostics.quarantined.count).toBe(0);

        const isSet = (i: number): boolean => bySelf[i] === true || byFirst[i] === true;
        const secondSkips = MODELS.filter((_, i) => bySecond[i] === true && isSet(i)).length;
        const firstSkips = MODELS.filter(
          (_, i) => byFirst[i] === true && bySelf[i] === true,
        ).length;
        expect(last.diagnostics.skipped.count).toBe(
          sameRun ? secondSkips + firstSkips : secondSkips,
        );
        type Skip = FoldFilesResult['diagnostics']['skipped']['ops'][number];
        const skippedSecond = last.diagnostics.skipped.ops.filter(
          (s: Skip) => s.file === secondFile,
        );
        expect(skippedSecond.map((s: Skip) => s.id).sort()).toEqual(
          MODELS.flatMap((_, i) => (bySecond[i] === true && isSet(i) ? [id(300 + i)] : [])).sort(),
        );

        const stored = input[USAGE];
        const table: unknown =
          last.files[USAGE] ?? (stored === undefined ? undefined : JSON.parse(stored));
        MODELS.forEach((m, i) => {
          const want =
            bySelf[i] === true
              ? PERSON_V
              : byFirst[i] === true
                ? FIRST_RUN_V
                : bySecond[i] === true
                  ? SECOND_RUN_V
                  : undefined;
          expect(at(table, pointer(m)), m).toBe(want);
        });
      }),
      RUNS,
    );
  });
});

// ---------- shared by (f) and (g) ----------

const TRIP_FILE = `trips/${TRIP}.json`;
const TRIP_NAME = 'Demo trip';
const TRIP_RECORD: Obj = { start: '2026-11-01', end: '2026-11-10', name: TRIP_NAME };
const tripText = (): string =>
  `${JSON.stringify({ $schema: 'urn:trip:schema:trips', [TRIP]: TRIP_RECORD })}\n`;
const TRIP_TARGET: Obj = { collection: 'trips', key: { id: TRIP } };
const RELAYED = opFile(CLI, 'relayed-2026-11');
const ownFileOf = (dev: string): string =>
  opFile(dev, dev === IMPORTER ? 'import-2026-11' : '2026-11');
const devOf = (who: Who): string => (who === 'b' ? DEV_B : who === 'importer' ? IMPORTER : DEV_A);
const clockOf = (r: FoldFilesResult): ClockFile => r.files['state/clock.json'] as ClockFile;

/** The tables in a file set (fold-owned and authored), parsed and normalized. */
const TABLE_RE = /^(state\/ticks|ratings\/[^/]+|visits\/[^/]+|trips\/[^/]+)\.json$/;
const tablesOf = (files: Record<string, string>): Record<string, unknown> =>
  normalize(
    Object.fromEntries(
      Object.entries(files)
        .filter(([p]) => TABLE_RE.test(p))
        .map(([p, t]) => [p, JSON.parse(t) as unknown]),
    ),
  );

// ---------- (f) convergence across runs, authored fields included (review SF3; C7-13) ----------

/**
 * (a)'s fields plus the trip's authored `name` and `notes`. A person's op on `name` carries the
 * file's value as its `base` (C7-06: the first op applied to a field with no entry must have seen
 * the file; later ones are plain LWW while the file holds the entry's value). `notes` starts absent,
 * so its ops carry no base. No direct edits happen between runs.
 */
const RUN_FIELDS: readonly {
  target: Obj;
  field: string;
  value: (n: number) => unknown;
  base?: unknown;
}[] = [
  ...FIELDS,
  {
    target: TRIP_TARGET,
    field: 'name',
    value: (n) => ['Renamed a', 'Renamed b', 'Renamed c'][n % 3],
    base: TRIP_NAME,
  },
  {
    target: TRIP_TARGET,
    field: 'notes',
    value: (n) => [null, 'Demo notes a', 'Demo notes b'][n % 3],
  },
];

interface RunSpec extends Spec {
  /** The run (0-2) its line is appended to its device's own file. */
  run: number;
  /** The run a copy lands in the CLI's relayed-* file, if any (before or after its own run). */
  relay: number | null;
  /** The run the same line is appended to its own file again, if any (clamped to >= run). */
  again: number | null;
}

const RUN_SPEC: fc.Arbitrary<RunSpec> = fc.record({
  field: fc.nat({ max: RUN_FIELDS.length - 1 }),
  who: fc.constantFrom<Who>('a', 'b', 'importer', 'seeder'),
  unset: fc.oneof(
    { arbitrary: fc.constant(false), weight: 3 },
    { arbitrary: fc.constant(true), weight: 1 },
  ),
  second: fc.nat({ max: 4 }),
  counter: fc.nat({ max: 1 }),
  n: fc.nat({ max: 5 }),
  run: fc.nat({ max: 2 }),
  relay: fc.option(fc.nat({ max: 2 }), { nil: null }),
  again: fc.option(fc.nat({ max: 2 }), { nil: null }),
});

function buildRun(spec: RunSpec, num: number): Obj {
  const f = RUN_FIELDS[spec.field];
  if (f === undefined) throw new Error(`no field ${String(spec.field)}`);
  const dev = devOf(spec.who);
  const person = spec.who === 'a' || spec.who === 'b';
  const op: Obj = {
    v: 1,
    id: id(num),
    dev,
    actor: USER,
    hlc: hlc(T0 + spec.second * 1000, spec.counter, dev),
    target: f.target,
    field: f.field,
    op: person && spec.unset ? 'unset' : 'set',
  };
  if (op['op'] === 'set') op['value'] = f.value(spec.n);
  if (Object.hasOwn(f, 'base')) op['base'] = f.base;
  if (spec.who === 'seeder') op['seeded_from'] = { source: 'demo-seed' };
  return op;
}

/** 1-12 placed ops with distinct ids. An importer's ops are never relayed (only phones relay). */
const RUN_OPS: fc.Arbitrary<{ op: Obj; spec: RunSpec }[]> = fc
  .array(RUN_SPEC, { minLength: 1, maxLength: 12 })
  .chain((specs) =>
    fc.tuple(
      fc.constant(specs),
      fc.uniqueArray(fc.nat({ max: 999 }), { minLength: specs.length, maxLength: specs.length }),
    ),
  )
  .map(([specs, nums]) =>
    specs.map((s, i) => {
      const spec: RunSpec = {
        ...s,
        relay: s.who === 'importer' ? null : s.relay,
        again: s.again === null ? null : Math.max(s.again, s.run),
      };
      return { op: buildRun(spec, nums[i] ?? i), spec };
    }),
  );

describe('(f) convergence across fold runs, authored fields and late copies included (review SF3; C7-05, C7-06, C7-13)', () => {
  it('ops appended over 1-3 runs, some relayed or appended again, fold to the tables and clock of one fold over all lines; quarantine stays empty; sending every op again applies nothing', () => {
    let repeatsOnOwnEntry = 0;
    let machineOwnersSentAgain = 0;
    let tripWrites = 0;
    fc.assert(
      fc.property(RUN_OPS, (placed) => {
        const own: Record<string, string[]> = {};
        const relayed: string[] = [];
        const opFilesText = (): Record<string, string> => {
          const out: Record<string, string> = {};
          for (const [path, lines] of Object.entries(own)) out[path] = lines.join('');
          if (relayed.length > 0) out[RELAYED] = relayed.join('');
          return out;
        };

        let files: Record<string, string> = { [TRIP_FILE]: tripText() };
        for (let k = 0; k < 3; k++) {
          const stored = files['state/clock.json'];
          const owners = new Set(
            stored === undefined
              ? []
              : Object.values((JSON.parse(stored) as ClockFile).fields).map((e) => e.op),
          );
          const append = (lines: string[], op: Obj): void => {
            lines.push(`${JSON.stringify(op)}\n`);
            if (owners.has(String(op['id']))) repeatsOnOwnEntry++;
          };
          for (const { op, spec } of placed) {
            const path = ownFileOf(String(op['dev']));
            if (spec.run === k) append((own[path] ??= []), op);
          }
          for (const { op, spec } of placed) {
            const path = ownFileOf(String(op['dev']));
            if (spec.again === k) append((own[path] ??= []), op);
            if (spec.relay === k) append(relayed, op);
          }
          const r = foldFiles({ user: USER, nowMs: NOW, files: { ...files, ...opFilesText() } });
          expect(quarantineOf(r)).toEqual(EMPTY_QUARANTINE);
          if (r.files[TRIP_FILE] !== undefined) tripWrites++;
          files = carry({ ...files, ...opFilesText() }, r);
        }

        const allLines = { [TRIP_FILE]: tripText(), ...opFilesText() };
        const once = foldFiles({ user: USER, nowMs: NOW, files: allLines });
        expect(quarantineOf(once)).toEqual(EMPTY_QUARANTINE);
        expect(tablesOf(files)).toEqual(tablesOf(carry(allLines, once)));
        expect(JSON.parse(files['state/clock.json'] ?? 'null')).toEqual(clockOf(once));

        // Every op sent once more (phones' ops by relay, the importer's in its own file):
        // nothing applies, nothing changes, nothing is held.
        const machineOwners = new Set(
          Object.values(clockOf(once).fields)
            .filter((e) => e.machine === true)
            .map((e) => e.op),
        );
        for (const { op } of placed) {
          const line = `${JSON.stringify(op)}\n`;
          if (op['dev'] === IMPORTER) (own[ownFileOf(IMPORTER)] ??= []).push(line);
          else relayed.push(line);
          if (machineOwners.has(String(op['id']))) machineOwnersSentAgain++;
        }
        const input = { ...files, ...opFilesText() };
        const again = foldFiles({ user: USER, nowMs: NOW, files: input });
        expect(again.diagnostics.applied).toBe(0);
        expect(quarantineOf(again)).toEqual(EMPTY_QUARANTINE);
        expect(clockOf(again)).toEqual(JSON.parse(files['state/clock.json'] ?? 'null'));
        expect(tablesOf(carry(input, again))).toEqual(tablesOf(files));
      }),
      RUNS,
    );
    // Not vacuous: a later run saw a copy of an op that owned its field's entry (the case the
    // `entry.op === id` check decides), machine owners were sent again (dropping that check
    // re-applies them, which the last fold's applied count catches), and trip fields changed.
    expect(repeatsOnOwnEntry).toBeGreaterThan(0);
    expect(machineOwnersSentAgain).toBeGreaterThan(0);
    expect(tripWrites).toBeGreaterThan(0);
  });
});

// ---------- (g) every output validates against its collection's schema (review CR3; C7-13) ----------

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

type Validator = (doc: unknown) => string | null;
let validatorCache: Validator | undefined;

/** Core's own Ajv over the repo's schema/, compiled once: a doc's errors by its $schema, or null. */
function schemaValidator(): Validator {
  if (validatorCache !== undefined) return validatorCache;
  const ajv = createAjv();
  const dir = join(ROOT, 'schema');
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    ajv.addSchema(JSON.parse(readFileSync(join(dir, file), 'utf8')) as object);
  }
  validatorCache = (doc) => {
    const schemaId = typeof doc === 'object' && doc !== null ? (doc as Obj)['$schema'] : undefined;
    if (typeof schemaId !== 'string') return 'no $schema';
    const validate = ajv.getSchema(schemaId);
    if (validate === undefined) return `no schema has $id ${schemaId}`;
    return validate(doc) === true ? null : JSON.stringify(validate.errors);
  };
  return validatorCache;
}

const schemaErrors = (files: Record<string, unknown>): string[] => {
  const check = schemaValidator();
  return Object.entries(files).flatMap(([path, doc]) => {
    const err = check(doc);
    return err === null ? [] : [`${path}: ${err}`];
  });
};

type Choice = { op: 'set'; value: unknown } | { op: 'unset' };
const put = (value: unknown): Choice => ({ op: 'set', value });
const CLEAR: Choice = { op: 'unset' };

const ulidAt = (ms: number, n: number): string => `${base32(ms, 10)}${base32(n, 16)}`;
const VISIT_A = ulidAt(Date.UTC(2026, 10, 23, 8, 0), 1);
const VISIT_B = ulidAt(Date.UTC(2025, 11, 31, 23, 30), 2);
const FIXES = [
  { lat: 45.5, lon: 7.25, acc_m: 12 },
  { lat: 90, lon: -180, acc_m: 0 },
  { lat: -90, lon: 180 },
  {},
  { lat: 500 },
  { lat: -90.5 },
  { lon: 181 },
  { lon: -180.5 },
  { acc_m: -1 },
  { lat: '45' },
];
const visitShapes = (visitId: string): { target: Obj; field: string; choices: Choice[] }[] => {
  const target = { collection: 'visits', key: { id: visitId } };
  return [
    { target, field: 'activity', choices: [put('demo-walk'), CLEAR] },
    { target, field: 'at', choices: [put('2026-11-23T08:00:00Z'), CLEAR] },
    { target, field: 'trip', choices: [put(TRIP), CLEAR] },
    { target, field: 'user', choices: [put(USER), CLEAR] },
    { target, field: 'note', choices: [put('demo note'), CLEAR] },
    { target, field: 'enjoyment', choices: [put(4), put(-1.5), CLEAR] },
    {
      target,
      field: 'source',
      choices: [...['manual', 'geo-prompt', 'push', 'import', 'foo', '', 'Manual'].map(put), CLEAR],
    },
    { target, field: 'fix', choices: [...FIXES.map(put), CLEAR] },
  ];
};

/** Every registered collection, with in-range and out-of-range values, sets and unsets. */
const SHAPES: readonly { target: Obj; field: string; choices: Choice[] }[] = [
  { target: tickTarget('demo-task-a'), field: 'done', choices: [put(true), put(false), CLEAR] },
  { target: ratingTarget('demo.model'), field: 'v', choices: [put(1), put(4.5), CLEAR] },
  { target: ratingTarget('demo.model'), field: 'note', choices: [put('demo note')] },
  { target: ratingTarget('demo.other'), field: 'v', choices: [put(2), CLEAR] },
  { target: ratingTarget('demo.new'), field: 'note', choices: [put('a note before any v')] },
  ...visitShapes(VISIT_A),
  ...visitShapes(VISIT_B),
  { target: TRIP_TARGET, field: 'name', choices: [put('Renamed'), put(null), CLEAR] },
  { target: TRIP_TARGET, field: 'notes', choices: [put('Demo notes'), put(null), CLEAR] },
  {
    target: TRIP_TARGET,
    field: 'start',
    choices: [put('2026-11-02'), put('2026-02-30'), put('2026-11-31'), CLEAR],
  },
  { target: TRIP_TARGET, field: 'end', choices: [put('2026-11-12'), put('2027-02-29'), CLEAR] },
];

/** The ratings table the fold starts from: one leaf already holds a note (DESIGN §4.1). */
const USAGE_TEXT = `${JSON.stringify({
  $schema: 'urn:trip:schema:ratings',
  [TRIP]: { 'power.bank.small': { 'demo.model': { _: { note: 'from the table', v: 3 } } } },
})}\n`;

interface ShapeSpec {
  shape: number;
  choice: number;
  who: Who;
  second: number;
  counter: number;
  /** For a trip field: 0 no base, 1 the file's value, 2 some other value. */
  base: number;
}

const SHAPE_SPEC: fc.Arbitrary<ShapeSpec> = fc.record({
  shape: fc.nat({ max: SHAPES.length - 1 }),
  choice: fc.nat({ max: 20 }),
  who: fc.constantFrom<Who>('a', 'a', 'b', 'importer', 'seeder'),
  second: fc.nat({ max: 4 }),
  counter: fc.nat({ max: 1 }),
  base: fc.nat({ max: 2 }),
});

function buildShape(spec: ShapeSpec, num: number): Obj {
  const shape = SHAPES[spec.shape];
  if (shape === undefined) throw new Error(`no shape ${String(spec.shape)}`);
  const dev = devOf(spec.who);
  const person = spec.who === 'a' || spec.who === 'b';
  const picked = shape.choices[spec.choice % shape.choices.length] ?? CLEAR;
  // Machines only set.
  const choice = !person && picked.op === 'unset' ? (shape.choices[0] ?? picked) : picked;
  const op: Obj = {
    v: 1,
    id: id(num),
    dev,
    actor: USER,
    hlc: hlc(T0 + spec.second * 1000, spec.counter, dev),
    target: shape.target,
    field: shape.field,
    op: choice.op,
  };
  if (choice.op === 'set') op['value'] = choice.value;
  if (shape.target === TRIP_TARGET && spec.base > 0) {
    op['base'] = spec.base === 1 ? TRIP_RECORD[shape.field] : 'some other value';
  }
  if (spec.who === 'seeder') op['seeded_from'] = { source: 'demo-seed' };
  return op;
}

describe('(g) the fold never writes a file its collection schema rejects (review CR3; C7-13)', () => {
  it('random ops over every registered collection, folded in two runs: every file each foldFiles writes validates', () => {
    const CASE = fc.array(SHAPE_SPEC, { minLength: 1, maxLength: 16 }).chain((specs) =>
      fc.tuple(
        fc.constant(specs),
        fc.uniqueArray(fc.nat({ max: 999 }), {
          minLength: specs.length,
          maxLength: specs.length,
        }),
        fc.nat({ max: specs.length }),
      ),
    );
    const written = new Map<string, number>();
    fc.assert(
      fc.property(CASE, ([specs, nums, cut]) => {
        const ops = specs.map((s, i) => buildShape(s, nums[i] ?? i));
        const own: Record<string, string> = {};
        const appendAll = (batch: Obj[]): void => {
          for (const op of batch) {
            const path = ownFileOf(String(op['dev']));
            own[path] = `${own[path] ?? ''}${JSON.stringify(op)}\n`;
          }
        };
        let files: Record<string, string> = { [TRIP_FILE]: tripText(), [USAGE]: USAGE_TEXT };
        for (const batch of [ops.slice(0, cut), ops.slice(cut)]) {
          appendAll(batch);
          const input = { ...files, ...own };
          const r = foldFiles({ user: USER, nowMs: NOW, files: input });
          expect(schemaErrors(r.files)).toEqual([]);
          for (const path of Object.keys(r.files)) {
            const kind = path === TICKS ? 'ticks' : (path.split('/')[0] ?? path);
            written.set(kind, (written.get(kind) ?? 0) + 1);
          }
          files = carry(input, r);
        }
      }),
      RUNS,
    );
    // Not vacuous: each collection's table was written at some point.
    const tally = JSON.stringify([...written]);
    for (const kind of ['ticks', 'ratings', 'visits', 'trips']) {
      expect(written.get(kind) ?? 0, tally).toBeGreaterThan(0);
    }
  });
});
