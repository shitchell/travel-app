/**
 * Face A: `trip demo` (C0, plan v0.1 "C0 · seam skeleton"; design:D196).
 * The synthetic demo dataset: deterministic per `--seed` and `--at` (residue R4-02), with an
 * upcoming trip and a different multi-zone trip, on `~demo` / `example.org` only.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as cli from './index.js';

/** Contract A's entry point. Read off the module so this file compiles before it exists. */
type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

const AT = '2026-03-01T12:00:00Z';
const AT_PLUS_YEAR = '2027-03-01T12:00:00Z';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface Leg {
  id: string;
  name: string;
  zone: string;
  start: string;
  end: string;
}
interface Trip {
  id: string;
  name: string;
  start: string;
  end: string;
  legs: Leg[];
}
interface Demo {
  dataset: string;
  seed: number;
  at: string;
  mount: string;
  users: { id: string; name: string; email: string }[];
  trips: Trip[];
}
interface ErrorDoc {
  error: { code: string; message: string };
}

async function demo(...extra: string[]): Promise<{ code: number; stdout: string; doc: Demo }> {
  const res = await run(['demo', '--json', ...extra]);
  return { code: res.code, stdout: res.stdout, doc: JSON.parse(res.stdout) as Demo };
}

/** The UTC calendar date of an ISO date-time, as YYYY-MM-DD. */
function utcDate(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

function upcoming(doc: Demo): Trip[] {
  const today = utcDate(doc.at);
  return doc.trips.filter((t) => t.start > today);
}

/** A zone name from the time zone database ("Area/Place", or UTC), known to the runtime. */
function isZoneName(zone: string): boolean {
  if (zone !== 'UTC' && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(zone)) return false;
  try {
    new Date(0).toLocaleString('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Every string value anywhere in a JSON value. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

describe('trip demo --json: output form', () => {
  it('exits 0 and prints exactly one JSON document followed by a newline', async () => {
    const res = await run(['demo', '--json', '--seed', '1', '--at', AT]);
    expect(res.code).toBe(0);
    expect(res.stdout.endsWith('\n')).toBe(true);
    expect(res.stdout.endsWith('\n\n')).toBe(false);
    expect(() => JSON.parse(res.stdout) as unknown).not.toThrow();
  });

  it('carries dataset "demo", the seed, the --at instant and mount "~demo"', async () => {
    const { doc } = await demo('--seed', '7', '--at', AT);
    expect(doc.dataset).toBe('demo');
    expect(doc.seed).toBe(7);
    expect(typeof doc.at).toBe('string');
    expect(Date.parse(doc.at)).toBe(Date.parse(AT));
    expect(doc.mount).toBe('~demo');
  });

  it('has users with id, name and email strings', async () => {
    const { doc } = await demo('--at', AT);
    expect(doc.users.length).toBeGreaterThan(0);
    for (const u of doc.users) {
      expect(typeof u.id).toBe('string');
      expect(typeof u.name).toBe('string');
      expect(typeof u.email).toBe('string');
    }
  });

  it('has trips and legs with ids, names, YYYY-MM-DD dates (start <= end) and zone names', async () => {
    const { doc } = await demo('--at', AT);
    expect(doc.trips.length).toBeGreaterThanOrEqual(2);
    for (const t of doc.trips) {
      expect(typeof t.id).toBe('string');
      expect(typeof t.name).toBe('string');
      expect(t.start).toMatch(DATE_RE);
      expect(t.end).toMatch(DATE_RE);
      expect(t.start <= t.end).toBe(true);
      expect(t.legs.length).toBeGreaterThan(0);
      for (const l of t.legs) {
        expect(typeof l.id).toBe('string');
        expect(typeof l.name).toBe('string');
        expect(l.start).toMatch(DATE_RE);
        expect(l.end).toMatch(DATE_RE);
        expect(l.start <= l.end).toBe(true);
        expect(isZoneName(l.zone), `zone ${l.zone}`).toBe(true);
      }
    }
  });
});

describe('trip demo --json: seed and clock (R4-02)', () => {
  it('defaults the seed to 1', async () => {
    const { doc } = await demo('--at', AT);
    expect(doc.seed).toBe(1);
  });

  it('accepts seed 0 (the smallest non-negative integer)', async () => {
    const { code, doc } = await demo('--seed', '0', '--at', AT);
    expect(code).toBe(0);
    expect(doc.seed).toBe(0);
  });

  it('defaults --at to the real clock', async () => {
    const before = Date.now();
    const { doc } = await demo();
    const after = Date.now();
    const at = Date.parse(doc.at);
    expect(Number.isNaN(at)).toBe(false);
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(after + 1000);
  });

  it('is byte-identical for the same --seed and --at across two calls', async () => {
    const a = await run(['demo', '--json', '--seed', '3', '--at', AT]);
    const b = await run(['demo', '--json', '--seed', '3', '--at', AT]);
    expect(a.code).toBe(0);
    expect(b.stdout).toBe(a.stdout);
  });

  it('differs between two seeds at the same --at', async () => {
    const a = await run(['demo', '--json', '--seed', '1', '--at', AT]);
    const b = await run(['demo', '--json', '--seed', '2', '--at', AT]);
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(b.stdout).not.toBe(a.stdout);
  });
});

describe('trip demo --json: upcoming and multi-zone trips', () => {
  it.each([AT, AT_PLUS_YEAR])(
    'has a trip starting strictly after the --at date (%s)',
    async (at) => {
      const { doc } = await demo('--seed', '1', '--at', at);
      expect(upcoming(doc).length).toBeGreaterThan(0);
    },
  );

  it("moves the upcoming trip's dates with --at (same seed, +365 days)", async () => {
    const first = (await demo('--seed', '1', '--at', AT)).doc;
    const later = (await demo('--seed', '1', '--at', AT_PLUS_YEAR)).doc;
    const trip = upcoming(first)[0];
    expect(trip).toBeDefined();
    const same = later.trips.find((t) => t.id === trip?.id);
    expect(same, 'the upcoming trip keeps its id across --at').toBeDefined();
    expect(same?.start).not.toBe(trip?.start);
  });

  it('has a multi-zone trip (legs in >= 2 zones) that is not the upcoming trip', async () => {
    const { doc } = await demo('--seed', '1', '--at', AT);
    const multi = doc.trips.filter((t) => new Set(t.legs.map((l) => l.zone)).size >= 2);
    expect(multi.length).toBeGreaterThan(0);
    const pairs = upcoming(doc).flatMap((u) => multi.filter((m) => m.id !== u.id));
    expect(pairs.length).toBeGreaterThan(0);
  });
});

describe('trip demo --json: synthetic only', () => {
  it('gives every user an @example.org email', async () => {
    const { doc } = await demo('--seed', '1', '--at', AT);
    for (const u of doc.users) expect(u.email).toMatch(/@example\.org$/);
  });

  it('uses no @ outside @example.org and no http(s) URL host outside example.org', async () => {
    for (const seed of ['1', '2', '3']) {
      const { doc } = await demo('--seed', seed, '--at', AT);
      for (const s of strings(doc)) {
        for (const m of s.matchAll(/@([A-Za-z0-9.-]+)/g)) expect(m[1]).toBe('example.org');
        for (const m of s.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
          const host = new URL(m[0]).hostname;
          expect(host === 'example.org' || host.endsWith('.example.org'), host).toBe(true);
        }
      }
    }
  });
});

describe('trip --json: errors', () => {
  it('rejects an --at that is not an ISO date-time with code 2 and bad-option', async () => {
    const res = await run(['demo', '--json', '--at', 'not-a-date']);
    expect(res.code).toBe(2);
    const doc = JSON.parse(res.stdout) as ErrorDoc;
    expect(doc.error.code).toBe('bad-option');
    expect(typeof doc.error.message).toBe('string');
  });

  it.each([
    '2026-02-31T00:00Z',
    '2026-04-31T00:00Z',
    '2027-02-29T00:00Z',
    '2026-13-01T00:00Z',
    '2026-00-10T00:00Z',
    '2026-01-00T00:00Z',
    '2026-01-01T24:00Z',
    '2026-01-01T00:60Z',
    '2026-01-01T00:00:60Z',
    '2026-01-01T00:00+24:00',
    '2026-01-01T00:00-01:60',
  ])('rejects the impossible --at %s with code 2 and bad-option (no roll-over)', async (at) => {
    const res = await run(['demo', '--json', '--at', at]);
    expect(res.code).toBe(2);
    const doc = JSON.parse(res.stdout) as ErrorDoc;
    expect(doc.error.code).toBe('bad-option');
    expect(typeof doc.error.message).toBe('string');
  });

  it.each([
    ['2028-02-29T00:00Z', '2028-02-29T00:00:00.000Z'],
    ['2026-12-31T23:59:59Z', '2026-12-31T23:59:59.000Z'],
    ['2026-06-30T12:00+23:59', '2026-06-29T12:01:00.000Z'],
    ['2026-06-30T12:00-05:30', '2026-06-30T17:30:00.000Z'],
  ])('accepts the in-range edge --at %s as the instant %s', async (at, iso) => {
    const res = await run(['demo', '--json', '--at', at]);
    expect(res.code).toBe(0);
    expect((JSON.parse(res.stdout) as { at: unknown }).at).toBe(iso);
  });

  it.each(['-1', 'seven', '1.5'])(
    'rejects --seed %s (not a non-negative integer) with code 2 and bad-option',
    async (seed) => {
      const res = await run(['demo', '--json', '--seed', seed, '--at', AT]);
      expect(res.code).toBe(2);
      const doc = JSON.parse(res.stdout) as ErrorDoc;
      expect(doc.error.code).toBe('bad-option');
      expect(typeof doc.error.message).toBe('string');
    },
  );

  it('rejects an unknown command with code 2 and unknown-command', async () => {
    const res = await run(['nope', '--json']);
    expect(res.code).toBe(2);
    const doc = JSON.parse(res.stdout) as ErrorDoc;
    expect(doc.error.code).toBe('unknown-command');
    expect(typeof doc.error.message).toBe('string');
  });
});

describe('trip demo without --json', () => {
  it('exits 0 with non-empty human text that is not JSON', async () => {
    const res = await run(['demo', '--at', AT]);
    expect(res.code).toBe(0);
    expect(res.stdout.trim().length).toBeGreaterThan(0);
    expect(() => JSON.parse(res.stdout) as unknown).toThrow();
  });
});

describe('the trip bin', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const readJson = (p: string): Record<string, unknown> =>
    JSON.parse(readFileSync(join(root, p), 'utf8')) as Record<string, unknown>;

  it('packages/cli exposes a `trip` bin', () => {
    const bin = readJson('packages/cli/package.json')['bin'] as Record<string, string> | undefined;
    expect(typeof bin?.['trip']).toBe('string');
  });

  it('the root package.json depends on @trip/cli as workspace:*', () => {
    const pkg = readJson('package.json');
    const deps = {
      ...(pkg['dependencies'] as Record<string, string> | undefined),
      ...(pkg['devDependencies'] as Record<string, string> | undefined),
    };
    expect(deps['@trip/cli']).toBe('workspace:*');
  });
});
