/**
 * `trip-drive journey <file.yaml>` (plan v0.1 C12 acceptance: "journey suite runs against C11";
 * BUILD-v2 5.3; BUILD 5.3; design:D196) and the a11y gate's checkpoints (BUILD 6 deferred table,
 * trigger C12; residue R-02). C11's journeys (offline render; flush on reconnect; reinstall → same
 * state) live as journey files in `tests/e2e/journeys/`; fixtures for the runner's own behaviour in
 * `tests/e2e/fixtures/journeys/`.
 *
 * ## The journey file
 *
 *   journey: <name>
 *   app: demo            # serve the app's test build + the GitHub mock, seeded with the synthetic
 *                        # `~demo` data and a first bundle (C11's serveApp + fold-and-build harness)
 *   page: <path>         # or: serve the directory holding this page (path relative to the file)
 *   data: <dir>          # app only (C13): files laid over the demo data, path for path, before
 *                        # the first bundle (dir relative to the file; a missing one fails it)
 *   matrix: theme-variants  # app only (chunk 44 S10): each checkpoint also runs in the theme
 *                        # variants (packages/trip-drive/src/theme-matrix.ts), set through the
 *                        # bridge's state.theme.set and restored after; the representative
 *                        # journey, first-run.yaml, names it, and data-use.yaml (chunk 50)
 *   timezone: <IANA zone>   # app only (chunk 46 S3): the browser context's `timezoneId`, so a
 *                        # checkpoint showing the device zone (the first-run page's home time
 *                        # zone prefill) is the same on every host; absent: the host's zone
 *   steps: [ ... ]       # run in order; the first failing step fails the journey
 *
 * Steps (a bare word, or a one-key map):
 * - verbs: `tap: {role, name}`, `fill: {role, name, value}`, `select: {role, name, value}` (chunk
 *   43: picks the option `value` of a `<select>`, role combobox), `tab`, `back`, `scroll-to: {role,
 *   name}`, `swipe: {role, name, direction}`, `long-press: {role, name}`, `drag: {from: {role,
 *   name}, to: {role, name}}`, `pull-to-refresh`; any target may add `in: {role, name}` (chunk
 *   47), the named landmark it is looked for in
 * - world: `offline`, `online`, `kill`, `clear-storage`, `reload` (with `app`, waits for the
 *   bridge's `state.ready()`), `fire-sync: <tag>`; with `app` only: `pair` (source + token
 *   through the bridge, then reload), `fold` (the fold-and-build harness publishes a new bundle),
 *   `mark: <name>` (notes the server's request and PUT counts, for a later `since`)
 * - `open: '<#hash>'` (C13): navigates the page to that hash route (with `app`, then waits for
 *   the bridge's `state.ready()`); anything but a string starting with `#` fails the file
 * - `call: <bridge path>` with optional `args: [...]` and `save: <var>`: calls
 *   `window.__trip.<path>(...args)`, keeping the result as `$<var>` for later steps
 * - `expect:` one of
 *   - `visible: {role, name}`: a control with that role and name is visible
 *   - `screen: <text>`: the accessibility tree (`screen`) contains the text
 *   - `bridge: <path>`, optional `args`, then `equals: <value>` (deep equal), `not-equals:
 *     <value>` (not deep equal) or `match: <value>` (deep subset); values may use `$<var>`
 *   - `puts: <n>`: the mock has taken exactly n PUTs since the journey started, or since the
 *     earlier `mark` named by an optional `since: <name>` (`app` only)
 *   - `served: <n>`, optional `since: <name>`: the server answered exactly n requests, any path
 *     (shell files, `/gh/`, 404s), counted as `puts` is (`app` only)
 *   - `controlled: true|false`: a service worker controls the page (`navigator.serviceWorker
 *     .controller`)
 *   - `sync-tags: [<tag>...]`: the Background Sync tags pending on the page's registration, in
 *     any order (`[]` when it has none, or there is no registration)
 *   - optional `within: <ms>`: retry until it holds or the time is up
 * - `checkpoint: <name>`: axe on the page as it stands, in each colour scheme the build has
 *   (v0.1: light and dark), failing on any `serious` or `critical` finding; and a screenshot in
 *   each scheme compared with its baseline `tests/e2e/visual/<file basename>/<name>-<scheme>.png`
 *   (C13); with `matrix`, then each theme variant, baseline `<name>-<variant>.png` (chunk 44).
 *   The runner reports the differing pixels and doesn't fail on them: the visual gate
 *   (`scripts/gates/visual`) does. `TRIP_DRIVE_UPDATE_VISUAL=1` writes the baselines instead; a
 *   fixture journey's baselines are rewritten by hand that way (the gate's `--update` only
 *   replays tests/e2e/journeys/).
 *
 * ## The report (`--json`, on stdout; exit 0 when the journey passed, 1 when it failed)
 *
 *   { journey, file, ok, steps: [{index, step, ok, error?}], failed: {index, step, error} | null,
 *     checkpoints: [{name, scheme, variant, violations: [{id, impact, nodes}],
 *                    visual: {baseline, diffPixels, actual?}}] }
 *
 * `scheme` is the colour scheme it ran in; `variant` the baseline's suffix: the scheme for the
 * default theme, else the theme variant's name (`aqua-dark`, ...).
 * `visual.baseline` is the baseline's path from the workspace root, `diffPixels` the pixels that
 * differ at Playwright's default per-pixel threshold (null: no baseline), and `actual` where this
 * run's screenshot was written (test-results/visual/...) when it differs or has no baseline.
 *
 * `index` is 1-based; `step` names the step (its kind and target, e.g. `tap button "Missing"`).
 * The steps after a failed one are not run and not listed.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import { THEME_VARIANTS } from '../../packages/trip-drive/src/theme-matrix.js';
import { ROOT, spawnRoot } from './support/spawn.js';

test.describe.configure({ timeout: 240_000 });

const JOURNEYS = join(ROOT, 'tests', 'e2e', 'journeys');
const FIXTURES = join(ROOT, 'tests', 'e2e', 'fixtures', 'journeys');
const BLOCKING = ['serious', 'critical'];
const SCHEMES = ['light', 'dark'];

interface Violation {
  id: string;
  impact: string;
  nodes: number;
}
interface Checkpoint {
  name: string;
  scheme: string;
  variant: string;
  violations: Violation[];
  visual: { baseline: string; diffPixels: number | null; actual?: string };
}
interface StepResult {
  index: number;
  step: string;
  ok: boolean;
  error?: string;
}
interface JourneyReport {
  journey: string;
  file: string;
  ok: boolean;
  steps: StepResult[];
  failed: { index: number; step: string; error: string } | null;
  checkpoints: Checkpoint[];
}

/** Replays one journey file through the bin and parses its `--json` report. */
async function replay(file: string): Promise<{ code: number; report: JourneyReport }> {
  const rel = relative(ROOT, file);
  const res = await spawnRoot('pnpm', ['exec', 'trip-drive', 'journey', rel, '--json'], 220_000);
  let report: JourneyReport;
  try {
    report = JSON.parse(res.stdout) as JourneyReport;
  } catch {
    throw new Error(
      `trip-drive journey ${rel} --json printed no JSON report (exit ${String(res.code)})\n` +
        `stdout: ${res.stdout.slice(0, 2000)}\nstderr: ${res.stderr.slice(0, 2000)}`,
    );
  }
  return { code: res.code, report };
}

