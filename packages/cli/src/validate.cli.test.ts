/**
 * Face A: `trip validate` (plan v0.1 C1; design:D3, design:D74, design:D75, design:D98).
 *
 *   trip validate [--json] [--schema-dir <dir>] [--only dialect|data] [--seed N] [--at <iso>] <target>
 *
 * `<target>` is `demo` (C0's dataset projected into data files by `demoFiles`, residue R3-04,
 * R4-19) or a data directory. Two checks, in order: the restricted-dialect lint over every schema
 * in the schema dir (DESIGN §10.1; R3-02, R3-03), which stops the command when it finds anything;
 * then each `*.json` data file against the schema whose `$id` is the file's `$schema` (R3-01).
 * Unknown record fields warn, `x-` fields don't (DESIGN §2.1). Exit 0 clean, 1 on any error,
 * 2 on a usage error.
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as cli from './index.js';
import * as demo from './demo.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

/** R3-04's projection. Read off the module so this file compiles before it exists. */
type DemoFiles = (seed: number, atMs: number) => Record<string, unknown>;
const demoFiles: DemoFiles = (seed, atMs) => {
  const fn = (demo as unknown as { demoFiles?: DemoFiles }).demoFiles;
  if (typeof fn !== 'function') throw new Error('./demo.js does not export demoFiles yet');
  return fn(seed, atMs);
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');
const valid = (name: string): string => join(FIXTURES, 'valid', name);
const invalid = (name: string): string => join(FIXTURES, 'invalid', name);
const dialect = (name: string): string => join(FIXTURES, 'schema-dialect', name);

const AT = '2026-03-01T12:00:00Z';
const TRIP_FILE = '~demo/trips/2026-11-harbor-visit.json';
const TRIP = '/2026-11-harbor-visit';

interface Finding {
  check: 'dialect' | 'data';
  file: string;
  path: string;
  message: string;
  code?: string;
}
interface Report {
  ok: boolean;
  errors: Finding[];
  warnings: Finding[];
}

async function validate(...args: string[]): Promise<{ code: number; report: Report }> {
  const res = await run(['validate', '--json', ...args]);
  let report: Report;
  try {
    report = JSON.parse(res.stdout) as Report;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, report };
}

function expectFindingShape(f: Finding): void {
  expect(['dialect', 'data']).toContain(f.check);
  expect(typeof f.file).toBe('string');
  expect(typeof f.path).toBe('string');
  expect(f.path === '' || f.path.startsWith('/'), `pointer ${f.path}`).toBe(true);
  expect(typeof f.message).toBe('string');
  expect(f.message.length).toBeGreaterThan(0);
}

function expectClean(code: number, report: Report): void {
  expect(report.errors, JSON.stringify(report.errors)).toEqual([]);
  expect(report.ok).toBe(true);
  expect(code).toBe(0);
}

describe('trip validate demo', () => {
  it('exits 0 with ok, no errors and no warnings', async () => {
    const { code, report } = await validate('demo');
    expectClean(code, report);
    expect(report.warnings).toEqual([]);
  });

  it.each([
    ['1', AT],
    ['7', '2027-03-01T12:00:00Z'],
    ['0', '2028-02-29T00:00:00Z'],
  ])('exits 0 with ok for --seed %s --at %s', async (seed, at) => {
    const { code, report } = await validate('--seed', seed, '--at', at, 'demo');
    expectClean(code, report);
  });

  it('exits 0 without --json too', async () => {
    const res = await run(['validate', 'demo']);
    expect(res.code).toBe(0);
  });
});

describe('demoFiles (R3-04): the demo as data files', () => {
  const atMs = Date.parse(AT);

  it('gives at least one file, each an object whose $schema is a urn:trip:schema id', () => {
    const files = demoFiles(1, atMs);
    expect(Object.keys(files).length).toBeGreaterThan(0);
    for (const [path, doc] of Object.entries(files)) {
      expect(path.endsWith('.json'), path).toBe(true);
      expect(typeof doc, path).toBe('object');
      const id = (doc as Record<string, unknown>)['$schema'];
      expect(String(id), path).toMatch(/^urn:trip:schema:[a-z][a-z0-9-]*$/);
    }
  });

  it("carries the demo's trips, keyed by ID, in trips-schema files", () => {
    const files = Object.values(demoFiles(1, atMs)) as Record<string, unknown>[];
    const trips = files
      .filter((d) => d['$schema'] === 'urn:trip:schema:trips')
      .flatMap((d) => Object.keys(d).filter((k) => k !== '$schema'));
    expect(trips.length).toBeGreaterThanOrEqual(2);
  });

  it('is the same for the same seed and instant', () => {
    expect(demoFiles(3, atMs)).toEqual(demoFiles(3, atMs));
  });

  it('leaves `trip demo --json` in C0 shape (dataset, seed, at, mount, users, trips)', async () => {
    const res = await run(['demo', '--json', '--seed', '1', '--at', AT]);
    expect(res.code).toBe(0);
    const doc = JSON.parse(res.stdout) as Record<string, unknown>;
    expect(Object.keys(doc).sort()).toEqual(['at', 'dataset', 'mount', 'seed', 'trips', 'users']);
  });
});

describe('trip validate <dir>: invalid data (C1 acceptance: a broken fixture fails)', () => {
  it('a trip whose start is not a calendar date: exit 1, a data error at the start field', async () => {
    const { code, report } = await validate(invalid('trip-bad-date'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.errors.length).toBeGreaterThan(0);
    for (const e of report.errors) expectFindingShape(e);
    expect(report.errors).toContainEqual(
      expect.objectContaining({ check: 'data', file: TRIP_FILE, path: `${TRIP}/start` }),
    );
  });

  it('names only the broken file: the valid file beside it has no error', async () => {
    const { report } = await validate(invalid('trip-bad-date'));
    expect(report.errors.length).toBeGreaterThan(0);
    for (const e of report.errors) expect(e.file).toBe(TRIP_FILE);
  });

  it('a trip whose name is a number: exit 1, a data error at the name field', async () => {
    const { code, report } = await validate(invalid('trip-bad-type'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.errors).toContainEqual(
      expect.objectContaining({ check: 'data', file: TRIP_FILE, path: `${TRIP}/name` }),
    );
  });

  it('a trip missing its start: exit 1, a data error at the record or its start', async () => {
    const { code, report } = await validate(invalid('trip-missing-start'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    const hit = report.errors.find(
      (e) =>
        e.check === 'data' &&
        e.file === TRIP_FILE &&
        (e.path === TRIP || e.path === `${TRIP}/start`),
    );
    expect(hit, JSON.stringify(report.errors)).toBeDefined();
    expect(hit?.message).toMatch(/start/);
  });

  it('a file with no $schema: exit 1, a data error at the document root naming $schema', async () => {
    const { code, report } = await validate(invalid('missing-schema'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    const hit = report.errors.find((e) => e.check === 'data' && e.file === TRIP_FILE);
    expect(hit, JSON.stringify(report.errors)).toBeDefined();
    expect(hit?.path).toBe('');
    expect(hit?.message).toContain('$schema');
  });

  it('a file whose $schema is no known $id: exit 1, a data error at /$schema naming the id', async () => {
    const { code, report } = await validate(invalid('unknown-schema'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    const hit = report.errors.find((e) => e.check === 'data' && e.file === TRIP_FILE);
    expect(hit, JSON.stringify(report.errors)).toBeDefined();
    expect(hit?.path).toBe('/$schema');
    expect(hit?.message).toContain('urn:trip:schema:no-such-collection');
  });

  it.each([
    ['fit-out-of-range', 'catalog/relations.json', '/alt.cord-lengths/fit'],
    ['strength-unknown', '~demo/relations.json', '/requires.phone-18w/strength'],
    ['capability-target-bad-threshold', '~demo/relations.json', '/requires.laptop-65w/to/min'],
  ])('%s: exit 1, a data error at %s', async (name, file, pointer) => {
    const { code, report } = await validate(invalid(name));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    const hit = report.errors.find(
      (e) => e.check === 'data' && e.file === file && e.path === pointer,
    );
    expect(hit, JSON.stringify(report.errors)).toBeDefined();
  });

  it('a required trip field set to null (start): exit 1, a data error at the start field', async () => {
    const { code, report } = await validate(invalid('trip-null-start'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.errors).toContainEqual(
      expect.objectContaining({ check: 'data', file: TRIP_FILE, path: `${TRIP}/start` }),
    );
    // bagging: null beside it is allowed (DESIGN §8: null deletes the key).
    expect(report.errors.some((e) => e.path === `${TRIP}/bagging`)).toBe(false);
  });

  it('exits 1 without --json too', async () => {
    const res = await run(['validate', invalid('trip-bad-date')]);
    expect(res.code).toBe(1);
  });
});

describe('trip validate <dir>: the phase 3 shapes are accepted (DESIGN §21 phase 1; D-07)', () => {
  it.each(['provides', 'capability-target', 'set', 'fit', 'strength', 'environment-when'])(
    'accepts tests/fixtures/valid/%s with exit 0',
    async (shape) => {
      const { code, report } = await validate(valid(shape));
      expectClean(code, report);
      // Records keep unknown fields, so only the warnings show the shape is declared.
      expect(report.warnings, JSON.stringify(report.warnings)).toEqual([]);
    },
  );
});

describe('trip validate <dir>: shapes DESIGN gives (§8, §2.1, §15.2, §15.5)', () => {
  it.each([
    ['null-deletes', 'null on an optional trip or preset field (§8: null deletes the key)'],
    ['vocab-list', 'a vocabulary DESIGN does not shape given as a list of strings'],
    ['view-params', "a View's params and sections (§15.2)"],
    ['trip-settings', 'settings and profiles on a trip and a preset (§15.5)'],
  ])('accepts tests/fixtures/valid/%s (%s), exit 0, no warnings', async (name) => {
    const { code, report } = await validate(valid(name));
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toEqual([]);
  });
});

describe('trip validate <dir>: unknown fields (DESIGN §2.1, design:D3)', () => {
  it('an unknown record field is a data warning at its pointer, and exit stays 0', async () => {
    const { code, report } = await validate(valid('trip-unknown-field'));
    expectClean(code, report);
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ check: 'data', file: TRIP_FILE, path: `${TRIP}/mood` }),
    );
    for (const w of report.warnings) expectFindingShape(w);
  });

  it('an x- field gives no warning', async () => {
    const { code, report } = await validate(valid('trip-x-field'));
    expectClean(code, report);
    expect(report.warnings).toEqual([]);
  });
});

describe('trip validate <dir>: what is read', () => {
  it('skips .jsonl and non-JSON files (C1), finding the nested .json file', async () => {
    const { code, report } = await validate(valid('skipped-files'));
    expectClean(code, report);
    expect(report.warnings).toEqual([]);
  });

  it('reads nested directories: a broken file two levels down is found', async () => {
    const { report } = await validate(invalid('trip-bad-date'));
    expect(report.errors.some((e) => e.file === TRIP_FILE)).toBe(true);
  });
});

/** A throwaway directory for one test; removed afterwards. */
function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'trip-validate-'));
  return fn(dir).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

describe('trip validate <dir>: a target with no data files is an error', () => {
  it('an empty directory: exit 1, a data error saying no data files were found', () =>
    withTempDir(async (dir) => {
      const { code, report } = await validate(dir);
      expect(code).toBe(1);
      expect(report.ok).toBe(false);
      expect(report.errors).toHaveLength(1);
      expectFindingShape(report.errors[0] as Finding);
      expect(report.errors[0]?.check).toBe('data');
      expect(report.errors[0]?.message).toMatch(/no data files were found/);
    }));

  it('a directory holding only skipped files (.jsonl, .md): exit 1', () =>
    withTempDir(async (dir) => {
      mkdirSync(join(dir, 'ops'));
      writeFileSync(join(dir, 'ops', '2026-11.jsonl'), '{}\n');
      writeFileSync(join(dir, 'README.md'), '# notes\n');
      const { code, report } = await validate(dir);
      expect(code).toBe(1);
      expect(report.errors.map((e) => e.message).join('\n')).toMatch(/no data files were found/);
    }));

  it('exits 1 without --json too', () =>
    withTempDir(async (dir) => {
      const res = await run(['validate', dir]);
      expect(res.code).toBe(1);
    }));
});

describe('trip validate <dir>: symlinks are reported, not followed', () => {
  const brokenTrip = join(invalid('trip-bad-date'), TRIP_FILE);

  it('a symlinked data file: exit 1, an error naming the link', () =>
    withTempDir(async (dir) => {
      const data = join(dir, 'data');
      mkdirSync(data);
      copyFileSync(join(valid('trip-x-field'), TRIP_FILE), join(data, 'ok.json'));
      symlinkSync(brokenTrip, join(data, 'linked.json'));
      const { code, report } = await validate(data);
      expect(code).toBe(1);
      expect(report.ok).toBe(false);
      const hit = report.errors.find((e) => e.file === 'linked.json');
      expect(hit, JSON.stringify(report.errors)).toBeDefined();
      expect(hit?.message).toMatch(/symlink/);
      // Not followed: the broken trip behind the link gives no error of its own.
      expect(report.errors.some((e) => e.path.endsWith('/start'))).toBe(false);
    }));

  it('a symlinked directory: exit 1, an error naming the link', () =>
    withTempDir(async (dir) => {
      const data = join(dir, 'data');
      mkdirSync(data);
      copyFileSync(join(valid('trip-x-field'), TRIP_FILE), join(data, 'ok.json'));
      symlinkSync(dirname(brokenTrip), join(data, 'more'));
      const { code, report } = await validate(data);
      expect(code).toBe(1);
      const hit = report.errors.find((e) => e.file === 'more');
      expect(hit, JSON.stringify(report.errors)).toBeDefined();
      expect(hit?.message).toMatch(/symlink/);
    }));
});

describe('trip validate --file <path>: one file (the fast-feedback hook)', () => {
  const validFile = join(valid('trip-x-field'), TRIP_FILE);
  const invalidFile = join(invalid('trip-bad-date'), TRIP_FILE);

  it('a valid data file: exit 0, ok, no errors', async () => {
    const { code, report } = await validate('--file', validFile);
    expectClean(code, report);
    expect(report.warnings).toEqual([]);
  });

  it('an invalid data file: exit 1, a data error at the field, naming the file', async () => {
    const { code, report } = await validate('--file', invalidFile);
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.errors).toContainEqual(
      expect.objectContaining({ check: 'data', file: invalidFile, path: `${TRIP}/start` }),
    );
  });

  it('an invalid data file without --json: exit 1 and the finding on stdout', async () => {
    const res = await run(['validate', '--file', invalidFile]);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain(`${TRIP}/start`);
  });

  it.each([
    ['package.json', join(ROOT, 'package.json')],
    ['tsconfig.json', join(ROOT, 'tsconfig.json')],
    ['a schema (its $schema is the meta-schema)', join(ROOT, 'schema', 'trips.json')],
  ])('%s is not a trip data file: exit 0, nothing on stdout', async (_label, path) => {
    for (const args of [
      ['--file', path],
      ['--json', '--file', path],
    ]) {
      const res = await run(['validate', ...args]);
      expect(res.code, res.stdout + res.stderr).toBe(0);
      expect(res.stdout).toBe('');
    }
  });

  it('a .yaml or .yml file: exit 0, nothing on stdout (C1 reads no YAML)', () =>
    withTempDir(async (dir) => {
      for (const name of ['a.yaml', 'b.yml']) {
        writeFileSync(join(dir, name), '$schema: urn:trip:schema:trips\n');
        const res = await run(['validate', '--file', join(dir, name)]);
        expect(res.code).toBe(0);
        expect(res.stdout).toBe('');
      }
    }));

  it('a trip data file that is not JSON: exit 1', () =>
    withTempDir(async (dir) => {
      const path = join(dir, 'trips.json');
      writeFileSync(path, '{ "$schema": "urn:trip:schema:trips", ');
      const { code, report } = await validate('--file', path);
      expect(code).toBe(1);
      expect(report.errors.some((e) => e.file === path && e.check === 'data')).toBe(true);
    }));

  it('runs the dialect check first: a bad schema dir stops it with dialect errors', async () => {
    const { code, report } = await validate(
      '--schema-dir',
      dialect('dynamic-ref'),
      '--file',
      validFile,
    );
    expect(code).toBe(1);
    expect(report.errors.length).toBeGreaterThan(0);
    for (const e of report.errors) expect(e.check).toBe('dialect');
  });

  it.each([
    ['--file with no value', ['--file']],
    ['--file and a target', ['--file', validFile, 'demo']],
    ['--file naming no file', ['--file', join(FIXTURES, 'no-such-file.json')]],
    // A dialect-only run checks no data file, so naming one is a usage error, not a pass.
    ['--file with --only dialect', ['--only', 'dialect', '--file', invalidFile]],
    ['--only dialect after --file', ['--file', invalidFile, '--only', 'dialect']],
  ])('%s: exit 2', async (_label, args) => {
    const res = await run(['validate', '--json', ...args]);
    expect(res.code).toBe(2);
    const doc = JSON.parse(res.stdout) as { error?: { code?: unknown } };
    expect(typeof doc.error?.code).toBe('string');
  });
});

describe('trip validate --only dialect: the restricted-dialect lint (DESIGN §10.1)', () => {
  it.each([
    ['dynamic-ref', '/properties/child/$dynamicRef'],
    ['dynamic-anchor', '/$defs/node/$dynamicAnchor'],
    ['unknown-keyword', '/properties/start/sortOrder'],
    ['bad-format', '/properties/contact/format'],
    ['external-ref', '/properties/x/$ref'],
    ['bad-value', '/properties/name/type'],
  ])('%s: exit 1, a dialect error at %s', async (name, pointer) => {
    const { code, report } = await validate('--only', 'dialect', '--schema-dir', dialect(name));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    for (const e of report.errors) expectFindingShape(e);
    expect(report.errors).toEqual([
      expect.objectContaining({ check: 'dialect', file: 'example.json', path: pointer }),
    ]);
  });

  it('ok-dialect (x-ref, x-visibility, keyword-named properties): exit 0, no findings', async () => {
    const { code, report } = await validate(
      '--only',
      'dialect',
      '--schema-dir',
      dialect('ok-dialect'),
    );
    expectClean(code, report);
    expect(report.warnings).toEqual([]);
  });

  it('exits 1 without --json too', async () => {
    const res = await run([
      'validate',
      '--only',
      'dialect',
      '--schema-dir',
      dialect('dynamic-ref'),
    ]);
    expect(res.code).toBe(1);
  });
});

describe('trip validate: check order', () => {
  it('a dialect error stops the command before the data check', async () => {
    const { code, report } = await validate(
      '--schema-dir',
      dialect('dynamic-ref'),
      valid('trip-x-field'),
    );
    expect(code).toBe(1);
    expect(report.errors.length).toBeGreaterThan(0);
    for (const e of report.errors) expect(e.check).toBe('dialect');
  });

  it('--only data skips the dialect check', async () => {
    const { code, report } = await validate(
      '--only',
      'data',
      '--schema-dir',
      dialect('dynamic-ref'),
      valid('trip-x-field'),
    );
    // The dir's only schema is urn:trip:schema:example, so the trip file's $schema is unknown.
    expect(code).toBe(1);
    expect(report.errors.length).toBeGreaterThan(0);
    for (const e of report.errors) expect(e.check).toBe('data');
  });
});

describe("the repo's own schema/", () => {
  const dir = join(ROOT, 'schema');
  const files = (): string[] => readdirSync(dir).filter((f) => f.endsWith('.json'));

  it('passes the dialect check: `trip validate --only dialect` exits 0', async () => {
    const { code, report } = await validate('--only', 'dialect');
    expectClean(code, report);
  });

  it('holds the schemas the fixtures and the demo name (trips, roles, models, relations)', () => {
    const names = files().map((f) => basename(f, '.json'));
    for (const n of ['trips', 'roles', 'models', 'relations']) expect(names).toContain(n);
  });

  it('gives each schema the 2020-12 $schema and $id urn:trip:schema:<file base name>', () => {
    expect(files().length).toBeGreaterThan(0);
    for (const f of files()) {
      const doc = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>;
      expect(doc['$schema'], f).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(doc['$id'], f).toBe(`urn:trip:schema:${basename(f, '.json')}`);
    }
  });
});

describe('trip validate: usage errors exit 2', () => {
  it.each([
    ['an unknown option', ['--nope', 'demo']],
    ['no target (and not --only dialect)', []],
    ['no target with --only data', ['--only', 'data']],
    ['a bad --only value', ['--only', 'schema', 'demo']],
    ['--only with no value', ['demo', '--only']],
    ['--schema-dir with no value', ['demo', '--schema-dir']],
    ['a bad --seed', ['--seed', 'seven', 'demo']],
    ['a bad --at', ['--at', 'not-a-date', 'demo']],
  ])('%s', async (_label, args) => {
    const res = await run(['validate', '--json', ...args]);
    expect(res.code).toBe(2);
    const doc = JSON.parse(res.stdout) as { error?: { code?: unknown; message?: unknown } };
    expect(typeof doc.error?.code).toBe('string');
    // `validate` is a known command: the usage error is about its arguments.
    expect(doc.error?.code).not.toBe('unknown-command');
    expect(typeof doc.error?.message).toBe('string');
  });

  it.each([
    ['an unknown option', ['--nope', 'demo']],
    ['a bad --only value', ['--only', 'schema', 'demo']],
    ['a bad --seed', ['--seed', 'seven', 'demo']],
  ])('%s is a bad-option error, as in trip demo', async (_label, args) => {
    const res = await run(['validate', '--json', ...args]);
    expect(res.code).toBe(2);
    expect((JSON.parse(res.stdout) as { error?: { code?: unknown } }).error?.code).toBe(
      'bad-option',
    );
  });

  it('an unknown option without --json: exit 2 and a message on stderr naming the option', async () => {
    const res = await run(['validate', '--nope', 'demo']);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('--nope');
    expect(res.stderr).not.toMatch(/unknown command/);
  });
});

// ---------- C23b: `trip validate` reads the settings registry (DESIGN-v25 §15.5; the queued v0.1 defect) ----------
//
// A `settings`-schema file's keys are the registry's (core-plugins' built-in fragments, e.g.
// `defaults/settings/ui.json`), not the schema's properties. L2 hypothesis H7 (`.l2/gaps.md`): a
// registered key gives no warning; an unknown key gives exactly one warning, naming the key and
// saying "unknown"; a wrong type or a level the key doesn't allow is a warning too (exit 0). The
// data dir is the synthetic demo plus the files under test.

const SETTINGS = 'urn:trip:schema:settings';
const USER_SETTINGS = '~demo/settings/user.json';

function demoDir(extra: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c23b-'));
  const files = { ...demoFiles(1, Date.parse(AT)), ...extra };
  for (const [path, value] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${JSON.stringify(value, null, 2)}\n`);
  }
  return dir;
}

async function validateWith(
  extra: Record<string, unknown>,
  ...flags: string[]
): Promise<{ code: number; report: Report }> {
  const dir = demoDir(extra);
  try {
    return await validate(...flags, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const mentions = (f: Finding, key: string): boolean =>
  f.path.includes(key) || f.message.includes(key);
const saysUnknown = (f: Finding & { code?: string }): boolean =>
  /unknown/i.test(f.message) || /unknown/i.test(f.code ?? '');

describe('trip validate: a user settings file is checked against the settings registry (C23b)', () => {
  it('setting ui.rating_steppers (a registered key): exit 0, no warning', async () => {
    const { code, report } = await validateWith({
      [USER_SETTINGS]: { $schema: SETTINGS, v: 1, 'ui.rating_steppers': true },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toEqual([]);
  });

  it('with ui.no_such_key beside it: exactly one warning, "unknown", naming ui.no_such_key', async () => {
    const { code, report } = await validateWith({
      [USER_SETTINGS]: {
        $schema: SETTINGS,
        v: 1,
        'ui.rating_steppers': true,
        'ui.no_such_key': 1,
      },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    const [w] = report.warnings;
    if (w === undefined) throw new Error('no warning');
    expectFindingShape(w);
    expect(mentions(w, 'ui.no_such_key'), JSON.stringify(w)).toBe(true);
    expect(saysUnknown(w), JSON.stringify(w)).toBe(true);
    expect(w.file).toBe(USER_SETTINGS);
  });

  it('a catalog settings file is checked the same way: one unknown warning, none for the known key', async () => {
    const { code, report } = await validateWith({
      'catalog/settings/ui.json': { $schema: SETTINGS, 'ui.tab_cap': 5, 'ui.no_such_key': 'x' },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    expect(mentions(report.warnings[0] as Finding, 'ui.no_such_key')).toBe(true);
  });

  it('a registered key of the wrong type: a warning naming it, exit 0', async () => {
    const { code, report } = await validateWith({
      [USER_SETTINGS]: { $schema: SETTINGS, 'ui.rating_steppers': 'yes' },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    expect(mentions(report.warnings[0] as Finding, 'ui.rating_steppers')).toBe(true);
  });

  it('a key whose levels exclude user (a theme token) in the user file: a warning naming it', async () => {
    const { code, report } = await validateWith({
      [USER_SETTINGS]: { $schema: SETTINGS, 'theme.color.surface': { light: '#fff' } },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    expect(mentions(report.warnings[0] as Finding, 'theme.color.surface')).toBe(true);
  });

  it('a profile the user selects may only set keys the user level allows: a warning naming key and profile', async () => {
    const { code, report } = await validateWith({
      [USER_SETTINGS]: { $schema: SETTINGS, 'ui.profiles': ['desk'] },
      'catalog/profiles/desk.json': {
        $schema: 'urn:trip:schema:profiles',
        desk: { settings: { 'ui.tab_cap': 3, 'theme.color.surface': { light: '#eee' } } },
      },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    const w = report.warnings[0] as Finding;
    expect(mentions(w, 'theme.color.surface'), JSON.stringify(w)).toBe(true);
    expect(w.message, JSON.stringify(w)).toContain('desk');
  });

  // Review SC-3: a scheme or density sets only css-tokens; validate reports its other keys and its
  // refused token values, selected or not, each once, at the key's place in the record.
  it('an unselected scheme setting a non-token key and a refused token value: one warning each, exit 0', async () => {
    const { code, report } = await validateWith({
      'catalog/profiles/demo-scheme.json': {
        $schema: 'urn:trip:schema:profiles',
        'demo-scheme': {
          name: 'Demo scheme',
          kind: 'scheme',
          settings: { 'ui.tab_cap': 3 },
          variants: { dark: { 'theme.color.surface': 'red; }' } },
        },
      },
    });
    expectClean(code, report);
    expect(report.warnings.map((w) => [w.code, w.file, w.path])).toEqual([
      ['not-a-token', 'catalog/profiles/demo-scheme.json', '/demo-scheme/settings/ui.tab_cap'],
      [
        'refused-value',
        'catalog/profiles/demo-scheme.json',
        '/demo-scheme/variants/dark/theme.color.surface',
      ],
    ]);
  });

  it('a selected scheme with a non-token key: the warning is reported once', async () => {
    const { code, report } = await validateWith({
      [USER_SETTINGS]: { $schema: SETTINGS, 'ui.profiles': ['demo-scheme'] },
      'catalog/profiles/demo-scheme.json': {
        $schema: 'urn:trip:schema:profiles',
        'demo-scheme': { name: 'Demo scheme', kind: 'scheme', settings: { 'ui.tab_cap': 3 } },
      },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    expect(report.warnings[0]).toMatchObject({
      code: 'not-a-token',
      path: '/demo-scheme/settings/ui.tab_cap',
    });
  });

  it("a catalog View's param, set in the user settings file, is a registered key: no warning", async () => {
    const { code, report } = await validateWith({
      'catalog/views.json': {
        $schema: 'urn:trip:schema:views',
        near: { source: 'loadout', where: 'true', params: { max_km: 2.5 } },
      },
      [USER_SETTINGS]: { $schema: SETTINGS, 'view.near.max_km': 5.5 },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toEqual([]);
  });

  // C23a S7: the fold takes any view|scorer.<name>.<param> key, so validate is where a stale one
  // (its View, scorer or param gone) shows: one unknown warning naming it.
  it.each([
    ['a View that does not exist', 'view.gone.max_km'],
    ['a param the View does not declare', 'view.near.no_such_param'],
    ['a scorer that does not exist', 'scorer.gone.weight'],
    ['a param the scorer does not declare', 'scorer.fit.no_such_param'],
  ])('a param key naming %s: one unknown warning naming it, exit 0', async (_what, key) => {
    const { code, report } = await validateWith({
      'catalog/views.json': {
        $schema: 'urn:trip:schema:views',
        near: { source: 'loadout', where: 'true', params: { max_km: 2.5 } },
      },
      'catalog/scorers.json': {
        $schema: 'urn:trip:schema:scorers',
        fit: { params: { weight: 1 } },
      },
      [USER_SETTINGS]: {
        $schema: SETTINGS,
        'view.near.max_km': 5.5,
        'scorer.fit.weight': 2,
        [key]: 3,
      },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    const w = report.warnings[0] as Finding;
    expect(mentions(w, key), JSON.stringify(w)).toBe(true);
    expect(saysUnknown(w), JSON.stringify(w)).toBe(true);
    expect(w.file).toBe(USER_SETTINGS);
  });
});

describe('trip validate --file: one settings file is checked against the registry too (C23b)', () => {
  function oneFile(body: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), 'trip-c23b-file-'));
    const file = join(dir, 'user.json');
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
    return file;
  }

  it('ui.rating_steppers: exit 0, no warning', async () => {
    const file = oneFile({ $schema: SETTINGS, v: 1, 'ui.rating_steppers': true });
    try {
      const { code, report } = await validate('--file', file);
      expectClean(code, report);
      expect(report.warnings, JSON.stringify(report.warnings)).toEqual([]);
    } finally {
      rmSync(dirname(file), { recursive: true, force: true });
    }
  });

  it('ui.no_such_key beside it: exactly one unknown warning, naming it', async () => {
    const file = oneFile({ $schema: SETTINGS, 'ui.rating_steppers': true, 'ui.no_such_key': 1 });
    try {
      const { code, report } = await validate('--file', file);
      expectClean(code, report);
      expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
      const w = report.warnings[0] as Finding;
      expect(mentions(w, 'ui.no_such_key')).toBe(true);
      expect(saysUnknown(w)).toBe(true);
    } finally {
      rmSync(dirname(file), { recursive: true, force: true });
    }
  });
});

// C23b review F4, F5, F6: the trip level is checked whole (its settings block and its profiles),
// the target's settings files are key-checked even when the load pass doesn't run, and a catalog
// finding is reported once however many users load it.
describe('trip validate: the trip level and the edges of the settings pass (C23b review)', () => {
  const DEMO = demoFiles(1, Date.parse(AT)) as Record<string, Record<string, unknown>>;
  const TRIP_PATH = Object.keys(DEMO).find((p) => p.startsWith('~demo/trips/'));
  if (TRIP_PATH === undefined) throw new Error('the demo has no trip file');
  const ID = TRIP_PATH.slice('~demo/trips/'.length, -'.json'.length);
  const tripWith = (extra: Record<string, unknown>): Record<string, unknown> => {
    const file = structuredClone(DEMO[TRIP_PATH]) as Record<string, unknown>;
    file[ID] = { ...(file[ID] as Record<string, unknown>), ...extra };
    return file;
  };
  const DEV_PROFILE = {
    'catalog/profiles/dev.json': {
      $schema: 'urn:trip:schema:profiles',
      dev: { settings: { 'theme.color.surface': { light: '#eee' } } },
    },
  };

  it("F6: a profile the trip's profiles list selects may only set trip-level keys: one warning naming key and profile", async () => {
    const { code, report } = await validateWith({
      [TRIP_PATH]: tripWith({ profiles: ['dev'] }),
      ...DEV_PROFILE,
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    const w = report.warnings[0] as Finding;
    expect(mentions(w, 'theme.color.surface'), JSON.stringify(w)).toBe(true);
    expect(w.message, JSON.stringify(w)).toContain('dev');
    expect(w.file).toBe('catalog/profiles/dev.json');
  });

  it("F4: a profile the trip's settings block selects (ui.profiles) is level-checked as trip-selected", async () => {
    const { code, report } = await validateWith({
      [TRIP_PATH]: tripWith({ settings: { 'ui.profiles': ['dev'] } }),
      ...DEV_PROFILE,
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    const w = report.warnings[0] as Finding;
    expect(mentions(w, 'theme.color.surface'), JSON.stringify(w)).toBe(true);
    expect(w.message, JSON.stringify(w)).toContain('dev');
  });

  it('F6: with two users, an unknown key in a catalog settings file warns exactly once', async () => {
    const { code, report } = await validateWith({
      'catalog/settings/ui.json': { $schema: SETTINGS, 'ui.no_such_key': 'x' },
      '~user/settings/user.json': { $schema: SETTINGS, v: 1, 'ui.tab_cap': 5 },
    });
    expectClean(code, report);
    expect(report.warnings, JSON.stringify(report.warnings)).toHaveLength(1);
    expect(mentions(report.warnings[0] as Finding, 'ui.no_such_key')).toBe(true);
  });

  it('F5: a schema error elsewhere still leaves the user settings file key-checked', async () => {
    const { code, report } = await validateWith({
      [TRIP_PATH]: tripWith({ start: 'not a date' }),
      [USER_SETTINGS]: { $schema: SETTINGS, v: 1, 'ui.rating_steppers': true, 'ui.no_such_key': 1 },
    });
    expect(code).toBe(1);
    expect(report.errors.length, JSON.stringify(report.errors)).toBeGreaterThan(0);
    const unknown = report.warnings.filter((w) => mentions(w, 'ui.no_such_key'));
    expect(unknown, JSON.stringify(report.warnings)).toHaveLength(1);
    expect(report.warnings.filter((w) => mentions(w, 'ui.rating_steppers'))).toEqual([]);
  });
});
