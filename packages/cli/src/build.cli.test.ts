/**
 * Face A: `trip build` (plan v0.1 C10; residue C10-01..C10-04; contract
 * `.ai/reports/c10-contract.md` "CLI").
 *
 *   trip build [--json] [--out <file>] [--at <iso>] <data dir>
 *
 * Writes the bundle (compact JSON, one trailing newline) to `--out` (default `bundle.json` in the
 * working directory) and prints `{ok: true, out, bytes, version, built, schema, warnings,
 * overlays: {"~name": {tail, quarantined}}}`. A newer `travel.json` is `{ok: false, refusal}`; load
 * findings and the budget are `{ok: false, errors}`; both exit 1 and write nothing. Usage errors
 * exit 2. The budget (C10-04): over 2097152 bytes warns (`bundle-large`), over 8388608 fails
 * (`bundle-too-large`). This is the bite test of the budget gate BUILD §6's deferred table names.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import * as core from '@trip/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as cli from './index.js';
import { demoFiles } from './demo.js';

type Run = (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
const run: Run = (argv) => {
  const fn = (cli as unknown as { run?: Run }).run;
  if (typeof fn !== 'function') throw new Error('@trip/cli does not export run(argv) yet');
  return fn(argv);
};

interface Assembled {
  bundle: BundleDoc;
  text: string;
  bytes: number;
  version: string;
}
const assembleBundle = (input: {
  files: Record<string, string>;
  schema: number;
  builtMs: number;
}): Assembled => {
  const fn = (core as unknown as { assembleBundle?: (i: typeof input) => Assembled })
    .assembleBundle;
  if (typeof fn !== 'function') throw new Error('@trip/core does not export assembleBundle yet');
  return fn(input);
};

const AT = '2026-11-01T00:00:00Z';
const AT_ISO = '2026-11-01T00:00:00.000Z';
const AT_MS = Date.parse(AT);
const LATER = '2026-11-02T08:30:00Z';

const WARN = 2097152;
const FAIL = 8388608;

/** Synthetic device ULIDs. */
const PHONE = '01JC000000000000000000PA01';

/** Op ids: 26 symbols, increasing with `n`. */
const id = (n: number): string => `01JB${String(n).padStart(22, '0')}`;

// ---------- the demo data dir ----------

const DEMO = demoFiles(1, AT_MS) as Record<string, Record<string, unknown>>;
const UP_PATH = Object.keys(DEMO).find(
  (p) => p.startsWith('~demo/trips/') && p.endsWith('-upcoming.json'),
);
if (UP_PATH === undefined) throw new Error('the demo has no upcoming trip');
/** The demo's upcoming trip id. */
const UP = UP_PATH.slice('~demo/trips/'.length, -'.json'.length);
const TICK_KEY = { trip: UP, item: { type: 'task', id: 'example-task' } };
const RATE_KEY = { trip: UP, role: 'example.lamp', model: 'example.lamp.small' };

/** One op line (with its newline), as apply-ops.cli.test.ts writes them. */
function opLine(
  n: number,
  collection: string,
  key: unknown,
  field: string,
  value: unknown,
): string {
  const hlc = `${new Date(Date.parse('2026-10-31T12:00:00Z') + n * 1000).toISOString()}/0000/${PHONE}`;
  return `${JSON.stringify({
    v: 1,
    id: id(n),
    dev: PHONE,
    actor: '~demo',
    hlc,
    target: { collection, key },
    field,
    op: 'set',
    value,
  })}\n`;
}

const PHONE_FILE = `~demo/ops/${PHONE}/2026-10.jsonl`;
const twoOps = (): Record<string, string> => ({
  [PHONE_FILE]:
    opLine(1, 'ratings/usage', RATE_KEY, 'v', 3) + opLine(2, 'state/ticks', TICK_KEY, 'done', true),
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix = 'trip-c10-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A data dir in a fresh temp dir: the demo's files plus `extra` (path → raw text). */
function dataDir(extra: Record<string, string> = {}): string {
  const dir = tempDir();
  const files: Record<string, string> = {};
  for (const [path, doc] of Object.entries(DEMO)) files[path] = `${JSON.stringify(doc, null, 2)}\n`;
  Object.assign(files, extra);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

/** Every file under `dir` as path → text, `/`-separated. */
function readAll(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) visit(full);
      else out[relative(dir, full).split(sep).join('/')] = readFileSync(full, 'utf8');
    }
  };
  visit(dir);
  return out;
}

