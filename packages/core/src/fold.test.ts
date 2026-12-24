/**
 * The fold, by example (DESIGN §11.4 "Relayed ops", §13.1-§13.3; residue C7-01..C7-09). Each test
 * names the residue id it pins. Expected tables, clock entries and pointers are written by hand.
 *
 * Fixtures: user `~demo`, devices `01J…A` / `01J…B` (people's phones), `01J…C` (the CLI, which
 * holds `relayed-*` files), `01J…D` (a synthetic importer); trip `2026-11-demo-trip`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  CLOCK_SKEW_BOUND_MS,
  EDITABLE_FIELDS,
  createAjv,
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
/** C7-01's bound, from the export (its value is asserted once, in hlc.test.ts; review SF4). */
const BOUND = CLOCK_SKEW_BOUND_MS;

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

describe('EDITABLE_FIELDS (C7-03, as amended by C7-13)', () => {
  it("registers exactly C7-03's v0.1 list, minus ratings' note (C7-13), plus C13's widgets@.<id>", () => {
    const got = EDITABLE_FIELDS.map(
      (r: FieldRegistration) => `${r.collection} ${r.field} ${r.type} ${r.kind} ${r.policy}`,
    ).sort();
    const want = [
      'state/ticks done boolean editable lww',
      'ratings/* v number editable lww',
      'visits activity string editable lww',
      'visits at string editable lww',
      'visits trip string editable lww',
      'visits user string editable lww',
      'visits source string editable lww',
      'visits note string editable lww',
      'visits enjoyment number editable lww',
      'visits fix object editable lww',
      // chunk 45 (spec S2): "Don't ask for this place", keyed per user and Activity.
      'state/checkin dont_ask boolean editable lww',
      'trips name string authored lww',
      'trips notes string authored lww',
      'trips start date authored lww',
      'trips end date authored lww',
      // chunk 47 (C26 amendment "Capture"): one tap adds an Activity, one set of the list.
      'trips optional_activities array authored lww',
      // C13 (C7-04 hand-off, GAP-S4): each widget's position is its own field.
      'layouts widgets@.* position editable lww',
    ].sort();
    expect(got).toEqual(want);
  });

  it("marks trips' notes nullable", () => {
    const notes = EDITABLE_FIELDS.find(
      (r: FieldRegistration) => r.collection === 'trips' && r.field === 'notes',
    );
    expect(notes?.nullable).toBe(true);
  });

  it("marks trips' start and end required, and no other field (C7-13, CR2)", () => {
    const required = EDITABLE_FIELDS.filter(
      (r: FieldRegistration) => (r as FieldRegistration & { required?: boolean }).required === true,
    ).map((r: FieldRegistration) => `${r.collection} ${r.field}`);
    expect(required.sort()).toEqual(['trips end', 'trips start']);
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
    expect(where(rating(1, 'v', 4, { target }))).toMatchObject({
      file: USAGE,
      pointer: `/${TRIP}/power.bank.small/demo.model/2/v`,
    });
  });

  it("a rating's note is not registered in v0.1: unknown-field (C7-13, CR3)", () => {
    expect(where(rating(1, 'note', 'demo note'))).toEqual({ reason: 'unknown-field' });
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
    [
      'a tick trip named __proto__ (CR1)',
      tick(1, {
        target: { collection: 'state/ticks', key: { trip: '__proto__', item: TICK_KEY.item } },
      }),
      'bad-key',
    ],
    [
      'a trip id named constructor (CR1)',
      tripOp(1, 'name', 'x', { target: { collection: 'trips', key: { id: 'constructor' } } }),
      'bad-key',
    ],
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

  it("device-mismatch: in a device's own file, an op from another device, under lines by <file>:<line> (C7-13, CR5)", () => {
    const file = opFile(DEV_A);
    const r = run({ [file]: jsonl(tick(1, by(DEV_B, T0))) });
    expect(quarantineOf(r).lines).toEqual({ [`${file}:1`]: { reason: 'device-mismatch' } });
    expect(quarantineOf(r).ops).toEqual({});
    expect(r.diagnostics.quarantined.count).toBe(1);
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
      [opFile(DEV_A)]: jsonl(
        rating(4, 'v', 3),
        rating(3, 'v', 2, {
          target: {
            collection: 'ratings/usage',
            key: { trip: TRIP, role: 'power.bank.big', model: 'demo.model', instance: '2' },
          },
        }),
        tick(5, { v: 2 }),
      ),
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

// ---------- review round 1 (C7-13) ----------

/** Removes whatever a broken fold wrote onto Object.prototype, so one failure can't spread. */
function scrubPrototype(): void {
  for (const k of Object.keys(Object.prototype)) Reflect.deleteProperty(Object.prototype, k);
}

describe('review CR1: a key part named __proto__, constructor or prototype is bad-key; tables go through own properties only (C7-13)', () => {
  const NAMES = ['__proto__', 'constructor', 'prototype'];
  const item = TICK_KEY.item;
  const tickKeys = (n: string): [string, Obj][] => [
    ['trip', { trip: n, item }],
    ['item.type', { trip: TRIP, item: { ...item, type: n } }],
    ['item.id', { trip: TRIP, item: { ...item, id: n } }],
    ['item.instance', { trip: TRIP, item: { ...item, instance: n } }],
    ['item.occurrence', { trip: TRIP, item: { ...item, occurrence: n } }],
  ];
  const RATING_KEY = { trip: TRIP, role: 'power.bank.small', model: 'demo.model' };
  const ratingKeys = (n: string): [string, Obj][] => [
    ['trip', { ...RATING_KEY, trip: n }],
    ['role', { ...RATING_KEY, role: n }],
    ['model', { ...RATING_KEY, model: n }],
    ['instance', { ...RATING_KEY, instance: n }],
  ];
  const cases: [string, Obj, FoldState][] = NAMES.flatMap((n) => [
    ...tickKeys(n).map(([part, key]): [string, Obj, FoldState] => [
      `a tick with ${part} ${n}`,
      tick(1, { target: { collection: 'state/ticks', key } }),
      emptyState(),
    ]),
    ...ratingKeys(n).map(([part, key]): [string, Obj, FoldState] => [
      `a rating with ${part} ${n}`,
      rating(1, 'v', 3, { target: { collection: 'ratings/usage', key } }),
      emptyState(),
    ]),
    [
      `a trip with id ${n}`,
      tripOp(1, 'name', 'Renamed', { target: { collection: 'trips', key: { id: n } } }),
      withTrip(),
    ],
  ]);

  it.each(cases)(
    '%s: quarantined bad-key, nothing written, Object.prototype untouched',
    (_label, op, state) => {
      try {
        const before = structuredClone(state);
        const { state: after, outcomes } = fold(state, [op]);
        expect(outcomes[0]).toMatchObject({ id: id(1), outcome: 'quarantined', reason: 'bad-key' });
        expect(after.tables).toEqual(before.tables);
        expect(after.clock).toEqual(before.clock);
        expect(Object.keys(Object.prototype)).toEqual([]);
      } finally {
        scrubPrototype();
      }
    },
  );

  it("the review's trace: a __proto__ trip is bad-key, ({}).task stays undefined, and a later legitimate tick lands in the table", () => {
    const file = opFile(DEV_A);
    const bad = tick(1, {
      target: {
        collection: 'state/ticks',
        key: { trip: '__proto__', item: { type: 'task', id: 'x' } },
      },
    });
    const good = tickOf('y', 2, by(DEV_A, T0 + 10));
    try {
      const r = run({ [file]: jsonl(bad, good) });
      expect(({} as Obj)['task']).toBeUndefined();
      expect(Object.keys(Object.prototype)).toEqual([]);
      expect(quarantineOf(r).ops).toEqual({ [id(1)]: { reason: 'bad-key', file, line: 1 } });
      expect(r.diagnostics.applied).toBe(1);
      expect(r.files[TICKS]).toEqual({
        $schema: 'urn:trip:schema:ticks',
        [TRIP]: { task: { y: { _: { _: { done: true } } } } },
      });
    } finally {
      scrubPrototype();
    }
  });

  it('an own "__proto__" key already in a table survives the fold rewriting that table', () => {
    try {
      const r = run({
        [TICKS]: '{"$schema":"urn:trip:schema:ticks","__proto__":{"kept":true}}\n',
        [opFile(DEV_A)]: jsonl(tick(1)),
      });
      const out = r.files[TICKS] as Obj;
      expect(out).toBeDefined();
      expect(Object.hasOwn(out, '__proto__')).toBe(true);
      expect(JSON.stringify(out)).toContain('"__proto__":{"kept":true}');
      expect(at(out, TICK_POINTER)).toBe(true);
    } finally {
      scrubPrototype();
    }
  });
});

describe("review CR2: a person's unset of a required trip field is bad-value (C7-13)", () => {
  const FILE_VALUE: Record<string, string> = { start: '2026-11-01', end: '2026-11-10' };

  it.each(['start', 'end'])(
    'foldOps: unset %s is quarantined bad-value, nothing changes',
    (field) => {
      const op = asUnset(tripOp(1, field, undefined, { base: FILE_VALUE[field] }));
      const before = withTrip();
      const { state, outcomes } = fold(before, [op]);
      expect(outcomes[0]).toMatchObject({ id: id(1), outcome: 'quarantined', reason: 'bad-value' });
      expect(state.tables).toEqual(withTrip().tables);
      expect(state.clock).toEqual(emptyClock());
    },
  );

  it.each(['start', 'end'])(
    'foldFiles: unset %s leaves the trip file unwritten and holds the op bad-value',
    (field) => {
      const file = opFile(DEV_A);
      const r = run({
        [TRIP_FILE]: JSON.stringify(tripDoc(BASE_TRIP)),
        [file]: jsonl(asUnset(tripOp(1, field, undefined, { base: FILE_VALUE[field] }))),
      });
      expect(r.files[TRIP_FILE]).toBeUndefined();
      expect(quarantineOf(r).ops).toEqual({ [id(1)]: { reason: 'bad-value', file, line: 1 } });
      expect(r.diagnostics.applied).toBe(0);
    },
  );

  it('unset of notes (not required) still applies', () => {
    const s1 = fold(withTrip(), [tripOp(1, 'notes', 'Demo notes')]).state;
    const { state, outcomes } = fold(s1, [
      asUnset(tripOp(2, 'notes', undefined, by(DEV_A, T0 + 10))),
    ]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(Object.hasOwn(at(state.tables[TRIP_FILE], `/${TRIP}`) as Obj, 'notes')).toBe(false);
  });
});

describe('review CR3/SF2: the fold never writes a value its table schema rejects (C7-13)', () => {
  it("a rating's note set is quarantined unknown-field; no leaf {note} is written", () => {
    const { state, outcomes } = fold(emptyState(), [rating(1, 'note', 'demo note')]);
    expect(outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'unknown-field' });
    expect(state.tables).toEqual({});
  });

  it("a person's unset of v removes the whole leaf, the table's own note included, and prunes empty parents; siblings stay", () => {
    const table = {
      $schema: 'urn:trip:schema:ratings',
      [TRIP]: {
        'power.bank.small': {
          'demo.model': { _: { note: 'from the table', v: 3 }, '2': { v: 1 } },
          'demo.other': { _: { v: 2 } },
        },
      },
    };
    const state: FoldState = { tables: { [USAGE]: table }, clock: emptyClock() };
    const { state: after, outcomes } = fold(state, [asUnset(rating(1, 'v', undefined))]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(after.tables[USAGE]).toEqual({
      $schema: 'urn:trip:schema:ratings',
      [TRIP]: {
        'power.bank.small': {
          'demo.model': { '2': { v: 1 } },
          'demo.other': { _: { v: 2 } },
        },
      },
    });
  });

  it("a person's unset of v on a table's only leaf (with a note) prunes to the top level", () => {
    const table = {
      $schema: 'urn:trip:schema:ratings',
      [TRIP]: { 'power.bank.small': { 'demo.model': { _: { note: 'from the table', v: 3 } } } },
    };
    const state: FoldState = { tables: { [USAGE]: table }, clock: emptyClock() };
    const { state: after } = fold(state, [asUnset(rating(1, 'v', undefined))]);
    expect(after.tables[USAGE]).toEqual({ $schema: 'urn:trip:schema:ratings' });
  });

  const VISIT = ulidAt(Date.UTC(2026, 10, 23, 8, 0), 1);

  it.each(['foo', '', 'Manual', 'gps'])('visits source %j is bad-value', (value) => {
    const { state, outcomes } = fold(emptyState(), [visit(1, VISIT, 'source', value)]);
    expect(outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'bad-value' });
    expect(state.tables).toEqual({});
  });

  it.each(['manual', 'geo-prompt', 'push', 'import'])('visits source %j applies', (value) => {
    const { state, outcomes } = fold(emptyState(), [visit(1, VISIT, 'source', value)]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(state, 'visits/2026.json', `/${VISIT}/source`)).toBe(value);
  });

  it.each([
    [{ lat: 500 }],
    [{ lat: 90.5 }],
    [{ lat: -91 }],
    [{ lon: 181 }],
    [{ lon: -180.5 }],
    [{ acc_m: -1 }],
    [{ lat: '45' }],
    [{ lat: 10, lon: 20, acc_m: -0.5 }],
  ])('visits fix %j is bad-value', (value) => {
    const { state, outcomes } = fold(emptyState(), [visit(1, VISIT, 'fix', value)]);
    expect(outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'bad-value' });
    expect(state.tables).toEqual({});
  });

  it.each([
    [{ lat: 90, lon: 180, acc_m: 0 }],
    [{ lat: -90, lon: -180, acc_m: 12.5 }],
    [{ lat: 45.5 }],
    [{}],
  ])('visits fix %j applies', (value) => {
    const { state, outcomes } = fold(emptyState(), [visit(1, VISIT, 'fix', value)]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(state, 'visits/2026.json', `/${VISIT}/fix`)).toEqual(value);
  });

  it.each([
    '2026-02-30',
    '2026-11-31',
    '2027-02-29',
    '2026-13-01',
    '2026-11-1',
    '2026-11-01T00:00',
  ])('a trip date %j that is not a real calendar day is bad-value', (value) => {
    const op = tripOp(1, 'start', value, { base: '2026-11-01' });
    const { state, outcomes } = fold(withTrip(), [op]);
    expect(outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'bad-value' });
    expect(state.tables).toEqual(withTrip().tables);
  });

  it('a leap day is a real calendar day: 2028-02-29 applies', () => {
    const op = tripOp(1, 'start', '2028-02-29', { base: '2026-11-01' });
    const { state, outcomes } = fold(withTrip(), [op]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(valueIn(state, TRIP_FILE, `/${TRIP}/start`)).toBe('2028-02-29');
  });
});

describe('review CR4/SF1: a late copy of an op folded and then superseded is lost, never judged by the direct-edit hold (C7-13)', () => {
  const NAME_FIELD = `${TRIP_FILE}#/${TRIP}/name`;
  const A = tripOp(1, 'name', 'X', { ...by(DEV_A, T0), base: 'W' });
  const B = tripOp(2, 'name', 'Z', { ...by(DEV_A, T0 + 1000), base: 'X' });
  const tripText = (name: string): string => `${JSON.stringify(tripDoc({ ...BASE_TRIP, name }))}\n`;
  const OWN = opFile(DEV_A);
  const RELAYED = opFile(CLI, 'relayed-2026-11');

  it.each([
    ['Y', 'a relayed-* file'],
    ['Y', "the phone's own file, appended again"],
    ['W', 'a relayed-* file'],
    ['W', "the phone's own file, appended again"],
  ])(
    'edited directly to %j, then a copy of A in %s: A is lost, the edit stays, the clock keeps B, quarantine empty',
    (edit, where) => {
      const files0 = { [TRIP_FILE]: tripText('W'), [OWN]: jsonl(A) };
      const r1 = run(files0);
      expect(r1.diagnostics.applied).toBe(1);
      expect(at(r1.files[TRIP_FILE], `/${TRIP}/name`)).toBe('X');

      const files1 = { ...carry(files0, r1), [OWN]: jsonl(A, B) };
      const r2 = run(files1);
      expect(r2.diagnostics.applied).toBe(1);
      expect(at(r2.files[TRIP_FILE], `/${TRIP}/name`)).toBe('Z');

      const files2 = { ...carry(files1, r2), [TRIP_FILE]: tripText(edit) };
      const files3 = where.startsWith('a relayed')
        ? { ...files2, [RELAYED]: jsonl(A) }
        : { ...files2, [OWN]: jsonl(A, B, A) };
      const r3 = run(files3);
      expect(r3.diagnostics.applied).toBe(0);
      expect(r3.files[TRIP_FILE]).toBeUndefined();
      expect(quarantineOf(r3)).toEqual(EMPTY_QUARANTINE);
      expect(clockOf(r3).fields[NAME_FIELD]).toEqual({ hlc: B['hlc'], op: id(2), value: 'Z' });
    },
  );

  it.each(['Y', 'W'])(
    "foldOps: A against B's entry, file edited to %j, is lost (not applied, not stale-base)",
    (edit) => {
      const state: FoldState = {
        tables: { [TRIP_FILE]: tripDoc({ ...BASE_TRIP, name: edit }) },
        clock: {
          $schema: 'urn:trip:schema:clock',
          fields: { [NAME_FIELD]: { hlc: B['hlc'] as string, op: id(2), value: 'Z' } },
        },
      };
      const { state: after, outcomes } = fold(state, [A]);
      expect(outcomes).toEqual([{ id: id(1), outcome: 'lost', field: NAME_FIELD }]);
      expect(after.tables).toEqual(state.tables);
      expect(after.clock).toEqual(state.clock);
    },
  );
});

describe('review CR5: a device-mismatch copy never puts a good op in quarantine.ops (C7-13)', () => {
  // DEV_A's own file sorts before DEV_B's, so the mismatched copy is read first.
  const HOLDER = opFile(DEV_A);
  const OWNER = opFile(DEV_B);
  const OWN_FILE = opFile(DEV_A);
  const RELAYED_FILE = opFile(CLI, 'relayed-2026-11');

  it("the mismatched line is held under lines; the owner's copy applies; the id is not under ops and retires", () => {
    expect(HOLDER < OWNER).toBe(true);
    const op = tick(1, by(DEV_B, T0));
    const r = run({ [HOLDER]: jsonl(op), [OWNER]: jsonl(op) });
    expect(quarantineOf(r).lines).toEqual({ [`${HOLDER}:1`]: { reason: 'device-mismatch' } });
    expect(quarantineOf(r).ops).toEqual({});
    expect(r.diagnostics.applied).toBe(1);
    expect(at(r.files[TICKS], TICK_POINTER)).toBe(true);
    expect(r.foldedThrough[DEV_B]).toBe(id(1));
    const bundle = { foldedThrough: r.foldedThrough, quarantine: Object.keys(quarantineOf(r).ops) };
    expect(isRetired(id(1), true, DEV_B, bundle)).toBe(true);
  });

  it('an id a copy folds is not under ops, though an earlier copy of it was quarantined for another reason in the same run', () => {
    const good = tick(1, by(DEV_A, T0));
    const corrupt = { ...good, v: 2 };
    const r = run({ [OWN_FILE]: jsonl(corrupt), [RELAYED_FILE]: jsonl(good) });
    expect(quarantineOf(r).ops).toEqual({});
  });

  it('that id is the one that applies: the good copy folds though the corrupt one came first', () => {
    const good = tick(1, by(DEV_A, T0));
    const corrupt = { ...good, v: 2 };
    const r = run({ [OWN_FILE]: jsonl(corrupt), [RELAYED_FILE]: jsonl(good) });
    expect(r.diagnostics.applied).toBe(1);
    expect(at(r.files[TICKS], TICK_POINTER)).toBe(true);
  });
});

describe("review CR6: foldedThrough's keys are sorted, whatever order the files come in (C7-13)", () => {
  const files = (): Record<string, string> => ({
    [opFile(DEV_B)]: jsonl(tickOf('demo-task-b', 2, by(DEV_B, T0))),
    [opFile(IMPORTER, 'import-2026-11')]: jsonl(tickOf('demo-task-c', 3, by(IMPORTER, T0))),
    [opFile(DEV_A)]: jsonl(tickOf('demo-task-a', 1)),
  });

  it('foldFiles', () => {
    expect(Object.keys(files())[0]).toBe(opFile(DEV_B));
    expect(Object.keys(run(files()).foldedThrough)).toEqual([DEV_A, DEV_B, IMPORTER]);
  });

  it('foldedThrough()', () => {
    const watermark: WatermarkFile = {
      $schema: 'urn:trip:schema:watermark',
      files: { [opFile(DEV_B)]: 1, [opFile(IMPORTER, 'import-2026-11')]: 1, [opFile(DEV_A)]: 1 },
    };
    expect(Object.keys(foldedThrough(files(), watermark))).toEqual([DEV_A, DEV_B, IMPORTER]);
  });
});

describe('review round 2 (C7-14)', () => {
  const OWN = opFile(DEV_A);
  const NOTES_FIELD = `${TRIP_FILE}#/${TRIP}/notes`;
  const tripText = (record: Obj): string => `${JSON.stringify(tripDoc(record))}\n`;
  /** Notes edited directly to 'Y' (no clock entry); X's base misses it. */
  const STALE = {
    files: { [TRIP_FILE]: tripText({ ...BASE_TRIP, notes: 'Y' }) },
    op: tripOp(1, 'notes', 'a', { base: 'W' }),
    reason: 'stale-base',
  };
  /** No trip record at all: the fold never creates one. */
  const NO_RECORD = { files: {}, op: tripOp(1, 'notes', 'a'), reason: 'no-record' };
  const retired = (r: FoldFilesResult): boolean =>
    isRetired(id(1), true, DEV_A, {
      foldedThrough: r.foldedThrough,
      quarantine: Object.keys(quarantineOf(r).ops),
    });

  describe('SF2-1: an id held in quarantine stays held when a repeat of it is in the batch', () => {
    it.each([
      ['stale-base', STALE],
      ['no-record', NO_RECORD],
    ])(
      'run 1 holds X %s; run 2 re-reads it with a second copy appended: X stays under ops and is not retired',
      (_label, c) => {
        const files0: Record<string, string> = { ...c.files, [OWN]: jsonl(c.op) };
        const r1 = run(files0);
        expect(quarantineOf(r1).ops).toEqual({
          [id(1)]: { reason: c.reason, file: OWN, line: 1 },
        });

        const files1 = { ...carry(files0, r1), [OWN]: jsonl(c.op, c.op) };
        const r2 = run(files1);
        expect(watermarkOf(r2).files[OWN]).toBe(2);
        expect(r2.foldedThrough[DEV_A]).toBe(id(1));
        expect(quarantineOf(r2).ops).toEqual({
          [id(1)]: { reason: c.reason, file: OWN, line: 1 },
        });
        expect(r2.diagnostics.applied).toBe(0);
        expect(retired(r2)).toBe(false);
      },
    );

    it.each([
      ['stale-base', STALE],
      ['no-record', NO_RECORD],
    ])(
      'X %s with its repeat in the same first batch: X is held under ops and is not retired',
      (_label, c) => {
        const r = run({ ...c.files, [OWN]: jsonl(c.op, c.op) });
        expect(watermarkOf(r).files[OWN]).toBe(2);
        expect(r.foldedThrough[DEV_A]).toBe(id(1));
        expect(quarantineOf(r).ops).toEqual({
          [id(1)]: { reason: c.reason, file: OWN, line: 1 },
        });
        expect(retired(r)).toBe(false);
      },
    );
  });

  describe('CR2-2: a stale-base op that a later op in the same batch superseded is lost', () => {
    const P1 = tripOp(1, 'notes', 'a', { ...by(DEV_A, T0), base: 'X' });
    const P2 = tripOp(2, 'notes', 'b', { ...by(DEV_A, T0 + 1000), base: 'Y' });

    it('foldOps: P1 is lost, P2 applies', () => {
      const { state, outcomes } = fold(withTrip({ ...BASE_TRIP, notes: 'Y' }), [P1, P2]);
      expect(outcomes).toEqual([
        { id: id(1), outcome: 'lost', field: NOTES_FIELD },
        { id: id(2), outcome: 'applied', field: NOTES_FIELD },
      ]);
      expect(valueIn(state, TRIP_FILE, `/${TRIP}/notes`)).toBe('b');
    });

    it('foldFiles: quarantine empty after the first fold, and folding the output again changes no file', () => {
      const files0 = { [TRIP_FILE]: tripText({ ...BASE_TRIP, notes: 'Y' }), [OWN]: jsonl(P1, P2) };
      const r1 = run(files0);
      expect(quarantineOf(r1)).toEqual(EMPTY_QUARANTINE);
      expect(at(r1.files[TRIP_FILE], `/${TRIP}/notes`)).toBe('b');
      expect(clockOf(r1).fields[NOTES_FIELD]).toEqual({ hlc: P2['hlc'], op: id(2), value: 'b' });

      const files1 = carry(files0, r1);
      const r2 = run(files1);
      expect(carry(files1, r2)).toEqual(files1);
    });
  });
});

// ---------- the rebase generation in watermark.json (C19; DESIGN §10, §13.2; R7-11) ----------

describe('foldFiles: the watermark carries an optional rebase generation (C19, R7-11)', () => {
  const WM = 'state/watermark.json';
  const withWatermark = (doc: Obj): Record<string, string> => ({
    [opFile(DEV_A)]: jsonl(tick(1)),
    [WM]: `${JSON.stringify(doc)}\n`,
  });

  it('a generation present in watermark.json is kept by the fold', () => {
    const r = run(
      withWatermark({ $schema: 'urn:trip:schema:watermark', files: {}, generation: 2 }),
    );
    expect(watermarkOf(r)).toEqual({
      $schema: 'urn:trip:schema:watermark',
      files: { [opFile(DEV_A)]: 1 },
      generation: 2,
    });
  });

  it('an absent generation reads as 0: the fold writes none', () => {
    const r = run(withWatermark({ $schema: 'urn:trip:schema:watermark', files: {} }));
    const wm = watermarkOf(r) as WatermarkFile & { generation?: number };
    expect(wm.generation ?? 0).toBe(0);
    expect(wm.files).toEqual({ [opFile(DEV_A)]: 1 });
  });

  it('a second fold keeps the generation the first one kept', () => {
    const files = withWatermark({ $schema: 'urn:trip:schema:watermark', files: {}, generation: 5 });
    const once = carry(files, run(files));
    const twice = run({ ...once, [opFile(DEV_B)]: jsonl(tick(2, by(DEV_B, T0))) });
    expect((watermarkOf(twice) as WatermarkFile & { generation?: number }).generation).toBe(5);
  });
});

describe('schema/watermark.json admits the generation (C19, R7-11)', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const validate = (doc: unknown): boolean => {
    const ajv = createAjv();
    const schema = JSON.parse(
      readFileSync(join(ROOT, 'schema', 'watermark.json'), 'utf8'),
    ) as object;
    return ajv.validate(schema, doc);
  };
  const base = { $schema: 'urn:trip:schema:watermark', files: { 'ops/x/2026-11.jsonl': 3 } };

  it('a non-negative integer generation is valid, and so is none', () => {
    expect(validate({ ...base, generation: 0 })).toBe(true);
    expect(validate({ ...base, generation: 7 })).toBe(true);
    expect(validate(base)).toBe(true);
  });

  it('a negative, fractional or string generation is invalid', () => {
    expect(validate({ ...base, generation: -1 })).toBe(false);
    expect(validate({ ...base, generation: 1.5 })).toBe(false);
    expect(validate({ ...base, generation: '1' })).toBe(false);
  });
});

// ---------- state/checkin: "Don't ask for this place" (chunk 45, spec S2) ----------

describe('state/checkin: dont_ask per user and Activity (chunk 45, S2)', () => {
  const CHECKIN = 'state/checkin.json';
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

  function dontAsk(n: number, key: Obj, over: Obj = {}): Obj {
    return {
      v: 1,
      id: id(n),
      ...by(DEV_A, T0),
      actor: USER,
      target: { collection: 'state/checkin', key },
      field: 'dont_ask',
      op: 'set',
      value: true,
      ...over,
    };
  }
  const PIER = { user: USER, activity: 'demo.pier' };
  const QUAY = { user: USER, activity: 'demo.quay' };

  it('is registered as an editable lww boolean whose unset removes the record', () => {
    const reg = EDITABLE_FIELDS.find(
      (r: FieldRegistration) => r.collection === 'state/checkin' && r.field === 'dont_ask',
    );
    expect(reg).toMatchObject({ type: 'boolean', kind: 'editable', policy: 'lww' });
    expect(reg?.unsetRemovesRecord).toBe(true);
  });

  it('locates at state/checkin.json /<user>/<activity>/dont_ask', () => {
    expect(locate(dontAsk(1, PIER) as unknown as Op)).toMatchObject({
      file: CHECKIN,
      pointer: `/${USER.replace(/~/g, '~0')}/demo.pier/dont_ask`, // RFC 6901 escapes ~ as ~0
      registration: { collection: 'state/checkin', field: 'dont_ask' },
    });
  });

  it('a set lands in a new table with its $schema', () => {
    const { state, outcomes } = fold(emptyState(), [dontAsk(1, PIER)]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(state.tables[CHECKIN]).toEqual({
      $schema: 'urn:trip:schema:checkin-state',
      [USER]: { 'demo.pier': { dont_ask: true } },
    });
  });

  it('two places muted (as from two devices) both stay', () => {
    const { state } = fold(emptyState(), [dontAsk(1, PIER), dontAsk(2, QUAY, by(DEV_B, T0 + 5))]);
    expect(state.tables[CHECKIN]).toEqual({
      $schema: 'urn:trip:schema:checkin-state',
      [USER]: { 'demo.pier': { dont_ask: true }, 'demo.quay': { dont_ask: true } },
    });
  });

  it('an unset ("Ask again") removes that record; the sibling stays', () => {
    const s1 = fold(emptyState(), [dontAsk(1, PIER), dontAsk(2, QUAY)]).state;
    const { state, outcomes } = fold(s1, [asUnset(dontAsk(3, PIER, by(DEV_A, T0 + 10)))]);
    expect(outcomes[0]).toMatchObject({ outcome: 'applied' });
    expect(state.tables[CHECKIN]).toEqual({
      $schema: 'urn:trip:schema:checkin-state',
      [USER]: { 'demo.quay': { dont_ask: true } },
    });
  });

  it("an unset of the table's only record prunes to the top level", () => {
    const s1 = fold(emptyState(), [dontAsk(1, PIER)]).state;
    const { state } = fold(s1, [asUnset(dontAsk(2, PIER, by(DEV_A, T0 + 10)))]);
    expect(state.tables[CHECKIN]).toEqual({ $schema: 'urn:trip:schema:checkin-state' });
  });

  it.each([
    ['no activity', { user: USER }],
    ['no user', { activity: 'demo.pier' }],
    ['an empty activity', { user: USER, activity: '' }],
    ['a non-string activity', { user: USER, activity: 7 }],
    ['an activity named __proto__', { user: USER, activity: '__proto__' }],
    ['a user named constructor', { user: 'constructor', activity: 'demo.pier' }],
  ])('a key with %s is bad-key, and nothing is written', (_label, key) => {
    expect(locate(dontAsk(1, key) as unknown as Op)).toEqual({ reason: 'bad-key' });
    const { state, outcomes } = fold(emptyState(), [dontAsk(1, key)]);
    expect(outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'bad-key' });
    expect(state.tables).toEqual({});
  });

  it.each(['yes', 1, null])('a dont_ask value %j is bad-value', (value) => {
    const { state, outcomes } = fold(emptyState(), [dontAsk(1, PIER, { value })]);
    expect(outcomes[0]).toMatchObject({ outcome: 'quarantined', reason: 'bad-value' });
    expect(state.tables).toEqual({});
  });

  it('schema/checkin-state.json admits the folded table and refuses a non-boolean dont_ask', () => {
    const ajv = createAjv();
    const schema = JSON.parse(readFileSync(join(ROOT, 'schema', 'checkin-state.json'), 'utf8')) as {
      $id?: string;
    };
    expect(schema.$id).toBe('urn:trip:schema:checkin-state');
    const { state } = fold(emptyState(), [dontAsk(1, PIER), dontAsk(2, QUAY)]);
    expect(ajv.validate(schema, state.tables[CHECKIN])).toBe(true);
    const bad = {
      $schema: 'urn:trip:schema:checkin-state',
      [USER]: { 'demo.pier': { dont_ask: 'yes' } },
    };
    expect(ajv.validate(schema, bad)).toBe(false);
  });

  it('defaults/manifest.json declares state/checkin.json under the user root with that schema', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'defaults', 'manifest.json'), 'utf8')) as {
      collections: Record<string, { paths: string[]; schema: string; roots: string[] }>;
    };
    const entries = Object.values(manifest.collections).filter((c) => c.paths.includes(CHECKIN));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      schema: 'urn:trip:schema:checkin-state',
      roots: ['user'],
    });
  });
});
