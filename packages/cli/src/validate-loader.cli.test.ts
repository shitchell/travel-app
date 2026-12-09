/**
 * Face A: what C3 adds to `trip validate` (plan v0.1 C3 acceptance note; residue C3-03, C3-08;
 * DESIGN §9 pass 2).
 *
 * After the schema check passes, `trip validate` loads the target (as `trip resolve` does, once
 * per overlay present, or catalog alone) and reports load errors as check `load` and each `x-ref`
 * value naming no record in its target collection as check `refs` (`file`, JSON-pointer `path`,
 * message naming the collection and the ID). `--only data` still runs both; `--file` runs the
 * schema check only. `trip demo`'s files gain a `travel.json`.
 */
import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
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

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');
// Not under invalid/: that dir holds schema failures (validator.test.ts), and this one passes the
// schema check and fails only the refs check.
const DANGLING = join(FIXTURES, 'refs', 'dangling-ref');
const TRIP_FILE = '~demo/trips/2026-11-harbor-visit.json';
const AT = '2026-03-01T12:00:00Z';

interface Finding {
  check: string;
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

function expectDanglingLeg(report: Report): void {
  const refs = report.errors.filter((e) => e.check === 'refs');
  expect(refs, JSON.stringify(report.errors)).toHaveLength(1);
  const f = refs[0] as Finding;
  expect(f.file).toBe(TRIP_FILE);
  expect(f.path).toBe('/2026-11-harbor-visit/legs/1/location');
  expect(f.message).toContain('locations');
  expect(f.message).toContain('example.nowhere');
}

describe('trip validate <dir>: dangling references (C3-08 bite test)', () => {
  it('a leg naming a location absent from the catalog: exit 1, one refs error at its pointer', async () => {
    const { code, report } = await validate(DANGLING);
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    expectDanglingLeg(report);
  });

  it('the schema check passed first: no data error for the same fixture', async () => {
    const { report } = await validate(DANGLING);
    expect(report.errors.filter((e) => e.check === 'data')).toEqual([]);
  });

  it('exits 1 without --json too', async () => {
    const res = await run(['validate', DANGLING]);
    expect(res.code).toBe(1);
  });

  it('--only data still runs the refs check', async () => {
    const { code, report } = await validate('--only', 'data', DANGLING);
    expect(code).toBe(1);
    expectDanglingLeg(report);
  });

  it('--file runs the schema check only: the same trip file alone exits 0', async () => {
    const { code, report } = await validate('--file', join(DANGLING, TRIP_FILE));
    expect(report.errors).toEqual([]);
    expect(code).toBe(0);
  });
});

// C5's CEL-types check (residue C5-10; test-results/c5/contract.md "trip validate"). These
// fixtures pass the schema and refs checks and fail only the cel check (and, from C6, the
// resolver's runtime evaluation of the same due, residue C6-08).
const CEL_TYPE = join(FIXTURES, 'cel', 'type-error');
const CEL_RESULT = join(FIXTURES, 'cel', 'result-type');
const CEL_PATH = '/2026-11-harbor-visit/tasks/0/due/cel';

describe('trip validate <dir>: CEL types (C5-10 bite test)', () => {
  it("a due of days_before(trip.start, '14'): exit 1, one cel-type error at its pointer", async () => {
    const { code, report } = await validate(CEL_TYPE);
    expect(code).toBe(1);
    expect(report.ok).toBe(false);
    const cel = report.errors.filter((e) => e.check === 'cel');
    expect(cel, JSON.stringify(report.errors)).toHaveLength(1);
    expect(cel[0]).toEqual(
      expect.objectContaining({ check: 'cel', code: 'cel-type', file: TRIP_FILE, path: CEL_PATH }),
    );
  });

  it('a due of trip.name (a string): exit 1, one cel-result-type error at its pointer', async () => {
    const { code, report } = await validate(CEL_RESULT);
    expect(code).toBe(1);
    const cel = report.errors.filter((e) => e.check === 'cel');
    expect(cel, JSON.stringify(report.errors)).toHaveLength(1);
    expect(cel[0]).toEqual(
      expect.objectContaining({
        check: 'cel',
        code: 'cel-result-type',
        file: TRIP_FILE,
        path: CEL_PATH,
      }),
    );
  });

  // C6: `trip validate` also runs the resolver (residue C6-08), which evaluates the due and
  // reports the evaluation failure as `resolve` / `cel-eval` at the Task's `due`; nothing else.
  it('the cel fixtures fail nothing but the cel check and the resolver cel-eval at the due', async () => {
    for (const dir of [CEL_TYPE, CEL_RESULT]) {
      const { report } = await validate(dir);
      expect(
        report.errors
          .filter((e) => e.check !== 'cel')
          .map(({ check, code, file, path }) => ({ check, code, file, path })),
        dir,
      ).toEqual([
        {
          check: 'resolve',
          code: 'cel-eval',
          file: TRIP_FILE,
          path: '/2026-11-harbor-visit/tasks/0/due',
        },
      ]);
    }
  });

  it.each(['environment-when', 'capability-target'])(
    'tests/fixtures/valid/%s: its CEL type-checks, no cel finding',
    async (name) => {
      const { code, report } = await validate(join(FIXTURES, 'valid', name));
      expect([...report.errors, ...report.warnings].filter((f) => f.check === 'cel')).toEqual([]);
      expect(code).toBe(0);
    },
  );
});

describe('trip validate <dir>: load errors (C3-08)', () => {
  it('a duplicate ID across two files: exit 1, a load error with code duplicate-id', async () => {
    const { code, report } = await validate(join(FIXTURES, 'loader', 'duplicate-id'));
    expect(code).toBe(1);
    expect(report.errors).toContainEqual(
      expect.objectContaining({ check: 'load', code: 'duplicate-id' }),
    );
  });

  it('a dir with several overlays is loaded once per overlay, not refused: exit 0', async () => {
    const { code, report } = await validate(join(FIXTURES, 'loader', 'two-users'));
    expect(report.errors).toEqual([]);
    expect(code).toBe(0);
  });

  it('the annotations fixture validates: exit 0', async () => {
    const { code, report } = await validate(join(FIXTURES, 'loader', 'annotations'));
    expect(report.errors).toEqual([]);
    expect(code).toBe(0);
  });
});

describe('every tests/fixtures/valid/*/ dir validates with the refs check (C3-08)', () => {
  const dir = join(FIXTURES, 'valid');
  const names = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory());

  it('there are valid fixtures to check', () => {
    expect(names.length).toBeGreaterThan(0);
  });

  it.each(names)('tests/fixtures/valid/%s: exit 0, no errors', async (name) => {
    const { code, report } = await validate(join(dir, name));
    expect(report.errors, JSON.stringify(report.errors)).toEqual([]);
    expect(code).toBe(0);
  });
});

describe("trip demo's files include travel.json (C3-03)", () => {
  it('travel.json declares the manifest $schema and the app schema version 1', () => {
    const files = demo.demoFiles(1, Date.parse(AT));
    expect(files['travel.json']).toEqual(
      expect.objectContaining({ $schema: 'urn:trip:schema:manifest', schema: 1 }),
    );
  });

  it('trip validate demo still exits 0 with no errors and no warnings', async () => {
    const { code, report } = await validate('--seed', '1', '--at', AT, 'demo');
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(code).toBe(0);
  });
});
