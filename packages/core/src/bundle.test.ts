/**
 * The bundle's pure assembly and its size budget (plan v0.1 C10; residue C10-02, C10-04, C10-05;
 * contract `.ai/reports/c10-contract.md` "core").
 *
 *   assembleBundle({files, schema, builtMs}) -> {bundle, text, bytes, version}
 *   bundleBudget(bytes) -> {status: 'ok' | 'warn' | 'fail', bytes, limit?}
 *
 * `files` maps every data-dir path to its text; the function picks what goes in. The bundle is
 * `{format: 1, schema, version, built, files, overlays}` in that key order. Expected values are
 * written by hand here; `foldedThrough` is compared with core's own over the same inputs, as the
 * contract defines it.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { foldedThrough } from './fold.js';
import type { Bundle as CoreBundle } from './bundle.js';

// ---------- the module under test, looked up so each test fails on its own ----------

interface Tail {
  from: number;
  lines: string[];
}
interface Overlay {
  foldedThrough: Record<string, string>;
  quarantine: { ops: Record<string, unknown>; lines: Record<string, unknown> };
  tail: Record<string, Tail>;
  skippedMachineOps: number;
}
interface Bundle {
  format: number;
  schema: number;
  version: string;
  built: string;
  files: Record<string, unknown>;
  overlays: Record<string, Overlay>;
}
interface Assembled {
  bundle: Bundle;
  text: string;
  bytes: number;
  version: string;
}
interface AssembleInput {
  files: Record<string, string>;
  schema: number;
  builtMs: number;
  skippedMachineOps?: Record<string, number>;
}
interface Budget {
  status: 'ok' | 'warn' | 'fail';
  bytes: number;
  limit?: number;
}

const exported = (name: string): unknown => {
  const value = (core as Record<string, unknown>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
};
const assembleBundle = (input: AssembleInput): Assembled =>
  (exported('assembleBundle') as (i: AssembleInput) => Assembled)(input);
const bundleBudget = (bytes: number): Budget =>
  (exported('bundleBudget') as (b: number) => Budget)(bytes);

// ---------- a synthetic data dir, as path -> text ----------

const BUILT_MS = Date.parse('2026-11-01T00:00:00Z');
const BUILT_ISO = '2026-11-01T00:00:00.000Z';

/** Synthetic device ULIDs. */
const DEV_A = '01JC000000000000000000PA01';
const DEV_B = '01JC000000000000000000PB01';
const DEV_C = '01JC000000000000000000PC01';

/** Op ids: 26 symbols, increasing with `n`. */
const id = (n: number): string => `01JB${String(n).padStart(22, '0')}`;

/** One op line's text (no newline), DESIGN §13.1's shape. */
const op = (n: number, dev: string): string =>
  JSON.stringify({
    v: 1,
    id: id(n),
    dev,
    actor: '~demo',
    hlc: `2026-10-31T12:00:${String(n).padStart(2, '0')}.000Z/0000/${dev}`,
    target: { collection: 'state/ticks', key: { trip: 'example-trip' } },
    field: 'done',
    op: 'set',
    value: true,
  });

const json = (doc: unknown): string => `${JSON.stringify(doc, null, 2)}\n`;

const FILE_A = `ops/${DEV_A}/2026-10.jsonl`;
const FILE_B = `ops/${DEV_B}/2026-10.jsonl`;
const FILE_C = `ops/${DEV_C}/2026-09.jsonl`;

const MANIFEST = { $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} };
const LOCATIONS = {
  $schema: 'urn:trip:schema:locations',
  'example.harbor': { name: 'Harbor', tz: 'UTC' },
};
const NESTED = {
  $schema: 'urn:trip:schema:locations',
  'example.pier': { name: 'Pier', tz: 'UTC' },
};
const TRIP = {
  $schema: 'urn:trip:schema:trips',
  'example-trip': { name: 'Example trip', start: '2026-11-10', end: '2026-11-12', legs: [] },
};
const WATERMARK = {
  $schema: 'urn:trip:schema:watermark' as const,
  // A: one line folded of three; B: absent (0); C: both lines folded.
  files: { [FILE_A]: 1, [FILE_C]: 2 },
};
const CLOCK = {
  $schema: 'urn:trip:schema:clock',
  fields: { 'state/ticks.json#/example-trip/done': { hlc: 'x', op: id(1) } },
};
const QUARANTINE = {
  $schema: 'urn:trip:schema:quarantine',
  ops: { [id(9)]: { reason: 'unknown-field', file: FILE_A, line: 1 } },
  lines: { [`${FILE_B}:7`]: { reason: 'unparseable' } },
};
const USER_TRIP = {
  $schema: 'urn:trip:schema:trips',
  'example-other': { name: 'Other trip', start: '2026-12-01', end: '2026-12-02', legs: [] },
};