/** How many steps a journey file has: its `  - ` items under `steps:` (the files are written so). */
function stepCount(file: string): number {
  const text = readFileSync(file, 'utf8');
  const steps = text.slice(text.indexOf('\nsteps:\n'));
  return steps.split('\n').filter((l) => l.startsWith('  - ')).length;
}

/** The `checkpoint:` names a journey file declares, in order. */
function checkpointNames(file: string): string[] {
  return [...readFileSync(file, 'utf8').matchAll(/^ {2}- checkpoint: (\S+)$/gm)].map(
    (m) => m[1] ?? '',
  );
}

function blocking(cp: Checkpoint): Violation[] {
  return cp.violations.filter((v) => BLOCKING.includes(v.impact));
}

/** A journey that passed: exit 0, ok, no failed step, and every step in the file ran and passed. */
function expectPassed(code: number, report: JourneyReport, file: string): void {
  expect(report.failed, JSON.stringify(report.failed)).toBeNull();
  expect(report.ok).toBe(true);
  expect(code).toBe(0);
  expect(report.steps).toHaveLength(stepCount(file));
  expect(report.steps.map((s) => s.index)).toEqual(report.steps.map((_, i) => i + 1));
  expect(report.steps.filter((s) => !s.ok)).toEqual([]);
}

