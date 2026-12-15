/**
 * The C6 resolver goldens (plan v0.1 C6 acceptance; DESIGN §3.2-§3.4, §5.2; design:D73;
 * test-results/c6/contract.md "Goldens" and "Pinned details"; residue C6-01). Each golden is
 * `packages/core/goldens/resolve/<name>.json` beside its data dir `<name>/` (`catalog/…`,
 * `~demo/…`, an optional `travel.json`). The JSON file holds the clock (`at`), the device zone
 * (`tz`), the overlay (`user`) and, per trip, the hand-computed `ResolvedTrip` (never generated
 * by the code under test).
 *
 * The driver reads the data dir into memory sources (the catalog at `/catalog`, the user's files
 * at `/<user>`), loads them under `defaults/manifest.json` (plus the dir's `travel.json`, if
 * any), resolves every trip with `defaults/tasks.json` as the built-in Task templates, and
 * compares each trip as JSON. Findings are compared as sorted lists (by check, code, file, path)
 * with `message` dropped (pinned detail 7). One `it` per trip, titled `<file>: <trip id>`.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { load, memorySource, validateDocuments } from './index.js';
import type { LoadOk, LoadResult, Mount } from './index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const DIR = join(HERE, '..', 'goldens', 'resolve');

/** The goldens the contract requires (test-results/c6/contract.md "Goldens"). */
const REQUIRED = [
  'amends-off.json',
  'kits-presets.json',
  'one-of.json',
  // C18: a daily BYHOUR=21 series across a two-zone trip, last evening kept (plan-v0.2 C18).
  'recurring-two-zone.json',
  'requires.json',
  'restock.json',
  'tasks.json',
  'triggers.json',
];

interface GoldenFile {
  description: string;
  at: string;
  tz: string;
  user: string;
  expected: Record<string, unknown>;
}

interface ResolveInput {
  load: LoadOk;
  nowMs: number;
  deviceZone: string;
  builtinTasks?: Record<string, unknown>;
}
type ResolveTrips = (input: ResolveInput) => Record<string, unknown>;

/** `resolveTrips` from core's index, or a clear failure while it doesn't exist yet. */
function resolveTrips(input: ResolveInput): Record<string, unknown> {
  const fn = (core as unknown as { resolveTrips?: ResolveTrips }).resolveTrips;
  if (typeof fn !== 'function') throw new Error('@trip/core does not export resolveTrips yet');
  return fn(input);
}

const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .sort();

function readGolden(file: string): GoldenFile {
  return JSON.parse(readFileSync(join(DIR, file), 'utf8')) as GoldenFile;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

const dataDirOf = (file: string): string => join(DIR, file.replace(/\.json$/, ''));

/** Every file under `dir`, keyed by its `/`-separated path relative to `dir`. */
function readTree(dir: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    const full = join(dir, name);
    const rel = prefix === '' ? name : `${prefix}/${name}`;
    if (statSync(full).isDirectory()) Object.assign(out, readTree(full, rel));
    else out[rel] = readFileSync(full, 'utf8');
  }
  return out;
}

/** `defaults/tasks.json`'s records, without `$schema`. */
function builtinTasks(): Record<string, unknown> {
  const doc = readJson(join(ROOT, 'defaults', 'tasks.json')) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(doc).filter(([k]) => k !== '$schema'));
}

/** The repo's `schema/*.json`, as the validator takes them. */
function schemaFiles(): { file: string; schema: unknown }[] {
  const dir = join(ROOT, 'schema');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ file: `schema/${f}`, schema: readJson(join(dir, f)) }));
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

/** A resolved (or expected) trip as JSON, its findings normalized by `findingList`. */
function comparable(trip: unknown): unknown {
  if (trip === undefined) return undefined;
  const json = JSON.parse(JSON.stringify(trip)) as Record<string, unknown>;
  const raw: unknown = json['findings'];
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const findings = raw as Record<string, unknown>;
    for (const key of ['errors', 'warnings']) findings[key] = findingList(findings[key]);
  }
  return json;
}

const loaded = new Map<string, Promise<LoadResult>>();

