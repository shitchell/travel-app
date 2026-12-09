/**
 * Face A: `trip set` (plan v0.1 C8; residue C8-04, C8-05, C8-06, C8-07, C8-13; the fold's rules
 * are C7's, residue C7-01..C7-14).
 *
 *   trip set [--json] [--user ~name] [--at <iso>] [--config-dir <dir>] <data dir>
 *            --collection <name> --key <json object> --field <name> (--value <json> | --unset)
 *
 * Appends one op to `~<user>/ops/<device>/<yyyy-mm>[.<n>].jsonl` and prints `{ok: true, op, file,
 * line}`. The device is `<config dir>/device.json`'s (minted on first use); ids and HLCs are
 * monotonic from the later of device.json's `lastId`/`lastHlc` and the device's own op files.
 * `hlc` observes the field's clock entry; `base` is the field's value after a preview fold of
 * pending ops. An op the fold would quarantine is refused: exit 1, `{ok: false, denial: {code}}`,
 * nothing written. A newer `travel.json` is `{ok: false, refusal}`, exit 1; usage errors exit 2.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { compareHlc, isUlid, parseHlc } from '@trip/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as cli from './index.js';
import { demoFiles } from './demo.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const AT = '2026-11-01T00:00:00Z';
const AT_ISO = '2026-11-01T00:00:00.000Z';

/** The CLI's device (pre-seeded in device.json) and a phone's (Crockford base 32, 26 symbols). */
const DEV = '01JC000000000000000000CC01';
const PHONE = '01JC000000000000000000PA01';
const OP_FILE = `~demo/ops/${DEV}/2026-11.jsonl`;

/** Op ids for hand-written op lines: 26 symbols, increasing with `n`. */
const id = (n: number): string => `01JB${String(n).padStart(22, '0')}`;
const hlc = (iso: string, counter: number, device: string): string =>
  `${new Date(iso).toISOString()}/${String(counter).padStart(4, '0')}/${device}`;

// ---------- the demo data dir ----------

const DEMO = demoFiles(1, Date.parse(AT)) as Record<string, Record<string, unknown>>;
const UP_PATH = Object.keys(DEMO).find(
  (p) => p.startsWith('~demo/trips/') && p.endsWith('-upcoming.json'),
);
if (UP_PATH === undefined) throw new Error('the demo has no upcoming trip');
/** The demo's upcoming trip id and its record as the demo writes it. */
const UP = UP_PATH.slice('~demo/trips/'.length, -'.json'.length);
const UP_RECORD = DEMO[UP_PATH]?.[UP] as Record<string, unknown>;

const RATE_KEY = { trip: UP, role: 'example.lamp', model: 'example.lamp.small' };
const TICK_KEY = { trip: UP, item: { type: 'task', id: 'example-task' } };
const RATE_FIELD = `ratings/usage.json#/${UP}/example.lamp/example.lamp.small/_/v`;

interface OpSpec {
  n: number;
  at: string;
  counter?: number;
  device?: string;
  collection: string;
  key: Record<string, unknown>;
  field: string;
  value: unknown;
}

/** One hand-written op line (DESIGN §13.1). */
function opLine(spec: OpSpec): string {
  const { n, at, counter = 0, device = PHONE, collection, key, field, value } = spec;
  return `${JSON.stringify({
    v: 1,
    id: id(n),
    dev: device,
    actor: '~demo',
    hlc: hlc(at, counter, device),
    target: { collection, key },
    field,
    op: 'set',
    value,
  })}\n`;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c8-'));
  dirs.push(dir);
  return dir;
}

