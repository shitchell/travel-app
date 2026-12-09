/**
 * Face A: `trip apply-ops` (plan v0.1 C8; residue C8-01, C8-02, C8-03, C8-11, C8-13; the fold's
 * rules are C7's, residue C7-01..C7-14).
 *
 *   trip apply-ops [--json] [--dry-run | --write] [--user ~name] [--at <iso>] <data dir>
 *
 * Folds each `~<name>/` overlay (or only `--user`'s) with core's `foldFiles` at `--at`. Prints
 * `{ok: true, write, at, users: {"~name": {changed, files, diagnostics, foldedThrough,
 * machineDevices}}}`, paths relative to the data dir. A dry run (the default) writes nothing;
 * `--write` writes exactly `changed`, each file `JSON.stringify(doc, null, 2) + '\n'`. A fold that
 * throws (a table that is not JSON) is `{ok: false, errors: [{user, file?, message}]}`, exit 1,
 * and nothing is written; a newer `travel.json` is `{ok: false, refusal}`, exit 1; usage errors
 * exit 2.
 *
 * Expected folded values are worked out by hand from C7's table layouts (`registry.ts`) and
 * state-file shapes (C7-08), never by calling the fold here.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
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

/** Synthetic device ULIDs (Crockford base 32, 26 symbols). */
const PHONE = '01JC000000000000000000PA01';
const OTHER_PHONE = '01JC000000000000000000PB01';
const IMPORTER = '01JC000000000000000000MA01';

/** Op ids: 26 symbols, increasing with `n`. */
const id = (n: number): string => `01JB${String(n).padStart(22, '0')}`;

/** An HLC at `iso` with `counter` for `device` (C7-10's text form). */
const hlc = (iso: string, counter: number, device: string): string =>
  `${new Date(iso).toISOString()}/${String(counter).padStart(4, '0')}/${device}`;

// ---------- the demo data dir ----------

const DEMO = demoFiles(1, Date.parse(AT)) as Record<string, Record<string, unknown>>;
const tripId = (suffix: string): string => {
  const path = Object.keys(DEMO).find((p) => p.startsWith('~demo/trips/') && p.endsWith(suffix));
  if (path === undefined) throw new Error(`the demo has no trip ending ${suffix}`);
  return path.slice('~demo/trips/'.length, -'.json'.length);
};
/** The demo's upcoming trip id (`YYYY-MM-upcoming`). */
const UP = tripId('-upcoming.json');

const RATE_KEY = { trip: UP, role: 'example.lamp', model: 'example.lamp.small' };
const TICK_KEY = { trip: UP, item: { type: 'task', id: 'example-task' } };
/** Clock keys: `<file>#<pointer>`, relative to the user root (C7-08). */
const RATE_FIELD = `ratings/usage.json#/${UP}/example.lamp/example.lamp.small/_/v`;
const TICK_FIELD = `state/ticks.json#/${UP}/task/example-task/_/_/done`;

interface OpSpec {
  n: number;
  at: string;
  counter?: number;
  device?: string;
  actor?: string;
  collection: string;
  key: Record<string, unknown>;
  field: string;
  kind?: 'set' | 'unset';
  value?: unknown;
}