/** The JSON files that belong in the bundle, by data-dir path. */
const IN_BUNDLE: Record<string, unknown> = {
  'travel.json': MANIFEST,
  'catalog/locations.json': LOCATIONS,
  'catalog/deep/er/locations.json': NESTED,
  '~demo/trips/example-trip.json': TRIP,
  '~demo/state/watermark.json': WATERMARK,
  '~demo/state/clock.json': CLOCK,
  '~demo/state/quarantine.json': QUARANTINE,
  '~user/trips/example-other.json': USER_TRIP,
};

/** Everything else in the dir: op logs, markdown, strays outside the roots. */
const NOT_IN_FILES: Record<string, string> = {
  // A: three terminated lines and an unterminated fourth.
  [`~demo/${FILE_A}`]: `${op(1, DEV_A)}\n${op(2, DEV_A)}\n${op(3, DEV_A)}\n${op(4, DEV_A)}`,
  // B: two lines, no watermark entry.
  [`~demo/${FILE_B}`]: `${op(5, DEV_B)}\n${op(6, DEV_B)}\n`,
  // C: two lines, both folded, and an unterminated third: nothing past the watermark.
  [`~demo/${FILE_C}`]: `${op(7, DEV_C)}\n${op(8, DEV_C)}\n${op(10, DEV_C)}`,
  // A .jsonl the fold doesn't read as an op file.
  '~demo/logs/notes.jsonl': `${op(11, DEV_A)}\n`,
  'catalog/readme.md': '# Catalog\n',
  '~demo/notes/trip.md': '# Notes\n',
  'stray.json': json({ stray: true }),
  'extras/other.json': json({ stray: true }),
  'nested/~demo/trips/x.json': json(TRIP),
  'README.md': '# Data\n',
};

const dirFiles = (overrides: Record<string, string> = {}): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [p, doc] of Object.entries(IN_BUNDLE)) out[p] = json(doc);
  Object.assign(out, NOT_IN_FILES, overrides);
  return out;
};

const assemble = (
  files: Record<string, string> = dirFiles(),
  builtMs: number = BUILT_MS,
): Assembled => assembleBundle({ files, schema: 1, builtMs });

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Canonical JSON: object keys sorted at every depth, arrays in order, no whitespace. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort(byString);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The files under `~name/`, keyed relative to the overlay root. */
function overlayFiles(files: Record<string, string>, name: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [p, text] of Object.entries(files)) {
    if (p.startsWith(`${name}/`)) out[p.slice(name.length + 1)] = text;
  }
  return out;
}

// ---------- tests ----------

describe('bundleBudget and its constants (C10-04)', () => {
  it('BUNDLE_WARN_BYTES is 2 MiB and BUNDLE_FAIL_BYTES is 8 MiB', () => {
    expect(exported('BUNDLE_WARN_BYTES')).toBe(2097152);
    expect(exported('BUNDLE_FAIL_BYTES')).toBe(8388608);
  });

  it('exactly 2097152 bytes is within the warn limit: ok, no limit', () => {
    const b = bundleBudget(2097152);
    expect(b.status).toBe('ok');
    expect(b.bytes).toBe(2097152);
    expect(b.limit).toBeUndefined();
  });

  it('2097153 bytes warns, with limit 2097152', () => {
    expect(bundleBudget(2097153)).toEqual({ status: 'warn', bytes: 2097153, limit: 2097152 });
  });

  it('exactly 8388608 bytes is within the fail limit: warn, limit 2097152', () => {
    expect(bundleBudget(8388608)).toEqual({ status: 'warn', bytes: 8388608, limit: 2097152 });
  });

  it('8388609 bytes fails, with limit 8388608', () => {
    expect(bundleBudget(8388609)).toEqual({ status: 'fail', bytes: 8388609, limit: 8388608 });
  });

  it('a small bundle is ok', () => {
    expect(bundleBudget(1000).status).toBe('ok');
  });
});