/** A fresh `--out` path in its own temp dir (outside the data dir). */
const outPath = (): string => join(tempDir('trip-c10-out-'), 'b.json');

const manifestAt = (schema: number): string =>
  `${JSON.stringify({ $schema: 'urn:trip:schema:manifest', schema, collections: {} }, null, 2)}\n`;

// ---------- the command ----------

interface BuildOut {
  ok: boolean;
  out?: string;
  bytes?: number;
  version?: string;
  built?: string;
  schema?: number;
  warnings?: { code: string; bytes: number; limit: number }[];
  overlays?: Record<string, { tail: number; quarantined: number }>;
  refusal?: { code?: unknown; message?: unknown };
  errors?: { code?: unknown; file?: unknown; message?: unknown; bytes?: number; limit?: number }[];
  error?: { code?: unknown; message?: unknown };
}
interface BundleDoc {
  format: number;
  schema: number;
  version: string;
  built: string;
  files: Record<string, unknown>;
  overlays: Record<
    string,
    {
      foldedThrough: Record<string, string>;
      quarantine: { ops: Record<string, unknown>; lines: Record<string, unknown> };
      tail: Record<string, { from: number; lines: string[] }>;
      skippedMachineOps?: number;
    }
  >;
}

async function build(...args: string[]): Promise<{ code: number; out: BuildOut }> {
  const res = await run(['build', '--json', ...args]);
  let out: BuildOut;
  try {
    out = JSON.parse(res.stdout) as BuildOut;
  } catch {
    throw new Error(`stdout is not JSON (exit ${String(res.code)}): ${res.stdout}${res.stderr}`);
  }
  return { code: res.code, out };
}

const readBundle = (path: string): BundleDoc => JSON.parse(readFileSync(path, 'utf8')) as BundleDoc;

// ---------- tests ----------

