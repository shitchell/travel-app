/**
 * `trip-drive walk` and `trip-drive inspect` (chunk 24 part 1, issue #24; design:D196): the bins,
 * run as a user would, asserting on their `--json` output and exit codes, never on log text.
 *
 * `walk` runs on a deliberately defective tiny data dir (`tests/e2e/fixtures/data-walk-defects`):
 * one trip ("Empty trip") with nothing in it at all, so its page can show only its heading and
 * an empty state whatever the app does. Walk must reach that page by taps from home, report
 * `empty-main` on it, and exit 1. Tracking the app's own defects is the walk ratchet's job
 * (`walk-ratchet.spec.ts`), not this spec's.
 *
 * `inspect '#/'` (no `--data`: the journeys' demo data, paired) dumps per-element styles with each
 * element's font size and WCAG contrast ratio, plus a summary.
 */
import { expect, test } from '@playwright/test';
import { spawnRoot, type Spawned } from './support/spawn.js';

test.describe.configure({ timeout: 300_000 });

const DATA = 'tests/e2e/fixtures/data-walk-defects';
const EMPTY_TRIP = '#/t/2026-01-empty-trip';

interface Finding {
  rule: string;
  route: string;
  detail: string;
}
interface WalkReport {
  unpaired: { reached: string[] };
  routes: { hash: string; path: string[]; screen: string; findings: Finding[] }[];
  findings: Finding[];
  ok: boolean;
}
interface InspectElement {
  tag: string;
  role: string;
  name: string;
  font: { family: string; size: number; weight: number; lineHeight: string };
  color: string;
  background: string;
  contrast: number;
  box: { x: number; y: number; w: number; h: number };
  overflow: boolean;
}
interface InspectReport {
  route: string;
  elements: InspectElement[];
  summary: {
    fontSizes: number[];
    spacing: string[];
    lowContrast: unknown[];
    overflowing: unknown[];
    misaligned: unknown[];
    brokenImages: unknown[];
  };
}

function parse(what: string, res: Spawned): unknown {
  try {
    return JSON.parse(res.stdout) as unknown;
  } catch {
    throw new Error(
      `${what} printed no JSON (exit ${String(res.code)})\nstderr: ${res.stderr.slice(0, 2000)}`,
    );
  }
}

let walkRun: Promise<{ code: number; report: WalkReport }> | undefined;
/** One walk per worker, shared by its tests (keeps test:e2e inside its budget). */
function walkOnce(): Promise<{ code: number; report: WalkReport }> {
  walkRun ??= spawnRoot('pnpm', ['exec', 'trip-drive', 'walk', DATA, '--json'], 280_000).then(
    (res) => ({
      code: res.code,
      report: parse(`trip-drive walk ${DATA} --json`, res) as WalkReport,
    }),
  );
  return walkRun;
}

let inspectRun: Promise<{ code: number; report: InspectReport }> | undefined;
function inspectOnce(): Promise<{ code: number; report: InspectReport }> {
  inspectRun ??= spawnRoot('pnpm', ['exec', 'trip-drive', 'inspect', '#/', '--json'], 280_000).then(
    (res) => ({
      code: res.code,
      report: parse("trip-drive inspect '#/' --json", res) as InspectReport,
    }),
  );
  return inspectRun;
}

test.describe('trip-drive walk', () => {
  test('walk --json: exits 1 with findings, ok false, and lists the routes it reached', async () => {
    const { code, report } = await walkOnce();
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.routes.length).toBeGreaterThan(1);
    for (const r of report.routes) {
      expect(r.hash).toMatch(/^#\//);
      expect(Array.isArray(r.path)).toBe(true);
      expect(typeof r.screen).toBe('string');
      expect(Array.isArray(r.findings)).toBe(true);
    }
  });

  test('walk discovers the trip page by tapping its link from home, not by a fixed list', async () => {
    const { report } = await walkOnce();
    const trip = report.routes.find((r) => r.hash === EMPTY_TRIP);
    expect(trip, `walk did not reach ${EMPTY_TRIP}`).toBeDefined();
    expect(trip?.path.some((step) => step.includes('Empty trip'))).toBe(true);
  });

  test('walk reports empty-main on the empty trip page, in its route and in the top-level list', async () => {
    const { report } = await walkOnce();
    expect(report.findings).toContainEqual(
      expect.objectContaining({ rule: 'empty-main', route: EMPTY_TRIP }),
    );
    const trip = report.routes.find((r) => r.hash === EMPTY_TRIP);
    expect(trip?.findings.map((f) => f.rule)).toContain('empty-main');
  });

  test('walk reaches pairing by a tap from the not-paired shell (chunk 25): no unreachable-pairing', async () => {
    const { report } = await walkOnce();
    expect(report.unpaired.reached).toContain('#/pair');
    expect(report.findings.map((f) => f.rule)).not.toContain('unreachable-pairing');
  });

  test('walk with no data dir is a usage error: exit 2, usage on stderr', async () => {
    const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'walk']);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('walk');
  });
});

test.describe('trip-drive inspect', () => {
  test("inspect '#/' --json: exits 0 with per-element entries for main and nav", async () => {
    const { code, report } = await inspectOnce();
    expect(code).toBe(0);
    expect(report.route).toBe('#/');
    expect(report.elements.length).toBeGreaterThan(0);
    // The shell's heading and the menu's links are in main and nav.
    expect(report.elements.some((e) => e.tag === 'h1' && e.name.includes('Trip'))).toBe(true);
    expect(report.elements.some((e) => e.role === 'link' && e.name === 'Trips')).toBe(true);
  });

  test("inspect '#/' --json: every element carries its font size and a WCAG contrast ratio", async () => {
    const { report } = await inspectOnce();
    for (const e of report.elements) {
      expect(e.font.size, `${e.tag} "${e.name}" font size`).toBeGreaterThan(0);
      expect(e.contrast, `${e.tag} "${e.name}" contrast`).toBeGreaterThanOrEqual(1);
      expect(e.contrast, `${e.tag} "${e.name}" contrast`).toBeLessThanOrEqual(21);
      expect(e.box.w).toBeGreaterThan(0);
      expect(e.box.h).toBeGreaterThan(0);
    }
  });

  test("inspect '#/' --json: the summary lists the font sizes actually present", async () => {
    const { report } = await inspectOnce();
    expect(report.summary.fontSizes.length).toBeGreaterThan(0);
    const present = new Set(report.elements.map((e) => e.font.size));
    for (const size of report.summary.fontSizes) expect(present.has(size)).toBe(true);
    expect(Array.isArray(report.summary.lowContrast)).toBe(true);
    expect(Array.isArray(report.summary.overflowing)).toBe(true);
    expect(Array.isArray(report.summary.misaligned)).toBe(true);
    expect(Array.isArray(report.summary.brokenImages)).toBe(true);
  });
});