describe('assembleBundle: the shape (C10-02)', () => {
  it('the bundle has exactly format, schema, version, built, generation, watermark, files, overlays, in that order (C19, R7-11)', () => {
    const { bundle } = assemble();
    expect(Object.keys(bundle)).toEqual([
      'format',
      'schema',
      'version',
      'built',
      'generation',
      'watermark',
      'files',
      'overlays',
    ]);
    expect(bundle.format).toBe(1);
    expect(bundle.schema).toBe(1);
  });

  it('text is JSON.stringify(bundle) plus one newline, so it starts in key order', () => {
    const { bundle, text } = assemble();
    expect(text).toBe(`${JSON.stringify(bundle)}\n`);
    expect(text.startsWith('{"format":1,"schema":1,"version":"sha256-')).toBe(true);
    expect(text.indexOf('\n')).toBe(text.length - 1);
  });

  it('built is the ISO instant of builtMs', () => {
    expect(assemble().bundle.built).toBe(BUILT_ISO);
  });

  it('the returned version is the bundle version', () => {
    const { bundle, version } = assemble();
    expect(version).toBe(bundle.version);
  });
});

describe('assembleBundle: files (C10-02)', () => {
  it('holds exactly travel.json, catalog/**.json and ~*/**.json, keys sorted', () => {
    const { bundle } = assemble();
    expect(Object.keys(bundle.files)).toEqual(Object.keys(IN_BUNDLE).sort(byString));
  });

  it('each file is its parsed JSON', () => {
    expect(assemble().bundle.files).toEqual(IN_BUNDLE);
  });

  it('leaves out .jsonl op logs, .md files and JSON outside the roots', () => {
    const keys = Object.keys(assemble().bundle.files);
    for (const p of Object.keys(NOT_IN_FILES)) expect(keys, p).not.toContain(p);
  });

  it('a .json under a root that does not parse throws', () => {
    // The function exists and takes the dir without the broken file, so the throw is the parse.
    expect(assemble().bundle.format).toBe(1);
    expect(() => assemble(dirFiles({ 'catalog/broken.json': '{' }))).toThrow();
  });
});

describe('assembleBundle: overlays (C10-02)', () => {
  it('one entry per top-level ~name with files, keys sorted, each {foldedThrough, quarantine, skippedMachineOps, tail}', () => {
    const { overlays } = assemble().bundle;
    expect(Object.keys(overlays)).toEqual(['~demo', '~user']);
    for (const o of Object.values(overlays)) {
      expect(Object.keys(o).sort(byString)).toEqual([
        'foldedThrough',
        'quarantine',
        'skippedMachineOps',
        'tail',
      ]);
    }
  });

  it("skippedMachineOps is the fold's count handed in per overlay, 0 for one not named (C15; DESIGN §13.3)", () => {
    const { overlays } = assembleBundle({
      files: dirFiles(),
      schema: 1,
      builtMs: 0,
      skippedMachineOps: { '~demo': 3 },
    }).bundle;
    expect([overlays['~demo']?.skippedMachineOps, overlays['~user']?.skippedMachineOps]).toEqual([
      3, 0,
    ]);
    expect(assemble().bundle.overlays['~demo']?.skippedMachineOps).toBe(0);
  });

  it("foldedThrough is core's foldedThrough over the overlay's files and watermark", () => {
    const files = dirFiles();
    const expected = foldedThrough(overlayFiles(files, '~demo'), WATERMARK);
    expect(assemble(files).bundle.overlays['~demo']?.foldedThrough).toEqual(expected);
  });

  it('foldedThrough, by hand: A through its first op, C through its second, B absent', () => {
    expect(assemble().bundle.overlays['~demo']?.foldedThrough).toEqual({
      [DEV_A]: id(1),
      [DEV_C]: id(8),
    });
  });

  it('an overlay with no watermark: foldedThrough is empty', () => {
    expect(assemble().bundle.overlays['~user']?.foldedThrough).toEqual({});
  });

  it("quarantine is state/quarantine.json's ops and lines as they stand", () => {
    expect(assemble().bundle.overlays['~demo']?.quarantine).toEqual({
      ops: QUARANTINE.ops,
      lines: QUARANTINE.lines,
    });
  });

  it('no quarantine file: {ops: {}, lines: {}}', () => {
    expect(assemble().bundle.overlays['~user']?.quarantine).toEqual({ ops: {}, lines: {} });
  });

  it('a quarantine file missing a member: that member is {}', () => {
    const files = dirFiles({
      '~demo/state/quarantine.json': json({
        $schema: 'urn:trip:schema:quarantine',
        ops: QUARANTINE.ops,
      }),
    });
    expect(assemble(files).bundle.overlays['~demo']?.quarantine).toEqual({
      ops: QUARANTINE.ops,
      lines: {},
    });
  });
});