/** A data dir holding `files` (path → JSON value or raw text). */
function dataDirFrom(files: Record<string, unknown>): string {
  const dir = tempDir();
  for (const [path, value] of Object.entries(files)) {
    const text = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** The demo's files plus `extra`. */
const dataDir = (extra: Record<string, unknown> = {}): string => dataDirFrom({ ...DEMO, ...extra });

/** A config dir whose device.json names `DEV` (or holds `text`). */
function configDir(text?: string): string {
  const dir = tempDir();
  const body = text ?? `${JSON.stringify({ device: DEV, lastId: null, lastHlc: null })}\n`;
  writeFileSync(join(dir, 'device.json'), body);
  return dir;
}

/** Every entry under `dir` (directories marked), each file's bytes as base64. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      const key = relative(dir, full).split(sep).join('/');
      if (e.isDirectory()) {
        out[`${key}/`] = 'dir';
        visit(full);
      } else {
        out[key] = readFileSync(full).toString('base64');
      }
    }
  };
  visit(dir);
  return out;
}

const readText = (dir: string, path: string): string => readFileSync(join(dir, path), 'utf8');
const readJson = (dir: string, path: string): unknown => JSON.parse(readText(dir, path));

// ---------- the command ----------

interface WrittenOp {
  v?: unknown;
  id: string;
  dev?: unknown;
  actor?: unknown;
  hlc: string;
  target?: unknown;
  field?: unknown;
  op?: unknown;
  value?: unknown;
  base?: unknown;
}
interface SetOut {
  ok: boolean;
  op?: WrittenOp;
  file?: string;
  line?: number;
  denial?: { code?: unknown; message?: unknown };
  refusal?: { code?: unknown; message?: unknown };
  errors?: unknown[];
  error?: { code?: unknown; message?: unknown };
}

async function setJson(...args: string[]): Promise<{ code: number; out: SetOut }> {
  const res = await run(['set', '--json', ...args]);
  let out: SetOut;
  try {
    out = JSON.parse(res.stdout) as SetOut;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

/** `trip set` on `dir` with `cfg` at `at`, plus `flags`. */
const set = (
  dir: string,
  cfg: string,
  flags: string[],
  at = AT,
): Promise<{ code: number; out: SetOut }> =>
  setJson('--at', at, '--config-dir', cfg, ...flags, dir);

/** The written op of a successful run, failing with the whole output otherwise. */
function written(res: { code: number; out: SetOut }): {
  op: WrittenOp;
  file: string;
  line: number;
} {
  expect(res.out.ok, JSON.stringify(res.out)).toBe(true);
  expect(res.code).toBe(0);
  const { op, file, line } = res.out;
  if (op === undefined || file === undefined || line === undefined) {
    throw new Error(`no op, file or line: ${JSON.stringify(res.out)}`);
  }
  return { op, file, line };
}

/** The output holds exactly one error, naming `file`, with a message. */
function expectOneError(out: SetOut, file: string): void {
  expect(out.errors, JSON.stringify(out)).toHaveLength(1);
  const e = (out.errors?.[0] ?? {}) as { file?: unknown; message?: unknown };
  expect(e.file).toBe(file);
  expect(typeof e.message).toBe('string');
}

/** The op's device id. */
const deviceOf = (op: WrittenOp): unknown => {
  const { dev } = op;
  return dev;
};

const rate = (value: string, collection = 'ratings/usage'): string[] => [
  '--collection',
  collection,
  '--key',
  JSON.stringify(RATE_KEY),
  '--field',
  'v',
  '--value',
  value,
];
const tick = (value: string): string[] => [
  '--collection',
  'state/ticks',
  '--key',
  JSON.stringify(TICK_KEY),
  '--field',
  'done',
  '--value',
  value,
];
const tripField = (tripKey: string, field: string, rest: string[]): string[] => [
  '--collection',
  'trips',
  '--key',
  JSON.stringify({ id: tripKey }),
  '--field',
  field,
  ...rest,
];

const linesOf = (text: string): string[] => text.split('\n').slice(0, -1);

async function applyWrite(dir: string, at = AT): Promise<void> {
  const res = await run(['apply-ops', '--json', '--write', '--at', at, dir]);
  expect(res.code, res.stdout).toBe(0);
}

// ---------- the op ----------

describe('trip set: a rating (C8-04, C8-06)', () => {
  it('exit 0, ok true, the op file under the device for the UTC month of --at, line 1', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { file, line } = written(await set(dir, cfg, rate('3')));
    expect(file).toBe(OP_FILE);
    expect(line).toBe(1);
  });

  it('the op: v 1, a ULID id, the device, the user as actor, target, field, set, value', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { op } = written(await set(dir, cfg, rate('3')));
    expect(op.v).toBe(1);
    expect(isUlid(op.id)).toBe(true);
    expect(deviceOf(op)).toBe(DEV);
    expect(op.actor).toBe('~demo');
    expect(op.target).toEqual({ collection: 'ratings/usage', key: RATE_KEY });
    expect(op.field).toBe('v');
    expect(op.op).toBe('set');
    expect(op.value).toBe(3);
  });

  it('a field with no value yet: the op carries no base', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { op } = written(await set(dir, cfg, rate('3')));
    expect(Object.keys(op)).not.toContain('base');
  });

  it('the HLC is --at, counter 0, with the device (a first tick, C7-10)', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { op } = written(await set(dir, cfg, rate('3')));
    expect(parseHlc(op.hlc)).toEqual({ ms: Date.parse(AT), counter: 0, dev: DEV });
    expect(op.hlc).toBe(`${AT_ISO}/0000/${DEV}`);
  });

  it("the file holds exactly that op as one '\\n'-terminated JSON line", async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { op } = written(await set(dir, cfg, rate('3')));
    const text = readText(dir, OP_FILE);
    expect(text.endsWith('\n')).toBe(true);
    const lines = linesOf(text);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual(op);
  });

  it('nothing else in the data dir changes: only the op file and its directories are added', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const before = snapshot(dir);
    written(await set(dir, cfg, rate('3')));
    const after = snapshot(dir);
    const added = Object.keys(after).filter((k) => !(k in before));
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    expect(changed).toEqual([]);
    expect(added.sort()).toEqual(['~demo/ops/', `~demo/ops/${DEV}/`, OP_FILE]);
  });

  it("device.json's lastId and lastHlc are the op's after the append (C8-05)", async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { op } = written(await set(dir, cfg, rate('3')));
    expect(readJson(cfg, 'device.json')).toEqual({ device: DEV, lastId: op.id, lastHlc: op.hlc });
  });

  it('a later op is the next line of the same file', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const first = written(await set(dir, cfg, rate('3')));
    const second = written(await set(dir, cfg, tick('true')));
    expect(second.file).toBe(OP_FILE);
    expect(second.line).toBe(2);
    expect(linesOf(readText(dir, OP_FILE)).map((l) => JSON.parse(l) as unknown)).toEqual([
      first.op,
      second.op,
    ]);
  });
});