test.describe("C11's journeys, replayed from journey files", () => {
  for (const name of ['offline-render', 'flush-on-reconnect', 'reinstall-same-state']) {
    test(`journey ${name}.yaml: replays through trip-drive journey and passes every step`, async () => {
      const file = join(JOURNEYS, `${name}.yaml`);
      const { code, report } = await replay(file);
      expectPassed(code, report, file);
      expect(report.file).toContain(`${name}.yaml`);
    });
  }

  test('the journey directory holds the three C11 journeys (the set the a11y gate replays)', () => {
    const files = readdirSync(JOURNEYS).filter((f) => f.endsWith('.yaml'));
    expect(files).toEqual(
      expect.arrayContaining([
        'flush-on-reconnect.yaml',
        'offline-render.yaml',
        'reinstall-same-state.yaml',
      ]),
    );
  });
});

test.describe('the first run, by taps from the not-paired guide', () => {
  // tests/e2e/journeys/first-run.yaml (chunk 24; #25 pairing by taps and one paste; #26 the menu
  // with Diagnostics): one open at the start, then taps and typing only.
  const FIRST_RUN = join(JOURNEYS, 'first-run.yaml');

  test('journey first-run.yaml passes every step, with one open at the start', async () => {
    const { code, report } = await replay(FIRST_RUN);
    expectPassed(code, report, FIRST_RUN);
    const text = readFileSync(FIRST_RUN, 'utf8');
    expect([...text.matchAll(/^ {2}- open: /gm)]).toHaveLength(1);
    expect(text).toMatch(/^steps:\n {2}- open: '#\/'\n/m);
    // Chunk 46 S3: the device zone is fixed, and the first-run page is a checkpoint, before home.
    expect(text).toMatch(/^timezone: Asia\/Tokyo$/m);
    expect(checkpointNames(FIRST_RUN)).toEqual([
      'first-run-page',
      'home',
      'trip-from-home',
      'settings',
    ]);

    // The representative journey (chunk 44 S10): each checkpoint in light and dark, then in each
    // theme variant, run in that variant's mode, each with its own baseline.
    expect(report.checkpoints.map((c) => [c.name, c.variant, c.scheme])).toEqual(
      checkpointNames(FIRST_RUN).flatMap((n) => [
        ...SCHEMES.map((s) => [n, s, s]),
        ...THEME_VARIANTS.map((v) => [n, v.name, v.mode]),
      ]),
    );
    for (const cp of report.checkpoints) {
      expect(cp.visual.baseline).toBe(`tests/e2e/visual/first-run/${cp.name}-${cp.variant}.png`);
    }
  });
});

test.describe("a join code whose relay isn't allowlisted, refused on the pairing screen (C20)", () => {
  // tests/e2e/journeys/join-code-refused.yaml (plan v0.2 C20 acceptance; spec H16; DESIGN §10
  // "Overrides may only name allowlisted hosts"; R7-10's UI half).
  const JOIN_REFUSED = join(JOURNEYS, 'join-code-refused.yaml');
  const MESSAGE =
    "this deployment doesn't allow host relay.example.org; ask its operator to add it to extraHosts";

  test("journey join-code-refused.yaml: fills a trip1: code with relay ws://relay.example.org and screen shows §10's message", async () => {
    const text = readFileSync(JOIN_REFUSED, 'utf8');
    // The journey really fills a join code with that relay, and checks the screen for the message.
    expect(text).toMatch(/^ {2}- fill:/m);
    expect(text).toContain("value: 'trip1:{");
    expect(text).toContain('"url":"ws://relay.example.org"');
    // Either YAML quoting (prettier writes a string holding an apostrophe in double quotes).
    expect(
      [`screen: '${MESSAGE.replace("'", "''")}'`, `screen: "${MESSAGE}"`].some((l) =>
        text.includes(l),
      ),
    ).toBe(true);
    const { code, report } = await replay(JOIN_REFUSED);
    expectPassed(code, report, JOIN_REFUSED);
  });
});

