/**
 * Face A: `trip resolve --explain` over the resolver goldens (plan v0.1 C6 acceptance; design:D73;
 * test-results/c6/contract.md "CLI"; residue C6-01, C6-12, R4-21).
 *
 *   trip resolve <dir> --explain --json --at <iso> --tz <zone> --user ~demo
 *
 * For each golden `packages/core/goldens/resolve/<name>.json` present, the command over its data
 * dir prints `{ok, schema, collections, trips}`, and `trips` equals the golden's `expected`, both
 * sides' findings compared as sorted lists with `message` dropped (contract pinned detail 7),
 * exit 0 (resolver findings don't change the exit code). Without
 * `--explain`, no trip carries an `explain` key. `trip resolve demo --explain` exits 0 and its
 * text names each demo trip.
 */
import { readFileSync, readdirSync } from 'node:fs';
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
const GOLDENS = join(ROOT, 'packages', 'core', 'goldens', 'resolve');
const AT = '2026-11-01T00:00:00Z';

interface Golden {
  at: string;
  tz: string;
  user: string;
  expected: Record<string, Record<string, unknown>>;
}

interface Output {
  ok?: boolean;
  schema?: number;
  collections?: Record<string, unknown>;
  trips?: Record<string, Record<string, unknown>>;
}

const goldens = readdirSync(GOLDENS)
  .filter((f) => f.endsWith('.json'))
  .sort();

function readGolden(file: string): Golden {
  return JSON.parse(readFileSync(join(GOLDENS, file), 'utf8')) as Golden;
}

const FINDING_KEYS = ['check', 'code', 'file', 'path'] as const;

/** A finding list without `message`, sorted by check, code, file, path (pinned detail 7). */
function findingList(list: unknown): unknown {
  if (!Array.isArray(list)) return list;
  const stripped = list.map((f: unknown) =>
    typeof f === 'object' && f !== null
      ? Object.fromEntries(Object.entries(f).filter(([k]) => k !== 'message'))
      : f,
  );
  const key = (f: unknown): string =>
    typeof f === 'object' && f !== null
      ? JSON.stringify(FINDING_KEYS.map((k) => (f as Record<string, unknown>)[k] ?? null))
      : JSON.stringify(f);
  return stripped.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Every trip with its findings as sorted, message-free lists (pinned detail 7). */
function withoutMessages(
  trips: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [id, trip] of Object.entries(trips)) {
    const copy = JSON.parse(JSON.stringify(trip)) as Record<string, unknown>;
    const raw: unknown = copy['findings'];
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const findings = raw as Record<string, unknown>;
      for (const key of ['errors', 'warnings']) findings[key] = findingList(findings[key]);
    }
    out[id] = copy;
  }
  return out;
}

async function resolveGolden(
  file: string,
  ...extra: string[]
): Promise<{ code: number; out: Output }> {
  const g = readGolden(file);
  const dir = join(GOLDENS, file.replace(/\.json$/, ''));
  const res = await run([
    'resolve',
    dir,
    ...extra,
    '--json',
    '--at',
    g.at,
    '--tz',
    g.tz,
    '--user',
    g.user,
  ]);
  let out: Output;
  try {
    out = JSON.parse(res.stdout) as Output;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

describe('trip resolve <golden dir> --explain --json (C6 acceptance; design:D73)', () => {
  it('finds the resolve goldens to run', () => {
    expect(goldens.length).toBeGreaterThan(0);
  });

  it.each(goldens)('%s: exit 0, and .trips equals the expected trips', async (file) => {
    const { code, out } = await resolveGolden(file, '--explain');
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(code).toBe(0);
    expect(out.schema).toBe(1);
    expect(typeof out.collections).toBe('object');
    expect(out.trips, 'the output has a trips key').toBeDefined();
    expect(withoutMessages(out.trips ?? {})).toEqual(withoutMessages(readGolden(file).expected));
  });

  it.each(goldens)('%s: without --explain, no trip carries explain', async (file) => {
    const { code, out } = await resolveGolden(file);
    expect(code).toBe(0);
    const trips = out.trips ?? {};
    const expected = withoutMessages(readGolden(file).expected);
    expect(Object.keys(trips).sort()).toEqual(Object.keys(expected).sort());
    for (const [id, trip] of Object.entries(withoutMessages(trips))) {
      expect(Object.keys(trip), id).not.toContain('explain');
      const rest = Object.fromEntries(
        Object.entries(expected[id] ?? {}).filter(([k]) => k !== 'explain'),
      );
      expect(trip, id).toEqual(rest);
    }
  });
});

describe('trip resolve demo --explain (C6 acceptance)', () => {
  const args = ['--seed', '1', '--at', AT, 'demo'];
  const demoTrips = (): { id: string; name: string }[] =>
    Object.entries(demo.demoFiles(1, Date.parse(AT)) as Record<string, Record<string, unknown>>)
      .filter(([path]) => path.startsWith('~demo/trips/'))
      .flatMap(([, file]) =>
        Object.entries(file)
          .filter(([k]) => k !== '$schema')
          .map(([id, trip]) => ({ id, name: String((trip as { name?: unknown }).name) })),
      );

  it('exits 0 and the text names each demo trip', async () => {
    const res = await run(['resolve', '--explain', ...args]);
    expect(res.code, res.stderr).toBe(0);
    const trips = demoTrips();
    expect(trips.length).toBeGreaterThan(0);
    for (const t of trips) expect(res.stdout, t.id).toContain(t.name);
  });

  it('--json: trips holds each demo trip, each with an explain', async () => {
    const res = await run(['resolve', '--explain', '--json', ...args]);
    expect(res.code, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout) as Output;
    const ids = demoTrips()
      .map((t) => t.id)
      .sort();
    expect(Object.keys(out.trips ?? {}).sort()).toEqual(ids);
    for (const id of ids) expect(Object.keys(out.trips?.[id] ?? {}), id).toContain('explain');
  });
});
