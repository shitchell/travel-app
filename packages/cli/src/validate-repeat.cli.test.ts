/**
 * Face A: what C6 adds to `trip validate` (plan v0.1 C6; test-results/c6/contract.md "CLI" and
 * pinned items 6-7; residue C6-09, C6-14). `trip validate <dir> --json` runs the resolver's
 * findings (`findResolveFindings`, device zone UTC) after the load: a `repeat` outside the CH1
 * subset on a trip Task or a Task template is `repeat` / `repeat-unsupported`; an authored
 * `UNTIL` after the trip's end is `repeat` / `repeat-until-after-trip`; an impossible calendar day
 * in a calendar entry's `at` is `time` / `impossible-date`.
 *
 * Each bite fixture yields exactly its one named error (check, code, file, path; `message`
 * dropped, lists compared sorted) and exit 1; its `-fixed` twin, which differs only in that value,
 * yields no error and exit 0. `tests/fixtures/valid/repeat-subset/` uses every CH1 part, with
 * `UNTIL` on the trip's end day in each of its three forms, and validates clean.
 */
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as cli from './index.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');
const HARBOR_FILE = '~demo/trips/2026-11-harbor-visit.json';

interface Finding {
  check: string;
  code?: string;
  file: string;
  path: string;
  message: string;
}
interface Report {
  ok: boolean;
  errors: Finding[];
  warnings: Finding[];
}
type Key = Pick<Finding, 'check' | 'code' | 'file' | 'path'>;

async function validate(dir: string): Promise<{ code: number; report: Report }> {
  const res = await run(['validate', dir, '--json']);
  let report: Report;
  try {
    report = JSON.parse(res.stdout) as Report;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, report };
}

/** Findings as `{check, code, file, path}`, sorted (contract pinned item 7). */
function keys(findings: Finding[]): Key[] {
  const out = findings.map(({ check, code, file, path }): Key => ({
    check,
    file,
    path,
    ...(code === undefined ? {} : { code }),
  }));
  const k = (f: Key): string => [f.check, f.code ?? '', f.file, f.path].join('\u0000');
  return out.sort((a, b) => (k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0));
}

interface Bite {
  name: string;
  dir: string;
  error: Key;
}

const BITES: Bite[] = [
  {
    name: 'a trip Task repeat of FREQ=MONTHLY is repeat-unsupported at its repeat',
    dir: join(FIXTURES, 'repeat', 'unsupported'),
    error: {
      check: 'repeat',
      code: 'repeat-unsupported',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/repeat',
    },
  },
  {
    name: 'a Task template repeat with COUNT is repeat-unsupported at the template repeat',
    dir: join(FIXTURES, 'repeat', 'template-unsupported'),
    error: {
      check: 'repeat',
      code: 'repeat-unsupported',
      file: '~demo/tasks.json',
      path: '/check.in/repeat',
    },
  },
  {
    name: 'an UNTIL the day after trip.end is repeat-until-after-trip at its repeat',
    dir: join(FIXTURES, 'repeat', 'until-after-trip'),
    error: {
      check: 'repeat',
      code: 'repeat-until-after-trip',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/repeat',
    },
  },
  {
    name: 'C18: an override at 2026-11-13T09:00, the day after trip.end, is override-outside-trip at its at',
    dir: join(FIXTURES, 'repeat', 'override-outside-trip'),
    error: {
      check: 'repeat',
      code: 'override-outside-trip',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/overrides/2026-11-12T21:00/at',
    },
  },
  {
    name: 'C18: an override at 2026-11-05T21:00, the day before trip.start, is override-outside-trip at its at',
    dir: join(FIXTURES, 'repeat', 'override-before-trip'),
    error: {
      check: 'repeat',
      code: 'override-outside-trip',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/overrides/2026-11-06T21:00/at',
    },
  },
  {
    name: "C18: an override at 2026-11-11T08:00, inside the trip but after the Task's window.to, is override-outside-trip at its at",
    dir: join(FIXTURES, 'repeat', 'override-outside-window'),
    error: {
      check: 'repeat',
      code: 'override-outside-trip',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/overrides/2026-11-09T21:00/at',
    },
  },
  {
    name: 'C18 fix round: an override at of the bare date 2026-11-20 is override-at-unreadable at its at',
    dir: join(FIXTURES, 'repeat', 'override-at-date-only'),
    error: {
      check: 'repeat',
      code: 'override-at-unreadable',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/overrides/2026-11-08T21:00/at',
    },
  },
  {
    name: 'C18 fix round: an override at of "2026-11-08 22:30" (no T) is override-at-unreadable at its at',
    dir: join(FIXTURES, 'repeat', 'override-at-unreadable'),
    error: {
      check: 'repeat',
      code: 'override-at-unreadable',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/overrides/2026-11-08T21:00/at',
    },
  },
  {
    name: 'C18 fix round: an override zone of Mars/Olympus is override-unknown-zone at its zone',
    dir: join(FIXTURES, 'repeat', 'override-unknown-zone'),
    error: {
      check: 'repeat',
      code: 'override-unknown-zone',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/overrides/2026-11-08T21:00/zone',
    },
  },
  {
    name: 'C18 fix round: a window.from of 2026-11-7 is window-unreadable at window/from',
    dir: join(FIXTURES, 'repeat', 'window-unreadable'),
    error: {
      check: 'repeat',
      code: 'window-unreadable',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/window/from',
    },
  },
  {
    name: 'a calendar entry at 2026-02-30T10:00 is time impossible-date at its at',
    dir: join(FIXTURES, 'time', 'impossible-day'),
    error: {
      check: 'time',
      code: 'impossible-date',
      file: '~demo/calendar/2026.json',
      path: '/harbor-tour/at',
    },
  },
];