describe('trip build --json --out --at <dir>: a demo data dir (C10-01, C10-02)', () => {
  it('exit 0, ok true, out is the absolute --out path, and the file exists', async () => {
    const dir = dataDir();
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.ok).toBe(true);
    expect(isAbsolute(String(res.out.out))).toBe(true);
    expect(res.out.out).toBe(out);
    expect(existsSync(out)).toBe(true);
  });

  it('the file is compact JSON with exactly one trailing newline', async () => {
    const dir = dataDir();
    const out = outPath();
    await build('--out', out, '--at', AT, dir);
    const text = readFileSync(out, 'utf8');
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.indexOf('\n')).toBe(text.length - 1);
    expect(text).toBe(`${JSON.stringify(JSON.parse(text))}\n`);
  });

  it('bytes is the file size; version, built and schema are the bundle file’s', async () => {
    const dir = dataDir();
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    const bundle = readBundle(out);
    expect(res.out.bytes).toBe(statSync(out).size);
    expect(res.out.version).toMatch(/^sha256-[0-9a-f]{64}$/);
    expect(res.out.version).toBe(bundle.version);
    expect(res.out.built).toBe(AT_ISO);
    expect(bundle.built).toBe(AT_ISO);
    expect(res.out.schema).toBe(1);
    expect(bundle.schema).toBe(1);
  });

  it('warnings is empty and overlays counts ~demo with no tail and nothing quarantined', async () => {
    const dir = dataDir();
    const res = await build('--out', outPath(), '--at', AT, dir);
    expect(res.out.warnings).toEqual([]);
    expect(res.out.overlays).toEqual({ '~demo': { tail: 0, quarantined: 0 } });
  });

  it("the bundle file's files and overlays are assembleBundle's over the same dir", async () => {
    const dir = dataDir(twoOps());
    const out = outPath();
    await build('--out', out, '--at', AT, dir);
    const expected = assembleBundle({ files: readAll(dir), schema: 1, builtMs: AT_MS });
    const bundle = readBundle(out);
    expect(bundle.files).toEqual(expected.bundle.files);
    expect(bundle.overlays).toEqual(expected.bundle.overlays);
    expect(readFileSync(out, 'utf8')).toBe(expected.text);
  });

  it("--apply-ops carries each user's skipped machine-op count into its overlay (C15; DESIGN §13.3)", async () => {
    const dir = dataDir();
    const fold = join(tempDir('trip-c15-fold-'), 'apply-ops.json');
    writeFileSync(
      fold,
      JSON.stringify({ ok: true, users: { '~demo': { diagnostics: { skipped: { count: 2 } } } } }),
    );
    const out = outPath();
    const res = await build('--out', out, '--at', AT, '--apply-ops', fold, dir);
    expect(res.code).toBe(0);
    expect(readBundle(out).overlays['~demo']?.skippedMachineOps).toBe(2);
    const without = outPath();
    await build('--out', without, '--at', AT, dir);
    expect(readBundle(without).overlays['~demo']?.skippedMachineOps).toBe(0);
  });

  it('--apply-ops naming a file that is not apply-ops output refuses and writes nothing', async () => {
    const dir = dataDir();
    const fold = join(tempDir('trip-c15-fold-'), 'apply-ops.json');
    writeFileSync(fold, '{"ok":true}');
    const out = outPath();
    const res = await build('--out', out, '--at', AT, '--apply-ops', fold, dir);
    expect(res.code).not.toBe(0);
    expect(res.out.errors?.map((e) => e.code)).toEqual(['apply-ops-unreadable']);
    expect(existsSync(out)).toBe(false);
  });

  it('the build writes nothing into the data dir', async () => {
    const dir = dataDir(twoOps());
    const before = readAll(dir);
    const res = await build('--out', outPath(), '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(readAll(dir)).toEqual(before);
  });

  it('two builds with different --at give the same version and different built', async () => {
    const dir = dataDir(twoOps());
    const a = await build('--out', outPath(), '--at', AT, dir);
    const b = await build('--out', outPath(), '--at', LATER, dir);
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(a.out.built).not.toBe(b.out.built);
    expect(b.out.version).toBe(a.out.version);
  });

  it('without --at, built is the current instant', async () => {
    const dir = dataDir();
    const before = Date.now();
    const res = await build('--out', outPath(), dir);
    const after = Date.now();
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    const built = Date.parse(String(res.out.built));
    expect(built).toBeGreaterThanOrEqual(before - 1000);
    expect(built).toBeLessThanOrEqual(after + 1000);
  });
});

describe('trip build: the tail and the fold (C10-02, C10-03)', () => {
  it('op lines and no fold: the tail counts them and the bundle carries them from 0', async () => {
    const dir = dataDir(twoOps());
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.overlays?.['~demo']?.tail).toBe(2);
    const lines = (twoOps()[PHONE_FILE] ?? '').split('\n').slice(0, -1);
    expect(readBundle(out).overlays['~demo']?.tail).toEqual({
      [PHONE_FILE]: { from: 0, lines },
    });
  });

  it('build does not fold: the data dir has no state files afterwards', async () => {
    const dir = dataDir(twoOps());
    const res = await build('--out', outPath(), '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(existsSync(join(dir, '~demo', 'state'))).toBe(false);
  });

  it('after apply-ops --write: tail 0, an empty tail, and state/clock.json holds each op id', async () => {
    const dir = dataDir(twoOps());
    const folded = await run(['apply-ops', '--write', '--json', '--at', AT, dir]);
    expect(folded.code, folded.stdout).toBe(0);
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.overlays?.['~demo']?.tail).toBe(0);
    const bundle = readBundle(out);
    expect(bundle.overlays['~demo']?.tail).toEqual({});
    const clock = bundle.files['~demo/state/clock.json'] as {
      fields: Record<string, { op: string }>;
    };
    const ops = Object.values(clock.fields)
      .map((f) => f.op)
      .sort();
    expect(ops).toEqual([id(1), id(2)]);
    expect(bundle.overlays['~demo']?.foldedThrough).toEqual({ [PHONE]: id(2) });
  });

  it('after a fold that quarantines: quarantined counts ops + lines, and the bundle lists them', async () => {
    const dir = dataDir({
      [PHONE_FILE]:
        opLine(1, 'ratings/usage', RATE_KEY, 'note', 'a note') +
        'this line is not json\n' +
        opLine(3, 'ratings/usage', RATE_KEY, 'v', 5),
    });
    const folded = await run(['apply-ops', '--write', '--json', '--at', AT, dir]);
    expect(folded.code, folded.stdout).toBe(0);
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(0);
    expect(res.out.overlays?.['~demo']?.quarantined).toBe(2);
    const quarantine = readBundle(out).overlays['~demo']?.quarantine;
    expect(Object.keys(quarantine?.ops ?? {})).toEqual([id(1)]);
    expect(Object.keys(quarantine?.lines ?? {})).toEqual([`ops/${PHONE}/2026-10.jsonl:2`]);
  });
});