describe('assembleBundle: the tail (C10-02)', () => {
  it('a file part-folded: from is the watermark count, lines the terminated lines past it', () => {
    const tail = assemble().bundle.overlays['~demo']?.tail;
    expect(tail?.[`~demo/${FILE_A}`]).toEqual({ from: 1, lines: [op(2, DEV_A), op(3, DEV_A)] });
  });

  it('the unterminated last line is not in the tail', () => {
    const lines = assemble().bundle.overlays['~demo']?.tail[`~demo/${FILE_A}`]?.lines ?? [];
    expect(lines).not.toContain(op(4, DEV_A));
    expect(lines).toHaveLength(2);
  });

  it('a file with no watermark entry: from 0, every terminated line', () => {
    const tail = assemble().bundle.overlays['~demo']?.tail;
    expect(tail?.[`~demo/${FILE_B}`]).toEqual({ from: 0, lines: [op(5, DEV_B), op(6, DEV_B)] });
  });

  it('tail keys are data-dir paths of op files with something past the watermark, and nothing else', () => {
    const tail = assemble().bundle.overlays['~demo']?.tail ?? {};
    expect(Object.keys(tail).sort(byString)).toEqual(
      [`~demo/${FILE_A}`, `~demo/${FILE_B}`].sort(byString),
    );
  });

  it('a fully folded file (only an unterminated line past it) has no entry', () => {
    const tail = assemble().bundle.overlays['~demo']?.tail ?? {};
    expect(Object.keys(tail)).not.toContain(`~demo/${FILE_C}`);
  });

  it('an overlay with no op files has an empty tail', () => {
    expect(assemble().bundle.overlays['~user']?.tail).toEqual({});
  });
});

describe('assembleBundle: version (C10-02)', () => {
  it('is sha256- and 64 lowercase hex', () => {
    expect(assemble().version).toMatch(/^sha256-[0-9a-f]{64}$/);
  });

  it('is the sha256 of the canonical JSON of {format, schema, files, overlays}, each overlay without skippedMachineOps (C15)', () => {
    const { bundle, version } = assemble();
    const { format, schema, files } = bundle;
    const overlays = Object.fromEntries(
      Object.entries(bundle.overlays).map(([name, o]) => [
        name,
        Object.fromEntries(Object.entries(o).filter(([key]) => key !== 'skippedMachineOps')),
      ]),
    );
    const hex = createHash('sha256')
      .update(canonical({ format, schema, files, overlays }), 'utf8')
      .digest('hex');
    expect(version).toBe(`sha256-${hex}`);
  });

  it('is the same for two different builtMs, while built differs', () => {
    const a = assemble(dirFiles(), BUILT_MS);
    const b = assemble(dirFiles(), BUILT_MS + 86_400_000);
    expect(a.bundle.built).not.toBe(b.bundle.built);
    expect(a.version).toBe(b.version);
  });

  it('is the same when a file gives its object keys in another order', () => {
    const reordered = json({
      'example.harbor': { tz: 'UTC', name: 'Harbor' },
      $schema: 'urn:trip:schema:locations',
    });
    const a = assemble();
    const b = assemble(dirFiles({ 'catalog/locations.json': reordered }));
    expect(b.text).not.toBe(a.text);
    expect(b.version).toBe(a.version);
  });

  it('changes when one value changes', () => {
    const changed = json({ ...LOCATIONS, 'example.harbor': { name: 'Pier', tz: 'UTC' } });
    const a = assemble();
    const b = assemble(dirFiles({ 'catalog/locations.json': changed }));
    expect(b.version).not.toBe(a.version);
  });

  it('changes when the tail grows', () => {
    const a = assemble();
    const b = assemble(
      dirFiles({ [`~demo/${FILE_B}`]: `${op(5, DEV_B)}\n${op(6, DEV_B)}\n${op(12, DEV_B)}\n` }),
    );
    expect(b.version).not.toBe(a.version);
  });
});

