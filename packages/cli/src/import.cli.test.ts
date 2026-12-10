/**
 * Face A: `trip import` (plan v0.1 C9; residue C9-01..C9-04; contract `.ai/reports/c9-contract.md`
 * A2, A3).
 *
 *   trip import [--json] [--dry-run] [--user ~name] [--at <iso>] [--input <path>]...
 *               <adapter module> <data dir>
 *
 * The adapter (an ES module whose default export maps `{inputs: [{path, text}], user}` to
 * `{files, ops}`) runs first; the CLI checks every path, compares with what is on disk, stamps the
 * ops under a freshly minted importer device and folds them in memory. Any refusal writes nothing
 * (exit 1); usage errors exit 2. Fixture adapters: `./fixtures/import/*.mjs`. Most tests use
 * `result.mjs`, which returns the JSON its first `--input` holds, so each test states the exact
 * result it feeds the CLI.
 *
 * Expected files and folded tables are written by hand from C7's layouts (`registry.ts`).
 */
import {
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
import { fileURLToPath } from 'node:url';
import { isUlid, ulidTime } from '@trip/core';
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
const AT_MS = Date.parse(AT);
/** One backslash, kept out of the paths' text so they read as written. */
const BS = '\\';

/** A fixture adapter's absolute path. */
const adapter = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/import/${name}`, import.meta.url));
const RESULT = adapter('result.mjs');
const ECHO = adapter('echo.mjs');

// ---------- the demo data dir ----------

const DEMO = demoFiles(1, AT_MS) as Record<string, Record<string, unknown>>;
const UP_PATH = Object.keys(DEMO).find(
  (p) => p.startsWith('~demo/trips/') && p.endsWith('-upcoming.json'),
);
if (UP_PATH === undefined) throw new Error('the demo has no upcoming trip');
/** The demo's upcoming trip id. */
const UP = UP_PATH.slice('~demo/trips/'.length, -'.json'.length);
const NO_OVERLAY = Object.fromEntries(Object.entries(DEMO).filter(([p]) => !p.startsWith('~')));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c9-'));
  dirs.push(dir);
  return dir;
}

/** How a file's value is written: JSON as `JSON.stringify(v, null, 2) + '\n'`, a string verbatim. */
const bytesOf = (value: unknown): string =>
  typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;

/** A data dir holding `files` (path → JSON value or raw text). */
function dataDirFrom(files: Record<string, unknown>): string {
  const dir = tempDir();
  for (const [path, value] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytesOf(value));
  }
  return dir;
}

/** The demo's files plus `extra`. */
const dataDir = (extra: Record<string, unknown> = {}): string => dataDirFrom({ ...DEMO, ...extra });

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
const linesOf = (text: string): string[] => text.split('\n').slice(0, -1);

/** A file outside every data dir holding `text`; its absolute path. */
function inputFile(text: string, name = 'input.json'): string {
  const path = join(tempDir(), name);
  writeFileSync(path, text);
  return path;
}

// ---------- the adapter's result ----------

interface Intent {
  target: { collection: string; key: Record<string, unknown> };
  field: string;
  op: 'set' | 'unset';
  value?: unknown;
}

const KEY_A = { trip: UP, role: 'example.lamp', model: 'example.lamp.small', instance: '_' };
const KEY_B = { ...KEY_A, instance: '2' };
const KEY_C = { trip: UP, role: 'example.charger', model: '_', instance: '_' };
const rate = (dimension: string, key: Record<string, unknown>, v: unknown): Intent => ({
  target: { collection: `ratings/${dimension}`, key },
  field: 'v',
  op: 'set',
  value: v,
});
const WIDGET: Intent = {
  target: { collection: 'example/widgets', key: { id: 'x' } },
  field: 'v',
  op: 'set',
  value: 1,
};

/** A catalog file, an overlay record file and a markdown note. */
const FILES: Record<string, unknown> = {
  'catalog/roles.json': {
    $schema: 'urn:trip:schema:roles',
    'example.charger': { name: 'Example charger' },
    'example.lamp': { name: 'Example lamp', tags: ['light', 'example'] },
  },
  '~demo/roles.json': { $schema: 'urn:trip:schema:roles', 'example.lamp': { status: 'keep' } },
  '~demo/notes/example-import.md': '# Example import\n\nA note written by the example adapter.\n',
};
const FILE_PATHS = Object.keys(FILES).sort();

/** u and i ratings for the demo's upcoming trip; a second instance of the lamp. */
const OPS: Intent[] = [
  rate('usage', KEY_A, 4),
  rate('importance', KEY_A, 5),
  rate('usage', KEY_B, 2),
  rate('importance', KEY_C, 1),
];
const HAPPY = { files: FILES, ops: OPS };

/** The folded rating tables of `OPS`, by hand (C7-03). */
const USAGE = {
  $schema: 'urn:trip:schema:ratings',
  [UP]: { 'example.lamp': { 'example.lamp.small': { _: { v: 4 }, '2': { v: 2 } } } },
};
const IMPORTANCE = {
  $schema: 'urn:trip:schema:ratings',
  [UP]: {
    'example.lamp': { 'example.lamp.small': { _: { v: 5 } } },
    'example.charger': { _: { _: { v: 1 } } },
  },
};

// ---------- the command ----------

interface ImportOut {
  ok: boolean;
  write?: boolean;
  user?: string;
  created?: string[];
  unchanged?: string[];
  device?: string;
  ops?: { files?: string[]; file?: string; count?: number; skipped?: number };
  errors?: { file?: unknown; message?: unknown }[];
  conflicts?: string[];
  denials?: { index?: unknown; code?: unknown; message?: unknown }[];
  refusal?: { code?: unknown; message?: unknown };
  error?: { code?: unknown; message?: unknown };
}

async function importJson(...args: string[]): Promise<{ code: number; out: ImportOut }> {
  const res = await run(['import', '--json', ...args]);
  let out: ImportOut;
  try {
    out = JSON.parse(res.stdout) as ImportOut;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

/** `trip import` of `result` (through `result.mjs`) into `dir` at `at`, plus `flags`. */
const importResult = (
  dir: string,
  result: unknown,
  flags: string[] = [],
  at = AT,
): Promise<{ code: number; out: ImportOut }> =>
  importJson('--at', at, ...flags, '--input', inputFile(JSON.stringify(result)), RESULT, dir);

/** A successful run's output, failing with the whole output otherwise. */
function succeeded(res: { code: number; out: ImportOut }): ImportOut {
  expect(res.out.ok, JSON.stringify(res.out)).toBe(true);
  expect(res.code).toBe(0);
  return res.out;
}

/**
 * The op files the output lists. The contract (A2) names `ops.files`, an array, since the files
 * roll at 512 KB; residue C9-03 wrote `ops.file`. Either form is read, the paths asserted exactly.
 */
function opFilesOf(out: ImportOut): string[] | undefined {
  const { ops } = out;
  if (ops === undefined) return undefined;
  if (ops.files !== undefined) return ops.files;
  return ops.file === undefined ? undefined : [ops.file];
}

/** `created` without op files (the contract leaves open whether op files are listed there). */
const createdFiles = (out: ImportOut): string[] =>
  (out.created ?? []).filter((p) => !/^~[^/]+\/ops\//.test(p));

/** The device of a run with ops, failing when absent. */
function deviceOf(out: ImportOut): string {
  const { device } = out;
  if (typeof device !== 'string') throw new Error(`no device: ${JSON.stringify(out)}`);
  return device;
}

/** A refusal: exit 1, ok false, and `dir` byte-identical to `before`. */
function expectRefused(
  res: { code: number; out: ImportOut },
  dir: string,
  before: Record<string, string>,
): ImportOut {
  expect(res.code, JSON.stringify(res.out)).toBe(1);
  expect(res.out.ok).toBe(false);
  expect(res.out.device).toBeUndefined();
  expect(snapshot(dir)).toEqual(before);
  return res.out;
}

interface FoldOut {
  ok: boolean;
  users?: Record<
    string,
    {
      files: Record<string, unknown>;
      machineDevices: string[];
      diagnostics: { applied: number; skipped: { count: number }; quarantined: { count: number } };
    }
  >;
}

async function applyOps(dir: string, at = AT, write = false): Promise<FoldOut> {
  const res = await run(['apply-ops', '--json', ...(write ? ['--write'] : []), '--at', at, dir]);
  expect(res.code, res.stdout + res.stderr).toBe(0);
  return JSON.parse(res.stdout) as FoldOut;
}

/** The folded `v` at `files["~demo/ratings/<dimension>.json"][trip][role][model][instance]`. */
function foldedV(fold: FoldOut, dimension: string, key: Record<string, unknown>): unknown {
  const table = fold.users?.['~demo']?.files[`~demo/ratings/${dimension}.json`] as
    Record<string, Record<string, Record<string, Record<string, { v?: unknown }>>>> | undefined;
  const [trip, role, model, instance] = [key['trip'], key['role'], key['model'], key['instance']];
  return table?.[String(trip)]?.[String(role)]?.[String(model)]?.[String(instance)]?.v;
}

async function validates(dir: string): Promise<void> {
  const res = await run(['validate', '--json', '--at', AT, dir]);
  const report = JSON.parse(res.stdout) as { ok: boolean };
  expect(report.ok, res.stdout).toBe(true);
  expect(res.code).toBe(0);
}

// ---------- the happy path ----------

describe('trip import: precondition (the fixture data is valid without the import)', () => {
  it("the demo plus the adapter's files and the hand-folded tables pass trip validate", async () => {
    const dir = dataDir({
      ...FILES,
      '~demo/ratings/usage.json': USAGE,
      '~demo/ratings/importance.json': IMPORTANCE,
    });
    await validates(dir);
  });
});

describe('trip import: files and rating ops (C9-01, C9-02, C9-04)', () => {
  it('exit 0: ok, write true, the only overlay as user, the files created (sorted), none unchanged', async () => {
    const dir = dataDir();
    const out = succeeded(await importResult(dir, HAPPY));
    expect(out.write).toBe(true);
    expect(out.user).toBe('~demo');
    expect(createdFiles(out)).toEqual(FILE_PATHS);
    expect(out.created).toEqual([...(out.created ?? [])].sort());
    expect(out.unchanged).toEqual([]);
  });

  it('a new ULID device, ops count 4 and skipped 0, one op file import-2026-11.jsonl under it', async () => {
    const dir = dataDir();
    const out = succeeded(await importResult(dir, HAPPY));
    const device = deviceOf(out);
    expect(isUlid(device)).toBe(true);
    expect(out.ops?.count).toBe(4);
    expect(out.ops?.skipped).toBe(0);
    expect(opFilesOf(out)).toEqual([`~demo/ops/${device}/import-2026-11.jsonl`]);
  });

  it('the files on disk are byte-exact: JSON pretty-printed with a newline, the string verbatim', async () => {
    const dir = dataDir();
    succeeded(await importResult(dir, HAPPY));
    for (const [path, value] of Object.entries(FILES)) {
      expect(readText(dir, path), path).toBe(bytesOf(value));
    }
  });

  it('the op file: the ops in order, each {v, id, dev, actor, hlc, target, field, op, value}, no base', async () => {
    const dir = dataDir();
    const out = succeeded(await importResult(dir, HAPPY));
    const device = deviceOf(out);
    const text = readText(dir, `~demo/ops/${device}/import-2026-11.jsonl`);
    expect(text.endsWith('\n')).toBe(true);
    const ops = linesOf(text).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(ops).toHaveLength(OPS.length);
    ops.forEach((o, i) => {
      expect(Object.keys(o)).toEqual([
        'v',
        'id',
        'dev',
        'actor',
        'hlc',
        'target',
        'field',
        'op',
        'value',
      ]);
      expect(o).toEqual({
        v: 1,
        id: o['id'],
        dev: device,
        actor: '~demo',
        hlc: `${AT_ISO}/${String(i).padStart(4, '0')}/${device}`,
        ...OPS[i],
      });
      expect(isUlid(o['id'])).toBe(true);
      expect(ulidTime(String(o['id']))).toBe(AT_MS);
    });
    const ids = ops.map((o) => String(o['id']));
    for (let i = 1; i < ids.length; i++) {
      expect((ids[i] ?? '') > (ids[i - 1] ?? ''), ids.join(' ')).toBe(true);
    }
  });

  it('only the adapter files and the op file (with their dirs) are added; nothing else changes', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const out = succeeded(await importResult(dir, HAPPY));
    const device = deviceOf(out);
    const after = snapshot(dir);
    const changed = Object.keys(before).filter((k) => after[k] !== before[k]);
    const added = Object.keys(after).filter((k) => !(k in before));
    expect(changed).toEqual([]);
    expect(added.sort()).toEqual(
      [
        ...FILE_PATHS,
        '~demo/notes/',
        '~demo/ops/',
        `~demo/ops/${device}/`,
        `~demo/ops/${device}/import-2026-11.jsonl`,
      ].sort(),
    );
  });

  it("the device is no person's device: nothing is saved to the CLI's config dir (C9-04)", async () => {
    const dir = dataDir();
    const xdg = tempDir();
    const home = tempDir();
    const saved = { XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'], HOME: process.env['HOME'] };
    process.env['XDG_CONFIG_HOME'] = xdg;
    process.env['HOME'] = home;
    try {
      succeeded(await importResult(dir, HAPPY));
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) Reflect.deleteProperty(process.env, k);
        else process.env[k] = v;
      }
    }
    expect(readdirSync(xdg)).toEqual([]);
    expect(readdirSync(home)).toEqual([]);
  });

  it('trip validate on the result exits 0', async () => {
    const dir = dataDir();
    succeeded(await importResult(dir, HAPPY));
    await validates(dir);
  });

  it('apply-ops --json shows every rated value at [trip][role][model][instance].v; the device is a machine', async () => {
    const dir = dataDir();
    const device = deviceOf(succeeded(await importResult(dir, HAPPY)));
    const fold = await applyOps(dir);
    for (const intent of OPS) {
      const dimension = intent.target.collection.slice('ratings/'.length);
      expect(foldedV(fold, dimension, intent.target.key), JSON.stringify(intent)).toBe(
        intent.value,
      );
    }
    const user = fold.users?.['~demo'];
    expect(user?.files['~demo/ratings/usage.json']).toEqual(USAGE);
    expect(user?.files['~demo/ratings/importance.json']).toEqual(IMPORTANCE);
    expect(user?.machineDevices).toEqual([device]);
    expect(user?.diagnostics.applied).toBe(4);
    expect(user?.diagnostics.quarantined.count).toBe(0);
  });

  it('after apply-ops --write, trip validate still exits 0', async () => {
    const dir = dataDir();
    succeeded(await importResult(dir, HAPPY));
    await applyOps(dir, AT, true);
    await validates(dir);
  });
});

describe('trip import --dry-run (C9-01)', () => {
  it('the same output as a write but write false (the device aside), and nothing written', async () => {
    const dry = dataDir();
    const wet = dataDir();
    const before = snapshot(dry);
    const a = succeeded(await importResult(dry, HAPPY, ['--dry-run']));
    const b = succeeded(await importResult(wet, HAPPY));
    expect(a.write).toBe(false);
    expect(isUlid(a.device)).toBe(true);
    const normal = (out: ImportOut): Record<string, unknown> =>
      JSON.parse(JSON.stringify(out).split(deviceOf(out)).join('<device>')) as Record<
        string,
        unknown
      >;
    expect(normal(a)).toEqual({ ...normal(b), write: false });
    expect(snapshot(dry)).toEqual(before);
  });
});

describe('trip import twice (C9-03, C9-04; C7-02, C7-05)', () => {
  const LATER = '2026-11-03T00:00:00Z';

  it('the second run: the same files unchanged, nothing created, a new device, its ops skipped', async () => {
    const dir = dataDir();
    const first = succeeded(await importResult(dir, HAPPY));
    const before = snapshot(dir);
    const second = succeeded(await importResult(dir, HAPPY, [], LATER));
    expect(createdFiles(second)).toEqual([]);
    expect(second.unchanged).toEqual(FILE_PATHS);
    expect(deviceOf(second)).not.toBe(deviceOf(first));
    expect(second.ops?.count).toBe(4);
    expect(second.ops?.skipped).toBe(4);
    const after = snapshot(dir);
    for (const path of FILE_PATHS) expect(after[path]).toBe(before[path]);
  });

  it("a person's trip set between the runs survives the second import", async () => {
    const dir = dataDir();
    succeeded(await importResult(dir, HAPPY));
    const cfg = join(tempDir(), 'trip');
    const set = await run([
      'set',
      '--json',
      '--at',
      '2026-11-02T00:00:00Z',
      '--config-dir',
      cfg,
      '--collection',
      'ratings/usage',
      '--key',
      JSON.stringify(KEY_A),
      '--field',
      'v',
      '--value',
      '1',
      dir,
    ]);
    expect(set.code, set.stdout).toBe(0);
    const second = succeeded(await importResult(dir, HAPPY, [], LATER));
    expect(second.ops?.skipped).toBe(4);
    const fold = await applyOps(dir, '2026-11-04T00:00:00Z');
    expect(foldedV(fold, 'usage', KEY_A)).toBe(1);
    expect(foldedV(fold, 'importance', KEY_A)).toBe(5);
    expect(foldedV(fold, 'usage', KEY_B)).toBe(2);
    expect(foldedV(fold, 'importance', KEY_C)).toBe(1);
    expect(fold.users?.['~demo']?.diagnostics.skipped.count).toBe(4);
  });
});

describe('trip import: an existing file with different bytes is a conflict (C9-03)', () => {
  it('exit 1, conflicts names it, nothing written (no files, no ops dir)', async () => {
    const dir = dataDir({ 'catalog/roles.json': { $schema: 'urn:trip:schema:roles' } });
    const before = snapshot(dir);
    const out = expectRefused(await importResult(dir, HAPPY), dir, before);
    expect(out.conflicts).toEqual(['catalog/roles.json']);
    expect(existsSync(join(dir, '~demo', 'ops'))).toBe(false);
  });

  it('the same JSON written another way is still a conflict: bytes, not values', async () => {
    const compact = `${JSON.stringify(FILES['catalog/roles.json'])}\n`;
    const dir = dataDir({ 'catalog/roles.json': compact });
    const before = snapshot(dir);
    const out = expectRefused(await importResult(dir, HAPPY), dir, before);
    expect(out.conflicts).toEqual(['catalog/roles.json']);
  });

  it('every conflict is listed, sorted; a same-bytes file beside them lets nothing through', async () => {
    const dir = dataDir({
      '~demo/roles.json': { $schema: 'urn:trip:schema:roles' },
      '~demo/notes/example-import.md': '# Edited by hand\n',
      'catalog/roles.json': FILES['catalog/roles.json'],
    });
    const before = snapshot(dir);
    const out = expectRefused(await importResult(dir, HAPPY), dir, before);
    expect(out.conflicts).toEqual(['~demo/notes/example-import.md', '~demo/roles.json']);
  });
});

describe('trip import: paths it may not write (C9-03)', () => {
  const note = '# Example\n';
  it.each([
    ['absolute', '/example-import.json'],
    ['a backslash', `catalog${BS}roles.json`],
    ['an empty segment', 'catalog//roles.json'],
    ['a trailing slash', '~demo/notes/'],
    ['a . segment', '~demo/./roles.json'],
    ['a .. segment', '~demo/../catalog/roles.json'],
    ['outside travel.json, catalog/ and the overlays', 'notes/example-import.md'],
    ['under ~*/ops/', '~demo/ops/01JC000000000000000000MA01/import-2026-11.jsonl'],
    ['under ~*/state/', '~demo/state/clock.json'],
  ])('%s (%s): exit 1, errors naming it, nothing written', async (_label, path) => {
    const dir = dataDir();
    const before = snapshot(dir);
    const result = { files: { ...FILES, [path]: note }, ops: OPS };
    const out = expectRefused(await importResult(dir, result), dir, before);
    expect(out.errors).toContainEqual(expect.objectContaining({ file: path }));
    for (const e of out.errors ?? []) expect(typeof e.message).toBe('string');
  });

  it('several bad paths: each is listed', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const result = {
      files: { ...FILES, 'notes/example-import.md': note, '~demo/state/clock.json': {} },
      ops: [],
    };
    const out = expectRefused(await importResult(dir, result), dir, before);
    const named = (out.errors ?? []).map((e) => String(e.file));
    expect(named.sort()).toEqual(['notes/example-import.md', '~demo/state/clock.json']);
  });
});

describe('trip import: an op the fold would quarantine is refused (C9-03; C8-07)', () => {
  it.each<[string, string, Intent]>([
    ['an unknown collection', 'unknown-collection', WIDGET],
    ['a rating v that is a string', 'bad-value', rate('usage', KEY_A, 'high')],
    ['a rating key without model', 'bad-key', rate('usage', { trip: UP, role: 'example.lamp' }, 3)],
    [
      "a rating's note (not registered)",
      'unknown-field',
      { target: { collection: 'ratings/usage', key: KEY_A }, field: 'note', op: 'set', value: 'n' },
    ],
  ])('%s: exit 1, denials [{index 1, code %s}], nothing written', async (_label, code, bad) => {
    const dir = dataDir();
    const before = snapshot(dir);
    const result = { files: FILES, ops: [rate('usage', KEY_B, 3), bad, rate('usage', KEY_C, 2)] };
    const out = expectRefused(await importResult(dir, result), dir, before);
    expect(out.denials).toHaveLength(1);
    expect(out.denials?.[0]).toEqual(expect.objectContaining({ index: 1, code }));
    expect(typeof out.denials?.[0]?.message).toBe('string');
  });

  it('two bad ops: both denied, by index', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const result = {
      files: {},
      ops: [rate('usage', KEY_A, 'high'), rate('usage', KEY_B, 3), WIDGET],
    };
    const out = expectRefused(await importResult(dir, result), dir, before);
    const got = (out.denials ?? []).map((d) => ({ index: d.index, code: d.code }));
    expect(got).toEqual([
      { index: 0, code: 'bad-value' },
      { index: 2, code: 'unknown-collection' },
    ]);
  });
});

describe('trip import: a settings op is folded with the settings registry (C13 F1)', () => {
  it('an import setting ui.tab_cap at the user level is not refused and folds into settings/user.json', async () => {
    const dir = dataDir();
    const op: Intent = {
      target: { collection: 'settings', key: { file: 'user' } },
      field: 'ui.tab_cap',
      op: 'set',
      value: 6,
    };
    const out = succeeded(await importResult(dir, { files: {}, ops: [op] }));
    expect(out.denials).toBeUndefined();
    const fold = await applyOps(dir);
    expect(fold.users?.['~demo']?.files['~demo/settings/user.json']).toMatchObject({
      'ui.tab_cap': 6,
    });
  });
});

describe('trip import: a newer travel.json (C9-03; design:D77)', () => {
  const newer = { $schema: 'urn:trip:schema:manifest', schema: 2, collections: {} };

  it('in the data dir: exit 1, refusal newer-schema, nothing written', async () => {
    const dir = dataDir({ 'travel.json': newer });
    const before = snapshot(dir);
    const out = expectRefused(await importResult(dir, HAPPY), dir, before);
    expect(out.refusal?.code).toBe('newer-schema');
  });

  it("in the adapter's files: exit 1, refusal newer-schema, nothing written", async () => {
    const withoutManifest = Object.fromEntries(
      Object.entries(DEMO).filter(([p]) => p !== 'travel.json'),
    );
    const dir = dataDirFrom(withoutManifest);
    const before = snapshot(dir);
    const result = { files: { ...FILES, 'travel.json': newer }, ops: OPS };
    const out = expectRefused(await importResult(dir, result), dir, before);
    expect(out.refusal?.code).toBe('newer-schema');
  });
});

describe('trip import: the adapter fails (C9-03)', () => {
  it('it throws: exit 1, errors with its message, nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const res = await importJson('--at', AT, adapter('throws.mjs'), dir);
    const out = expectRefused(res, dir, before);
    expect(out.errors?.length ?? 0).toBeGreaterThan(0);
    expect(String(out.errors?.[0]?.message)).toContain('example adapter failure');
  });

  it.each<[string, unknown]>([
    ['no ops', { files: FILES }],
    ['no files', { ops: OPS }],
    ['an extra top-level key', { ...HAPPY, extra: true }],
    ['ops not an array', { files: FILES, ops: {} }],
    ['an array', []],
    ['a number', 42],
    [
      'a set without a value',
      {
        files: {},
        ops: [{ target: { collection: 'ratings/usage', key: KEY_A }, field: 'v', op: 'set' }],
      },
    ],
    [
      'an op neither set nor unset',
      { files: {}, ops: [{ ...rate('usage', KEY_A, 3), op: 'merge' }] },
    ],
  ])(
    'it returns a bad shape (%s): exit 1, errors with a message, nothing written',
    async (_l, value) => {
      const dir = dataDir();
      const before = snapshot(dir);
      const out = expectRefused(await importResult(dir, value), dir, before);
      expect(out.errors?.length ?? 0).toBeGreaterThan(0);
      expect(typeof out.errors?.[0]?.message).toBe('string');
    },
  );
});

describe('trip import: an adapter module it cannot use is a usage error (C9-03)', () => {
  it.each<[string, () => string]>([
    ['a module that does not exist', () => join(tempDir(), 'missing.mjs')],
    ['a module that does not parse', () => inputFile('export default (\n', 'broken.mjs')],
    ['a module with no default export', () => adapter('no-default.mjs')],
    ['a module whose default is not a function', () => adapter('not-a-function.mjs')],
  ])('%s: exit 2, nothing written', async (_label, modulePath) => {
    const dir = dataDir();
    const before = snapshot(dir);
    const { code, out } = await importJson('--at', AT, modulePath(), dir);
    expect(code, JSON.stringify(out)).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
    expect(typeof out.error?.message).toBe('string');
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('trip import: usage errors exit 2, nothing written (C9-01)', () => {
  const second = { '~user/roles.json': { $schema: 'urn:trip:schema:roles' } };

  it.each<[string, (dir: string, input: string) => string[], Record<string, unknown>?]>([
    ['an unknown option', (dir, input) => ['--nope', '--input', input, RESULT, dir]],
    ['no adapter and no data dir', () => []],
    ['only the adapter', (_dir, input) => ['--input', input, RESULT]],
    ['an extra positional', (dir, input) => ['--input', input, RESULT, dir, dir]],
    ['--user with no value', (dir, input) => ['--input', input, RESULT, dir, '--user']],
    ['--at with no value', (dir, input) => ['--input', input, RESULT, dir, '--at']],
    ['--input with no value', (dir) => [RESULT, dir, '--input']],
    ['a bad --at', (dir, input) => ['--at', 'not-a-date', '--input', input, RESULT, dir]],
    [
      'an --at with no zone',
      (dir, input) => ['--at', '2026-11-01T00:00:00', '--input', input, RESULT, dir],
    ],
    ['demo as the target', (_dir, input) => ['--input', input, RESULT, 'demo']],
    [
      'a data dir that is a file',
      (dir, input) => ['--input', input, RESULT, join(dir, 'travel.json')],
    ],
    [
      'a data dir that does not exist',
      (dir, input) => ['--input', input, RESULT, join(dir, 'missing')],
    ],
    [
      'an --input that does not exist',
      (dir) => ['--input', join(dir, 'missing.json'), RESULT, dir],
    ],
    ['an --input that is a directory', (dir) => ['--input', dir, RESULT, dir]],
    ['two overlays and no --user', (dir, input) => ['--input', input, RESULT, dir], second],
  ])('%s', async (_label, args, extra = {}) => {
    const dir = dataDir(extra);
    const input = inputFile(JSON.stringify(HAPPY));
    const before = snapshot(dir);
    const { code, out } = await importJson(...args(dir, input));
    expect(code, JSON.stringify(out)).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
    expect(typeof out.error?.message).toBe('string');
    expect(snapshot(dir)).toEqual(before);
  });

  it('no overlay in the data dir and no --user: exit 2, before the adapter runs', async () => {
    const dir = dataDirFrom(NO_OVERLAY);
    const before = snapshot(dir);
    // throws.mjs would make this exit 1 if the adapter ran first.
    const { code, out } = await importJson('--at', AT, adapter('throws.mjs'), dir);
    expect(code, JSON.stringify(out)).toBe(2);
    expect(out.error?.code).not.toBe('unknown-command');
    expect(snapshot(dir)).toEqual(before);
  });

  it("the adapter's files add a second overlay and no --user: exit 2, nothing written", async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const result = { files: { ...FILES, '~user/roles.json': FILES['~demo/roles.json'] }, ops: OPS };
    const { code, out } = await importResult(dir, result);
    expect(code, JSON.stringify(out)).toBe(2);
    expect(out.error?.code).not.toBe('unknown-command');
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('trip import: the user (C9-01)', () => {
  it('--user picks one of two overlays: user, actor and op file are its', async () => {
    const dir = dataDir({ '~user/roles.json': { $schema: 'urn:trip:schema:roles' } });
    const result = { files: {}, ops: [rate('usage', KEY_A, 3)] };
    const out = succeeded(await importResult(dir, result, ['--user', '~user']));
    expect(out.user).toBe('~user');
    const device = deviceOf(out);
    expect(opFilesOf(out)).toEqual([`~user/ops/${device}/import-2026-11.jsonl`]);
    const [line] = linesOf(readText(dir, `~user/ops/${device}/import-2026-11.jsonl`));
    expect((JSON.parse(line ?? '{}') as { actor?: unknown }).actor).toBe('~user');
    expect(existsSync(join(dir, '~demo', 'ops'))).toBe(false);
  });

  it("--user with the adapter's files adding a second overlay: exit 0, both written", async () => {
    const dir = dataDir();
    const result = { files: { '~user/roles.json': FILES['~demo/roles.json'] }, ops: OPS };
    const out = succeeded(await importResult(dir, result, ['--user', '~demo']));
    expect(out.user).toBe('~demo');
    expect(createdFiles(out)).toEqual(['~user/roles.json']);
    expect(readText(dir, '~user/roles.json')).toBe(bytesOf(FILES['~demo/roles.json']));
    expect(opFilesOf(out)).toEqual([`~demo/ops/${deviceOf(out)}/import-2026-11.jsonl`]);
  });

  it('--user naming an overlay the data dir lacks yet: it is created', async () => {
    const dir = dataDirFrom(NO_OVERLAY);
    const out = succeeded(await importResult(dir, HAPPY, ['--user', '~demo']));
    expect(out.user).toBe('~demo');
    expect(opFilesOf(out)).toEqual([`~demo/ops/${deviceOf(out)}/import-2026-11.jsonl`]);
    expect(readText(dir, '~demo/roles.json')).toBe(bytesOf(FILES['~demo/roles.json']));
  });

  it("an empty data dir with --user: the adapter's travel.json and files are created", async () => {
    const dir = tempDir();
    const manifest = { $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} };
    const result = { files: { 'travel.json': manifest, ...FILES }, ops: [] };
    const out = succeeded(await importResult(dir, result, ['--user', '~demo']));
    expect(out.created).toEqual(['travel.json', ...FILE_PATHS].sort());
    expect(readText(dir, 'travel.json')).toBe(bytesOf(manifest));
  });
});

describe("trip import: the adapter's context (C9-01, C9-02)", () => {
  it('inputs arrive as {path, text}: path as given, UTF-8 text, command-line order; and the user', async () => {
    const dir = dataDir();
    const first = inputFile('alpha\nsecond line\n', 'first.md');
    const later = inputFile('beta — accent é\n', 'later.md');
    const out = succeeded(
      await importJson('--at', AT, '--input', later, '--input', first, ECHO, dir),
    );
    expect(out.user).toBe('~demo');
    expect(JSON.parse(readText(dir, '~demo/notes/echo.json'))).toEqual({
      user: '~demo',
      inputs: [
        { path: later, text: 'beta — accent é\n' },
        { path: first, text: 'alpha\nsecond line\n' },
      ],
    });
  });

  it('no --input: the adapter gets no inputs', async () => {
    const dir = dataDir();
    succeeded(await importJson('--at', AT, ECHO, dir));
    expect(JSON.parse(readText(dir, '~demo/notes/echo.json'))).toEqual({
      user: '~demo',
      inputs: [],
    });
  });
});

describe('trip import: no ops (C9-03)', () => {
  it('no device, no ops in the output, no ops/ dir created', async () => {
    const dir = dataDir();
    const out = succeeded(await importResult(dir, { files: FILES, ops: [] }));
    expect(Object.keys(out)).not.toContain('device');
    expect(Object.keys(out)).not.toContain('ops');
    expect(out.created).toEqual(FILE_PATHS);
    expect(existsSync(join(dir, '~demo', 'ops'))).toBe(false);
  });
});

describe('trip import: --at stamps the ops (C9-04)', () => {
  it('another month: the op file is named for it and the HLCs carry it', async () => {
    const dir = dataDir();
    const result = { files: {}, ops: OPS.slice(0, 2) };
    const out = succeeded(await importResult(dir, result, [], '2026-12-15T10:00:00Z'));
    const device = deviceOf(out);
    const file = `~demo/ops/${device}/import-2026-12.jsonl`;
    expect(opFilesOf(out)).toEqual([file]);
    const hlcs = linesOf(readText(dir, file)).map((l) => (JSON.parse(l) as { hlc: string }).hlc);
    expect(hlcs).toEqual([
      `2026-12-15T10:00:00.000Z/0000/${device}`,
      `2026-12-15T10:00:00.000Z/0001/${device}`,
    ]);
  });

  it('an offset --at is read as its UTC instant: 2026-11-30T23:30-02:00 is December', async () => {
    const dir = dataDir();
    const result = { files: {}, ops: OPS.slice(0, 1) };
    const out = succeeded(await importResult(dir, result, [], '2026-11-30T23:30:00-02:00'));
    const device = deviceOf(out);
    const file = `~demo/ops/${device}/import-2026-12.jsonl`;
    expect(opFilesOf(out)).toEqual([file]);
    const [line] = linesOf(readText(dir, file));
    expect((JSON.parse(line ?? '{}') as { hlc?: unknown }).hlc).toBe(
      `2026-12-01T01:30:00.000Z/0000/${device}`,
    );
  });
});

describe('trip import: a symlink under the data dir (C8-14 CR3)', () => {
  it('a symlinked ~demo/notes: exit 1, an error naming it, nothing written through it', async () => {
    const dir = dataDir();
    const outside = tempDir();
    symlinkSync(outside, join(dir, '~demo', 'notes'));
    const { code, out } = await importResult(dir, HAPPY);
    expect(code, JSON.stringify(out)).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.errors).toContainEqual(expect.objectContaining({ file: '~demo/notes' }));
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(dir, 'catalog', 'roles.json'))).toBe(false);
    expect(existsSync(join(dir, '~demo', 'ops'))).toBe(false);
  });
});

describe('trip import: a file and a directory at one path are refused before any write (C9-03; C9 CR3)', () => {
  const note = '# Example\n';

  it('one adapter path is a directory prefix of another: exit 1, errors naming the deeper one, nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const result = {
      files: { ...FILES, 'catalog/example-a.json': {}, 'catalog/example-a.json/b.json': {} },
      ops: OPS,
    };
    const out = expectRefused(await importResult(dir, result), dir, before);
    expect(out.errors).toContainEqual(
      expect.objectContaining({ file: 'catalog/example-a.json/b.json' }),
    );
    for (const e of out.errors ?? []) expect(typeof e.message).toBe('string');
    expect(existsSync(join(dir, '~demo', 'ops'))).toBe(false);
  });

  it('an adapter path that is an existing directory: exit 1, errors naming it, nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const result = { files: { ...FILES, '~demo/trips': note }, ops: OPS };
    const out = expectRefused(await importResult(dir, result), dir, before);
    expect(out.errors).toContainEqual(expect.objectContaining({ file: '~demo/trips' }));
    expect(existsSync(join(dir, '~demo', 'ops'))).toBe(false);
  });

  it('an adapter path whose parent is an existing file: exit 1, errors naming it, nothing written', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const path = `${UP_PATH}/example.md`;
    const result = { files: { ...FILES, [path]: note }, ops: OPS };
    const out = expectRefused(await importResult(dir, result), dir, before);
    expect(out.errors).toContainEqual(expect.objectContaining({ file: path }));
    expect(existsSync(join(dir, '~demo', 'ops'))).toBe(false);
  });

  it('the same refusals under --dry-run', async () => {
    const dir = dataDir();
    const before = snapshot(dir);
    const result = { files: { ...FILES, '~demo/trips': note }, ops: OPS };
    const out = expectRefused(await importResult(dir, result, ['--dry-run']), dir, before);
    expect(out.errors).toContainEqual(expect.objectContaining({ file: '~demo/trips' }));
  });

  it('a write that fails after the checks: exit 1, errors naming it, the files and dirs it made removed', async () => {
    // A name past the file system's 255-byte limit fails at the write itself, after
    // `~demo/example-new/a.md` and the `~demo/example-zz` dir have been made.
    const dir = dataDir();
    const before = snapshot(dir);
    const long = `~demo/example-zz/${'x'.repeat(300)}.md`;
    const result = { files: { ...FILES, '~demo/example-new/a.md': note, [long]: note }, ops: OPS };
    const out = expectRefused(await importResult(dir, result), dir, before);
    expect(out.errors).toContainEqual(expect.objectContaining({ file: long }));
  });
});

describe('trip import without --json: the same exit codes (C9-01)', () => {
  it('an import: exit 0, a summary on stdout, the files written', async () => {
    const dir = dataDir();
    const input = inputFile(JSON.stringify(HAPPY));
    const res = await run(['import', '--at', AT, '--input', input, RESULT, dir]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(res.stdout).not.toBe('');
    expect(readText(dir, 'catalog/roles.json')).toBe(bytesOf(FILES['catalog/roles.json']));
  });

  it('a conflict: exit 1, stderr names the file', async () => {
    const dir = dataDir({ 'catalog/roles.json': { $schema: 'urn:trip:schema:roles' } });
    const input = inputFile(JSON.stringify(HAPPY));
    const res = await run(['import', '--at', AT, '--input', input, RESULT, dir]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('catalog/roles.json');
  });

  it('a usage error: exit 2, not an unknown command', async () => {
    const input = inputFile(JSON.stringify(HAPPY));
    const res = await run(['import', '--at', AT, '--input', input, RESULT, 'demo']);
    expect(res.code).toBe(2);
    expect(res.stderr).not.toBe('');
    expect(res.stderr).not.toMatch(/unknown command/);
  });
});
