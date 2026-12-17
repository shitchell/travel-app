/**
 * The device suite's server and data (residue C11-03, C11-10): `serveApp` on a fixed port with
 * the test build, the journeys' synthetic fixture seeded on the mock's `main`, and a first bundle
 * built and seeded on `bundle`, as `tests/e2e/support/app.ts` and `fold-build.ts` do (mirrored
 * here in plain JS, which Node runs as is, through the packages' built `dist`).
 *
 * The build served is `TRIP_DEVICE_BUILD` when set (`scripts/test-device`'s push build, C22c-09),
 * else the shared `packages/app/dist-test/`.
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
import { fileURLToPath } from 'node:url';
import { run } from '@trip/cli';
import { serveApp } from '@trip/trip-drive';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TEST_BUILD =
  process.env['TRIP_DEVICE_BUILD'] || join(ROOT, 'packages', 'app', 'dist-test');
export const FIXTURE_DIR = join(ROOT, 'tests', 'e2e', 'fixtures', 'data');

export const OWNER = 'demo-owner';
export const REPO = 'demo-data';
export const USER = '~demo';
export const TOKEN = 'synthetic-token-c11';
export const TRIP = '2026-11-harbor-visit';
export const TRIP_NAME = 'Harbor visit';

function readDataDir(dir) {
  const out = {};
  for (const rel of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const abs = join(dir, rel);
    if (!statSync(abs).isFile()) continue;
    out[rel.split(sep).join('/')] = readFileSync(abs, 'utf8');
  }
  return out;
}

async function trip(argv) {
  const res = await run(argv);
  if (res.code !== 0) {
    throw new Error(
      `trip ${argv.join(' ')} exited ${String(res.code)}:\n${res.stdout}${res.stderr}`,
    );
  }
  return JSON.parse(res.stdout);
}

/** Folds the named files on `main` and seeds the built bundle on `bundle`, as CI would. */
async function foldAndBuild(mock, paths) {
  const at = new Date().toISOString();
  const scratch = mkdtempSync(join(tmpdir(), 'trip-device-fold-'));
  try {
    const data = join(scratch, 'data');
    mkdirSync(data);
    for (const path of new Set(paths)) {
      const file = mock.file('main', path);
      if (file === undefined) continue;
      const abs = join(data, ...path.split('/'));
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, file.text);
    }
    const applyOps = await trip(['apply-ops', '--json', '--write', '--at', at, data]);
    const changed = Object.values(applyOps.users)
      .flatMap((u) => u.changed)
      .sort();
    for (const path of changed) {
      await mock.seed('main', path, readFileSync(join(data, ...path.split('/')), 'utf8'));
    }
    const out = join(scratch, 'bundle.json');
    const build = await trip(['build', '--json', '--out', out, '--at', at, data]);
    await mock.seed('bundle', 'bundle.json', readFileSync(out, 'utf8'));
    return { changed, build };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Starts the server on `port` and seeds the fixture and a first bundle. */
export async function startServer(port) {
  const served = await serveApp({ dir: TEST_BUILD, port, owner: OWNER, repo: REPO });
  const files = readDataDir(FIXTURE_DIR);
  const paths = Object.keys(files).sort();
  for (const path of paths) await served.mock.seed('main', path, files[path] ?? '');
  const first = await foldAndBuild(served.mock, paths);
  return { served, firstBundle: first.build };
}

/** The tick intent the journeys use: `state/ticks` `done` set on one task of the fixture trip. */
export function tickIntent(task, value = true) {
  return {
    target: { collection: 'state/ticks', key: { trip: TRIP, item: { type: 'task', id: task } } },
    field: 'done',
    op: 'set',
    value,
  };
}
