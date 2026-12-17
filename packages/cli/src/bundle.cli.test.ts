/**
 * The one-file CLI (plan v0.1 C10; residue C10-06; contract `.ai/reports/c10-contract.md` "Bundle
 * command").
 *
 *   node packages/cli/scripts/bundle.mjs [--outfile <path>]
 *
 * bundles `src/main.ts` with esbuild into one ESM file that needs no `node_modules` beside it.
 * Running `node <outfile> <args>` behaves exactly as the in-process `run(args)`: the same stdout
 * JSON and the same exit code. The file is built once, into a temp dir outside the repo, and every
 * test below runs that copy; `trip validate` and `trip pair` get `--schema-dir`, since a copy elsewhere can't
 * find `schema/` beside itself.
 */
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as cli from './index.js';
import { demoFiles } from './demo.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPT = join(ROOT, 'packages', 'cli', 'scripts', 'bundle.mjs');
const SCHEMA_DIR = join(ROOT, 'schema');

const AT = '2026-11-01T00:00:00Z';
const AT_MS = Date.parse(AT);
const PHONE = '01JC000000000000000000PA01';
const id = (n: number): string => `01JB${String(n).padStart(22, '0')}`;

const DEMO = demoFiles(1, AT_MS);
const UP_PATH = Object.keys(DEMO).find(
  (p) => p.startsWith('~demo/trips/') && p.endsWith('-upcoming.json'),
);
if (UP_PATH === undefined) throw new Error('the demo has no upcoming trip');
const UP = UP_PATH.slice('~demo/trips/'.length, -'.json'.length);

/** A tick op (with its newline) by the synthetic phone. */
const tick = (n: number): string =>
  `${JSON.stringify({
    v: 1,
    id: id(n),
    dev: PHONE,
    actor: '~demo',
    hlc: `2026-10-31T12:00:0${String(n)}.000Z/0000/${PHONE}`,
    target: {
      collection: 'state/ticks',
      key: { trip: UP, item: { type: 'task', id: 'example-task' } },
    },
    field: 'done',
    op: 'set',
    value: true,
  })}\n`;

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A demo data dir with one op file, in a fresh temp dir. */
function dataDir(): string {
  const dir = tempDir('trip-c10-data-');
  const files: Record<string, string> = {};
  for (const [path, doc] of Object.entries(DEMO)) files[path] = `${JSON.stringify(doc, null, 2)}\n`;
  files[`~demo/ops/${PHONE}/2026-10.jsonl`] = tick(1) + tick(2);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

// ---------- build the one file once ----------

let outDir = '';
let outfile = '';
let bundled: SpawnSyncReturns<string> | undefined;

beforeAll(() => {
  outDir = tempDir('trip-c10-bundle-');
  outfile = join(outDir, 'trip.mjs');
  bundled = spawnSync(process.execPath, [SCRIPT, '--outfile', outfile], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  });
}, 150_000);

/** Fails the test unless the bundle step succeeded. */
function requireBundle(): void {
  expect(bundled?.status, `${bundled?.stdout ?? ''}${bundled?.stderr ?? ''}`).toBe(0);
  expect(existsSync(outfile)).toBe(true);
}

/** Runs the bundled file from a directory with no node_modules. */
function runBundled(args: string[]): { code: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [outfile, ...args], {
    cwd: outDir,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

// ---------- tests ----------

describe('scripts/bundle.mjs --outfile (C10-06)', () => {
  it('exits 0 and writes the outfile', () => {
    requireBundle();
    expect(statSync(outfile).isFile()).toBe(true);
    expect(statSync(outfile).size).toBeGreaterThan(0);
  });

  it('writes one file: nothing else lands beside it', () => {
    requireBundle();
    expect(readdirSync(outDir)).toEqual(['trip.mjs']);
  });

  it('prints the outfile path', () => {
    requireBundle();
    expect(bundled?.stdout ?? '').toContain(outfile);
  });

  it('the file imports no @trip/ package (they are bundled in)', () => {
    requireBundle();
    expect(readFileSync(outfile, 'utf8')).not.toMatch(/from\s*["']@trip\//);
  });
});

describe('node trip.mjs behaves as the in-process run (C10-06)', () => {
  it('build --json: the same exit code and JSON (out aside), and the same bundle bytes', async () => {
    requireBundle();
    const dir = dataDir();
    const outA = join(tempDir('trip-c10-a-'), 'bundle.json');
    const outB = join(tempDir('trip-c10-b-'), 'bundle.json');
    const inProcess = await run(['build', '--json', '--at', AT, '--out', outA, dir]);
    const bundledRun = runBundled(['build', '--json', '--at', AT, '--out', outB, dir]);
    expect(inProcess.code, inProcess.stdout).toBe(0);
    expect(bundledRun.code, bundledRun.stdout + bundledRun.stderr).toBe(inProcess.code);
    const a = JSON.parse(inProcess.stdout) as Record<string, unknown>;
    const b = JSON.parse(bundledRun.stdout) as Record<string, unknown>;
    expect(a['out']).toBe(outA);
    expect(b['out']).toBe(outB);
    expect({ ...b, out: null }).toEqual({ ...a, out: null });
    expect(readFileSync(outB, 'utf8')).toBe(readFileSync(outA, 'utf8'));
  });

  it('apply-ops --json --at: the same exit code and stdout', async () => {
    requireBundle();
    const dir = dataDir();
    const args = ['apply-ops', '--json', '--at', AT, dir];
    const inProcess = await run(args);
    const bundledRun = runBundled(args);
    expect(inProcess.code, inProcess.stdout).toBe(0);
    expect(bundledRun.code, bundledRun.stderr).toBe(inProcess.code);
    expect(bundledRun.stdout).toBe(inProcess.stdout);
  });

  it('validate --json --schema-dir <repo>/schema: the same exit code and stdout', async () => {
    requireBundle();
    const dir = dataDir();
    const args = ['validate', '--json', '--schema-dir', SCHEMA_DIR, '--at', AT, dir];
    const inProcess = await run(args);
    const bundledRun = runBundled(args);
    expect(inProcess.code, inProcess.stdout).toBe(0);
    expect(bundledRun.code, bundledRun.stderr).toBe(inProcess.code);
    expect(bundledRun.stdout).toBe(inProcess.stdout);
  });

  it('pair --json --schema-dir <repo>/schema: a join code from the copy away from the repo (C21 F5)', () => {
    requireBundle();
    const configDir = tempDir('trip-c21-pair-');
    const res = runBundled([
      'pair',
      '--json',
      '--config-dir',
      configDir,
      '--schema-dir',
      SCHEMA_DIR,
    ]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(Object.keys(JSON.parse(res.stdout) as object).sort()).toEqual(['joinCode', 'v']);
  });

  it('a usage error (build demo): the same exit 2 and stdout', async () => {
    requireBundle();
    const args = ['build', '--json', '--at', AT, 'demo'];
    const inProcess = await run(args);
    const bundledRun = runBundled(args);
    expect(inProcess.code).toBe(2);
    expect(inProcess.stdout).not.toContain('unknown-command');
    expect(bundledRun.code).toBe(2);
    expect(bundledRun.stdout).toBe(inProcess.stdout);
  });
});
