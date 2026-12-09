/**
 * The fold, by example (DESIGN §11.4 "Relayed ops", §13.1-§13.3; residue C7-01..C7-09). Each test
 * names the residue id it pins. Expected tables, clock entries and pointers are written by hand.
 *
 * Fixtures: user `~demo`, devices `01J…A` / `01J…B` (people's phones), `01J…C` (the CLI, which
 * holds `relayed-*` files), `01J…D` (a synthetic importer); trip `2026-11-demo-trip`.
 */
import { describe, expect, it } from 'vitest';
import type {
  ClockFile,
  FieldRegistration,
  FoldFilesResult,
  FoldOpsOptions,
  FoldState,
  Op,
  OpOutcome,
  QuarantineFile,
  WatermarkFile,
} from './index.js';
import {
  EDITABLE_FIELDS,
  foldFiles,
  foldOps,
  foldedThrough,
  importerDevices,
  isRetired,
  locate,
} from './index.js';

type Obj = Record<string, unknown>;

const USER = '~demo';
const DEV_A = '01J0000000000000000000000A';
const DEV_B = '01J0000000000000000000000B';
const CLI = '01J0000000000000000000000C';
const IMPORTER = '01J0000000000000000000000D';
const TRIP = '2026-11-demo-trip';
const TRIP_FILE = `trips/${TRIP}.json`;
const TICKS = 'state/ticks.json';
const USAGE = 'ratings/usage.json';
const T0 = Date.UTC(2026, 10, 23, 8, 0, 0, 0);
const NOW = T0 + 3_600_000;
/** C7-01's value, written out so fixtures don't depend on the export under test. */
const BOUND = 86_400_000;

// ---------- fixture builders (by hand, never through the code under test) ----------

const ALPHABET = [
  ...Array.from({ length: 10 }, (_, i) => String(i)),
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).filter(
    (c) => !['I', 'L', 'O', 'U'].includes(c),
  ),
].join('');

/** `n` as `width` base-32 symbols. */
function base32(n: number, width: number): string {
  let out = '';
  let rest = n;
  for (let i = 0; i < width; i++) {
    out = (ALPHABET[rest % 32] ?? '?') + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

/** Op id number `n`: a ULID whose string order is `n`'s order. */
const id = (n: number): string => `01JE${'0'.repeat(14)}${base32(n, 8)}`;
/** A ULID whose time part is `ms`. */
const ulidAt = (ms: number, n: number): string => `${base32(ms, 10)}${base32(n, 16)}`;

const hlc = (ms: number, counter: number, dev: string): string =>
  `${new Date(ms).toISOString()}/${String(counter).padStart(4, '0')}/${dev}`;

/** The op's device and an HLC on it. */
const by = (dev: string, ms: number, counter = 0): Obj => ({ dev, hlc: hlc(ms, counter, dev) });

const without = (o: Obj, ...keys: string[]): Obj =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** Turns a set op into an unset (no value). */
const asUnset = (o: Obj): Obj => ({ ...without(o, 'value'), op: 'unset' });

const TICK_KEY = { trip: TRIP, item: { type: 'task', id: 'demo-task' } };
const TICK_POINTER = `/${TRIP}/task/demo-task/_/_/done`;
const TICK_FIELD = `${TICKS}#${TICK_POINTER}`;

function tick(n: number, over: Obj = {}): Obj {
  return {
    v: 1,
    id: id(n),
    ...by(DEV_A, T0),
    actor: USER,
    target: { collection: 'state/ticks', key: TICK_KEY },
    field: 'done',
    op: 'set',
    value: true,
    ...over,
  };
}

const tickOf = (task: string, n: number, over: Obj = {}): Obj =>
  tick(n, {
    target: { collection: 'state/ticks', key: { trip: TRIP, item: { type: 'task', id: task } } },
    ...over,
  });

function rating(n: number, field: string, value: unknown, over: Obj = {}): Obj {
  return {
    v: 1,
    id: id(n),
    ...by(DEV_A, T0),
    actor: USER,
    target: {
      collection: 'ratings/usage',
      key: { trip: TRIP, role: 'power.bank.small', model: 'demo.model' },
    },
    field,
    op: 'set',
    value,
    ...over,
  };
}

function visit(n: number, visitId: string, field: string, value: unknown): Obj {
  return {
    v: 1,
    id: id(n),
    ...by(DEV_A, T0),
    actor: USER,
    target: { collection: 'visits', key: { id: visitId } },
    field,
    op: 'set',
    value,
  };
}

function tripOp(n: number, field: string, value: unknown, over: Obj = {}): Obj {
  return {
    v: 1,
    id: id(n),
    ...by(DEV_A, T0),
    actor: USER,
    target: { collection: 'trips', key: { id: TRIP } },
    field,
    op: 'set',
    value,
    ...over,
  };
}

const SEEDED = { seeded_from: { source: 'demo-seed' } };

const emptyClock = (): ClockFile => ({ $schema: 'urn:trip:schema:clock', fields: {} });
const emptyState = (): FoldState => ({ tables: {}, clock: emptyClock() });
const tripDoc = (record: Obj): Obj => ({ $schema: 'urn:trip:schema:trips', [TRIP]: record });
const BASE_TRIP = { start: '2026-11-01', end: '2026-11-10', name: 'Demo trip' };
const withTrip = (record: Obj = BASE_TRIP): FoldState => ({
  tables: { [TRIP_FILE]: tripDoc(record) },
  clock: emptyClock(),
});

function fold(
  state: FoldState,
  ops: readonly unknown[],
  extra: Partial<FoldOpsOptions> = {},
): ReturnType<typeof foldOps> {
  return foldOps(state, ops, { user: USER, nowMs: NOW, ...extra });
}

/** The value at an RFC 6901 pointer, or undefined. */
function at(doc: unknown, pointer: string): unknown {
  let node: unknown = doc;
  for (const raw of pointer.split('/').slice(1)) {
    const part = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Obj)[part];
  }
  return node;
}

const valueIn = (state: FoldState, file: string, pointer: string): unknown =>
  at(state.tables[file], pointer);

const opFile = (dev: string, name = '2026-11'): string => `ops/${dev}/${name}.jsonl`;
const jsonl = (...entries: unknown[]): string =>
  entries.map((e) => `${typeof e === 'string' ? e : JSON.stringify(e)}\n`).join('');

function run(files: Record<string, string>, nowMs = NOW): FoldFilesResult {
  return foldFiles({ user: USER, nowMs, files });
}

/** The input files with the fold's output written over them (as JSON text). */
function carry(files: Record<string, string>, result: FoldFilesResult): Record<string, string> {
  const out = { ...files };
  for (const [path, value] of Object.entries(result.files))
    out[path] = `${JSON.stringify(value)}\n`;
  return out;
}

const quarantineOf = (r: FoldFilesResult): QuarantineFile =>
  r.files['state/quarantine.json'] as QuarantineFile;
const watermarkOf = (r: FoldFilesResult): WatermarkFile =>
  r.files['state/watermark.json'] as WatermarkFile;
const clockOf = (r: FoldFilesResult): ClockFile => r.files['state/clock.json'] as ClockFile;
const EMPTY_QUARANTINE = { $schema: 'urn:trip:schema:quarantine', ops: {}, lines: {} };

/** Every object level: `$schema` first, then keys in code-point order. */
function expectCanonical(value: unknown, path = ''): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      expectCanonical(v, `${path}/${String(i)}`);
    });
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const keys = Object.keys(value);
  const rest = keys.filter((k) => k !== '$schema').sort();
  expect(keys, path || '/').toEqual(keys.includes('$schema') ? ['$schema', ...rest] : rest);
  for (const k of keys) expectCanonical((value as Obj)[k], `${path}/${k}`);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