describe('trip set: the device (C8-05)', () => {
  it('an empty config dir: device.json is minted with a ULID device, mode 0600, dir 0700', async () => {
    const dir = dataDir();
    const cfg = join(tempDir(), 'fresh', 'trip');
    const { op, file } = written(await set(dir, cfg, rate('3')));
    const device = readJson(cfg, 'device.json') as { device?: unknown };
    expect(isUlid(device.device)).toBe(true);
    expect(deviceOf(op)).toBe(device.device);
    expect(file).toBe(`~demo/ops/${String(device.device)}/2026-11.jsonl`);
    expect(statSync(join(cfg, 'device.json')).mode & 0o777).toBe(0o600);
    expect(statSync(cfg).mode & 0o777).toBe(0o700);
  });

  it('a second run reuses the minted device', async () => {
    const dir = dataDir();
    const cfg = join(tempDir(), 'trip');
    const first = written(await set(dir, cfg, rate('3')));
    const second = written(await set(dir, cfg, rate('4')));
    expect(deviceOf(second.op)).toBe(deviceOf(first.op));
    expect(second.file).toBe(first.file);
    expect(second.line).toBe(2);
  });

  it('successive ops at the same --at: ids and HLCs strictly increase', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const ops: WrittenOp[] = [];
    for (const value of ['1', '2', '3']) ops.push(written(await set(dir, cfg, rate(value))).op);
    for (let i = 1; i < ops.length; i++) {
      const [a, b] = [ops[i - 1], ops[i]];
      if (a === undefined || b === undefined) throw new Error('missing op');
      expect(b.id > a.id, `${b.id} > ${a.id}`).toBe(true);
      expect(compareHlc(b.hlc, a.hlc)).toBeGreaterThan(0);
    }
  });

  it('a config reset (lastId/lastHlc gone, device kept): the next op still follows the op file', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const first = written(await set(dir, cfg, rate('3')));
    writeFileSync(join(cfg, 'device.json'), `${JSON.stringify({ device: DEV })}\n`);
    // An earlier --at: the clock alone would give a smaller id and HLC.
    const second = written(await set(dir, cfg, tick('true'), '2026-10-31T12:00:00Z'));
    expect(second.op.id > first.op.id, `${second.op.id} > ${first.op.id}`).toBe(true);
    expect(compareHlc(second.op.hlc, first.op.hlc)).toBeGreaterThan(0);
    expect(second.op.hlc).toBe(`${AT_ISO}/0001/${DEV}`);
    expect(second.file).toBe(OP_FILE);
    expect(second.line).toBe(2);
  });

  it('one config writing to two data dirs: the second follows device.json, not the clock', async () => {
    const a = dataDir();
    const b = dataDir();
    const cfg = configDir();
    const first = written(await set(a, cfg, rate('3')));
    const second = written(await set(b, cfg, rate('4'), '2026-10-31T12:00:00Z'));
    expect(second.op.id > first.op.id, `${second.op.id} > ${first.op.id}`).toBe(true);
    expect(second.op.hlc).toBe(`${AT_ISO}/0001/${DEV}`);
  });

  it.each([
    ['not JSON', '{'],
    ['no device', '{"lastId": null, "lastHlc": null}\n'],
    ['a device that is not a ULID', '{"device": "not-a-ulid", "lastId": null}\n'],
  ])(
    'a corrupt device.json (%s): exit 1, ok false, errors; never overwritten',
    async (_l, text) => {
      const dir = dataDir();
      const cfg = configDir(text);
      const before = snapshot(dir);
      const { code, out } = await set(dir, cfg, rate('3'));
      expect(code, JSON.stringify(out)).toBe(1);
      expect(out.ok).toBe(false);
      expect(Array.isArray(out.errors) && out.errors.length > 0, JSON.stringify(out)).toBe(true);
      expect(readText(cfg, 'device.json')).toBe(text);
      expect(snapshot(dir)).toEqual(before);
    },
  );
});

