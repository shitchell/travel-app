/**
 * Face A: `trip fmt` (plan v0.1 C8; residue C8-10, C8-13; design:D76).
 *
 *   trip fmt [--json] [--write] <data dir>
 *
 * Checks every `*.json` under the dir whose `$schema` is a `urn:trip:schema:` id (`.git` skipped,
 * symlinks not followed, `*.jsonl` never touched) against the canonical form: `$schema` first,
 * then array-index keys (`"9"`, `"10"`) in numeric order, then the rest by code point, at every
 * depth (the fold's bytes, C8-14); arrays in order; two-space indent; LF; one trailing newline;
 * string values unchanged. A newer `travel.json` is `{ok: false, refusal}`, exit 1. Reports by default; `--write` rewrites only the files not in
 * canonical form. IDs failing their collection's `idPattern` are reported (`bad-id`), never
 * renamed. JSON: `{ok, write, unformatted, formatted, unreadable: [{file, message}], ids}`; `ok`
 * (exit 0) when `unformatted`, `unreadable` and `ids` are all empty, else exit 1.
 *
 * The canonical bytes are computed here, independently of the implementation (`canonText`).
 */
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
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
const AT = '2026-11-01T00:00:00Z';

interface Finding {
  check?: unknown;
  code?: unknown;
  file?: unknown;
  path?: unknown;
  message?: unknown;
}
interface FmtOut {
  ok?: unknown;
  write?: unknown;
  unformatted?: string[];
  formatted?: string[];
  unreadable?: { file?: unknown; message?: unknown }[];
  ids?: Finding[];
  refusal?: { code?: unknown; message?: unknown };
  error?: { code?: unknown; message?: unknown };
}

async function fmt(...args: string[]): Promise<{ code: number; out: FmtOut }> {
  const res = await run(['fmt', '--json', ...args]);
  let out: FmtOut;
  try {
    out = JSON.parse(res.stdout) as FmtOut;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

/** Code-point order (not UTF-16 code-unit order, which is what `Array.prototype.sort` uses). */
function byCodePoint(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/**
 * The canonical value: `$schema` first, then keys by code point, at every depth. A JS object
 * keeps array-index keys first in numeric order whatever the insertion order, so `"9"` comes
 * before `"10"` here as in the fold's bytes (C8-14).
 */
function canon(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canon);
  if (typeof value !== 'object' || value === null) return value;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort((a, b) =>
    a === '$schema' ? -1 : b === '$schema' ? 1 : byCodePoint(a, b),
  );
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = canon(obj[k]);
  return out;
}

/** The canonical file text of a JSON value. */
const canonText = (value: unknown): string => `${JSON.stringify(canon(value), null, 2)}\n`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trip-c8-'));
  dirs.push(dir);
  return dir;
}

function writeRaw(dir: string, path: string, text: string): void {
  const full = join(dir, ...path.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

const readRaw = (dir: string, path: string): string =>
  readFileSync(join(dir, ...path.split('/')), 'utf8');

/** A data dir holding the demo (seed 1, at AT) with every file written canonically. */
function canonicalDir(): string {
  const dir = tempDir();
  for (const [path, value] of Object.entries(demo.demoFiles(1, Date.parse(AT)))) {
    writeRaw(dir, path, canonText(value));
  }
  return dir;
}

/** Every regular file under `dir` (`.git` included, symlinks skipped): path → bytes (base64). */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      const key = relative(dir, full).split(sep).join('/');
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) visit(full);
      else out[key] = readFileSync(full).toString('base64');
    }
  };
  visit(dir);
  return out;
}

/** Sets every regular file's mtime to a fixed past instant and returns them. */
function pinMtimes(dir: string): Record<string, number> {
  const past = new Date('2020-01-01T00:00:00Z');
  const out: Record<string, number> = {};
  for (const path of Object.keys(snapshot(dir))) {
    const full = join(dir, ...path.split('/'));
    utimesSync(full, past, past);
    out[path] = statSync(full).mtimeMs;
  }
  return out;
}