// ---------- the registry and locate() ----------

describe('EDITABLE_FIELDS (C7-03)', () => {
  it("registers exactly C7-03's v0.1 list", () => {
    const got = EDITABLE_FIELDS.map(
      (r: FieldRegistration) => `${r.collection} ${r.field} ${r.type} ${r.kind} ${r.policy}`,
    ).sort();
    const want = [
      'state/ticks done boolean editable lww',
      'ratings/* v number editable lww',
      'ratings/* note string editable lww',
      'visits activity string editable lww',
      'visits at string editable lww',
      'visits trip string editable lww',
      'visits user string editable lww',
      'visits source string editable lww',
      'visits note string editable lww',
      'visits enjoyment number editable lww',
      'visits fix object editable lww',
      'trips name string authored lww',
      'trips notes string authored lww',
      'trips start date authored lww',
      'trips end date authored lww',
    ].sort();
    expect(got).toEqual(want);
  });

  it("marks trips' notes nullable", () => {
    const notes = EDITABLE_FIELDS.find(
      (r: FieldRegistration) => r.collection === 'trips' && r.field === 'notes',
    );
    expect(notes?.nullable).toBe(true);
  });
});

describe('locate (C7-03)', () => {
  const where = (op: Obj): ReturnType<typeof locate> => locate(op as unknown as Op);

  it('a tick: state/ticks.json, instance and occurrence defaulting to _', () => {
    expect(where(tick(1))).toMatchObject({
      file: TICKS,
      pointer: TICK_POINTER,
      registration: { collection: 'state/ticks', field: 'done' },
    });
  });

  it('a tick with an instance and an occurrence', () => {
    const key = {
      trip: TRIP,
      item: { type: 'activity', id: 'demo-walk', instance: '2', occurrence: '2026-11-03' },
    };
    expect(where(tick(1, { target: { collection: 'state/ticks', key } }))).toMatchObject({
      file: TICKS,
      pointer: `/${TRIP}/activity/demo-walk/2/2026-11-03/done`,
    });
  });

  it('a rating: ratings/<dimension>.json, matched by ratings/*, instance defaulting to _', () => {
    expect(where(rating(1, 'v', 3))).toMatchObject({
      file: USAGE,
      pointer: `/${TRIP}/power.bank.small/demo.model/_/v`,
      registration: { collection: 'ratings/*', field: 'v' },
    });
  });

  it('a rating with an instance', () => {
    const target = {
      collection: 'ratings/usage',
      key: { trip: TRIP, role: 'power.bank.small', model: 'demo.model', instance: '2' },
    };
    expect(where(rating(1, 'note', 'demo note', { target }))).toMatchObject({
      file: USAGE,
      pointer: `/${TRIP}/power.bank.small/demo.model/2/note`,
    });
  });

  it('ratings/dimensions is not a rating table: unknown-collection', () => {
    const target = {
      collection: 'ratings/dimensions',
      key: { trip: TRIP, role: 'power.bank.small', model: 'demo.model' },
    };
    expect(where(rating(1, 'v', 3, { target }))).toEqual({ reason: 'unknown-collection' });
  });

  it("a visit: visits/<year>.json, the UTC year of the visit id's ULID time", () => {
    const late = ulidAt(Date.UTC(2025, 11, 31, 23, 30), 1);
    const early = ulidAt(Date.UTC(2026, 0, 1, 0, 30), 2);
    expect(where(visit(1, late, 'note', 'demo note'))).toMatchObject({
      file: 'visits/2025.json',
      pointer: `/${late}/note`,
    });
    expect(where(visit(2, early, 'note', 'demo note'))).toMatchObject({
      file: 'visits/2026.json',
      pointer: `/${early}/note`,
    });
  });

  it('a trip field: trips/<id>.json at /<id>/<field>', () => {
    expect(where(tripOp(1, 'name', 'Demo trip'))).toMatchObject({
      file: TRIP_FILE,
      pointer: `/${TRIP}/name`,
      registration: { collection: 'trips', field: 'name', kind: 'authored' },
    });
  });

  it.each([
    [
      'an unregistered collection',
      tick(1, { target: { collection: 'kits', key: { id: 'x' } } }),
      'unknown-collection',
    ],
    ['an unregistered field', tick(1, { field: 'color' }), 'unknown-field'],
    [
      'a tick key with no item',
      tick(1, { target: { collection: 'state/ticks', key: { trip: TRIP } } }),
      'bad-key',
    ],
    ['a visit key that is not a ULID', visit(1, 'demo-visit', 'note', 'x'), 'bad-key'],
  ])('%s: a reason', (_label, op, reason) => {
    expect(where(op)).toEqual({ reason });
  });
});