describe('trip build: refusals write nothing (C10-01, C10-03)', () => {
  it('a newer travel.json: exit 1, {ok: false, refusal: newer-schema}, no file', async () => {
    const dir = dataDir({ 'travel.json': manifestAt(2) });
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(1);
    expect(res.out.ok).toBe(false);
    expect(res.out.refusal?.code).toBe('newer-schema');
    expect(existsSync(out)).toBe(false);
  });

  it('a newer travel.json: a pre-existing --out file is left byte-identical', async () => {
    const dir = dataDir({ 'travel.json': manifestAt(2) });
    const out = outPath();
    const previous = '{"format":1,"previous":true}\n';
    writeFileSync(out, previous);
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code).toBe(1);
    expect(readFileSync(out, 'utf8')).toBe(previous);
  });

  it('a stray JSON outside the roots: exit 1, an error naming it, no file', async () => {
    const stray = 'extras/stray.json';
    const dir = dataDir({ [stray]: '{"stray": true}\n' });
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(1);
    expect(res.out.ok).toBe(false);
    expect(res.out.errors?.length ?? 0).toBeGreaterThan(0);
    expect(JSON.stringify(res.out.errors)).toContain(stray);
    expect(existsSync(out)).toBe(false);
  });

  it('a symlink in the data dir: exit 1, an error with code symlink naming it, no file', async () => {
    const dir = dataDir();
    const outside = join(tempDir('trip-c10-outside-'), 'linked.json');
    writeFileSync(outside, `${JSON.stringify(DEMO['catalog/locations.json'])}\n`);
    symlinkSync(outside, join(dir, 'catalog', 'linked.json'));
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out)).toBe(1);
    expect(res.out.ok).toBe(false);
    expect(res.out.errors).toContainEqual(
      expect.objectContaining({ code: 'symlink', file: 'catalog/linked.json' }),
    );
    expect(existsSync(out)).toBe(false);
  });
});

describe('trip build: usage errors exit 2 (C10-01)', () => {
  it.each<[string, (dir: string, out: string) => string[]]>([
    ['demo as the target', (_dir, out) => ['--out', out, '--at', AT, 'demo']],
    ['no target', (_dir, out) => ['--out', out, '--at', AT]],
    ['an unknown option', (dir, out) => ['--nope', '--out', out, '--at', AT, dir]],
    ['a bad --at', (dir, out) => ['--out', out, '--at', 'not-a-date', dir]],
    ['--at with no value', (dir, out) => ['--out', out, dir, '--at']],
    ['--out with no value', (dir) => ['--at', AT, dir, '--out']],
  ])('%s', async (_label, args) => {
    const dir = dataDir();
    const out = outPath();
    const { code, out: printed } = await build(...args(dir, out));
    expect(code, JSON.stringify(printed)).toBe(2);
    expect(typeof printed.error?.code).toBe('string');
    expect(printed.error?.code).not.toBe('unknown-command');
    expect(typeof printed.error?.message).toBe('string');
    expect(existsSync(out)).toBe(false);
  });
});