const sorted = (xs: readonly string[] | undefined): string[] => [...(xs ?? [])].sort();

const TRIPS = 'urn:trip:schema:trips';

/** A trip record whose canonical order differs from its insertion order at several depths. */
function tripRecord(name: string): Record<string, unknown> {
  return {
    start: '2026-12-01',
    name,
    end: '2026-12-05',
    // Arrays keep their order: the second Leg's `from` is earlier, and it stays second.
    legs: [
      { to: '2026-12-05', location: 'example.harbor', from: '2026-12-03' },
      { location: 'example.summit', from: '2026-12-01', to: '2026-12-03' },
    ],
    notes: '  two  spaces\tand a tab, kept  ',
    // Code-point order puts 'Zeta' (Z = 0x5A) before 'alpha' (a = 0x61), and U+FF5E before
    // U+1F600, though U+1F600's first UTF-16 unit (0xD83D) sorts before 0xFF5E.
    'x-extra': { alpha: 1, Zeta: 2, '\u{1F600}': 3, '～': 4 },
  };
}

/** The not-canonical files a case adds, by path, with their text. */
function messyFiles(): Record<string, string> {
  const doc = (id: string): Record<string, unknown> => ({ $schema: TRIPS, [id]: tripRecord(id) });
  const top = { '2026-12-top': canon(tripRecord('2026-12-top')), $schema: TRIPS };
  const canonical = (id: string): string => canonText(doc(id));
  return {
    // $schema not first at the top level; nested objects already canonical.
    '~demo/trips/2026-12-top.json': `${JSON.stringify(top, null, 2)}\n`,
    // Top level fine, nested keys in insertion order (record, Legs, x-extra).
    '~demo/trips/2026-12-nested.json': `${JSON.stringify(
      { $schema: TRIPS, '2026-12-nested': tripRecord('2026-12-nested') },
      null,
      2,
    )}\n`,
    '~demo/trips/2026-12-indent.json': `${JSON.stringify(canon(doc('2026-12-indent')), null, 4)}\n`,
    // No trailing newline.
    '~demo/trips/2026-12-bare.json': canonical('2026-12-bare').replace(/\n$/, ''),
    // Two trailing newlines.
    '~demo/trips/2026-12-double.json': `${canonical('2026-12-double')}\n`,
    '~demo/trips/2026-12-crlf.json': canonical('2026-12-crlf').replace(/\n/g, '\r\n'),
  };
}

function messyDir(): { dir: string; messy: Record<string, string> } {
  const dir = canonicalDir();
  const messy = messyFiles();
  for (const [path, text] of Object.entries(messy)) writeRaw(dir, path, text);
  return { dir, messy };
}

describe('trip fmt: a canonical dir (C8-10)', () => {
  it('exits 0 with ok and every list empty', async () => {
    const dir = canonicalDir();
    const { code, out } = await fmt(dir);
    expect(out).toEqual({
      ok: true,
      write: false,
      unformatted: [],
      formatted: [],
      unreadable: [],
      ids: [],
    });
    expect(code).toBe(0);
  });

  it('--write on a canonical dir changes no file and no mtime', async () => {
    const dir = canonicalDir();
    const before = snapshot(dir);
    const mtimes = pinMtimes(dir);
    const { code, out } = await fmt('--write', dir);
    expect(code).toBe(0);
    expect(out.write).toBe(true);
    expect(out.formatted).toEqual([]);
    expect(snapshot(dir)).toEqual(before);
    for (const [path, mtime] of Object.entries(mtimes)) {
      expect(statSync(join(dir, ...path.split('/'))).mtimeMs, path).toBe(mtime);
    }
  });

  it('without --json: exit 0', async () => {
    const res = await run(['fmt', canonicalDir()]);
    expect(res.code).toBe(0);
  });
});

