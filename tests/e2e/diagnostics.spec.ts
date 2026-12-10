/**
 * C15 part 3: the diagnostics page and the 401 path (plan v0.1 C15 acceptance; DESIGN §21 phase
 * 1, §10 "Outbox durability", §11.4, §13.1, §13.3; design:D86, design:D109; residue R4-12,
 * R6-03). The behaviours are asserted step by step in the journey files
 * (`tests/e2e/journeys/diagnostics.yaml`, `pat-expired.yaml`), through `screen` and face B
 * `state.diagnostics()`; these tests replay them with `trip-drive journey --json` and check the
 * report. The pure rules (the 14-day warning, the counts) are unit-tested in
 * `packages/app/src/diagnostics.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import { ROOT, spawnRoot } from './support/spawn.js';

test.describe.configure({ timeout: 240_000 });

const JOURNEYS = join(ROOT, 'tests', 'e2e', 'journeys');
const BLOCKING = ['serious', 'critical'];

interface Report {
  ok?: boolean;
  failed?: { index: number; step: string; error: string } | null;
  steps?: { index: number; step: string; ok: boolean }[];
  checkpoints?: {
    name: string;
    scheme: string;
    violations: { id: string; impact: string }[];
    visual: { baseline: string; diffPixels: number | null };
  }[];
}

async function replay(name: string): Promise<{ code: number; report: Report }> {
  const rel = relative(ROOT, join(JOURNEYS, `${name}.yaml`));
  const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'journey', rel, '--json'], 220_000);
  let report: Report;
  try {
    report = JSON.parse(res.stdout) as Report;
  } catch {
    throw new Error(
      `trip-drive journey ${rel} --json printed no JSON report (exit ${String(res.code)})\n` +
        `stderr: ${res.stderr.slice(0, 2000)}`,
    );
  }
  return { code: res.code, report };
}

const replays = new Map<string, Promise<{ code: number; report: Report }>>();
/** One replay per journey per worker, shared by its tests (keeps test:e2e inside its budget). */
function replayOnce(name: string): Promise<{ code: number; report: Report }> {
  let run = replays.get(name);
  if (run === undefined) {
    run = replay(name);
    replays.set(name, run);
  }
  return run;
}

/** The journey file's top-level steps (`  - ` items under `steps:`), as text. */
function steps(name: string): string[] {
  const text = readFileSync(join(JOURNEYS, `${name}.yaml`), 'utf8');
  return text
    .slice(text.indexOf('\nsteps:\n'))
    .split('\n')
    .filter((l) => l.startsWith('  - '));
}

function expectPassed(name: string, code: number, report: Report): void {
  expect(report.failed ?? null, JSON.stringify(report.failed)).toBeNull();
  expect(report.ok).toBe(true);
  expect(code).toBe(0);
  expect(report.steps).toHaveLength(steps(name).length);
  expect((report.steps ?? []).filter((s) => !s.ok)).toEqual([]);
}

test.describe('diagnostics page (journey diagnostics.yaml)', () => {
  test('the seven fields read the same through screen and state.diagnostics(): persist state, unsynced (+1 per offline edit, 0 after the flush), quarantined, last sync (set by the flush), token expiry (warning from 14 days before), dropped messages (0, no transport), skipped machine ops; axe clean at the diagnostics checkpoint', async () => {
    const { code, report } = await replayOnce('diagnostics');
    expectPassed('diagnostics', code, report);
    expect((report.checkpoints ?? []).map((c) => [c.name, c.scheme])).toEqual([
      ['diagnostics', 'light'],
      ['diagnostics', 'dark'],
    ]);
    for (const cp of report.checkpoints ?? []) {
      expect(
        cp.violations.filter((v) => BLOCKING.includes(v.impact)),
        cp.scheme,
      ).toEqual([]);
    }
  });

  test('R6-03: the journey freezes the clock (world.setClock) in the step right before its checkpoint', () => {
    const list = steps('diagnostics');
    const at = list.findIndex((l) => l === '  - checkpoint: diagnostics');
    expect(at).toBeGreaterThan(0);
    expect(list[at - 1]).toBe('  - call: world.setClock');
  });

  test('R6-03: with the frozen clock the diagnostics checkpoint matches its baselines with 0 differing pixels in light and dark', async () => {
    const { report } = await replayOnce('diagnostics');
    expect(
      (report.checkpoints ?? []).map((c) => [c.scheme, c.visual.baseline, c.visual.diffPixels]),
    ).toEqual([
      ['light', 'tests/e2e/visual/diagnostics/diagnostics-light.png', 0],
      ['dark', 'tests/e2e/visual/diagnostics/diagnostics-dark.png', 0],
    ]);
  });
});

test.describe('the 401 path (journey pat-expired.yaml; design:D109)', () => {
  test('after world.expirePat the refused flush shows the re-pair banner linking to #/pair, and the outbox keeps its op undelivered with the unsynced count unchanged', async () => {
    const { code, report } = await replayOnce('pat-expired');
    expectPassed('pat-expired', code, report);
    const names = (report.steps ?? []).map((s) => s.step).join('\n');
    expect(names).toContain('world.expirePat');
    expect(names).toContain('Pair again');
  });
});