// ---------- quarantine reasons (C7-07) ----------

describe('foldOps quarantines, one reason each (C7-07)', () => {
  const cases: [string, Obj, FoldState][] = [
    ['invalid (fails schema/ops.json: no target)', without(tick(1), 'target'), emptyState()],
    ['unknown-version (v 2: no upcasters in v0)', tick(1, { v: 2 }), emptyState()],
    ['bad-hlc', tick(1, { hlc: 'yesterday' }), emptyState()],
    [
      'clock-skew (C7-01: hlc ms = now + bound + 1)',
      tick(1, by(DEV_A, NOW + BOUND + 1)),
      emptyState(),
    ],
    ['actor-mismatch', tick(1, { actor: '~demo-other' }), emptyState()],
    [
      'unknown-collection',
      tick(1, { target: { collection: 'kits', key: { id: 'x' } } }),
      emptyState(),
    ],
    ['unknown-field', tick(1, { field: 'color' }), emptyState()],
    [
      'bad-key',
      tick(1, { target: { collection: 'state/ticks', key: { trip: TRIP } } }),
      emptyState(),
    ],
    ['bad-value', tick(1, { value: 'yes' }), emptyState()],
    ['unsupported-op', tick(1, { op: 'append' }), emptyState()],
    [
      'stale-base (C7-06: base differs from the file)',
      tripOp(1, 'name', 'Renamed', { base: 'Other name' }),
      withTrip(),
    ],
    [
      'no-record (C7-06: no trips/<id>.json)',
      tripOp(1, 'name', 'Renamed', { base: 'Demo trip' }),
      emptyState(),
    ],
    [
      'no-record (C7-06: the file lacks the record)',
      tripOp(1, 'name', 'Renamed'),
      { tables: { [TRIP_FILE]: { $schema: 'urn:trip:schema:trips' } }, clock: emptyClock() },
    ],
  ];

  it.each(cases)('%s', (label, op, state) => {
    const reason = label.split(' ')[0];
    const before = structuredClone(state);
    const { state: after, outcomes } = fold(state, [op]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ id: id(1), outcome: 'quarantined', reason });
    expect(after.tables).toEqual(before.tables);
    expect(after.clock).toEqual(before.clock);
  });

  it('invalid: an op with no usable id is quarantined with id ""', () => {
    const { outcomes } = fold(emptyState(), [tick(1, { id: 42 })]);
    expect(outcomes).toEqual([{ id: '', outcome: 'quarantined', reason: 'invalid' }]);
  });

  it('clock-skew (C7-01): exactly now + bound applies', () => {
    const { state, outcomes } = fold(emptyState(), [tick(1, by(DEV_A, NOW + BOUND))]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(true);
  });
});

describe('foldFiles quarantines that need the file (C7-07, C7-08)', () => {
  it('unparseable: a line that is not JSON goes under lines, keyed <file>:<line>', () => {
    const file = opFile(DEV_A);
    const r = run({ [file]: jsonl(tick(1), 'not json') });
    expect(quarantineOf(r).lines).toEqual({ [`${file}:2`]: { reason: 'unparseable' } });
    expect(quarantineOf(r).ops).toEqual({});
    expect(r.diagnostics.quarantined.count).toBe(1);
    expect(r.diagnostics.applied).toBe(1);
  });

  it('unparseable: JSON that is not an object', () => {
    const file = opFile(DEV_A);
    const r = run({ [file]: jsonl('[1]', '"text"') });
    expect(quarantineOf(r).lines).toEqual({
      [`${file}:1`]: { reason: 'unparseable' },
      [`${file}:2`]: { reason: 'unparseable' },
    });
  });

  it('invalid: an object with no usable id goes under lines', () => {
    const file = opFile(DEV_A);
    const r = run({ [file]: jsonl(without(tick(1), 'id')) });
    expect(quarantineOf(r).lines).toEqual({ [`${file}:1`]: { reason: 'invalid' } });
  });

  it("device-mismatch: in a device's own file, an op from another device, under ops by id", () => {
    const file = opFile(DEV_A);
    const r = run({ [file]: jsonl(tick(1, by(DEV_B, T0))) });
    expect(quarantineOf(r).ops).toEqual({
      [id(1)]: { reason: 'device-mismatch', file, line: 1 },
    });
    expect(r.files[TICKS]).toBeUndefined();
  });

  it("no device-mismatch in a relayed-* file: it holds other devices' ops (DESIGN §11.4)", () => {
    const file = opFile(CLI, 'relayed-2026-11');
    const r = run({ [file]: jsonl(tick(1, by(DEV_B, T0))) });
    expect(quarantineOf(r).ops).toEqual({});
    expect(at(r.files[TICKS], TICK_POINTER)).toBe(true);
  });

  it('actor-mismatch: the actor is not the user root being folded', () => {
    const file = opFile(DEV_A);
    const r = run({ [file]: jsonl(tick(1, { actor: '~demo-other' })) });
    expect(quarantineOf(r).ops[id(1)]).toEqual({ reason: 'actor-mismatch', file, line: 1 });
  });
});