describe('trip fmt: report mode lists what is not canonical and writes nothing (C8-10)', () => {
  it('lists out-of-order (top and nested), 4-space, newline and CRLF files, exit 1', async () => {
    const { dir, messy } = messyDir();
    const { code, out } = await fmt(dir);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.write).toBe(false);
    expect(sorted(out.unformatted)).toEqual(sorted(Object.keys(messy)));
    expect(out.formatted).toEqual([]);
    expect(out.unreadable).toEqual([]);
    expect(out.ids).toEqual([]);
  });

  it('no file changed (bytes compared before and after)', async () => {
    const { dir, messy } = messyDir();
    const before = snapshot(dir);
    const { code, out } = await fmt(dir);
    expect(code).toBe(1);
    expect(out.unformatted).toHaveLength(Object.keys(messy).length);
    expect(snapshot(dir)).toEqual(before);
  });

  it('a file in UTF-16 order but not code-point order is not canonical', async () => {
    const dir = canonicalDir();
    const path = '~demo/trips/2026-12-units.json';
    const rec = canon(tripRecord('2026-12-units')) as Record<string, unknown>;
    // Re-sort x-extra by UTF-16 code units (JS's default sort), which puts U+1F600 first.
    const extra = rec['x-extra'] as Record<string, unknown>;
    const units = Object.fromEntries(
      Object.keys(extra)
        .sort()
        .map((k) => [k, extra[k]]),
    );
    const doc = { $schema: TRIPS, '2026-12-units': { ...rec, 'x-extra': units } };
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    expect(text).not.toBe(canonText(doc));
    writeRaw(dir, path, text);
    const { code, out } = await fmt(dir);
    expect(code).toBe(1);
    expect(out.unformatted).toEqual([path]);
  });

  it('without --json: exit 1', async () => {
    const { dir } = messyDir();
    const res = await run(['fmt', dir]);
    expect(res.code).toBe(1);
  });

  it('without --json, the failure text goes to stderr, stdout empty (C8-13, C8-14 SF7)', async () => {
    const { dir } = messyDir();
    const res = await run(['fmt', dir]);
    expect(res.code).toBe(1);
    expect(res.stdout).toBe('');
    expect(res.stderr).toMatch(/2026-12-top\.json/);
  });

  it('without --json, a success prints to stdout, stderr empty (C8-13)', async () => {
    const res = await run(['fmt', canonicalDir()]);
    expect(res.code).toBe(0);
    expect(res.stdout).not.toBe('');
    expect(res.stderr).toBe('');
  });
});

describe('trip fmt: array-index keys come first, in numeric order (C8-14 SF8; C7-08)', () => {
  // The canonical order is the fold's bytes: `JSON.stringify` emits keys that are array indexes
  // ("9", "10") first in numeric order, then the rest by code point. So "9" precedes "10", though
  // by code point "1" (0x31) sorts before "9" (0x39).
  const path = '~demo/trips/2026-12-numbered.json';
  const head = `{\n  "$schema": "${TRIPS}",\n  "2026-12-numbered": {\n    "end": "2026-12-05",\n    "start": "2026-12-01",\n    "x-extra": {\n`;
  const tail = '    }\n  }\n}\n';
  const numeric = `${head}      "9": 1,\n      "10": 2,\n      "a": 3\n${tail}`;
  const byCodePointOnly = `${head}      "10": 2,\n      "9": 1,\n      "a": 3\n${tail}`;

  it('"9" then "10" (numeric order first) is fmt-clean', async () => {
    const dir = canonicalDir();
    writeRaw(dir, path, numeric);
    const { code, out } = await fmt(dir);
    expect(out.unformatted).toEqual([]);
    expect(out.ok).toBe(true);
    expect(code).toBe(0);
  });

  it('"10" before "9" is reported, and --write rewrites it as "9", "10"', async () => {
    const dir = canonicalDir();
    writeRaw(dir, path, byCodePointOnly);
    const report = await fmt(dir);
    expect(report.code).toBe(1);
    expect(report.out.unformatted).toEqual([path]);
    const written = await fmt('--write', dir);
    expect(written.out.formatted).toEqual([path]);
    expect(readRaw(dir, path)).toBe(numeric);
  });

  it('a fold-written ratings table with instance labels "9" and "10" is fmt-clean', async () => {
    const dir = canonicalDir();
    const up = Object.keys(demo.demoFiles(1, Date.parse(AT)))
      .find((p) => p.startsWith('~demo/trips/') && p.endsWith('-upcoming.json'))
      ?.slice('~demo/trips/'.length, -'.json'.length);
    if (up === undefined) throw new Error('the demo has no upcoming trip');
    const phone = '01JC000000000000000000PA01';
    const op = (n: number, instance: string): string =>
      `${JSON.stringify({
        v: 1,
        id: `01JB${String(n).padStart(22, '0')}`,
        dev: phone,
        actor: '~demo',
        hlc: `2026-10-31T12:00:00.00${String(n)}Z/0000/${phone}`,
        target: {
          collection: 'ratings/usage',
          key: { trip: up, role: 'example.lamp', model: 'example.lamp.small', instance },
        },
        field: 'v',
        op: 'set',
        value: n,
      })}\n`;
    // "10" is folded first, so insertion order alone would put it first.
    writeRaw(dir, `~demo/ops/${phone}/2026-10.jsonl`, op(1, '10') + op(2, '9'));
    const fold = await run(['apply-ops', '--json', '--write', '--at', AT, dir]);
    expect(fold.code, fold.stdout).toBe(0);
    const table = readRaw(dir, '~demo/ratings/usage.json');
    expect(table.indexOf('"9"')).toBeLessThan(table.indexOf('"10"'));
    const { code, out } = await fmt(dir);
    expect(out.unformatted).toEqual([]);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(code).toBe(0);
  });
});