/** Loads one golden's data dir once per file. */
function loadGolden(file: string): Promise<LoadResult> {
  let out = loaded.get(file);
  if (out === undefined) {
    const golden = readGolden(file);
    const dataDir = dataDirOf(file);
    let manifest: unknown;
    try {
      manifest = readJson(join(dataDir, 'travel.json'));
    } catch {
      manifest = undefined;
    }
    const mounts: Mount[] = [
      { root: '/catalog', source: memorySource(readTree(join(dataDir, 'catalog'))) },
      { root: `/${golden.user}`, source: memorySource(readTree(join(dataDir, golden.user))) },
    ];
    out = load({
      builtin: readJson(join(ROOT, 'defaults', 'manifest.json')),
      ...(manifest === undefined ? {} : { manifest }),
      mounts,
    });
    loaded.set(file, out);
  }
  return out;
}

const resolved = new Map<string, Promise<Record<string, unknown>>>();

/** Loads and resolves one golden's data dir once per file. */
function resolveGolden(file: string): Promise<Record<string, unknown>> {
  let out = resolved.get(file);
  if (out === undefined) {
    out = (async () => {
      const golden = readGolden(file);
      const res = await loadGolden(file);
      if (!res.ok) throw new Error(`${file}: the data dir does not load: ${JSON.stringify(res)}`);
      return resolveTrips({
        load: res,
        nowMs: Date.parse(golden.at),
        deviceZone: golden.tz,
        builtinTasks: builtinTasks(),
      });
    })();
    resolved.set(file, out);
  }
  return out;
}

describe('the resolve goldens directory', () => {
  it('holds each golden the contract requires', () => {
    expect(files.length).toBeGreaterThanOrEqual(REQUIRED.length);
    for (const name of REQUIRED) expect(files, name).toContain(name);
  });

  it('defaults/tasks.json holds exactly the built-in restock template', () => {
    const doc = readJson(join(ROOT, 'defaults', 'tasks.json')) as Record<string, unknown>;
    expect(doc).toEqual({
      $schema: 'urn:trip:schema:tasks',
      restock: { text: { cel: "'Restock ' + role.name" } },
    });
  });

  it('defaults/tasks.json satisfies the tasks schema', () => {
    const out = validateDocuments(schemaFiles(), {
      'defaults/tasks.json': { ok: true, value: readJson(join(ROOT, 'defaults', 'tasks.json')) },
    });
    expect(out.errors).toEqual([]);
  });

  it.each(files)('%s: is well formed, with a data dir and at least one trip', (file) => {
    const golden = readGolden(file);
    expect(typeof golden.description).toBe('string');
    expect(Number.isNaN(Date.parse(golden.at))).toBe(false);
    expect(typeof golden.tz).toBe('string');
    expect(golden.user).toMatch(/^~[a-z0-9-]+$/);
    expect(Object.keys(golden.expected).length).toBeGreaterThan(0);
    expect(statSync(dataDirOf(file)).isDirectory()).toBe(true);
  });

  it.each(files)('%s: every data file declares its collection $schema', (file) => {
    const tree = readTree(dataDirOf(file));
    expect(Object.keys(tree).length).toBeGreaterThan(0);
    for (const [path, text] of Object.entries(tree)) {
      const doc = JSON.parse(text) as Record<string, unknown>;
      expect(doc['$schema'], path).toMatch(/^urn:trip:schema:[a-z-]+$/);
    }
  });

  it.each(files)('%s: every data file satisfies its schema', (file) => {
    const tree = readTree(dataDirOf(file));
    const docs = Object.fromEntries(
      Object.entries(tree)
        .filter(([path]) => path !== 'travel.json')
        .map(([path, text]) => [path, { ok: true as const, value: JSON.parse(text) as unknown }]),
    );
    expect(validateDocuments(schemaFiles(), docs).errors).toEqual([]);
  });

  it.each(files)('%s: the data dir loads, with every expected trip in it', async (file) => {
    const res = await loadGolden(file);
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const trips = Object.keys(res.collections['trips'] ?? {}).sort();
    expect(trips).toEqual(Object.keys(readGolden(file).expected).sort());
  });
});

for (const file of files) {
  const golden = readGolden(file);
  describe(file, () => {
    it(`${file}: resolves exactly the expected trips`, async () => {
      const trips = await resolveGolden(file);
      expect(Object.keys(trips)).toEqual(Object.keys(golden.expected).sort());
    });

    for (const [id, expected] of Object.entries(golden.expected)) {
      it(`${file}: ${id}`, async () => {
        const trips = await resolveGolden(file);
        expect(comparable(trips[id])).toEqual(comparable(expected));
      });
    }
  });
}