/** One op as the JSON line its device writes (DESIGN §13.1). */
function opLine(spec: OpSpec): string {
  const {
    n,
    at,
    counter = 0,
    device = PHONE,
    actor = '~demo',
    collection,
    key,
    field,
    kind = 'set',
    value,
  } = spec;
  const op: Record<string, unknown> = {
    v: 1,
    id: id(n),
    dev: device,
    actor,
    hlc: hlc(at, counter, device),
    target: { collection, key },
    field,
    op: kind,
  };
  if (value !== undefined) op['value'] = value;
  return `${JSON.stringify(op)}\n`;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A data dir in a fresh temp dir: the demo's files plus `extra` (path → raw text). */
function dataDir(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c8-'));
  dirs.push(dir);
  const files: Record<string, string> = {};
  for (const [path, doc] of Object.entries(DEMO)) files[path] = `${JSON.stringify(doc, null, 2)}\n`;
  Object.assign(files, extra);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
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
const bytesOf = (doc: unknown): string => `${JSON.stringify(doc, null, 2)}\n`;
const manifestAt = (schema: number): string =>
  bytesOf({ $schema: 'urn:trip:schema:manifest', schema, collections: {} });

// ---------- the command ----------

interface Diagnostics {
  applied: number;
  skipped: { count: number; ops: { id: string; file: string; line: number; field: string }[] };
  quarantined: { count: number };
  unterminated: string[];
}
interface UserFold {
  changed: string[];
  files: Record<string, unknown>;
  diagnostics: Diagnostics;
  foldedThrough: Record<string, string>;
  machineDevices: string[];
}
interface ApplyOut {
  ok: boolean;
  write?: boolean;
  at?: string;
  users?: Record<string, UserFold>;
  errors?: { user?: unknown; file?: unknown; message?: unknown }[];
  refusal?: { code?: unknown; message?: unknown };
  error?: { code?: unknown; message?: unknown };
}

async function applyOps(...args: string[]): Promise<{ code: number; out: ApplyOut }> {
  const res = await run(['apply-ops', '--json', ...args]);
  let out: ApplyOut;
  try {
    out = JSON.parse(res.stdout) as ApplyOut;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

/** The fold of one overlay from a successful run, failing with the whole output otherwise. */
function userFold(out: ApplyOut, user: string): UserFold {
  expect(out.ok, JSON.stringify(out)).toBe(true);
  const fold = out.users?.[user];
  if (fold === undefined) throw new Error(`no ${user} in users: ${JSON.stringify(out)}`);
  return fold;
}

// ---------- a tick and a rating, by one phone ----------

const PHONE_FILE = `~demo/ops/${PHONE}/2026-10.jsonl`;
const RATE_HLC = hlc('2026-10-31T12:00:00Z', 0, PHONE);
const TICK_HLC = hlc('2026-10-31T12:05:00Z', 0, PHONE);

const tickAndRating = (): Record<string, string> => ({
  [PHONE_FILE]:
    opLine({
      n: 1,
      at: '2026-10-31T12:00:00Z',
      collection: 'ratings/usage',
      key: RATE_KEY,
      field: 'v',
      value: 3,
    }) +
    opLine({
      n: 2,
      at: '2026-10-31T12:05:00Z',
      collection: 'state/ticks',
      key: TICK_KEY,
      field: 'done',
      value: true,
    }),
});

/** The fold of `tickAndRating` over the demo, by hand (C7-03, C7-08), in canonical key order. */
const FOLDED: Record<string, unknown> = {
  '~demo/ratings/usage.json': {
    $schema: 'urn:trip:schema:ratings',
    [UP]: { 'example.lamp': { 'example.lamp.small': { _: { v: 3 } } } },
  },
  '~demo/state/clock.json': {
    $schema: 'urn:trip:schema:clock',
    fields: {
      [RATE_FIELD]: { hlc: RATE_HLC, op: id(1) },
      [TICK_FIELD]: { hlc: TICK_HLC, op: id(2) },
    },
  },
  '~demo/state/quarantine.json': { $schema: 'urn:trip:schema:quarantine', lines: {}, ops: {} },
  '~demo/state/ticks.json': {
    $schema: 'urn:trip:schema:ticks',
    [UP]: { task: { 'example-task': { _: { _: { done: true } } } } },
  },
  '~demo/state/watermark.json': {
    $schema: 'urn:trip:schema:watermark',
    files: { [`ops/${PHONE}/2026-10.jsonl`]: 2 },
  },
};
const FOLDED_PATHS = Object.keys(FOLDED).sort();

describe('trip apply-ops: the dry run is the default (C8-01, C8-02)', () => {
  it('exit 0, ok true, write false, at the --at instant, one entry for ~demo', async () => {
    const dir = dataDir(tickAndRating());
    const { code, out } = await applyOps('--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    expect(out.ok).toBe(true);
    expect(out.write).toBe(false);
    expect(out.at).toBe(AT_ISO);
    expect(Object.keys(out.users ?? {})).toEqual(['~demo']);
  });

  it('changed lists the three state files and the two tables, as data-dir paths', async () => {
    const dir = dataDir(tickAndRating());
    const { out } = await applyOps('--at', AT, dir);
    expect([...userFold(out, '~demo').changed].sort()).toEqual(FOLDED_PATHS);
  });

  it("files holds each changed file's folded content: the tick's done and the rating leaf {v}", async () => {
    const dir = dataDir(tickAndRating());
    const { out } = await applyOps('--at', AT, dir);
    expect(userFold(out, '~demo').files).toEqual(FOLDED);
  });

  it("diagnostics, foldedThrough and machineDevices are the fold's", async () => {
    const dir = dataDir(tickAndRating());
    const { out } = await applyOps('--at', AT, dir);
    const fold = userFold(out, '~demo');
    expect(fold.diagnostics).toEqual({
      applied: 2,
      skipped: { count: 0, ops: [] },
      quarantined: { count: 0 },
      unterminated: [],
    });
    expect(fold.foldedThrough).toEqual({ [PHONE]: id(2) });
    expect(fold.machineDevices).toEqual([]);
  });

  it('writes nothing: every file and directory is as it was', async () => {
    const dir = dataDir(tickAndRating());
    const before = snapshot(dir);
    const { code } = await applyOps('--at', AT, dir);
    expect(code).toBe(0);
    expect(snapshot(dir)).toEqual(before);
  });

  it('--dry-run given explicitly prints the same output and writes nothing', async () => {
    const dir = dataDir(tickAndRating());
    const before = snapshot(dir);
    const implicit = await applyOps('--at', AT, dir);
    const explicit = await applyOps('--dry-run', '--at', AT, dir);
    expect(explicit.code).toBe(0);
    expect(explicit.out.ok).toBe(true);
    expect(explicit.out).toEqual(implicit.out);
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('trip apply-ops --write (C8-01, C8-02)', () => {
  it('exit 0, write true, the same changed list as the dry run', async () => {
    const dir = dataDir(tickAndRating());
    const { code, out } = await applyOps('--write', '--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    expect(out.write).toBe(true);
    expect([...userFold(out, '~demo').changed].sort()).toEqual(FOLDED_PATHS);
  });

  it("writes each changed file as JSON.stringify(doc, null, 2) + '\\n', in the fold's key order", async () => {
    const dir = dataDir(tickAndRating());
    const { code } = await applyOps('--write', '--at', AT, dir);
    expect(code).toBe(0);
    for (const [path, doc] of Object.entries(FOLDED)) {
      expect(readText(dir, path), path).toBe(bytesOf(doc));
    }
  });

  it("the written bytes are the printed files' contents", async () => {
    const dir = dataDir(tickAndRating());
    const { out } = await applyOps('--write', '--at', AT, dir);
    const { files } = userFold(out, '~demo');
    expect(Object.keys(files).length).toBeGreaterThan(0);
    for (const [path, doc] of Object.entries(files)) {
      expect(readText(dir, path), path).toBe(bytesOf(doc));
    }
  });

  it('writes exactly the changed files: nothing else is added, removed or altered', async () => {
    const dir = dataDir(tickAndRating());
    const before = snapshot(dir);
    await applyOps('--write', '--at', AT, dir);
    const after = snapshot(dir);
    const touched = Object.keys(after).filter((k) => after[k] !== before[k]);
    const removed = Object.keys(before).filter((k) => !(k in after));
    expect(removed).toEqual([]);
    expect(touched.filter((k) => !k.endsWith('/')).sort()).toEqual(FOLDED_PATHS);
    // The only new directories are the ones the new files need.
    expect(touched.filter((k) => k.endsWith('/')).sort()).toEqual([
      '~demo/ratings/',
      '~demo/state/',
    ]);
  });

  it('a second --write over its own output: changed and files empty, no file touched', async () => {
    const dir = dataDir(tickAndRating());
    await applyOps('--write', '--at', AT, dir);
    const before = snapshot(dir);
    const { code, out } = await applyOps('--write', '--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    const fold = userFold(out, '~demo');
    expect(fold.changed).toEqual([]);
    expect(fold.files).toEqual({});
    expect(fold.diagnostics.applied).toBe(0);
    expect(snapshot(dir)).toEqual(before);
  });

  it('a dry run after a --write also finds nothing to change', async () => {
    const dir = dataDir(tickAndRating());
    await applyOps('--write', '--at', AT, dir);
    const { out } = await applyOps('--at', AT, dir);
    expect(userFold(out, '~demo').changed).toEqual([]);
  });
});

describe('trip apply-ops: u and i ratings for one trip validate after the fold (CR2-1; C8-11)', () => {
  const usageAndImportance = (): Record<string, string> => ({
    [PHONE_FILE]:
      opLine({
        n: 1,
        at: '2026-10-31T12:00:00Z',
        collection: 'ratings/usage',
        key: RATE_KEY,
        field: 'v',
        value: 4,
      }) +
      opLine({
        n: 2,
        at: '2026-10-31T12:01:00Z',
        collection: 'ratings/importance',
        key: RATE_KEY,
        field: 'v',
        value: 2,
      }),
  });
  const table = (v: number): unknown => ({
    $schema: 'urn:trip:schema:ratings',
    [UP]: { 'example.lamp': { 'example.lamp.small': { _: { v } } } },
  });

  it('the demo data dir validates before the fold (the precondition)', async () => {
    const dir = dataDir(usageAndImportance());
    const res = await run(['validate', '--json', '--at', AT, dir]);
    expect(res.code, res.stdout).toBe(0);
  });

  it('--write folds both dimension tables, then trip validate is ok', async () => {
    const dir = dataDir(usageAndImportance());
    const { code, out } = await applyOps('--write', '--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    expect(readJson(dir, '~demo/ratings/usage.json')).toEqual(table(4));
    expect(readJson(dir, '~demo/ratings/importance.json')).toEqual(table(2));
    const res = await run(['validate', '--json', '--at', AT, dir]);
    const report = JSON.parse(res.stdout) as { ok: boolean };
    expect(report.ok, res.stdout).toBe(true);
    expect(res.code).toBe(0);
  });

  it('trip resolve --json then shows both folded values under collections.ratings (C8-15)', async () => {
    const dir = dataDir(usageAndImportance());
    const { code, out } = await applyOps('--write', '--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    const res = await run(['resolve', '--json', '--at', AT, dir]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    const resolved = JSON.parse(res.stdout) as {
      collections?: { ratings?: Record<string, Record<string, unknown>> };
    };
    const leaf = (dimension: string): unknown => {
      const byTrip = resolved.collections?.ratings?.[dimension]?.[UP] as
        Record<string, Record<string, Record<string, { v?: unknown }>>> | undefined;
      return byTrip?.['example.lamp']?.['example.lamp.small']?.['_']?.v;
    };
    expect(leaf('usage'), res.stdout).toBe(4);
    expect(leaf('importance'), res.stdout).toBe(2);
  });
});

describe('trip apply-ops --write: a file that cannot be written (C8-15 CR2-1)', () => {
  const TRIP_FILE = `~demo/trips/${UP}.json`;
  // An authored field: the op carries the name it saw as its base (C7-06).
  const oldName = (DEMO[TRIP_FILE]?.[UP] as Record<string, unknown> | undefined)?.['name'];
  const rename = opLine({
    n: 1,
    at: '2026-10-31T12:00:00Z',
    collection: 'trips',
    key: { id: UP },
    field: 'name',
    value: 'Renamed trip',
  }).replace(/\}\n$/, `,"base":${JSON.stringify(oldName)}}\n`);
  const renameAndRate = (): Record<string, string> => ({
    [PHONE_FILE]:
      rename +
      opLine({
        n: 2,
        at: '2026-10-31T12:01:00Z',
        collection: 'ratings/usage',
        key: RATE_KEY,
        field: 'v',
        value: 3,
      }),
  });
  const asRoot = process.getuid?.() === 0;

  it.skipIf(asRoot)(
    'exit 1 naming the trip file, no state file written; once writable, the op applies',
    async () => {
      const dir = dataDir(renameAndRate());
      const trip = join(dir, TRIP_FILE);
      chmodSync(trip, 0o444);
      chmodSync(dirname(trip), 0o555);
      try {
        const { code, out } = await applyOps('--write', '--at', AT, dir);
        expect(code, JSON.stringify(out)).toBe(1);
        expect(out.ok).toBe(false);
        expect(out.users).toBeUndefined();
        expect(out.errors?.[0]).toEqual(
          expect.objectContaining({ user: '~demo', file: TRIP_FILE }),
        );
        expect(typeof out.errors?.[0]?.message).toBe('string');
        // Tables first, state after them, the watermark last: none of the state moved.
        expect(existsSync(join(dir, '~demo/state/watermark.json'))).toBe(false);
        expect(existsSync(join(dir, '~demo/state/clock.json'))).toBe(false);
        expect(existsSync(join(dir, '~demo/state/quarantine.json'))).toBe(false);
      } finally {
        chmodSync(dirname(trip), 0o755);
        chmodSync(trip, 0o644);
      }
      const again = await applyOps('--write', '--at', AT, dir);
      expect(again.code, JSON.stringify(again.out)).toBe(0);
      const doc = readJson(dir, TRIP_FILE) as Record<string, { name?: unknown }>;
      expect(doc[UP]?.name).toBe('Renamed trip');
      expect(readJson(dir, '~demo/state/watermark.json')).toEqual({
        $schema: 'urn:trip:schema:watermark',
        files: { [`ops/${PHONE}/2026-10.jsonl`]: 2 },
      });
    },
  );
});

describe('trip apply-ops: quarantined ops never fail the run (C8-02; DESIGN §11.4)', () => {
  const withBadLines = (): Record<string, string> => ({
    [PHONE_FILE]:
      // A rating's note is not registered in v0.1 (C7-13): unknown-field, held by id.
      opLine({
        n: 1,
        at: '2026-10-31T12:00:00Z',
        collection: 'ratings/usage',
        key: RATE_KEY,
        field: 'note',
        value: 'a note',
      }) +
      // Not JSON: unparseable, held by file and line.
      'this line is not json\n' +
      opLine({
        n: 3,
        at: '2026-10-31T12:02:00Z',
        collection: 'ratings/usage',
        key: RATE_KEY,
        field: 'v',
        value: 5,
      }),
  });
  const QUARANTINE = {
    $schema: 'urn:trip:schema:quarantine',
    lines: { [`ops/${PHONE}/2026-10.jsonl:2`]: { reason: 'unparseable' } },
    ops: { [id(1)]: { file: `ops/${PHONE}/2026-10.jsonl`, line: 1, reason: 'unknown-field' } },
  };

  it('exit 0, ok true; the quarantined count is in diagnostics; the good op applies', async () => {
    const dir = dataDir(withBadLines());
    const { code, out } = await applyOps('--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    const fold = userFold(out, '~demo');
    expect(fold.diagnostics.quarantined.count).toBe(2);
    expect(fold.diagnostics.applied).toBe(1);
    expect(fold.files['~demo/state/quarantine.json']).toEqual(QUARANTINE);
  });

  it('--write puts both held lines in state/quarantine.json', async () => {
    const dir = dataDir(withBadLines());
    const { code } = await applyOps('--write', '--at', AT, dir);
    expect(code).toBe(0);
    expect(readText(dir, '~demo/state/quarantine.json')).toBe(bytesOf(QUARANTINE));
    expect(readJson(dir, '~demo/ratings/usage.json')).toEqual({
      $schema: 'urn:trip:schema:ratings',
      [UP]: { 'example.lamp': { 'example.lamp.small': { _: { v: 5 } } } },
    });
  });
});

describe('trip apply-ops: --at is the folding clock (C8-02; C7-01)', () => {
  // An op whose HLC is 25 h after --at is more than the 24 h bound ahead: clock-skew.
  const ahead = (): Record<string, string> => ({
    [PHONE_FILE]: opLine({
      n: 1,
      at: '2026-11-02T01:00:00Z',
      collection: 'state/ticks',
      key: TICK_KEY,
      field: 'done',
      value: true,
    }),
  });

  it('an op more than the bound past --at is held clock-skew', async () => {
    const dir = dataDir(ahead());
    const { code, out } = await applyOps('--at', AT, dir);
    expect(code).toBe(0);
    const fold = userFold(out, '~demo');
    expect(fold.diagnostics.applied).toBe(0);
    expect(fold.files['~demo/state/quarantine.json']).toEqual({
      $schema: 'urn:trip:schema:quarantine',
      lines: {},
      ops: { [id(1)]: { file: `ops/${PHONE}/2026-10.jsonl`, line: 1, reason: 'clock-skew' } },
    });
  });

  it('the same op applies with a later --at', async () => {
    const dir = dataDir(ahead());
    const { out } = await applyOps('--at', '2026-11-03T00:00:00Z', dir);
    const fold = userFold(out, '~demo');
    expect(out.at).toBe('2026-11-03T00:00:00.000Z');
    expect(fold.diagnostics.applied).toBe(1);
    expect(fold.diagnostics.quarantined.count).toBe(0);
  });

  it('without --at it folds at the real clock: at is the current instant', async () => {
    const dir = dataDir(tickAndRating());
    const before = Date.now();
    const { code, out } = await applyOps(dir);
    const after = Date.now();
    expect(code, JSON.stringify(out)).toBe(0);
    expect(String(out.at)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const at = Date.parse(String(out.at));
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(after + 1000);
  });
});

describe('trip apply-ops: an importer device (C7-02, C7-05)', () => {
  const IMPORT_FILE = `~demo/ops/${IMPORTER}/import-2026-11.jsonl`;
  // The person sets v 4 first; the importer's later op on the same field is skipped.
  const withImporter = (): Record<string, string> => ({
    [PHONE_FILE]: opLine({
      n: 1,
      at: '2026-10-31T10:00:00Z',
      collection: 'ratings/usage',
      key: RATE_KEY,
      field: 'v',
      value: 4,
    }),
    [IMPORT_FILE]: opLine({
      n: 2,
      at: '2026-10-31T11:00:00Z',
      device: IMPORTER,
      collection: 'ratings/usage',
      key: RATE_KEY,
      field: 'v',
      value: 1,
    }),
  });

  it("the import file's device is in machineDevices", async () => {
    const dir = dataDir(withImporter());
    const { out } = await applyOps('--at', AT, dir);
    expect(userFold(out, '~demo').machineDevices).toEqual([IMPORTER]);
  });

  it("its op on a field a person set is skipped and counted; the person's value stands", async () => {
    const dir = dataDir(withImporter());
    const { code, out } = await applyOps('--at', AT, dir);
    expect(code).toBe(0);
    const fold = userFold(out, '~demo');
    expect(fold.diagnostics.applied).toBe(1);
    expect(fold.diagnostics.skipped).toEqual({
      count: 1,
      ops: [
        { id: id(2), file: `ops/${IMPORTER}/import-2026-11.jsonl`, line: 1, field: RATE_FIELD },
      ],
    });
    expect(fold.diagnostics.quarantined.count).toBe(0);
    expect(fold.files['~demo/ratings/usage.json']).toEqual({
      $schema: 'urn:trip:schema:ratings',
      [UP]: { 'example.lamp': { 'example.lamp.small': { _: { v: 4 } } } },
    });
  });

  it('the importer gets a foldedThrough entry (its import files are its own)', async () => {
    const dir = dataDir(withImporter());
    const { out } = await applyOps('--at', AT, dir);
    expect(userFold(out, '~demo').foldedThrough).toEqual({ [IMPORTER]: id(2), [PHONE]: id(1) });
  });
});

describe('trip apply-ops: foldedThrough (C7-09)', () => {
  it('is reported for the device after --write, and moves when its file grows', async () => {
    const dir = dataDir(tickAndRating());
    const first = await applyOps('--write', '--at', AT, dir);
    expect(userFold(first.out, '~demo').foldedThrough).toEqual({ [PHONE]: id(2) });

    const more = opLine({
      n: 3,
      at: '2026-10-31T13:00:00Z',
      collection: 'ratings/usage',
      key: RATE_KEY,
      field: 'v',
      value: 1,
    });
    writeFileSync(join(dir, PHONE_FILE), readText(dir, PHONE_FILE) + more);
    const second = await applyOps('--write', '--at', AT, dir);
    const fold = userFold(second.out, '~demo');
    expect(fold.foldedThrough).toEqual({ [PHONE]: id(3) });
    expect(fold.diagnostics.applied).toBe(1);
    expect(readJson(dir, '~demo/state/watermark.json')).toEqual({
      $schema: 'urn:trip:schema:watermark',
      files: { [`ops/${PHONE}/2026-10.jsonl`]: 3 },
    });
  });

  it('a second --write with no new ops still reports it', async () => {
    const dir = dataDir(tickAndRating());
    await applyOps('--write', '--at', AT, dir);
    const { out } = await applyOps('--write', '--at', AT, dir);
    expect(userFold(out, '~demo').foldedThrough).toEqual({ [PHONE]: id(2) });
  });
});

describe('trip apply-ops: several overlays and --user (C8-02)', () => {
  const USER_FILE = `~user/ops/${OTHER_PHONE}/2026-10.jsonl`;
  const twoOverlays = (): Record<string, string> => ({
    ...tickAndRating(),
    [USER_FILE]: opLine({
      n: 7,
      at: '2026-10-31T09:00:00Z',
      device: OTHER_PHONE,
      actor: '~user',
      collection: 'state/ticks',
      key: TICK_KEY,
      field: 'done',
      value: false,
    }),
  });

  it('with no --user, every overlay is folded, each under its own paths', async () => {
    const dir = dataDir(twoOverlays());
    const { code, out } = await applyOps('--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    expect(Object.keys(out.users ?? {}).sort()).toEqual(['~demo', '~user']);
    expect([...userFold(out, '~demo').changed].sort()).toEqual(FOLDED_PATHS);
    const user = userFold(out, '~user');
    expect([...user.changed].sort()).toEqual([
      '~user/state/clock.json',
      '~user/state/quarantine.json',
      '~user/state/ticks.json',
      '~user/state/watermark.json',
    ]);
    expect(user.files['~user/state/ticks.json']).toEqual({
      $schema: 'urn:trip:schema:ticks',
      [UP]: { task: { 'example-task': { _: { _: { done: false } } } } },
    });
    expect(user.foldedThrough).toEqual({ [OTHER_PHONE]: id(7) });
  });

  it('--write writes both overlays', async () => {
    const dir = dataDir(twoOverlays());
    await applyOps('--write', '--at', AT, dir);
    expect(readText(dir, '~demo/state/ticks.json')).toBe(bytesOf(FOLDED['~demo/state/ticks.json']));
    expect(readJson(dir, '~user/state/watermark.json')).toEqual({
      $schema: 'urn:trip:schema:watermark',
      files: { [`ops/${OTHER_PHONE}/2026-10.jsonl`]: 1 },
    });
  });

  it('--user ~demo folds only that overlay, and --write leaves the other untouched', async () => {
    const dir = dataDir(twoOverlays());
    const { code, out } = await applyOps('--write', '--user', '~demo', '--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    expect(Object.keys(out.users ?? {})).toEqual(['~demo']);
    const listing = Object.keys(snapshot(dir));
    expect(listing.filter((p) => p.startsWith('~user/state'))).toEqual([]);
    expect(listing).toContain('~demo/state/clock.json');
  });

  it('--user naming no overlay: exit 2, a usage error, nothing written', async () => {
    const dir = dataDir(twoOverlays());
    const before = snapshot(dir);
    const { code, out } = await applyOps('--write', '--user', '~nobody', '--at', AT, dir);
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('trip apply-ops: a table that is not JSON (C8-02; design:D106)', () => {
  // ~demo folds cleanly; ~user's ticks table is broken and one of its ops touches it. ~demo sorts
  // first, so a run that wrote overlay by overlay would have written ~demo before failing.
  const broken = (): Record<string, string> => ({
    ...tickAndRating(),
    '~user/state/ticks.json': '{',
    [`~user/ops/${OTHER_PHONE}/2026-10.jsonl`]: opLine({
      n: 7,
      at: '2026-10-31T09:00:00Z',
      device: OTHER_PHONE,
      actor: '~user',
      collection: 'state/ticks',
      key: TICK_KEY,
      field: 'done',
      value: true,
    }),
  });

  it('dry run: exit 1, ok false, an error naming the overlay', async () => {
    const dir = dataDir(broken());
    const { code, out } = await applyOps('--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.users).toBeUndefined();
    expect(out.errors?.length ?? 0).toBeGreaterThan(0);
    expect(out.errors).toContainEqual(expect.objectContaining({ user: '~user' }));
    expect(typeof out.errors?.[0]?.message).toBe('string');
  });

  it('--write: exit 1 and nothing written, for either overlay', async () => {
    const dir = dataDir(broken());
    const before = snapshot(dir);
    const { code, out } = await applyOps('--write', '--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('trip apply-ops: a symlink under an overlay (C8-14, CR3; C3-09)', () => {
  /** A fresh empty directory outside every data dir. */
  function outsideDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'trip-c8-outside-'));
    dirs.push(dir);
    return dir;
  }

  it('a symlinked ~user/state: exit 1, an error naming it, nothing written for either overlay', async () => {
    const dir = dataDir({
      ...tickAndRating(),
      [`~user/ops/${OTHER_PHONE}/2026-10.jsonl`]: opLine({
        n: 7,
        at: '2026-10-31T09:00:00Z',
        device: OTHER_PHONE,
        actor: '~user',
        collection: 'state/ticks',
        key: TICK_KEY,
        field: 'done',
        value: true,
      }),
    });
    const outside = outsideDir();
    symlinkSync(outside, join(dir, '~user', 'state'));
    const { code, out } = await applyOps('--write', '--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.users).toBeUndefined();
    expect(out.errors).toContainEqual(
      expect.objectContaining({ user: '~user', file: '~user/state' }),
    );
    expect(typeof out.errors?.[0]?.message).toBe('string');
    expect(readdirSync(outside)).toEqual([]);
    // ~demo sorts first: it is not written either.
    expect(existsSync(join(dir, '~demo', 'state'))).toBe(false);
  });

  it('a symlinked table file: the dry run fails too, and the link target is unchanged', async () => {
    const dir = dataDir(tickAndRating());
    const outside = outsideDir();
    const target = join(outside, 'ticks.json');
    const text = '{"$schema": "urn:trip:schema:ticks"}\n';
    writeFileSync(target, text);
    mkdirSync(join(dir, '~demo', 'state'), { recursive: true });
    symlinkSync(target, join(dir, '~demo', 'state', 'ticks.json'));
    const dry = await applyOps('--at', AT, dir);
    expect(dry.code, JSON.stringify(dry.out)).toBe(1);
    expect(dry.out.errors).toContainEqual(
      expect.objectContaining({ user: '~demo', file: '~demo/state/ticks.json' }),
    );
    const res = await applyOps('--write', '--at', AT, dir);
    expect(res.code).toBe(1);
    expect(readFileSync(target, 'utf8')).toBe(text);
    expect(existsSync(join(dir, '~demo', 'state', 'clock.json'))).toBe(false);
  });

  it('--user ~demo with the symlink under ~user: ~demo folds and writes (exit 0)', async () => {
    const dir = dataDir(tickAndRating());
    mkdirSync(join(dir, '~user'), { recursive: true });
    symlinkSync(outsideDir(), join(dir, '~user', 'state'));
    const { code, out } = await applyOps('--write', '--user', '~demo', '--at', AT, dir);
    expect(code, JSON.stringify(out)).toBe(0);
    expect(readText(dir, '~demo/state/ticks.json')).toBe(bytesOf(FOLDED['~demo/state/ticks.json']));
  });
});

describe('trip apply-ops: a newer travel.json (C8-02; design:D77)', () => {
  const newer = (): Record<string, string> => ({
    ...tickAndRating(),
    'travel.json': manifestAt(2),
  });

  it('exit 1, ok false, refusal newer-schema', async () => {
    const dir = dataDir(newer());
    const { code, out } = await applyOps('--at', AT, dir);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.refusal?.code).toBe('newer-schema');
    expect(out.users).toBeUndefined();
  });

  it('--write: refused, nothing written', async () => {
    const dir = dataDir(newer());
    const before = snapshot(dir);
    const { code, out } = await applyOps('--write', '--at', AT, dir);
    expect(code).toBe(1);
    expect(out.refusal?.code).toBe('newer-schema');
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('trip apply-ops: usage errors exit 2 (C8-01, C8-02)', () => {
  it.each<[string, (dir: string) => string[]]>([
    ['--dry-run and --write together', (dir) => ['--dry-run', '--write', '--at', AT, dir]],
    ['no target', () => ['--at', AT]],
    ['demo as the target', () => ['--at', AT, 'demo']],
    ['a target that does not exist', (dir) => ['--at', AT, join(dir, 'no-such-dir')]],
    ['a target that is a file', (dir) => ['--at', AT, join(dir, 'travel.json')]],
    ['an unknown option', (dir) => ['--nope', '--at', AT, dir]],
    ['--rebuild, which v0.1 does not have (C8-03)', (dir) => ['--rebuild', '--at', AT, dir]],
    ['a bad --at', (dir) => ['--at', 'not-a-date', dir]],
    ['--at with no value', (dir) => [dir, '--at']],
    ['--user with no value', (dir) => ['--at', AT, dir, '--user']],
    ['two targets', (dir) => ['--at', AT, dir, dir]],
  ])('%s', async (_label, args) => {
    const dir = dataDir(tickAndRating());
    const before = snapshot(dir);
    const { code, out } = await applyOps(...args(dir));
    expect(code, JSON.stringify(out)).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
    expect(typeof out.error?.message).toBe('string');
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('trip apply-ops without --json: the same exit codes (C8-13)', () => {
  it('a fold: exit 0', async () => {
    const dir = dataDir(tickAndRating());
    const res = await run(['apply-ops', '--at', AT, dir]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(res.stdout).not.toBe('');
  });

  it('--write: exit 0, and the files are written', async () => {
    const dir = dataDir(tickAndRating());
    const res = await run(['apply-ops', '--write', '--at', AT, dir]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(readText(dir, '~demo/state/clock.json')).toBe(bytesOf(FOLDED['~demo/state/clock.json']));
  });

  it('a table that is not JSON: exit 1', async () => {
    const dir = dataDir({ ...tickAndRating(), '~demo/state/ticks.json': '{' });
    const res = await run(['apply-ops', '--at', AT, dir]);
    expect(res.code).toBe(1);
    expect(res.stderr).not.toBe('');
  });

  it('a newer travel.json: exit 1', async () => {
    const dir = dataDir({ 'travel.json': manifestAt(2) });
    const res = await run(['apply-ops', '--at', AT, dir]);
    expect(res.code).toBe(1);
  });

  it('a usage error: exit 2, not an unknown command', async () => {
    const res = await run(['apply-ops', '--at', AT, 'demo']);
    expect(res.code).toBe(2);
    expect(res.stderr).not.toMatch(/unknown command/);
  });
});