describe('trip set: base is the value after pending ops (C8-06)', () => {
  it('after a set to 3 not yet folded, the next set carries base 3', async () => {
    const dir = dataDir();
    const cfg = configDir();
    written(await set(dir, cfg, rate('3')));
    const { op } = written(await set(dir, cfg, rate('4')));
    expect(op.base).toBe(3);
    expect(op.value).toBe(4);
  });

  it('after apply-ops --write folds the 3, the next set still carries base 3', async () => {
    const dir = dataDir();
    const cfg = configDir();
    written(await set(dir, cfg, rate('3')));
    await applyWrite(dir);
    const { op } = written(await set(dir, cfg, rate('4')));
    expect(op.base).toBe(3);
  });
});

describe("trip set: the HLC observes the field's clock entry (C8-06; DESIGN §13.3)", () => {
  // A phone set v 4 one hour after the CLI's --at (its clock runs ahead); it is folded.
  const PHONE_HLC = hlc('2026-11-01T01:00:00Z', 0, PHONE);
  const withPhoneOp = (): Record<string, unknown> => ({
    [`~demo/ops/${PHONE}/2026-11.jsonl`]: opLine({
      n: 1,
      at: '2026-11-01T01:00:00Z',
      collection: 'ratings/usage',
      key: RATE_KEY,
      field: 'v',
      value: 4,
    }),
  });

  it("the CLI's op compares later than the phone's, with base the phone's value", async () => {
    const dir = dataDir(withPhoneOp());
    const cfg = configDir();
    await applyWrite(dir);
    const { op } = written(await set(dir, cfg, rate('5')));
    expect(compareHlc(op.hlc, PHONE_HLC)).toBeGreaterThan(0);
    expect(op.hlc).toBe(`2026-11-01T01:00:00.000Z/0001/${DEV}`);
    expect(op.base).toBe(4);
  });

  it("after apply-ops --write the folded value is the CLI's", async () => {
    const dir = dataDir(withPhoneOp());
    const cfg = configDir();
    await applyWrite(dir);
    const { op } = written(await set(dir, cfg, rate('5')));
    await applyWrite(dir);
    expect(readJson(dir, '~demo/ratings/usage.json')).toEqual({
      $schema: 'urn:trip:schema:ratings',
      [UP]: { 'example.lamp': { 'example.lamp.small': { _: { v: 5 } } } },
    });
    const clock = readJson(dir, '~demo/state/clock.json') as {
      fields: Record<string, unknown>;
    };
    expect(clock.fields[RATE_FIELD]).toEqual({ hlc: op.hlc, op: op.id });
  });
});

describe('trip set: a tick, and --unset (C8-04, C8-06)', () => {
  it('a tick: state/ticks, key {trip, item}, field done, value true', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { op } = written(await set(dir, cfg, tick('true')));
    expect(op.target).toEqual({ collection: 'state/ticks', key: TICK_KEY });
    expect(op.field).toBe('done');
    expect(op.op).toBe('set');
    expect(op.value).toBe(true);
    expect(Object.keys(op)).not.toContain('base');
  });

  it('--unset: op unset, no value, base the current value', async () => {
    const dir = dataDir();
    const cfg = configDir();
    written(await set(dir, cfg, tick('true')));
    const flags = [
      '--collection',
      'state/ticks',
      '--key',
      JSON.stringify(TICK_KEY),
      '--field',
      'done',
      '--unset',
    ];
    const { op, line } = written(await set(dir, cfg, flags));
    expect(op.op).toBe('unset');
    expect(Object.keys(op)).not.toContain('value');
    expect(op.base).toBe(true);
    expect(line).toBe(2);
  });
});

describe("trip set: an authored field, a trip's name (C8-06; C7-06)", () => {
  it('the op is written with base the name in the trip file', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { op } = written(await set(dir, cfg, tripField(UP, 'name', ['--value', '"Renamed"'])));
    expect(op.target).toEqual({ collection: 'trips', key: { id: UP } });
    expect(op.value).toBe('Renamed');
    expect(op.base).toBe(UP_RECORD['name']);
  });

  it('apply-ops --write applies it: the file holds the new name, the rest unchanged', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { op } = written(await set(dir, cfg, tripField(UP, 'name', ['--value', '"Renamed"'])));
    await applyWrite(dir);
    expect(readJson(dir, `~demo/trips/${UP}.json`)).toEqual({
      $schema: 'urn:trip:schema:trips',
      [UP]: { ...UP_RECORD, name: 'Renamed' },
    });
    const clock = readJson(dir, '~demo/state/clock.json') as {
      fields: Record<string, unknown>;
    };
    expect(clock.fields[`trips/${UP}.json#/${UP}/name`]).toEqual({
      hlc: op.hlc,
      op: op.id,
      value: 'Renamed',
    });
  });
});