describe('bundleVersion: the content hash a reader computes again (C11-04)', () => {
  type Hashed = Pick<Bundle, 'format' | 'schema' | 'files' | 'overlays'>;
  const bundleVersion = (b: Hashed): string =>
    (exported('bundleVersion') as (b: Hashed) => string)(b);

  it("equals assembleBundle's version for the same bundle", () => {
    const { bundle, version } = assemble();
    expect(bundleVersion(bundle)).toBe(version);
  });

  it('takes only {format, schema, files, overlays}: the same value without version and built', () => {
    const { bundle, version } = assemble();
    const { format, schema, files, overlays } = bundle;
    expect(bundleVersion({ format, schema, files, overlays })).toBe(version);
  });

  it('changes when a file changes', () => {
    const { bundle } = assemble();
    const changed = {
      ...bundle,
      files: { ...bundle.files, 'catalog/locations.json': { ...LOCATIONS, extra: { n: 1 } } },
    };
    expect(bundleVersion(changed)).not.toBe(bundleVersion(bundle));
  });

  it('changes when an overlay tail changes', () => {
    const { bundle } = assemble();
    const demo = bundle.overlays['~demo'];
    if (demo === undefined) throw new Error('the fixture has a ~demo overlay');
    const changed = {
      ...bundle,
      overlays: { ...bundle.overlays, '~demo': { ...demo, tail: {} } },
    };
    expect(bundleVersion(changed)).not.toBe(bundleVersion(bundle));
  });

  it('ignores skippedMachineOps: two bundles that differ only in the skipped count hash the same (C15)', () => {
    const a = assembleBundle({ files: dirFiles(), schema: 1, builtMs: BUILT_MS });
    const b = assembleBundle({
      files: dirFiles(),
      schema: 1,
      builtMs: BUILT_MS,
      skippedMachineOps: { '~demo': 4 },
    });
    expect(b.bundle.overlays['~demo']?.skippedMachineOps).toBe(4);
    expect(b.version).toBe(a.version);
    expect(bundleVersion(b.bundle)).toBe(bundleVersion(a.bundle));
  });

  it('ignores built: two bundles that differ only in built hash the same', () => {
    const a = assemble(dirFiles(), BUILT_MS).bundle;
    const b = assemble(dirFiles(), BUILT_MS + 3_600_000).bundle;
    expect(a.built).not.toBe(b.built);
    expect(bundleVersion(b)).toBe(bundleVersion(a));
  });

  it('ignores a version member it is handed: a tampered version does not change the hash', () => {
    const { bundle, version } = assemble();
    expect(bundleVersion({ ...bundle, version: 'sha256-0' } as Hashed)).toBe(version);
  });
});

describe('assembleBundle: bytes (C10-04)', () => {
  it("bytes is the text's UTF-8 length, not its character count", () => {
    const files = dirFiles({
      'catalog/locations.json': json({
        $schema: 'urn:trip:schema:locations',
        'example.harbor': { name: 'Harbor ☕ éè — \u{1F6A2}', tz: 'UTC' },
      }),
    });
    const { text, bytes } = assemble(files);
    expect(text).toContain('\u{1F6A2}');
    expect(bytes).toBe(Buffer.byteLength(text, 'utf8'));
    expect(bytes).toBeGreaterThan(text.length);
  });
});

// ---------- C19: generation, watermark and bundle ordering (DESIGN §10, §12.3, §13.2; R7-11) ----------
//
//   bundle.generation: max over users of `~<name>/state/watermark.json`'s optional `generation` (absent 0)
//   bundle.watermark: every user's watermark `files`, keyed by data-dir path (as `tail` keys)
//   checkBundleOrdering(bundle) -> {ok: true} | {ok: false, reason}: both fields agree with `files`
//   compareBundles(a, b) over {source: 'git' | 'mqtt', generation?, watermark?, files?} -> the winner
//     (absent generation = 0; absent watermark = the one derived from files)
//   rebaseWatermark(watermarkFile) -> {$schema, files: {}, generation: old + 1}

type Ordered = Bundle & { generation: number; watermark: Record<string, number> };
type Source = 'git' | 'mqtt';
type Candidate = Partial<Ordered> & { source: Source };
type OrderCheck = { ok: true } | { ok: false; reason: string };
interface WatermarkDoc {
  $schema: 'urn:trip:schema:watermark';
  files: Record<string, number>;
  generation?: number;
}