test.describe('reminders and calendar export (chunk 48, C27)', () => {
  // tests/e2e/journeys/reminders.yaml (issue #48; DESIGN §14.1 In-app row, §14.2, §5.2 "When trip
  // dates change"): the screens' a11y and visual samples, in UTC (CI's zone, whatever the host's).
  const REMINDERS = join(JOURNEYS, 'reminders.yaml');

  test('journey reminders.yaml pins the zone to UTC and reaches settings-calendar, reexport-prompt, reminders-banner and reminder-missed', async () => {
    const text = readFileSync(REMINDERS, 'utf8');
    expect(text).toMatch(/^timezone: UTC$/m);
    expect(text).toMatch(/^data: \.\.\/fixtures\/data-overlays\/reminders$/m);
    expect(checkpointNames(REMINDERS)).toEqual([
      'settings-calendar',
      'reexport-prompt',
      'reminders-banner',
      'reminder-missed',
    ]);
    const { code, report } = await replay(REMINDERS);
    expectPassed(code, report, REMINDERS);
    // Each checkpoint in light and dark (the default theme), each against its own baseline.
    expect(report.checkpoints.map((c) => [c.name, c.variant])).toEqual(
      checkpointNames(REMINDERS).flatMap((n) => SCHEMES.map((s) => [n, s])),
    );
    for (const cp of report.checkpoints) {
      expect(blocking(cp)).toEqual([]);
      expect(cp.visual.baseline).toBe(`tests/e2e/visual/reminders/${cp.name}-${cp.variant}.png`);
    }
  });
});