describe('trip build: the default --out (C10-01)', () => {
  it('without --out it writes bundle.json in the working directory', async () => {
    const dir = dataDir();
    const cwd = tempDir('trip-c10-cwd-');
    const previous = process.cwd();
    process.chdir(cwd);
    try {
      const res = await build('--at', AT, dir);
      expect(res.code, JSON.stringify(res.out)).toBe(0);
      expect(res.out.out).toBe(join(cwd, 'bundle.json'));
      expect(existsSync(join(cwd, 'bundle.json'))).toBe(true);
      expect(readBundle(join(cwd, 'bundle.json')).version).toBe(res.out.version);
    } finally {
      process.chdir(previous);
    }
  });
});

describe('trip build without --json: a one-line summary (C10-01; C8-13)', () => {
  it('success: exit 0, one line on stdout, nothing on stderr', async () => {
    const dir = dataDir();
    const res = await run(['build', '--out', outPath(), '--at', AT, dir]);
    expect(res.code, res.stdout + res.stderr).toBe(0);
    expect(res.stdout.trimEnd().split('\n')).toHaveLength(1);
    expect(res.stderr).toBe('');
  });

  it('a refusal: exit 1, the summary on stderr', async () => {
    const dir = dataDir({ 'travel.json': manifestAt(2) });
    const res = await run(['build', '--out', outPath(), '--at', AT, dir]);
    expect(res.code).toBe(1);
    expect(res.stderr).not.toBe('');
    expect(res.stderr).not.toMatch(/unknown command/);
  });
});

// ---------- the budget's bite (C10-04; BUILD §6 deferred table) ----------

/** One op file of `count` lines, each about 1 KB, none folded: text built in memory. */
function bigOps(count: number): Record<string, string> {
  const pad = 'x'.repeat(1000);
  const parts: string[] = [];
  for (let n = 1; n <= count; n++) {
    parts.push(opLine(n, 'state/ticks', TICK_KEY, 'done', pad));
  }
  return { [PHONE_FILE]: parts.join('') };
}

describe('trip build: the bundle budget (C10-04)', () => {
  it('over 8388608 bytes: exit 1, bundle-too-large with bytes and limit 8388608, no file', async () => {
    const dir = dataDir(bigOps(8000));
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out).slice(0, 500)).toBe(1);
    expect(res.out.ok).toBe(false);
    const error = res.out.errors?.[0];
    expect(error?.code).toBe('bundle-too-large');
    expect(error?.bytes).toBeGreaterThan(FAIL);
    expect(error?.limit).toBe(FAIL);
    expect(existsSync(out)).toBe(false);
  }, 60_000);

  it('between 2097152 and 8388608 bytes: exit 0, written, warning bundle-large with limit 2097152', async () => {
    const dir = dataDir(bigOps(2600));
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out).slice(0, 500)).toBe(0);
    expect(res.out.ok).toBe(true);
    expect(existsSync(out)).toBe(true);
    const bytes = statSync(out).size;
    expect(bytes).toBeGreaterThan(WARN);
    expect(bytes).toBeLessThanOrEqual(FAIL);
    expect(res.out.bytes).toBe(bytes);
    expect(res.out.warnings).toEqual([{ code: 'bundle-large', bytes, limit: WARN }]);
  }, 60_000);
});

// ---------- the budget on the padded size (plan v0.2 C19; DESIGN §10 "Padding steps"; R7-02) ----------
//
// `trip build` checks the 8 MiB budget on the padded wire size (core's `paddedSize`: powers of two
// from OP_STEP, so a bundle over 8 MiB - 32 bytes pads to 16 MiB), so a bundle it accepts fits on
// MQTT as well as in git: the git half of R7-02's "git and MQTT agree on the verdict" (plan
// D2-22; the MQTT half is C20's `trip push`). The 2 MiB warning stays on the unpadded size (H4).