const ordered = (files: Record<string, string> = dirFiles()): Ordered =>
  assemble(files).bundle as Ordered;
const checkBundleOrdering = (b: unknown): OrderCheck =>
  (exported('checkBundleOrdering') as (x: unknown) => OrderCheck)(b);
const compareBundles = (a: Candidate, b: Candidate): Candidate =>
  (exported('compareBundles') as (x: Candidate, y: Candidate) => Candidate)(a, b);
const rebaseWatermark = (w: WatermarkDoc): WatermarkDoc =>
  (exported('rebaseWatermark') as (x: WatermarkDoc) => WatermarkDoc)(w);

const withGeneration = (generation: number, user = '~demo'): Record<string, string> =>
  user === '~demo'
    ? { '~demo/state/watermark.json': json({ ...WATERMARK, generation }) }
    : { [`${user}/state/watermark.json`]: json({ ...WATERMARK, files: {}, generation }) };

describe('assembleBundle: top-level generation (C19, R7-11)', () => {
  it('is 0 when no watermark.json carries a generation', () => {
    expect(ordered().generation).toBe(0);
  });

  it("is the user's watermark.json generation when one carries it (watermarkOf keeps it)", () => {
    expect(ordered(dirFiles(withGeneration(3))).generation).toBe(3);
  });

  it('is the max over users', () => {
    const files = dirFiles({ ...withGeneration(2), ...withGeneration(5, '~user') });
    expect(ordered(files).generation).toBe(5);
  });

  it("keeps the overlay's tail and foldedThrough unchanged by a generation key", () => {
    const plain = ordered();
    const generated = ordered(dirFiles(withGeneration(4)));
    expect(generated.overlays['~demo']?.tail).toEqual(plain.overlays['~demo']?.tail);
    expect(generated.overlays['~demo']?.foldedThrough).toEqual(
      plain.overlays['~demo']?.foldedThrough,
    );
  });
});

describe('assembleBundle: top-level watermark (C19; DESIGN §10, §13.1)', () => {
  it("is every user's watermark files keyed by data-dir path, as tail keys are", () => {
    expect(ordered().watermark).toEqual({ [`~demo/${FILE_A}`]: 1, [`~demo/${FILE_C}`]: 2 });
  });

  it('merges several users, each under its own ~name', () => {
    const files = dirFiles({
      '~user/state/watermark.json': json({ ...WATERMARK, files: { [FILE_B]: 4 } }),
    });
    expect(ordered(files).watermark).toEqual({
      [`~demo/${FILE_A}`]: 1,
      [`~demo/${FILE_C}`]: 2,
      [`~user/${FILE_B}`]: 4,
    });
  });

  it('is {} when no user has a watermark.json', () => {
    expect(
      ordered(dirFiles({ '~demo/state/watermark.json': json({ ...WATERMARK, files: {} }) }))
        .watermark,
    ).toEqual({});
  });
});

describe('assembleBundle: version covers the generation (C19; DESIGN §12.3)', () => {
  it('changes when only the generation changes', () => {
    const a = assemble(dirFiles(withGeneration(0)));
    const b = assemble(dirFiles(withGeneration(1)));
    expect(b.version).not.toBe(a.version);
  });

  it('is still the hash of {format, schema, files, overlays}: generation and watermark derive from files', () => {
    const b = ordered(dirFiles(withGeneration(2)));
    const { format, schema, files } = b;
    const overlays = Object.fromEntries(
      Object.entries(b.overlays).map(([n, o]) => [
        n,
        Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'skippedMachineOps')),
      ]),
    );
    const hash = createHash('sha256')
      .update(canonical({ format, schema, files, overlays }), 'utf8')
      .digest('hex');
    expect(b.version).toBe(`sha256-${hash}`);
  });
});