test.describe('the runner', () => {
  test('every verb and gesture runs as a journey step (verbs.yaml on the verb fixture page)', async () => {
    const file = join(FIXTURES, 'verbs.yaml');
    const { code, report } = await replay(file);
    expectPassed(code, report, file);
  });

  test('a step whose target is missing fails the journey (exit 1), naming step 2; step 3 is not run', async () => {
    const { code, report } = await replay(join(FIXTURES, 'failing-tap.yaml'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.failed?.index).toBe(2);
    expect(report.failed?.step).toContain('tap');
    expect(report.failed?.step).toContain('Missing');
    expect(report.failed?.error.length ?? 0).toBeGreaterThan(0);
    expect(report.steps.map((s) => [s.index, s.ok])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  test('an expectation that does not hold fails the journey, naming step 3 and its text', async () => {
    const { code, report } = await replay(join(FIXTURES, 'failing-expect.yaml'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.failed?.index).toBe(3);
    expect(report.failed?.step).toContain('Never shown');
    expect(report.steps.slice(0, 2).every((s) => s.ok)).toBe(true);
  });

  test('expect bridge not-equals: holds when the values differ, fails (naming the step) when they are equal', async () => {
    const { code, report } = await replay(join(FIXTURES, 'not-equals.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.index).toBe(3);
    expect(report.failed?.step).toContain('same');
    expect(report.failed?.error).toContain('not-equals');
    expect(report.steps.map((s) => [s.index, s.ok])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
  });

  test('expect controlled: false holds on a page no worker controls, true fails there', async () => {
    const { code, report } = await replay(join(FIXTURES, 'controlled.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.index).toBe(2);
    expect(report.failed?.error).toContain('no service worker controls the page');
    expect(report.steps.map((s) => [s.index, s.ok])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  test('expect sync-tags: [] holds with nothing pending, [outbox] fails naming the tags seen', async () => {
    const { code, report } = await replay(join(FIXTURES, 'sync-tags.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.index).toBe(2);
    expect(report.failed?.error).toContain('[]');
    expect(report.failed?.error).toContain('["outbox"]');
    expect(report.steps.map((s) => [s.index, s.ok])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  test('expect served since a mark: 0 at the mark holds; after an online reload it fails, counting the requests', async () => {
    const { code, report } = await replay(join(FIXTURES, 'served-since.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.index).toBe(5);
    expect(report.failed?.error).toMatch(
      /the server answered [1-9]\d* request\(s\) since mark m, not 0/,
    );
    expect(report.steps.slice(0, 4).every((s) => s.ok)).toBe(true);
  });

  test('a since naming no earlier mark fails the journey before any step runs', async () => {
    const { code, report } = await replay(join(FIXTURES, 'since-unknown.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.index).toBe(2);
    expect(report.failed?.error).toContain('no earlier mark "nowhere"');
    expect(report.steps.filter((s) => s.ok)).toEqual([]);
  });

  test('an unknown step kind fails the journey naming it, before any step runs', async () => {
    const { code, report } = await replay(join(FIXTURES, 'unknown-step.yaml'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.failed?.index).toBe(2);
    expect(report.failed?.step).toContain('wiggle');
    // Checked up front: the valid first step didn't run either.
    expect(report.steps.filter((s) => s.ok)).toEqual([]);
  });
});

test.describe('a11y checkpoints (axe, serious+ blocks)', () => {
  test('the app screens pass: offline-render.yaml checks not-paired and trips, in light and dark, with no serious+ finding', async () => {
    const file = join(JOURNEYS, 'offline-render.yaml');
    const { code, report } = await replay(file);
    expect(code).toBe(0);
    const names = checkpointNames(file);
    expect(names).toEqual(['not-paired', 'trips']);
    expect(report.checkpoints.map((c) => [c.name, c.scheme])).toEqual(
      names.flatMap((n) => SCHEMES.map((s) => [n, s])),
    );
    for (const cp of report.checkpoints) {
      expect(blocking(cp), `${cp.name} (${cp.scheme})`).toEqual([]);
    }
  });

  test('a page with no findings at serious+ passes its checkpoint in both schemes', async () => {
    const file = join(FIXTURES, 'checkpoint-ok.yaml');
    const { code, report } = await replay(file);
    expectPassed(code, report, file);
    expect(report.checkpoints.map((c) => [c.name, c.scheme])).toEqual([
      ['ok', 'light'],
      ['ok', 'dark'],
    ]);
    expect(report.checkpoints.flatMap(blocking)).toEqual([]);
  });

  test('bite: a button with no accessible name fails the checkpoint step (axe button-name, critical)', async () => {
    const { code, report } = await replay(join(FIXTURES, 'checkpoint-no-name.yaml'));
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expect(report.failed?.index).toBe(2);
    expect(report.failed?.step).toContain('checkpoint');
    expect(report.failed?.step).toContain('no-name');
    const found = report.checkpoints
      .filter((c) => c.name === 'no-name')
      .flatMap((c) => c.violations)
      .filter((v) => v.id === 'button-name');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((v) => v.impact === 'critical' && v.nodes === 1)).toBe(true);
    // The step after the failed checkpoint never ran.
    expect(report.steps).toHaveLength(2);
  });

  test('the dark scheme is really checked: a contrast failure only in dark fails the checkpoint under "dark"', async () => {
    const { code, report } = await replay(join(FIXTURES, 'checkpoint-dark.yaml'));
    expect(code).toBe(1);
    expect(report.failed?.step).toContain('dark-only');
    const contrast = (scheme: string): Violation[] =>
      report.checkpoints
        .filter((c) => c.scheme === scheme)
        .flatMap((c) => c.violations)
        .filter((v) => v.id === 'color-contrast');
    expect(contrast('light')).toEqual([]);
    expect(contrast('dark').map((v) => v.impact)).toEqual(['serious']);
  });

  test('moderate findings are reported at the checkpoint but do not fail it', async () => {
    const file = join(FIXTURES, 'checkpoint-moderate.yaml');
    const { code, report } = await replay(file);
    expectPassed(code, report, file);
    const all = report.checkpoints.flatMap((c) => c.violations);
    expect(all.some((v) => v.id === 'region' && v.impact === 'moderate')).toBe(true);
    expect(all.filter((v) => BLOCKING.includes(v.impact))).toEqual([]);
  });

  test('every checkpoint the journeys name is listed in .ai/gates.md (residue R-02: C12 writes the list)', () => {
    const gates = readFileSync(join(ROOT, '.ai', 'gates.md'), 'utf8');
    const names = readdirSync(JOURNEYS)
      .filter((f) => f.endsWith('.yaml'))
      .flatMap((f) => checkpointNames(join(JOURNEYS, f)));
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(gates, n).toContain(`\`${n}\``);
  });

  test('the theme matrix (chunk 44 S10; chunk 50): data-use.yaml and first-run.yaml alone name it, gates.md names it and every variant, and each of their checkpoints has a baseline per scheme and variant', () => {
    const matrix = readdirSync(JOURNEYS)
      .filter((f) => f.endsWith('.yaml'))
      .filter((f) => /^matrix: theme-variants$/m.test(readFileSync(join(JOURNEYS, f), 'utf8')));
    expect(matrix).toEqual(['data-use.yaml', 'first-run.yaml']);
    const gates = readFileSync(join(ROOT, '.ai', 'gates.md'), 'utf8');
    expect(gates).toContain('representative journey is `first-run`');
    for (const v of THEME_VARIANTS) expect(gates, v.name).toContain(`\`${v.name}\``);
    for (const file of matrix) {
      const base = file.replace(/\.yaml$/, '');
      const names = checkpointNames(join(JOURNEYS, file));
      expect(names.length, file).toBeGreaterThan(0);
      const missing = names
        .flatMap((n) =>
          [...SCHEMES, ...THEME_VARIANTS.map((v) => v.name)].map((v) => `${n}-${v}.png`),
        )
        .filter((f) => !existsSync(join(ROOT, 'tests', 'e2e', 'visual', base, f)));
      expect(missing, file).toEqual([]);
    }
  });
});

test.describe('visual checkpoints (a screenshot per scheme against its baseline)', () => {
  test('a checkpoint matching its baselines reports 0 differing pixels in light and dark, naming each baseline', async () => {
    const file = join(FIXTURES, 'checkpoint-ok.yaml');
    const { code, report } = await replay(file);
    expectPassed(code, report, file);
    expect(report.checkpoints.map((c) => [c.scheme, c.visual])).toEqual([
      ['light', { baseline: 'tests/e2e/visual/checkpoint-ok/ok-light.png', diffPixels: 0 }],
      ['dark', { baseline: 'tests/e2e/visual/checkpoint-ok/ok-dark.png', diffPixels: 0 }],
    ]);
  });

  test('bite: a screen that differs from its baseline reports the differing pixels and writes the screenshot; the journey itself passes', async () => {
    const file = join(FIXTURES, 'visual-differs.yaml');
    const { code, report } = await replay(file);
    expectPassed(code, report, file);
    expect(report.checkpoints).toHaveLength(2);
    for (const cp of report.checkpoints) {
      expect(cp.visual.diffPixels, cp.scheme).toBeGreaterThan(0);
      expect(cp.visual.actual).toBe(`test-results/visual/visual-differs/ok-${cp.scheme}.png`);
      expect(existsSync(join(ROOT, cp.visual.actual ?? ''))).toBe(true);
    }
  });

  test("a checkpoint with no baseline reports diffPixels null and writes this run's screenshot for review", async () => {
    const file = join(FIXTURES, 'visual-no-baseline.yaml');
    const { code, report } = await replay(file);
    expectPassed(code, report, file);
    expect(report.checkpoints.map((c) => [c.scheme, c.visual])).toEqual(
      SCHEMES.map((s) => [
        s,
        {
          baseline: `tests/e2e/visual/visual-no-baseline/ok-${s}.png`,
          diffPixels: null,
          actual: `test-results/visual/visual-no-baseline/ok-${s}.png`,
        },
      ]),
    );
    for (const cp of report.checkpoints) {
      expect(existsSync(join(ROOT, cp.visual.baseline))).toBe(false);
      expect(existsSync(join(ROOT, cp.visual.actual ?? ''))).toBe(true);
    }
  });
});
