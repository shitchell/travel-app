/**
 * The fold-and-build harness (plan v0.1 C11; residue C11-10, R4-09; C14 reuses it; moved into
 * `trip-drive` by C12 for the journey runner's `fold` step): what CI's
 * committing job does to a data repo, run against the GitHub mock.
 *
 * 1. Every named file on the mock's `main` is copied into a scratch data dir.
 * 2. Face A runs in-process: `trip apply-ops --json --write` folds the op files, then
 *    `trip build --json --out <scratch>/bundle.json --apply-ops <its output>` assembles the bundle,
 *    carrying the fold's skipped machine-op count (C15).
 * 3. The files the fold changed are seeded back on `main`, and `bundle.json` on `bundle`
 *    (DESIGN §11.4), so the app's next start reads the new bundle.
 *
 * The mock can't list a branch, so the caller names the paths on `main` (the fixture's, each
 * flushed op file, and what earlier folds wrote); `foldAndBuild` returns the paths it wrote.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { run } from '@trip/cli';

/** The bundle's path on its branch (residue C10-05: an orphan commit holding only it). */
export const BUNDLE_PATH = 'bundle.json';

/** What the harness needs of C2's mock (`@trip/mocks`' `GitHubMock`). */
export interface MockRepo {
  seed(branch: string, path: string, content: string | Uint8Array): Promise<string>;
  file(branch: string, path: string): { text: string; sha: string } | undefined;
}

export interface FoldBuildOptions {
  mock: MockRepo;
  /** The paths on `branch` to fold (data-dir paths, `/`-separated). */
  paths: Iterable<string>;
  /** The fold's and the build's clock; default now. */
  at?: Date;
  branch?: string;
  bundleBranch?: string;
}

export interface FoldBuildResult {
  /** The data-dir paths the fold wrote back on `branch`. */
  changed: string[];
  /** `trip apply-ops --json`'s output. */
  applyOps: { ok: boolean; users: Record<string, { changed: string[] }> };
  /** `trip build --json`'s output. */
  build: { ok: boolean; version: string; bytes: number };
  /** The bytes seeded as `bundle.json` on the bundle branch. */
  bundleText: string;
  bundle: {
    format: number;
    version: string;
    files: Record<string, unknown>;
    overlays: Record<
      string,
      { foldedThrough: Record<string, string>; tail: Record<string, unknown> }
    >;
  };
}

/** Every file under `dir`, keyed by its `/`-separated path relative to `dir`. */
export function readDataDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const abs = join(dir, rel);
    if (!statSync(abs).isFile()) continue;
    out[rel.split(sep).join('/')] = readFileSync(abs, 'utf8');
  }
  return out;
}

/** Seeds each file on `branch` and returns the paths seeded. */
export async function seedFiles(
  mock: MockRepo,
  branch: string,
  files: Record<string, string>,
): Promise<string[]> {
  const paths = Object.keys(files).sort();
  for (const path of paths) await mock.seed(branch, path, files[path] ?? '');
  return paths;
}

async function trip(argv: string[]): Promise<unknown> {
  const res = await run(argv);
  if (res.code !== 0) {
    throw new Error(
      `trip ${argv.join(' ')} exited ${String(res.code)}:\n${res.stdout}${res.stderr}`,
    );
  }
  return JSON.parse(res.stdout) as unknown;
}

/** Folds the named files on `main` and publishes the new bundle, as CI would. */
export async function foldAndBuild(opts: FoldBuildOptions): Promise<FoldBuildResult> {
  const branch = opts.branch ?? 'main';
  const bundleBranch = opts.bundleBranch ?? 'bundle';
  const at = (opts.at ?? new Date()).toISOString();
  const scratch = mkdtempSync(join(tmpdir(), 'trip-fold-build-'));
  try {
    const data = join(scratch, 'data');
    mkdirSync(data);
    for (const path of new Set(opts.paths)) {
      const file = opts.mock.file(branch, path);
      if (file === undefined) continue;
      const abs = join(data, ...path.split('/'));
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, file.text);
    }

    const applyOps = (await trip([
      'apply-ops',
      '--json',
      '--write',
      '--at',
      at,
      data,
    ])) as FoldBuildResult['applyOps'];
    const changed = Object.values(applyOps.users)
      .flatMap((u) => u.changed)
      .sort();
    for (const path of changed) {
      await opts.mock.seed(branch, path, readFileSync(join(data, ...path.split('/')), 'utf8'));
    }

    const applyOpsFile = join(scratch, 'apply-ops.json');
    writeFileSync(applyOpsFile, JSON.stringify(applyOps));
    const out = join(scratch, BUNDLE_PATH);
    const build = (await trip([
      'build',
      '--json',
      '--out',
      out,
      '--at',
      at,
      '--apply-ops',
      applyOpsFile,
      data,
    ])) as FoldBuildResult['build'];
    const bundleText = readFileSync(out, 'utf8');
    await opts.mock.seed(bundleBranch, BUNDLE_PATH, bundleText);
    return {
      changed,
      applyOps,
      build,
      bundleText,
      bundle: JSON.parse(bundleText) as FoldBuildResult['bundle'],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