// ---------- the C7-05 / C7-06 table ----------

describe('editable fields: machine-made, LWW and duplicates (C7-05)', () => {
  it('no entry, no value: a person op applies; the clock records {hlc, op}', () => {
    const op = tick(1);
    const { state, outcomes } = fold(emptyState(), [op]);
    expect(outcomes).toEqual([{ id: id(1), outcome: 'applied', field: TICK_FIELD }]);
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(true);
    expect(state.clock.fields[TICK_FIELD]).toEqual({ hlc: op['hlc'], op: id(1) });
  });

  it('no entry, no value: a seeded_from op applies, recorded machine: true', () => {
    const op = tick(1, SEEDED);
    const { state } = fold(emptyState(), [op]);
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(true);
    expect(state.clock.fields[TICK_FIELD]).toEqual({ hlc: op['hlc'], op: id(1), machine: true });
  });

  it("no entry, no value: an importer device's op applies as machine-made (C7-02)", () => {
    const op = tick(1, by(IMPORTER, T0));
    const { state } = fold(emptyState(), [op], { machineDevices: new Set([IMPORTER]) });
    expect(state.clock.fields[TICK_FIELD]).toEqual({ hlc: op['hlc'], op: id(1), machine: true });
  });

  it('entry machine: a person op applies even with an earlier HLC', () => {
    const s1 = fold(emptyState(), [tick(1, { ...by(DEV_A, T0 + 1000), ...SEEDED })]).state;
    const person = tick(2, { ...by(DEV_B, T0), value: false });
    const { state, outcomes } = fold(s1, [person]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(false);
    expect(state.clock.fields[TICK_FIELD]).toEqual({ hlc: person['hlc'], op: id(2) });
  });

  it('entry machine: an earlier machine op applies (the earliest machine value wins)', () => {
    const s1 = fold(emptyState(), [tick(5, { ...by(DEV_A, T0 + 1000), ...SEEDED })]).state;
    const earlier = tick(6, { ...by(DEV_B, T0), ...SEEDED, value: false });
    const { state, outcomes } = fold(s1, [earlier]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(false);
    expect(state.clock.fields[TICK_FIELD]).toEqual({
      hlc: earlier['hlc'],
      op: id(6),
      machine: true,
    });
  });

  it('entry machine: a later machine op is skipped', () => {
    const s1 = fold(emptyState(), [tick(5, SEEDED)]).state;
    const later = tick(6, { ...by(DEV_B, T0 + 1000), ...SEEDED, value: false });
    const { state, outcomes } = fold(s1, [later]);
    expect(outcomes[0]).toMatchObject({ id: id(6), outcome: 'skipped' });
    expect(state.tables).toEqual(s1.tables);
    expect(state.clock).toEqual(s1.clock);
  });

  it('entry person: a later person op applies', () => {
    const s1 = fold(emptyState(), [tick(1)]).state;
    const later = tick(2, { ...by(DEV_B, T0 + 1000), value: false });
    const { state, outcomes } = fold(s1, [later]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(false);
    expect(state.clock.fields[TICK_FIELD]).toEqual({ hlc: later['hlc'], op: id(2) });
  });

  it('entry person: an earlier person op is lost, whatever its base', () => {
    const s1 = fold(emptyState(), [tick(1, by(DEV_A, T0 + 1000))]).state;
    const earlier = tick(2, { ...by(DEV_B, T0), value: false, base: true });
    const { state, outcomes } = fold(s1, [earlier]);
    expect(outcomes[0]).toMatchObject({ id: id(2), outcome: 'lost' });
    expect(state.tables).toEqual(s1.tables);
    expect(state.clock).toEqual(s1.clock);
  });

  it('entry person: on an equal HLC the larger op id is later', () => {
    const same = by(DEV_A, T0 + 500);
    const small = tick(3, { ...same, value: false });
    const large = tick(5, { ...same, value: true });
    const lowFirst = fold(fold(emptyState(), [small]).state, [large]);
    expect(lowFirst.outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(lowFirst.state, TICKS, TICK_POINTER)).toBe(true);
    const highFirst = fold(fold(emptyState(), [large]).state, [small]);
    expect(highFirst.outcomes[0]).toMatchObject({ outcome: 'lost' });
    expect(valueIn(highFirst.state, TICKS, TICK_POINTER)).toBe(true);
  });

  it('entry person: a machine op is skipped, even with a later HLC', () => {
    const s1 = fold(emptyState(), [tick(1)]).state;
    const machine = tick(2, { ...by(IMPORTER, T0 + 1000), value: false });
    const { state, outcomes } = fold(s1, [machine], { machineDevices: new Set([IMPORTER]) });
    expect(outcomes[0]).toMatchObject({ id: id(2), outcome: 'skipped' });
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(true);
    expect(state.clock).toEqual(s1.clock);
  });

  it("a person's unset leaves a tombstone: a later machine op is still skipped", () => {
    const s1 = fold(emptyState(), [tick(1), asUnset(tick(2, by(DEV_A, T0 + 10)))]).state;
    expect(valueIn(s1, TICKS, TICK_POINTER)).toBeUndefined();
    expect(s1.clock.fields[TICK_FIELD]).toMatchObject({ op: id(2) });
    const { state, outcomes } = fold(s1, [tick(3, { ...by(DEV_B, T0 + 1000), ...SEEDED })]);
    expect(outcomes[0]).toMatchObject({ outcome: 'skipped' });
    expect(valueIn(state, TICKS, TICK_POINTER)).toBeUndefined();
  });

  it('entry.op == op.id: duplicate, for a person op and for a machine op', () => {
    const person = tick(1);
    const s1 = fold(emptyState(), [person]).state;
    const again = fold(s1, [person]);
    expect(again.outcomes).toEqual([{ id: id(1), outcome: 'duplicate' }]);
    expect(again.state).toEqual(s1);

    const machine = tick(2, SEEDED);
    const m1 = fold(emptyState(), [machine]).state;
    const machineAgain = fold(m1, [machine]);
    expect(machineAgain.outcomes[0]).toMatchObject({ id: id(2), outcome: 'duplicate' });
    expect(machineAgain.state).toEqual(m1);
  });

  it('a repeated id in one batch: first occurrence wins, the later one is a duplicate', () => {
    const op = tick(1);
    const { state, outcomes } = fold(emptyState(), [op, { ...op, value: false }]);
    expect(outcomes.map((o: OpOutcome) => o.outcome)).toEqual(['applied', 'duplicate']);
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(true);
  });

  it('one batch applies in (hlc, id) order whatever the input order; outcomes keep input order', () => {
    const later = tick(1, { ...by(DEV_B, T0 + 1000), value: false });
    const earlier = tick(2, by(DEV_A, T0));
    const { state, outcomes } = fold(emptyState(), [later, earlier]);
    expect(outcomes.map((o: OpOutcome) => o.id)).toEqual([id(1), id(2)]);
    expect(valueIn(state, TICKS, TICK_POINTER)).toBe(false);
    expect(state.clock.fields[TICK_FIELD]).toEqual({ hlc: later['hlc'], op: id(1) });
  });
});

describe('authored fields: the direct-edit hold (C7-06)', () => {
  const NAME = `${TRIP_FILE}#/${TRIP}/name`;
  const NOTES = `${TRIP_FILE}#/${TRIP}/notes`;

  it('no entry, no value: a person op with no base applies; the clock records its value', () => {
    const op = tripOp(1, 'notes', 'Demo notes');
    const { state, outcomes } = fold(withTrip(), [op]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied', field: NOTES });
    expect(valueIn(state, TRIP_FILE, `/${TRIP}/notes`)).toBe('Demo notes');
    expect(state.clock.fields[NOTES]).toEqual({ hlc: op['hlc'], op: id(1), value: 'Demo notes' });
  });

  it('no entry, no value: a person op with a base is stale-base (absent equals only absent)', () => {
    const { outcomes } = fold(withTrip(), [tripOp(1, 'notes', 'Demo notes', { base: 'x' })]);
    expect(outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'stale-base' });
  });

  it('no entry, no value: a machine op applies, recorded machine: true with its value', () => {
    const op = tripOp(1, 'notes', 'Seeded notes', SEEDED);
    const { state } = fold(withTrip(), [op]);
    expect(valueIn(state, TRIP_FILE, `/${TRIP}/notes`)).toBe('Seeded notes');
    expect(state.clock.fields[NOTES]).toEqual({
      hlc: op['hlc'],
      op: id(1),
      machine: true,
      value: 'Seeded notes',
    });
  });

  it("no entry, value present: base == the file's value applies", () => {
    const { state, outcomes } = fold(withTrip(), [
      tripOp(1, 'name', 'Renamed', { base: 'Demo trip' }),
    ]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(state, TRIP_FILE, `/${TRIP}/name`)).toBe('Renamed');
    expect(state.clock.fields[NAME]).toMatchObject({ op: id(1), value: 'Renamed' });
  });

  it('no entry, value present: a base that differs, or no base, is stale-base', () => {
    const differs = fold(withTrip(), [tripOp(1, 'name', 'Renamed', { base: 'Other' })]);
    expect(differs.outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'stale-base' });
    const absent = fold(withTrip(), [tripOp(2, 'name', 'Renamed')]);
    expect(absent.outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'stale-base' });
    expect(valueIn(absent.state, TRIP_FILE, `/${TRIP}/name`)).toBe('Demo trip');
  });

  it('no entry, value present: a machine op is skipped (an authored value counts as set)', () => {
    const { state, outcomes } = fold(withTrip(), [tripOp(1, 'name', 'Seeded', SEEDED)]);
    expect(outcomes[0]).toMatchObject({ outcome: 'skipped' });
    expect(valueIn(state, TRIP_FILE, `/${TRIP}/name`)).toBe('Demo trip');
    expect(state.clock.fields[NAME]).toBeUndefined();
  });

  it("entry, file == entry's value: plain LWW, base not checked", () => {
    const s1 = fold(withTrip(), [tripOp(1, 'name', 'Renamed', { base: 'Demo trip' })]).state;
    const later = fold(s1, [
      tripOp(2, 'name', 'Renamed again', { ...by(DEV_B, T0 + 1000), base: 'Wrong base' }),
    ]);
    expect(later.outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(later.state, TRIP_FILE, `/${TRIP}/name`)).toBe('Renamed again');
    const earlier = fold(s1, [
      tripOp(3, 'name', 'Older', { ...by(DEV_B, T0 - 1000), base: 'Renamed' }),
    ]);
    expect(earlier.outcomes[0]).toMatchObject({ outcome: 'lost' });
  });

  describe("entry, file != entry's value (a direct edit since)", () => {
    const edited = (): FoldState => {
      const s1 = fold(withTrip(), [tripOp(1, 'name', 'Renamed', { base: 'Demo trip' })]).state;
      return {
        tables: { ...s1.tables, [TRIP_FILE]: tripDoc({ ...BASE_TRIP, name: 'Hand edit' }) },
        clock: s1.clock,
      };
    };

    it("base == the file's value applies", () => {
      const op = tripOp(2, 'name', 'From the app', { ...by(DEV_B, T0 + 1000), base: 'Hand edit' });
      const { state, outcomes } = fold(edited(), [op]);
      expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
      expect(valueIn(state, TRIP_FILE, `/${TRIP}/name`)).toBe('From the app');
      expect(state.clock.fields[NAME]).toEqual({
        hlc: op['hlc'],
        op: id(2),
        value: 'From the app',
      });
    });

    it('a base that misses the edit is stale-base, even with a later HLC', () => {
      const op = tripOp(2, 'name', 'From the app', { ...by(DEV_B, T0 + 1000), base: 'Renamed' });
      const before = edited();
      const { state, outcomes } = fold(before, [op]);
      expect(outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'stale-base' });
      expect(state.tables).toEqual(before.tables);
    });

    it('a machine op is skipped', () => {
      const { outcomes } = fold(edited(), [
        tripOp(2, 'name', 'Seeded', { ...by(DEV_B, T0 + 1000), ...SEEDED }),
      ]);
      expect(outcomes[0]).toMatchObject({ outcome: 'skipped' });
    });
  });

  it('a person unset removes the key and records unset: true', () => {
    const op = asUnset(tripOp(1, 'name', undefined, { base: 'Demo trip' }));
    const { state, outcomes } = fold(withTrip(), [op]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    const record = at(state.tables[TRIP_FILE], `/${TRIP}`) as Obj;
    expect(Object.hasOwn(record, 'name')).toBe(false);
    expect(state.clock.fields[NAME]).toEqual({ hlc: op['hlc'], op: id(1), unset: true });
  });
});

// ---------- table mechanics ----------

describe('tables (C7-03, C7-08)', () => {
  it('unset deletes the key and prunes the parents it leaves empty', () => {
    const s1 = fold(emptyState(), [tickOf('demo-task-a', 1), tickOf('demo-task-b', 2)]).state;
    const { state } = fold(s1, [asUnset(tickOf('demo-task-a', 3, by(DEV_A, T0 + 10)))]);
    expect(state.tables[TICKS]).toEqual({
      $schema: 'urn:trip:schema:ticks',
      [TRIP]: { task: { 'demo-task-b': { _: { _: { done: true } } } } },
    });
  });

  it("unset of a table's only value prunes to the top level, which stays", () => {
    const s1 = fold(emptyState(), [tick(1)]).state;
    const { state } = fold(s1, [asUnset(tick(2, by(DEV_A, T0 + 10)))]);
    expect(state.tables[TICKS]).toEqual({ $schema: 'urn:trip:schema:ticks' });
  });

  it('a new table is created with its $schema', () => {
    const visitId = ulidAt(Date.UTC(2025, 11, 31, 23, 30), 1);
    const { state } = fold(emptyState(), [
      tick(1),
      rating(2, 'v', 4),
      visit(3, visitId, 'note', 'demo note'),
    ]);
    expect(state.tables[TICKS]).toEqual({
      $schema: 'urn:trip:schema:ticks',
      [TRIP]: { task: { 'demo-task': { _: { _: { done: true } } } } },
    });
    expect(state.tables[USAGE]).toEqual({
      $schema: 'urn:trip:schema:ratings',
      [TRIP]: { 'power.bank.small': { 'demo.model': { _: { v: 4 } } } },
    });
    expect(state.tables['visits/2025.json']).toEqual({
      $schema: 'urn:trip:schema:visits',
      [visitId]: { note: 'demo note' },
    });
  });

  it('foldOps never mutates its input state (deep-frozen input, compared to a clone)', () => {
    const s1 = fold(withTrip(), [
      tick(1),
      tripOp(2, 'name', 'Renamed', { base: 'Demo trip' }),
    ]).state;
    const snapshot = structuredClone(s1);
    deepFreeze(s1);
    const ops = [
      asUnset(tick(3, by(DEV_A, T0 + 10))),
      tripOp(4, 'name', 'Again', by(DEV_A, T0 + 20)),
      rating(5, 'v', 2),
    ];
    const { state } = fold(s1, ops);
    expect(s1).toEqual(snapshot);
    expect(state).not.toEqual(snapshot);
  });
});

// ---------- watermark, retry, importers (C7-02, C7-07, C7-08) ----------

describe('foldFiles: the line-count watermark (C7-07, C7-08)', () => {
  it("counts '\\n'-terminated lines; a blank line is neither folded nor quarantined", () => {
    const file = opFile(DEV_A);
    const r = run({
      [file]: `${jsonl(tickOf('demo-task-a', 1))}\n${jsonl(tickOf('demo-task-b', 2))}`,
    });
    expect(watermarkOf(r)).toEqual({ $schema: 'urn:trip:schema:watermark', files: { [file]: 3 } });
    expect(r.diagnostics.applied).toBe(2);
    expect(quarantineOf(r)).toEqual(EMPTY_QUARANTINE);
    expect(r.diagnostics.quarantined.count).toBe(0);
  });

  it('an unterminated last line is not folded, stops the watermark, and is listed; once terminated it folds', () => {
    const file = opFile(DEV_A);
    const full = jsonl(tickOf('demo-task-a', 1), tickOf('demo-task-b', 2));
    const files = { [file]: full.slice(0, -1) };
    const r1 = run(files);
    expect(watermarkOf(r1).files[file]).toBe(1);
    expect(r1.diagnostics.unterminated).toEqual([file]);
    expect(at(r1.files[TICKS], `/${TRIP}/task/demo-task-b/_/_/done`)).toBeUndefined();
    expect(at(r1.files[TICKS], `/${TRIP}/task/demo-task-a/_/_/done`)).toBe(true);

    const r2 = run({ ...carry(files, r1), [file]: full });
    expect(watermarkOf(r2).files[file]).toBe(2);
    expect(r2.diagnostics.unterminated).toEqual([]);
    expect(r2.diagnostics.applied).toBe(1);
    expect(at(r2.files[TICKS], `/${TRIP}/task/demo-task-b/_/_/done`)).toBe(true);
  });

  it('lines below the stored watermark are not folded again', () => {
    const file = opFile(DEV_A);
    const r = run({
      [file]: jsonl(tick(1)),
      'state/watermark.json': JSON.stringify({
        $schema: 'urn:trip:schema:watermark',
        files: { [file]: 1 },
      }),
    });
    expect(r.diagnostics.applied).toBe(0);
    expect(r.files[TICKS]).toBeUndefined();
    expect(watermarkOf(r).files[file]).toBe(1);
  });

  it('the same op by git and by relay folds once (DESIGN §11.4: dedupe by op id)', () => {
    const op = tick(1);
    const r = run({ [opFile(DEV_A)]: jsonl(op), [opFile(CLI, 'relayed-2026-11')]: jsonl(op) });
    expect(r.diagnostics.applied).toBe(1);
    expect(quarantineOf(r).ops).toEqual({});
    expect(watermarkOf(r).files).toEqual({
      [opFile(DEV_A)]: 1,
      [opFile(CLI, 'relayed-2026-11')]: 1,
    });
  });
});

describe('foldFiles: quarantined ops are retried every fold (C7-01, C7-08)', () => {
  it('a clock-skew op is held, the watermark moves past it, and it applies once nowMs catches up', () => {
    const file = opFile(DEV_A);
    const files = { [file]: jsonl(tick(1, by(DEV_A, NOW + BOUND + 1))) };
    const r1 = run(files, NOW);
    expect(quarantineOf(r1).ops).toEqual({ [id(1)]: { reason: 'clock-skew', file, line: 1 } });
    expect(watermarkOf(r1).files[file]).toBe(1);
    expect(r1.diagnostics.quarantined.count).toBe(1);
    expect(r1.files[TICKS]).toBeUndefined();

    const r2 = run(carry(files, r1), NOW + 1);
    expect(quarantineOf(r2).ops).toEqual({});
    expect(r2.diagnostics.quarantined.count).toBe(0);
    expect(r2.diagnostics.applied).toBe(1);
    expect(at(r2.files[TICKS], TICK_POINTER)).toBe(true);
  });

  it('a quarantined line is re-read and stays while it still fails', () => {
    const file = opFile(DEV_A);
    const files = { [file]: jsonl('not json') };
    const r1 = run(files);
    const r2 = run(carry(files, r1));
    expect(quarantineOf(r2).lines).toEqual({ [`${file}:1`]: { reason: 'unparseable' } });
    expect(watermarkOf(r2).files[file]).toBe(1);
  });
});

describe('importer devices (C7-02, C7-05, C7-09)', () => {
  it('importerDevices: devices with at least one ops/<dev>/import-*.jsonl, sorted and unique', () => {
    expect(
      importerDevices([
        opFile(DEV_A),
        opFile(IMPORTER, 'import-2026-11'),
        opFile(IMPORTER, 'import-2026-11.2'),
        opFile(CLI, 'relayed-2026-11'),
        opFile(DEV_B, 'import-2026-12'),
        'state/clock.json',
      ]),
    ).toEqual([DEV_B, IMPORTER]);
    expect(importerDevices([opFile(DEV_A), opFile(CLI, 'relayed-2026-11')])).toEqual([]);
  });

  it("foldFiles: an importer's op on a person-set field is skipped and counted, not quarantined", () => {
    const own = opFile(DEV_A);
    const imp = opFile(IMPORTER, 'import-2026-11');
    const r = run({
      [own]: jsonl(tick(1)),
      [imp]: jsonl(tick(2, { ...by(IMPORTER, T0 + 1000), value: false })),
    });
    expect(r.machineDevices).toEqual([IMPORTER]);
    expect(r.diagnostics.skipped).toEqual({
      count: 1,
      ops: [{ id: id(2), file: imp, line: 1, field: TICK_FIELD }],
    });
    expect(quarantineOf(r)).toEqual(EMPTY_QUARANTINE);
    expect(at(r.files[TICKS], TICK_POINTER)).toBe(true);
    expect(clockOf(r).fields[TICK_FIELD]).toMatchObject({ op: id(1) });
  });
});

// ---------- folded_through and retirement (C7-09) ----------

describe('foldedThrough (C7-09)', () => {
  it("the largest id below the watermark in a device's own files, quarantined lines included; never relayed-*", () => {
    const files = {
      [opFile(DEV_A, '2026-10')]: jsonl(tick(5), tick(12, { v: 2 })),
      [opFile(DEV_A)]: jsonl(tick(9), tick(30)),
      [opFile(DEV_A, 'relayed-2026-11')]: jsonl(tick(50, by(DEV_B, T0))),
      [opFile(DEV_B)]: jsonl(tick(3, by(DEV_B, T0))),
      [opFile(CLI, 'relayed-2026-11')]: jsonl(tick(60, by(DEV_B, T0))),
    };
    const watermark: WatermarkFile = {
      $schema: 'urn:trip:schema:watermark',
      files: {
        [opFile(DEV_A, '2026-10')]: 2,
        [opFile(DEV_A)]: 1,
        [opFile(DEV_A, 'relayed-2026-11')]: 1,
        [opFile(CLI, 'relayed-2026-11')]: 1,
      },
    };
    const out = foldedThrough(files, watermark);
    expect(out[DEV_A]).toBe(id(12));
    expect(out[DEV_B]).toBeUndefined();
    expect(out[CLI]).toBeUndefined();
  });

  it("foldFiles' foldedThrough excludes an unterminated line and relayed-* files", () => {
    const r = run({
      [opFile(DEV_A)]: jsonl(tickOf('demo-task-a', 4), tickOf('demo-task-b', 7)).slice(0, -1),
      [opFile(CLI, 'relayed-2026-11')]: jsonl(tickOf('demo-task-c', 9)),
    });
    expect(r.foldedThrough).toEqual({ [DEV_A]: id(4) });
  });
});

describe('isRetired (C7-09; DESIGN §13.1)', () => {
  const bundle = (
    ft: Record<string, string>,
    quarantine: string[] = [],
  ): { foldedThrough: Record<string, string>; quarantine: string[] } => ({
    foldedThrough: ft,
    quarantine,
  });

  it.each([
    [
      'delivered, id < folded_through, not quarantined',
      id(3),
      true,
      bundle({ [DEV_A]: id(5) }),
      true,
    ],
    ['delivered, id == folded_through', id(5), true, bundle({ [DEV_A]: id(5) }), true],
    ['not delivered', id(3), false, bundle({ [DEV_A]: id(5) }), false],
    ['id > folded_through', id(6), true, bundle({ [DEV_A]: id(5) }), false],
    ['no folded_through for this device', id(3), true, bundle({ [DEV_B]: id(9) }), false],
    ['quarantined (array)', id(3), true, bundle({ [DEV_A]: id(5) }, [id(3)]), false],
  ])('%s', (_label, opId, delivered, b, want) => {
    expect(isRetired(opId, delivered, DEV_A, b)).toBe(want);
  });

  it('quarantined (Set)', () => {
    const b = { foldedThrough: { [DEV_A]: id(5) }, quarantine: new Set([id(3)]) };
    expect(isRetired(id(3), true, DEV_A, b)).toBe(false);
    expect(isRetired(id(4), true, DEV_A, b)).toBe(true);
  });
});

// ---------- output bytes (C7-08) ----------

describe('output key order (C7-08)', () => {
  it('fold-owned files: $schema first, then keys sorted by code point, recursively', () => {
    const tickAt = (n: number, ms: number, type: string, task: string): Obj =>
      tick(n, {
        ...by(DEV_B, ms),
        target: { collection: 'state/ticks', key: { trip: TRIP, item: { type, id: task } } },
      });
    const r = run({
      [opFile(DEV_B)]: jsonl(
        tickAt(1, T0, 'task', 'demo-task-z'),
        tickAt(2, T0 + 1, 'activity', 'demo-task-a'),
        'not json',
      ),
      [opFile(DEV_A)]: jsonl(rating(4, 'v', 3), rating(3, 'note', 'demo note'), tick(5, { v: 2 })),
    });
    for (const path of [
      'state/clock.json',
      'state/watermark.json',
      'state/quarantine.json',
      TICKS,
      USAGE,
    ]) {
      expect(r.files[path], path).toBeDefined();
      expectCanonical(r.files[path], path);
    }
    expect(Object.keys(r.files['state/quarantine.json'] as Obj)).toEqual([
      '$schema',
      'lines',
      'ops',
    ]);
  });

  it('an authored file keeps its key order; a new key is appended', () => {
    const file = opFile(DEV_A);
    const r = run({
      [TRIP_FILE]: JSON.stringify(
        tripDoc({ start: '2026-11-01', end: '2026-11-10', name: 'Demo trip' }),
      ),
      [file]: jsonl(
        tripOp(1, 'notes', 'Demo notes'),
        tripOp(2, 'name', 'Renamed', { base: 'Demo trip' }),
      ),
    });
    const doc = r.files[TRIP_FILE] as Obj;
    expect(Object.keys(doc)).toEqual(['$schema', TRIP]);
    expect(Object.keys(doc[TRIP] as Obj)).toEqual(['start', 'end', 'name', 'notes']);
    expect(at(doc, `/${TRIP}/name`)).toBe('Renamed');
  });
});