describe('trip set: what the fold would quarantine is refused, nothing written (C8-07)', () => {
  const unterminated = opLine({
    n: 1,
    at: '2026-10-31T12:00:00Z',
    device: DEV,
    collection: 'ratings/usage',
    key: RATE_KEY,
    field: 'v',
    value: 2,
  }).slice(0, -1);

  it.each<[string, string, string[], Record<string, unknown>]>([
    [
      "a rating's note (not registered in v0.1)",
      'unknown-field',
      [
        '--collection',
        'ratings/usage',
        '--key',
        JSON.stringify(RATE_KEY),
        '--field',
        'note',
        '--value',
        '"text"',
      ],
      {},
    ],
    ['--unset of a trip start (required)', 'bad-value', tripField(UP, 'start', ['--unset']), {}],
    ['a rating value that is a string', 'bad-value', rate('"high"'), {}],
    ['a tick value that is not a boolean', 'bad-value', tick('"yes"'), {}],
    [
      'a trip start that is no calendar day',
      'bad-value',
      tripField(UP, 'start', ['--value', '"2026-02-30"']),
      {},
    ],
    ['an unknown collection', 'unknown-collection', rate('3', 'example/widgets'), {}],
    [
      'a rating key missing model',
      'bad-key',
      [
        '--collection',
        'ratings/usage',
        '--key',
        JSON.stringify({ trip: UP, role: 'example.lamp' }),
        '--field',
        'v',
        '--value',
        '3',
      ],
      {},
    ],
    [
      'a trip field of a trip with no file',
      'no-record',
      tripField('2026-12-example-missing', 'name', ['--value', '"Nowhere"']),
      {},
    ],
    [
      "the device's op file ends without a newline",
      'unterminated-op-file',
      rate('3'),
      { [OP_FILE]: unterminated },
    ],
  ])('%s: exit 1, denial %s', async (_label, denial, flags, extra) => {
    const dir = dataDir(extra);
    const cfg = configDir();
    const before = { data: snapshot(dir), config: snapshot(cfg) };
    const { code, out } = await set(dir, cfg, flags);
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.denial?.code).toBe(denial);
    expect(typeof out.denial?.message).toBe('string');
    expect(out.op).toBeUndefined();
    expect({ data: snapshot(dir), config: snapshot(cfg) }).toEqual(before);
  });
});

describe('trip set: a newer travel.json (C8-07; design:D77)', () => {
  it('exit 1, refusal newer-schema, nothing written', async () => {
    const dir = dataDir({
      'travel.json': { $schema: 'urn:trip:schema:manifest', schema: 2, collections: {} },
    });
    const cfg = configDir();
    const before = { data: snapshot(dir), config: snapshot(cfg) };
    const { code, out } = await set(dir, cfg, rate('3'));
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.refusal?.code).toBe('newer-schema');
    expect({ data: snapshot(dir), config: snapshot(cfg) }).toEqual(before);
  });
});

describe('trip set: the user (C8-04)', () => {
  const second = { '~user/state/ticks.json': { $schema: 'urn:trip:schema:ticks' } };

  it('--user picks one overlay of several: the op is under it, with it as actor', async () => {
    const dir = dataDir(second);
    const cfg = configDir();
    const { op, file } = written(await set(dir, cfg, ['--user', '~user', ...rate('3')]));
    expect(op.actor).toBe('~user');
    expect(file).toBe(`~user/ops/${DEV}/2026-11.jsonl`);
    expect(Object.keys(snapshot(dir))).not.toContain(OP_FILE);
  });
});