describe('checkBundleOrdering: the top-level fields agree with files (C19)', () => {
  it('admits an assembled bundle', () => {
    expect(checkBundleOrdering(ordered(dirFiles(withGeneration(2))))).toEqual({ ok: true });
  });

  it('rejects a generation that disagrees with the watermark files', () => {
    const b = { ...ordered(dirFiles(withGeneration(2))), generation: 3 };
    const r = checkBundleOrdering(b);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.reason).toMatch(/generation/);
  });

  it('rejects a watermark count that disagrees with the watermark files', () => {
    const b = ordered();
    const r = checkBundleOrdering({ ...b, watermark: { ...b.watermark, [`~demo/${FILE_A}`]: 9 } });
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.reason).toMatch(/watermark/);
  });

  it('rejects a watermark naming a file the watermark files do not', () => {
    const b = ordered();
    const r = checkBundleOrdering({ ...b, watermark: { ...b.watermark, [`~demo/${FILE_B}`]: 1 } });
    expect(r.ok).toBe(false);
  });
});

describe('compareBundles: which bundle wins (C19; DESIGN §12.3)', () => {
  const gen = (generation: number, lines: number, source: Source): Candidate => ({
    source,
    generation,
    watermark: { [`~demo/${FILE_A}`]: lines },
  });

  it('a higher generation wins over a higher watermark sum, whichever side it is on', () => {
    const newer = gen(2, 1, 'mqtt');
    const older = gen(1, 500, 'git');
    expect(compareBundles(newer, older)).toBe(newer);
    expect(compareBundles(older, newer)).toBe(newer);
  });

  it('within a generation the higher watermark sum wins, whichever side it is on', () => {
    const more: Candidate = {
      source: 'mqtt',
      generation: 1,
      watermark: { [`~demo/${FILE_A}`]: 2, [`~demo/${FILE_C}`]: 2 },
    };
    const fewer: Candidate = {
      source: 'git',
      generation: 1,
      watermark: { [`~demo/${FILE_A}`]: 3 },
    };
    expect(compareBundles(more, fewer)).toBe(more);
    expect(compareBundles(fewer, more)).toBe(more);
  });

  it('on a full tie the git bundle wins, whichever side it is on', () => {
    const git = gen(1, 7, 'git');
    const mqtt = gen(1, 7, 'mqtt');
    expect(compareBundles(git, mqtt)).toBe(git);
    expect(compareBundles(mqtt, git)).toBe(git);
  });

  it('a tie on the sum alone is a full tie: different files, same total, git wins', () => {
    const git: Candidate = { source: 'git', generation: 0, watermark: { [`~demo/${FILE_A}`]: 4 } };
    const mqtt: Candidate = {
      source: 'mqtt',
      generation: 0,
      watermark: { [`~demo/${FILE_A}`]: 1, [`~demo/${FILE_C}`]: 3 },
    };
    expect(compareBundles(mqtt, git)).toBe(git);
  });

  it('an absent generation counts as 0', () => {
    const none: Candidate = { source: 'git', watermark: { [`~demo/${FILE_A}`]: 9 } };
    const one = gen(1, 1, 'mqtt');
    expect(compareBundles(none, one)).toBe(one);
  });

  it('an absent watermark is derived from the files (a bundle built before C19)', () => {
    const full = ordered();
    const preC19 = Object.fromEntries(
      Object.entries(full).filter(([k]) => k !== 'generation' && k !== 'watermark'),
    );
    const old = { ...preC19, source: 'git' } as Candidate; // watermark sum 3, from files
    const lower = gen(0, 2, 'mqtt');
    const higher = gen(0, 4, 'mqtt');
    expect(compareBundles(old, lower)).toBe(old);
    expect(compareBundles(old, higher)).toBe(higher);
  });

  it('version orders nothing: a different version does not change the winner', () => {
    const a = { ...gen(1, 5, 'git'), version: 'sha256-ffff' };
    const b = { ...gen(1, 6, 'mqtt'), version: 'sha256-0000' };
    expect(compareBundles(a, b)).toBe(b);
  });
});

