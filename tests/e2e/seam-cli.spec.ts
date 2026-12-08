/**
 * Face A from the worktree root and the bridge's build flag (plan v0.1 C0; design:D196;
 * BUILD-v2 5.2: the bridge is compiled only into test builds; residue R4-02 for `--at`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { bridgeMarker } from './support/drive.js';
import { ROOT, spawnRoot } from './support/spawn.js';

/** Every file under a directory, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

function filesWith(dir: string, marker: string): string[] {
  return filesUnder(dir).filter((f) => readFileSync(f).includes(marker));
}

test.describe('trip demo from the root', () => {
  test.setTimeout(300_000);

  test('pnpm exec trip demo --json --seed 1 --at 2026-03-01T12:00:00Z exits 0 and parses with >= 2 trips', async () => {
    const built = await spawnRoot('pnpm', ['run', 'build'], 240_000);
    expect(built.code, built.stderr).toBe(0);
    const res = await spawnRoot('pnpm', [
      'exec',
      'trip',
      'demo',
      '--json',
      '--seed',
      '1',
      '--at',
      '2026-03-01T12:00:00Z',
    ]);
    expect(res.code, res.stderr).toBe(0);
    const doc = JSON.parse(res.stdout) as { dataset: string; trips: unknown[] };
    expect(doc.dataset).toBe('demo');
    expect(doc.trips.length).toBeGreaterThanOrEqual(2);
  });
});

test.describe('build flag', () => {
  test.setTimeout(300_000);

  test('build flag: the test build carries the bridge marker, the production build does not', async () => {
    const marker = bridgeMarker();
    const testBuild = await spawnRoot('pnpm', ['run', 'build:test'], 240_000);
    expect(testBuild.code, testBuild.stderr).toBe(0);
    const prodBuild = await spawnRoot('pnpm', ['run', 'build'], 240_000);
    expect(prodBuild.code, prodBuild.stderr).toBe(0);

    const distTest = join(ROOT, 'packages', 'app', 'dist-test');
    const dist = join(ROOT, 'packages', 'app', 'dist');
    expect(filesUnder(distTest).length).toBeGreaterThan(0);
    expect(filesUnder(dist).length).toBeGreaterThan(0);
    expect(filesWith(distTest, marker).length).toBeGreaterThan(0);
    expect(filesWith(dist, marker)).toEqual([]);
  });
});