describe('trip set: usage errors exit 2, nothing written (C8-04)', () => {
  const KEY = JSON.stringify(RATE_KEY);
  const head = ['--collection', 'ratings/usage'];
  const second = { '~user/state/ticks.json': { $schema: 'urn:trip:schema:ticks' } };
  const noOverlay = Object.fromEntries(Object.entries(DEMO).filter(([p]) => !p.startsWith('~')));

  it.each<[string, string[], { files?: Record<string, unknown>; target?: 'demo' | 'missing' }]>([
    ['missing --collection', ['--key', KEY, '--field', 'v', '--value', '3'], {}],
    ['missing --key', [...head, '--field', 'v', '--value', '3'], {}],
    ['missing --field', [...head, '--key', KEY, '--value', '3'], {}],
    ['neither --value nor --unset', [...head, '--key', KEY, '--field', 'v'], {}],
    ['both --value and --unset', [...rate('3'), '--unset'], {}],
    ['a repeated flag', [...rate('3'), '--field', 'v'], {}],
    ['--key that is not JSON', [...head, '--key', '{', '--field', 'v', '--value', '3'], {}],
    ['--key that is an array', [...head, '--key', '[]', '--field', 'v', '--value', '3'], {}],
    ['--key that is a number', [...head, '--key', '3', '--field', 'v', '--value', '3'], {}],
    ['--key that is null', [...head, '--key', 'null', '--field', 'v', '--value', '3'], {}],
    ['--value that is not JSON', rate('high'), {}],
    ['--value with no value', [...head, '--key', KEY, '--field', 'v', '--value'], {}],
    ['an unknown option', ['--nope', ...rate('3')], {}],
    ['demo as the target', rate('3'), { target: 'demo' }],
    ['a target that does not exist', rate('3'), { target: 'missing' }],
    ['two overlays and no --user', rate('3'), { files: { ...DEMO, ...second } }],
    ['--user naming no overlay', ['--user', '~nobody', ...rate('3')], {}],
    ['no overlay at all', rate('3'), { files: noOverlay }],
  ])('%s', async (_label, flags, setup) => {
    const dir = dataDirFrom(setup.files ?? DEMO);
    const cfg = configDir();
    const target =
      setup.target === undefined ? dir : setup.target === 'demo' ? 'demo' : join(dir, 'missing');
    const before = { data: snapshot(dir), config: snapshot(cfg) };
    // A flag that takes a value goes last when it has none, so the target comes first.
    const { code, out } = await setJson('--at', AT, '--config-dir', cfg, target, ...flags);
    expect(code, JSON.stringify(out)).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
    expect(typeof out.error?.message).toBe('string');
    expect({ data: snapshot(dir), config: snapshot(cfg) }).toEqual(before);
  });

  it('a bad --at', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const { code, out } = await set(dir, cfg, rate('3'), 'not-a-date');
    expect(code).toBe(2);
    expect(out.error?.code).not.toBe('unknown-command');
  });
});

describe('trip set: the next part at 512 KB (C8-06; DESIGN §11.4)', () => {
  const LIMIT = 512 * 1024;
  const AT2 = '2026-11-10T00:00:00Z';
  const start = Date.parse('2026-11-05T00:00:00Z');
  const fill = (i: number, item: string): string =>
    opLine({
      n: i,
      at: new Date(start + i).toISOString(),
      device: DEV,
      collection: 'state/ticks',
      key: { trip: UP, item: { type: 'task', id: item } },
      field: 'done',
      value: true,
    });

  /** Valid op lines of the device, `short` bytes short of 512 KB (ASCII: one byte per char). */
  function nearlyFull(short = 150): string {
    const target = LIMIT - short;
    const width = fill(1, 't00001').length;
    const n = Math.floor(target / width) - 1;
    let text = '';
    for (let i = 1; i <= n; i++) text += fill(i, `t${String(i).padStart(5, '0')}`);
    const pad = target - text.length - fill(n + 1, 'pad').length;
    text += fill(n + 1, `pad${'x'.repeat(pad)}`);
    return text;
  }

  it('an append that would reach 512 KB goes to <yyyy-mm>.1.jsonl, line 1', async () => {
    const full = nearlyFull();
    expect(full.length).toBe(LIMIT - 150);
    const dir = dataDir({ [OP_FILE]: full });
    const cfg = configDir();
    const { op, file, line } = written(await set(dir, cfg, rate('3'), AT2));
    expect(file).toBe(`~demo/ops/${DEV}/2026-11.1.jsonl`);
    expect(line).toBe(1);
    expect(readText(dir, OP_FILE)).toBe(full);
    expect(linesOf(readText(dir, file)).map((l) => JSON.parse(l) as unknown)).toEqual([op]);
  });

  it('the next op is appended to the existing .1 part', async () => {
    const dir = dataDir({ [OP_FILE]: nearlyFull() });
    const cfg = configDir();
    const first = written(await set(dir, cfg, rate('3'), AT2));
    const second = written(await set(dir, cfg, tick('true'), AT2));
    expect(second.file).toBe(first.file);
    expect(second.line).toBe(2);
    expect(second.op.id > first.op.id).toBe(true);
  });

  /**
   * The byte length of the op line `set rate 3 at AT2` writes: measured on a fresh data dir. Its
   * id and HLC have fixed widths and it carries no base, so the same op over a filled file is the
   * same length (C8-14 SF5).
   */
  async function opBytes(): Promise<number> {
    const dir = dataDir();
    const { file } = written(await set(dir, configDir(), rate('3'), AT2));
    return readFileSync(join(dir, file)).length;
  }

  it('an append landing one byte under 512 KB stays in the same file (C8-14 SF5)', async () => {
    const bytes = await opBytes();
    const full = nearlyFull(bytes + 1);
    expect(full.length + bytes).toBe(LIMIT - 1);
    const dir = dataDir({ [OP_FILE]: full });
    const { op, file, line } = written(await set(dir, configDir(), rate('3'), AT2));
    expect(file).toBe(OP_FILE);
    expect(line).toBe(linesOf(full).length + 1);
    const text = readText(dir, OP_FILE);
    expect(text.length).toBe(LIMIT - 1);
    expect(JSON.parse(linesOf(text).at(-1) ?? '')).toEqual(op);
  });

  it('an append landing exactly at 512 KB rolls to <yyyy-mm>.1.jsonl (C8-14 SF5)', async () => {
    const bytes = await opBytes();
    const full = nearlyFull(bytes);
    expect(full.length + bytes).toBe(LIMIT);
    const dir = dataDir({ [OP_FILE]: full });
    const { file, line } = written(await set(dir, configDir(), rate('3'), AT2));
    expect(file).toBe(`~demo/ops/${DEV}/2026-11.1.jsonl`);
    expect(line).toBe(1);
    expect(readText(dir, OP_FILE)).toBe(full);
  });
});