describe('bundleOrderKey: the one reader of the ordering fields (C19 fix COR-1; H9)', () => {
  type Key = { generation: number; watermark: Record<string, number> };
  const bundleOrderKey = (b: unknown): Key =>
    (exported('bundleOrderKey') as (x: unknown) => Key)(b);
  const preC19 = (b: Ordered): Record<string, unknown> =>
    Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'generation' && k !== 'watermark'));

  it("an old-shape bundle's key equals the one derived from its files", () => {
    const full = ordered(dirFiles({ ...withGeneration(2), ...withGeneration(5, '~user') }));
    expect(bundleOrderKey(preC19(full))).toEqual({
      generation: full.generation,
      watermark: full.watermark,
    });
    expect(bundleOrderKey(preC19(full)).generation).toBe(5);
  });

  it('a bundle carrying both fields keys on them as they are', () => {
    const full = ordered(dirFiles(withGeneration(3)));
    expect(bundleOrderKey(full)).toEqual({ generation: 3, watermark: full.watermark });
  });

  it('a bundle with neither fields nor files keys as generation 0, no watermark', () => {
    expect(bundleOrderKey({ format: 1 })).toEqual({ generation: 0, watermark: {} });
  });

  it('the Bundle type makes both fields optional, so readers go through the key', () => {
    const full = ordered();
    const old: CoreBundle = {
      format: 1,
      schema: full.schema,
      version: full.version,
      built: full.built,
      files: full.files,
      overlays: full.overlays as CoreBundle['overlays'],
    };
    // @ts-expect-error -- generation is optional: a bundle built before C19 has none.
    const direct: number = old.generation;
    expect(direct).toBeUndefined();
    expect(bundleOrderKey(old).generation).toBe(0);
  });
});

describe('rebaseWatermark: the op-log rebase helper (C19; DESIGN §13.2; R7-11)', () => {
  it('resets the line counts and sets generation 1 from an absent generation', () => {
    expect(rebaseWatermark({ ...WATERMARK })).toEqual({
      $schema: 'urn:trip:schema:watermark',
      files: {},
      generation: 1,
    });
  });

  it('increments a present generation', () => {
    expect(rebaseWatermark({ ...WATERMARK, generation: 3 }).generation).toBe(4);
  });

  it('does not change its input', () => {
    const input: WatermarkDoc = { ...WATERMARK, files: { ...WATERMARK.files }, generation: 2 };
    const before = structuredClone(input);
    rebaseWatermark(input);
    expect(input).toEqual(before);
  });
});

describe('a simulated op-log rebase: the post-rebase bundle wins with a lower watermark (R7-11)', () => {
  it('fold, rebase (generation + 1, counts reset), fold the new log: the new bundle outranks the old from either source', () => {
    const FOLD_MS = Date.parse('2026-10-31T13:00:00Z');
    const userRel = overlayFiles(dirFiles(), '~demo');

    // Before: the fold reads every terminated line (A: 3, B: 2, C: 2; sum 7), generation absent.
    const before = core.foldFiles({ user: '~demo', nowMs: FOLD_MS, files: userRel });
    const beforeWm = before.files['state/watermark.json'] as WatermarkDoc;
    const preDir = dirFiles({ '~demo/state/watermark.json': json(beforeWm) });
    const pre = ordered(preDir);
    expect(pre.generation).toBe(0);

    // The rebase: the tables stay, the old op files go, the watermark resets with generation + 1.
    const rebased = rebaseWatermark(beforeWm);
    const postDir: Record<string, string> = {};
    for (const [p, text] of Object.entries(preDir)) {
      if (!p.startsWith('~demo/ops/')) postDir[p] = text;
    }
    const NEW_FILE = `ops/${DEV_A}/2026-11.jsonl`;
    postDir[`~demo/${NEW_FILE}`] = `${op(20, DEV_A)}\n`;
    postDir['~demo/state/watermark.json'] = json(rebased);

    // One op after the rebase, folded: the fold keeps the generation.
    const after = core.foldFiles({
      user: '~demo',
      nowMs: FOLD_MS,
      files: overlayFiles(postDir, '~demo'),
    });
    const afterWm = after.files['state/watermark.json'] as WatermarkDoc;
    expect(afterWm.generation).toBe(1);
    const post = ordered({ ...postDir, '~demo/state/watermark.json': json(afterWm) });

    const sum = (w: Record<string, number>): number => Object.values(w).reduce((s, n) => s + n, 0);
    expect(post.generation).toBe(1);
    expect(sum(post.watermark)).toBeLessThan(sum(pre.watermark));

    const preGit: Candidate = { ...pre, source: 'git' };
    const postMqtt: Candidate = { ...post, source: 'mqtt' };
    expect(compareBundles(preGit, postMqtt)).toBe(postMqtt);
    expect(compareBundles(postMqtt, preGit)).toBe(postMqtt);
    const preMqtt: Candidate = { ...pre, source: 'mqtt' };
    const postGit: Candidate = { ...post, source: 'git' };
    expect(compareBundles(preMqtt, postGit)).toBe(postGit);
  });
});