describe('trip fmt: a newer travel.json is refused (C8-14 SF2; design:D77)', () => {
  it('exit 1, refusal newer-schema; --write leaves every byte as it was', async () => {
    const { dir } = messyDir();
    writeRaw(
      dir,
      'travel.json',
      `${JSON.stringify({ collections: {}, $schema: 'urn:trip:schema:manifest', schema: 2 })}\n`,
    );
    const before = snapshot(dir);
    const report = await fmt(dir);
    expect(report.code, JSON.stringify(report.out)).toBe(1);
    expect(report.out.ok).toBe(false);
    expect(report.out.refusal?.code).toBe('newer-schema');
    const { code, out } = await fmt('--write', dir);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.refusal?.code).toBe('newer-schema');
    expect(snapshot(dir)).toEqual(before);
  });

  it('without --json: exit 1, the refusal on stderr', async () => {
    const dir = canonicalDir();
    writeRaw(
      dir,
      'travel.json',
      canonText({ $schema: 'urn:trip:schema:manifest', schema: 2, collections: {} }),
    );
    const res = await run(['fmt', dir]);
    expect(res.code).toBe(1);
    expect(res.stdout).toBe('');
    expect(res.stderr).not.toBe('');
  });
});

describe('trip fmt --write rewrites exactly the non-canonical files (C8-10)', () => {
  it('lists them in formatted, leaves unformatted empty, ok and exit 0', async () => {
    const { dir, messy } = messyDir();
    const { code, out } = await fmt('--write', dir);
    expect(out.write).toBe(true);
    expect(sorted(out.formatted)).toEqual(sorted(Object.keys(messy)));
    expect(out.unformatted).toEqual([]);
    expect(out.ok).toBe(true);
    expect(code).toBe(0);
  });

  it('each rewritten file holds exactly the canonical bytes', async () => {
    const { dir, messy } = messyDir();
    await fmt('--write', dir);
    for (const [path, text] of Object.entries(messy)) {
      expect(readRaw(dir, path), path).toBe(canonText(JSON.parse(text)));
    }
  });

  it('$schema first and code-point key order at every depth; arrays and strings kept', async () => {
    const { dir } = messyDir();
    await fmt('--write', dir);
    const doc = JSON.parse(readRaw(dir, '~demo/trips/2026-12-nested.json')) as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(doc)).toEqual(['$schema', '2026-12-nested']);
    const rec = doc['2026-12-nested'] ?? {};
    expect(Object.keys(rec)).toEqual(['end', 'legs', 'name', 'notes', 'start', 'x-extra']);
    expect(Object.keys(rec['x-extra'] as object)).toEqual(['Zeta', 'alpha', '～', '\u{1F600}']);
    expect(rec['legs']).toEqual([
      { from: '2026-12-03', location: 'example.harbor', to: '2026-12-05' },
      { from: '2026-12-01', location: 'example.summit', to: '2026-12-03' },
    ]);
    expect(Object.keys((rec['legs'] as object[])[0] ?? {})).toEqual(['from', 'location', 'to']);
    expect(rec['notes']).toBe('  two  spaces\tand a tab, kept  ');
  });

  it('other files keep their bytes and mtimes', async () => {
    const { dir, messy } = messyDir();
    const before = snapshot(dir);
    const mtimes = pinMtimes(dir);
    const { out } = await fmt('--write', dir);
    expect(out.formatted).toHaveLength(Object.keys(messy).length);
    const after = snapshot(dir);
    for (const path of Object.keys(before)) {
      if (Object.hasOwn(messy, path)) continue;
      expect(after[path], path).toBe(before[path]);
      expect(statSync(join(dir, ...path.split('/'))).mtimeMs, path).toBe(mtimes[path]);
    }
  });

  it('a re-run reports ok with nothing to do', async () => {
    const { dir } = messyDir();
    await fmt('--write', dir);
    const { code, out } = await fmt(dir);
    expect(code).toBe(0);
    expect(out.ok).toBe(true);
    expect(out.unformatted).toEqual([]);
  });
});