describe('trip validate <dir> --json: the C6 bite fixtures', () => {
  describe.each(BITES.map((b) => ({ ...b, fixture: relative(FIXTURES, b.dir) })))(
    'tests/fixtures/$fixture',
    ({ name, dir, error }) => {
      it(`${name}: exactly that one error`, async () => {
        const { report } = await validate(dir);
        expect(keys(report.errors), JSON.stringify(report.errors)).toEqual([error]);
      });

      it(`${name}: exit 1, ok false`, async () => {
        const { code, report } = await validate(dir);
        expect(report.ok).toBe(false);
        expect(code).toBe(1);
      });

      it(`${name}: the error carries a message`, async () => {
        const { report } = await validate(dir);
        const found = report.errors.find((e) => e.check === error.check && e.code === error.code);
        expect(found, JSON.stringify(report.errors)).toBeDefined();
        expect(typeof found?.message).toBe('string');
        expect(found?.message.length ?? 0).toBeGreaterThan(0);
      });

      it(`${name}: the -fixed twin yields no error, exit 0`, async () => {
        const { code, report } = await validate(`${dir}-fixed`);
        expect(report.errors, JSON.stringify(report.errors)).toEqual([]);
        expect(report.ok).toBe(true);
        expect(code).toBe(0);
      });

      it(`${name}: the -fixed twin yields no ${error.check} warning either`, async () => {
        const { report } = await validate(`${dir}-fixed`);
        expect(report.warnings.filter((w) => w.check === error.check)).toEqual([]);
      });
    },
  );
});

describe('tests/fixtures/valid/repeat-subset: every CH1 part validates', () => {
  const dir = join(FIXTURES, 'valid', 'repeat-subset');

  it('FREQ, INTERVAL, BYHOUR, BYDAY and UNTIL on the end day (date, floating, UTC): exit 0, no errors', async () => {
    const { code, report } = await validate(dir);
    expect(report.errors, JSON.stringify(report.errors)).toEqual([]);
    expect(code).toBe(0);
  });

  it('no repeat or time finding among the warnings', async () => {
    const { report } = await validate(dir);
    expect(report.warnings.filter((w) => w.check === 'repeat' || w.check === 'time')).toEqual([]);
  });
});

interface WarningBite {
  name: string;
  dir: string;
  warning: Key;
}

/**
 * C18 (DESIGN-v25 §5.2): an override key matching no generated occurrence is a warning; a window
 * leaving no occurrence inside the trip skips the series, with a warning. Neither fails validate.
 */
const WARNING_BITES: WarningBite[] = [
  {
    name: 'an override keyed 2026-11-09T09:00 on a BYHOUR=21 series is an orphan: repeat override-orphan at its key',
    dir: join(FIXTURES, 'repeat', 'override-orphan'),
    warning: {
      check: 'repeat',
      code: 'override-orphan',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/overrides/2026-11-09T09:00',
    },
  },
  {
    name: 'a window.from of 2026-12-01 on a trip ending 2026-11-12 leaves no occurrence: repeat repeat-no-occurrence at its window',
    dir: join(FIXTURES, 'repeat', 'window-no-occurrence'),
    warning: {
      check: 'repeat',
      code: 'repeat-no-occurrence',
      file: HARBOR_FILE,
      path: '/2026-11-harbor-visit/tasks/0/window',
    },
  },
];

describe('trip validate <dir> --json: the C18 warning fixtures', () => {
  describe.each(WARNING_BITES.map((b) => ({ ...b, fixture: relative(FIXTURES, b.dir) })))(
    'tests/fixtures/$fixture',
    ({ name, dir, warning }) => {
      it(`${name}: exactly that one repeat warning`, async () => {
        const { report } = await validate(dir);
        expect(
          keys(report.warnings.filter((w) => w.check === 'repeat')),
          JSON.stringify(report.warnings),
        ).toEqual([warning]);
      });

      it(`${name}: a warning only: no error, ok true, exit 0`, async () => {
        const { code, report } = await validate(dir);
        expect(report.errors, JSON.stringify(report.errors)).toEqual([]);
        expect(report.ok).toBe(true);
        expect(code).toBe(0);
      });

      it(`${name}: the warning carries a message`, async () => {
        const { report } = await validate(dir);
        const found = report.warnings.find((w) => w.code === warning.code);
        expect(found, JSON.stringify(report.warnings)).toBeDefined();
        expect(found?.message.length ?? 0).toBeGreaterThan(0);
      });

      it(`${name}: the -fixed twin yields no repeat warning and no error`, async () => {
        const { code, report } = await validate(`${dir}-fixed`);
        expect(report.warnings.filter((w) => w.check === 'repeat')).toEqual([]);
        expect(report.errors, JSON.stringify(report.errors)).toEqual([]);
        expect(code).toBe(0);
      });
    },
  );
});