describe('trip set: the default config dir (C8-05; C8-14 SF3)', () => {
  /** Runs `fn` with env vars set (or removed, for `undefined`), restoring them after. */
  async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>) {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    const apply = (values: Record<string, string | undefined>): void => {
      for (const [k, v] of Object.entries(values)) {
        if (v === undefined) Reflect.deleteProperty(process.env, k);
        else process.env[k] = v;
      }
    };
    apply(vars);
    try {
      return await fn();
    } finally {
      apply(saved);
    }
  }

  it('no --config-dir: device.json is created in $XDG_CONFIG_HOME/trip', async () => {
    const dir = dataDir();
    const xdg = tempDir();
    const res = await withEnv({ XDG_CONFIG_HOME: xdg }, () =>
      setJson('--at', AT, ...rate('3'), dir),
    );
    const { op } = written(res);
    const device = readJson(join(xdg, 'trip'), 'device.json') as { device?: unknown };
    expect(isUlid(device.device)).toBe(true);
    expect(deviceOf(op)).toBe(device.device);
  });

  it('no --config-dir and no $XDG_CONFIG_HOME: ~/.config/trip', async () => {
    const dir = dataDir();
    const home = tempDir();
    const res = await withEnv({ XDG_CONFIG_HOME: undefined, HOME: home }, () =>
      setJson('--at', AT, ...rate('3'), dir),
    );
    const { op } = written(res);
    const device = readJson(join(home, '.config', 'trip'), 'device.json') as { device?: unknown };
    expect(deviceOf(op)).toBe(device.device);
  });
});

describe('trip set: file-system errors are reported, never a crash (C8-14 CR1)', () => {
  // Root ignores file modes, so these cases can't make a write fail when run as root.
  const root = process.getuid?.() === 0;

  it('a config dir that exists but is read-only, no device.json: exit 1, errors, no op written', async () => {
    const dir = dataDir();
    const cfg = tempDir();
    chmodSync(cfg, 0o500);
    try {
      const before = snapshot(dir);
      const { code, out } = await set(dir, cfg, rate('3'));
      if (root) {
        expect(code).toBe(0);
        return;
      }
      expect(code, JSON.stringify(out)).toBe(1);
      expect(out.ok).toBe(false);
      expectOneError(out, join(cfg, 'device.json'));
      expect(snapshot(dir)).toEqual(before);
      expect(readdirSync(cfg)).toEqual([]);
    } finally {
      chmodSync(cfg, 0o700);
    }
  });

  it("an op directory that can't be written: exit 1, errors naming the op file", async () => {
    const dir = dataDir();
    const cfg = configDir();
    const opDir = join(dir, '~demo', 'ops', DEV);
    mkdirSync(opDir, { recursive: true });
    chmodSync(opDir, 0o500);
    try {
      const { code, out } = await set(dir, cfg, rate('3'));
      if (root) {
        expect(code).toBe(0);
        return;
      }
      expect(code, JSON.stringify(out)).toBe(1);
      expect(out.ok).toBe(false);
      expectOneError(out, OP_FILE);
      expect(readdirSync(opDir)).toEqual([]);
    } finally {
      chmodSync(opDir, 0o700);
    }
  });
});

describe('trip set: judged at the real clock (C8-14 CR2)', () => {
  it('--at far in the future: denial clock-skew, no op and no device.json change', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const before = { data: snapshot(dir), config: snapshot(cfg) };
    const { code, out } = await set(dir, cfg, rate('3'), '2099-01-01T00:00:00Z');
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.denial?.code).toBe('clock-skew');
    expect({ data: snapshot(dir), config: snapshot(cfg) }).toEqual(before);
  });

  it("--at days before the field's clock entry: denial lost, nothing written", async () => {
    // A phone set v 4 on 2026-11-05, folded. hlcObserve ignores an entry more than the skew bound
    // ahead of --at (2026-11-01), so the op's HLC lands below the entry: the fold rates it lost.
    const dir = dataDir({
      [`~demo/ops/${PHONE}/2026-11.jsonl`]: opLine({
        n: 1,
        at: '2026-11-05T00:00:00Z',
        collection: 'ratings/usage',
        key: RATE_KEY,
        field: 'v',
        value: 4,
      }),
    });
    await applyWrite(dir, '2026-11-06T00:00:00Z');
    const cfg = configDir();
    const before = { data: snapshot(dir), config: snapshot(cfg) };
    const { code, out } = await set(dir, cfg, rate('5'));
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.denial?.code).toBe('lost');
    expect(typeof out.denial?.message).toBe('string');
    expect({ data: snapshot(dir), config: snapshot(cfg) }).toEqual(before);
  });
});