describe('trip fmt: IDs are reported, never renamed (C8-10)', () => {
  function badIdDir(): { dir: string; tripPath: string } {
    const dir = canonicalDir();
    const tripPath = '~demo/trips/2026-12-bad.json';
    writeRaw(
      dir,
      tripPath,
      canonText({ $schema: TRIPS, Bad_Trip: { start: '2026-12-01', end: '2026-12-05' } }),
    );
    const locations = JSON.parse(readRaw(dir, 'catalog/locations.json')) as Record<string, unknown>;
    locations['example.Upper'] = { name: 'Upper', tz: 'UTC' };
    writeRaw(dir, 'catalog/locations.json', canonText(locations));
    return { dir, tripPath };
  }

  it('a trip ID and a location ID failing idPattern are bad-id findings, exit 1', async () => {
    const { dir } = badIdDir();
    const { code, out } = await fmt(dir);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.unformatted).toEqual([]);
    const ids = out.ids ?? [];
    expect(ids.length).toBeGreaterThan(0);
    for (const f of ids) expect(f.code).toBe('bad-id');
    expect(ids.some((f) => String(f.message).includes('Bad_Trip'))).toBe(true);
    expect(ids.some((f) => String(f.message).includes('example.Upper'))).toBe(true);
  });

  it('--write never renames them: the keys and bytes are unchanged', async () => {
    const { dir, tripPath } = badIdDir();
    const before = snapshot(dir);
    const { code, out } = await fmt('--write', dir);
    expect(code).toBe(1);
    expect(out.ids?.some((f) => f.code === 'bad-id')).toBe(true);
    expect(Object.keys(JSON.parse(readRaw(dir, tripPath)) as object)).toContain('Bad_Trip');
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('trip fmt: an unreadable trip file (C8-10)', () => {
  const path = '~demo/trips/2026-12-broken.json';
  const text = `{\n  "$schema": "${TRIPS}",\n  "2026-12-broken": {\n    "start": `;

  it('is listed in unreadable with a message, exit 1', async () => {
    const dir = canonicalDir();
    writeRaw(dir, path, text);
    const { code, out } = await fmt(dir);
    expect(code).toBe(1);
    expect(out.ok).toBe(false);
    expect(out.unreadable).toHaveLength(1);
    expect(out.unreadable?.[0]?.file).toBe(path);
    expect(typeof out.unreadable?.[0]?.message).toBe('string');
    expect(out.unformatted).not.toContain(path);
  });

  it('is not rewritten by --write', async () => {
    const dir = canonicalDir();
    writeRaw(dir, path, text);
    const { code, out } = await fmt('--write', dir);
    expect(code).toBe(1);
    expect(readRaw(dir, path)).toBe(text);
    expect(out.formatted).not.toContain(path);
    expect(out.unreadable?.map((u) => u.file)).toContain(path);
  });
});

describe('trip fmt: files it never lists or touches (C8-10)', () => {
  const OP_LINE =
    '{"v":1,"id":"01M82V7M00000000000000PA01","dev":"01JC000000000000000000PA01",' +
    '"actor":"~demo","hlc":"2026-11-23T08:14:03.120Z/0000/01JC000000000000000000PA01",' +
    '"target":{"collection":"state/ticks","key":{"trip":"2026-11-demo-trip",' +
    '"item":{"type":"task","id":"pack-bag"}}},"field":"done","op":"set","value":true}\n';
  const others: Record<string, string> = {
    // An op log: keys out of order on one line, never reformatted.
    '~demo/ops/01JC000000000000000000PA01/2026-11.jsonl': OP_LINE,
    // JSON whose $schema is not a trip schema id.
    'tools/editor.json': '{"$schema": "https://example.org/schema/editor", "z": 1, "a": 2}',
    // JSON with no $schema at all.
    'tools/plain.json': '{\n    "b": 1,\n    "a": 2\n}',
    // A trip-schema file inside .git.
    '.git/stash.json': `{"z": 1, "$schema": "${TRIPS}"}`,
  };

  it('a .jsonl op file, non-trip JSON and .git are not listed, and --write leaves them', async () => {
    const dir = canonicalDir();
    for (const [path, text] of Object.entries(others)) writeRaw(dir, path, text);
    const { out } = await fmt('--write', dir);
    const listed = [...(out.unformatted ?? []), ...(out.formatted ?? [])];
    expect(out.write).toBe(true);
    for (const [path, text] of Object.entries(others)) {
      expect(listed, path).not.toContain(path);
      expect(
        (out.unreadable ?? []).map((u) => u.file),
        path,
      ).not.toContain(path);
      expect(readRaw(dir, path), path).toBe(text);
    }
    expect(out.formatted).toEqual([]);
  });

  it('a symlinked trip file is not followed: its target is not rewritten', async () => {
    const dir = canonicalDir();
    const outside = tempDir();
    const target = join(outside, 'linked.json');
    const text = `{"2026-12-linked": {"start": "2026-12-01", "end": "2026-12-02"}, "$schema": "${TRIPS}"}`;
    writeFileSync(target, text);
    const link = join(dir, '~demo', 'trips', '2026-12-linked.json');
    const linkPath = '~demo/trips/2026-12-linked.json';
    symlinkSync(target, link);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    const { out } = await fmt('--write', dir);
    expect(out.write).toBe(true);
    expect(out.formatted).not.toContain(linkPath);
    expect(out.unformatted).not.toContain(linkPath);
    expect(readFileSync(target, 'utf8')).toBe(text);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });
});

describe('trip fmt: usage errors exit 2 (C8-10)', () => {
  it.each([
    ['demo as target', ['demo']],
    ['no target', []],
    ['a target that is not a directory', [join(FIXTURES, 'no-such-dir')]],
    ['an unknown option', ['--nope', FIXTURES]],
  ])('%s', async (_label, args) => {
    const { code, out } = await fmt(...args);
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });

  it('a regular file as target: exit 2', async () => {
    const dir = canonicalDir();
    const { code, out } = await fmt(join(dir, 'travel.json'));
    expect(code).toBe(2);
    expect(typeof out.error?.code).toBe('string');
    expect(out.error?.code).not.toBe('unknown-command');
  });

  it('without --json, a usage error exits 2', async () => {
    const res = await run(['fmt', 'demo']);
    expect(res.code).toBe(2);
    expect(res.stderr).not.toMatch(/unknown command/);
  });
});