const paddedSize = (bytes: number): number => {
  const fn = (core as unknown as { paddedSize?: (n: number) => number }).paddedSize;
  if (typeof fn !== 'function') throw new Error('@trip/core does not export paddedSize yet');
  return fn(bytes);
};

/** `count` op lines whose `done` values carry `pads[i]` x's: each x is one more bundle byte. */
function paddedOps(pads: readonly number[]): Record<string, string> {
  return {
    [PHONE_FILE]: pads
      .map((p, i) => opLine(i + 1, 'state/ticks', TICK_KEY, 'done', 'x'.repeat(p)))
      .join(''),
  };
}

/**
 * A data dir whose unpadded bundle is exactly `target` bytes: a probe build with one x per line
 * measures the rest of the bundle, then the x's are spread over `count` lines so the total lands
 * on `target` (an x inside a JSON string is one byte in the bundle's tail).
 */
async function dataDirOfBundleSize(target: number, count: number): Promise<string> {
  const probe = await build(
    '--out',
    outPath(),
    '--at',
    AT,
    dataDir(paddedOps(Array(count).fill(1))),
  );
  if (probe.code !== 0 || typeof probe.out.bytes !== 'number') {
    throw new Error(`the probe build failed: ${JSON.stringify(probe.out).slice(0, 300)}`);
  }
  const extra = target - probe.out.bytes;
  if (extra < 0)
    throw new Error(`the probe bundle (${String(probe.out.bytes)}) is over ${String(target)}`);
  const each = Math.floor(extra / count);
  const pads = Array.from(
    { length: count },
    (_, i) => 1 + each + (i === count - 1 ? extra - each * count : 0),
  );
  return dataDir(paddedOps(pads));
}

describe('trip build: the budget on the padded size (C19, H4; R7-02 git half)', () => {
  it('an unpadded bundle in (8388576, 8388608] fails bundle-too-large with bytes, limit 8388608 and paddedBytes', async () => {
    const target = FAIL - 8; // within the old unpadded limit, over 8 MiB - 32: pads to 16 MiB
    const dir = await dataDirOfBundleSize(target, 4000);
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out).slice(0, 500)).toBe(1);
    expect(res.out.ok).toBe(false);
    const error = res.out.errors?.[0] as
      { code?: unknown; bytes?: number; limit?: number; paddedBytes?: number } | undefined;
    expect(error?.code).toBe('bundle-too-large');
    // The construction hit the window the old check let through.
    expect(error?.bytes).toBe(target);
    expect(error?.bytes).toBeGreaterThan(FAIL - 32);
    expect(error?.bytes).toBeLessThanOrEqual(FAIL);
    expect(error?.limit).toBe(FAIL);
    expect(error?.paddedBytes).toBe(paddedSize(target));
    expect(error?.paddedBytes).toBe(2 * FAIL);
    expect(existsSync(out)).toBe(false);
  }, 120_000);

  it('a normal build reports paddedBytes equal to core paddedSize(bytes)', async () => {
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dataDir());
    expect(res.code, JSON.stringify(res.out).slice(0, 500)).toBe(0);
    const bytes = statSync(out).size;
    expect(res.out.bytes).toBe(bytes);
    expect((res.out as { paddedBytes?: unknown }).paddedBytes).toBe(paddedSize(bytes));
  });

  it('the 2 MiB warning keys on the unpadded size: unpadded in (2097120, 2097152] pads to 4 MiB and does not warn', async () => {
    const target = WARN - 8; // padded 4194304, over 2 MiB; unpadded under it
    const dir = await dataDirOfBundleSize(target, 1500);
    const out = outPath();
    const res = await build('--out', out, '--at', AT, dir);
    expect(res.code, JSON.stringify(res.out).slice(0, 500)).toBe(0);
    expect(res.out.bytes).toBe(target);
    expect((res.out as { paddedBytes?: unknown }).paddedBytes).toBe(2 * WARN);
    expect(res.out.warnings).toEqual([]);
  }, 60_000);
});