describe('trip set: a symlink under the overlay (C8-14 CR3; C3-09)', () => {
  it('a symlinked ~demo/ops: exit 1, an error naming it, nothing written through it', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const outside = tempDir();
    symlinkSync(outside, join(dir, '~demo', 'ops'));
    const config = snapshot(cfg);
    const { code, out } = await set(dir, cfg, rate('3'));
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expectOneError(out, '~demo/ops');
    expect(readdirSync(outside)).toEqual([]);
    expect(snapshot(cfg)).toEqual(config);
  });

  it('a symlinked table elsewhere in the overlay: exit 1, no op written', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const target = join(tempDir(), 'ticks.json');
    writeFileSync(target, '{"$schema": "urn:trip:schema:ticks"}\n');
    mkdirSync(join(dir, '~demo', 'state'), { recursive: true });
    symlinkSync(target, join(dir, '~demo', 'state', 'ticks.json'));
    const { code, out } = await set(dir, cfg, rate('3'));
    expect(code, JSON.stringify(out)).toBe(1);
    expectOneError(out, '~demo/state/ticks.json');
    expect(readdirSync(join(dir, '~demo')).includes('ops')).toBe(false);
  });
});

describe('trip set without --user: every overlay is checked for symlinks first (C8-15 CR2-2)', () => {
  /** Runs set on `dir` with `~other` a symlink to an empty dir; checks nothing was written. */
  async function withLinkedOther(dir: string): Promise<SetOut> {
    const cfg = configDir();
    const outside = tempDir();
    // Snapshot before linking: the snapshot walk would follow the link.
    const before = { data: snapshot(dir), config: snapshot(cfg) };
    const link = join(dir, '~other');
    symlinkSync(outside, link);
    const { code, out } = await set(dir, cfg, rate('3'));
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
    unlinkSync(link);
    expect({ data: snapshot(dir), config: snapshot(cfg) }).toEqual(before);
    return out;
  }

  it('a symlinked ~other beside a real ~demo: exit 1, an error naming ~other, nothing written', async () => {
    expectOneError(await withLinkedOther(dataDir()), '~other');
  });

  it('a symlinked ~other as the only overlay: exit 1, an error naming it, nothing written', async () => {
    const noOverlay = Object.fromEntries(Object.entries(DEMO).filter(([p]) => !p.startsWith('~')));
    expectOneError(await withLinkedOther(dataDirFrom(noOverlay)), '~other');
  });
});

describe('trip set, apply-ops --write, then validate (C8-06, C8-11)', () => {
  it('ratings in two dimensions and a tick, folded: trip validate is ok', async () => {
    const dir = dataDir();
    const cfg = configDir();
    written(await set(dir, cfg, rate('3')));
    written(await set(dir, cfg, rate('2', 'ratings/importance')));
    written(await set(dir, cfg, tick('true')));
    await applyWrite(dir);
    expect(readJson(dir, '~demo/ratings/importance.json')).toEqual({
      $schema: 'urn:trip:schema:ratings',
      [UP]: { 'example.lamp': { 'example.lamp.small': { _: { v: 2 } } } },
    });
    const res = await run(['validate', '--json', '--at', AT, dir]);
    const report = JSON.parse(res.stdout) as { ok: boolean };
    expect(report.ok, res.stdout).toBe(true);
    expect(res.code).toBe(0);
  });
});

describe('trip set without --json: the same exit codes (C8-13)', () => {
  it('an op written: exit 0', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const res = await run(['set', '--at', AT, '--config-dir', cfg, ...rate('3'), dir]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(linesOf(readText(dir, OP_FILE))).toHaveLength(1);
  });

  it('a denial: exit 1', async () => {
    const dir = dataDir();
    const cfg = configDir();
    const res = await run(['set', '--at', AT, '--config-dir', cfg, ...rate('"high"'), dir]);
    expect(res.code).toBe(1);
    expect(res.stderr).not.toBe('');
  });

  it('a usage error: exit 2, not an unknown command', async () => {
    const cfg = configDir();
    const res = await run(['set', '--at', AT, '--config-dir', cfg, ...rate('3'), 'demo']);
    expect(res.code).toBe(2);
    expect(res.stderr).not.toMatch(/unknown command/);
  });
});
