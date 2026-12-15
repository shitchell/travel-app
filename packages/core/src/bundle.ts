/**
 * The bundle (plan v0.1 C10; DESIGN §10 "Bundle", "Bundle size"; design:D80, design:D84,
 * design:D85; residue C10-02, C10-04, C10-05): the pure assembly from a data dir's files, and the
 * size budget. The CLI reads the tree, loads, enforces the budget and writes (`trip build`).
 *
 * `{format: 1, schema, version, built, generation, watermark, files, overlays}`:
 * - `generation` (C19; residue R7-11): the op log's rebase generation, the max over users of
 *   `~<name>/state/watermark.json`'s optional `generation` (absent 0);
 * - `watermark` (C19; DESIGN §10, §13.1): every user's fold watermark `files`, keyed by data-dir
 *   path (`~name/ops/<device>/<file>.jsonl`, as `tail` keys are), so a reader can order two
 *   bundles (`compareBundles`: generation, then the watermark sum, then git wins; DESIGN §12.3).
 *   Both derive from `files`, so `version` covers them, and `checkBundleOrdering` rejects a bundle
 *   whose fields disagree with its files;
 * - `files`: every `*.json` file that is `travel.json`, under `catalog/` or under a top-level
 *   `~<name>/`, parsed, keyed by its data-dir path (op logs are `.jsonl`, so left out);
 * - `overlays["~name"]`: `foldedThrough`, `quarantine` (`state/quarantine.json`'s `{ops, lines}`)
 *   `tail` (per op file, the `\n`-terminated lines past the watermark) and `skippedMachineOps`
 *   (the fold this bundle follows: its count of machine-made ops skipped on set fields, DESIGN
 *   §13.3; 0 when the build is handed none);
 * - `version`: `sha256-<hex>` of the canonical JSON of `{format, schema, files, overlays}` (each
 *   overlay without `skippedMachineOps`), so the same data gives the same version whatever `built`
 *   and the skip count are.
 */
import { OP_FILE_RE, foldedThrough, readGeneration } from './fold.js';
import type { QuarantineFile, WatermarkFile } from './fold.js';

/** Over this many bytes a bundle warns (`bundle-large`): 2 MiB (C10-04). */
export const BUNDLE_WARN_BYTES = 2097152;
/** Over this many bytes a bundle fails (`bundle-too-large`): 8 MiB (C10-04). */
export const BUNDLE_FAIL_BYTES = 8388608;

export interface BundleBudget {
  status: 'ok' | 'warn' | 'fail';
  bytes: number;
  /** The limit passed: the warn limit for `warn`, the fail limit for `fail`. */
  limit?: number;
}

/** Where `bytes` stands against the budget; equal to a limit is within it (C10-04). */
export function bundleBudget(bytes: number): BundleBudget {
  if (bytes > BUNDLE_FAIL_BYTES) return { status: 'fail', bytes, limit: BUNDLE_FAIL_BYTES };
  if (bytes > BUNDLE_WARN_BYTES) return { status: 'warn', bytes, limit: BUNDLE_WARN_BYTES };
  return { status: 'ok', bytes };
}

export interface BundleTail {
  /** The watermark's count for the file (0 when absent). */
  from: number;
  /** The raw text of every `\n`-terminated line past it, in order. */
  lines: string[];
}

export interface BundleOverlay {
  foldedThrough: Record<string, string>;
  quarantine: Omit<QuarantineFile, '$schema'>;
  /** Keyed by data-dir path (`~name/ops/<device>/<file>.jsonl`). */
  tail: Record<string, BundleTail>;
  /**
   * The count of machine-made ops on set fields the fold this bundle follows skipped (DESIGN
   * §13.3; design:D128): per fold, not cumulative; it means the skips of the fold that built this
   * bundle, so a re-run fold that skips nothing new keeps the pushed one (it is left out of the
   * version). Absent in a bundle built before C15 (read as 0).
   */
  skippedMachineOps: number;
}

export interface Bundle {
  format: 1;
  schema: number;
  version: string;
  built: string;
  /**
   * The op log's rebase generation: the max over users' `state/watermark.json` (C19, R7-11).
   * Absent in a bundle built before C19: read it through `bundleOrderKey`, never directly.
   */
  generation?: number;
  /**
   * Every user's watermark counts, keyed by data-dir path (C19; DESIGN §10). Absent in a bundle
   * built before C19: read it through `bundleOrderKey`, never directly.
   */
  watermark?: Record<string, number>;
  files: Record<string, unknown>;
  overlays: Record<string, BundleOverlay>;
}

export interface AssembleBundleInput {
  /** Every file of the data dir, `/`-separated path to its text. */
  files: Record<string, string>;
  /** The data's schema version, as the loader read it. */
  schema: number;
  /** Stamped as `built`. */
  builtMs: number;
  /** Per overlay (`~name`), the fold's skipped machine-op count; absent ones are 0. */
  skippedMachineOps?: Record<string, number>;
}

export interface AssembledBundle {
  bundle: Bundle;
  /** `JSON.stringify(bundle)` and one `\n`: the bytes `trip build` writes. */
  text: string;
  /** `text`'s UTF-8 length. */
  bytes: number;
  version: string;
}

const WATERMARK_FILE = 'state/watermark.json';
const QUARANTINE_FILE = 'state/quarantine.json';

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsed(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The top-level `~<name>` a path sits under, or `undefined`. */
function overlayOf(path: string): string | undefined {
  const slash = path.indexOf('/');
  if (slash < 0) return undefined;
  const top = path.slice(0, slash);
  return top.startsWith('~') ? top : undefined;
}

/** Whether a data-dir path is a JSON file the bundle carries. */
function inFiles(path: string): boolean {
  if (!path.endsWith('.json')) return false;
  return path === 'travel.json' || path.startsWith('catalog/') || overlayOf(path) !== undefined;
}

function watermarkDoc(doc: unknown): WatermarkFile {
  const files = isObject(doc) && isObject(doc['files']) ? doc['files'] : {};
  const out: Record<string, number> = {};
  for (const path of Object.keys(files).sort(byString)) {
    const n = files[path];
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0) out[path] = n;
  }
  const watermark: WatermarkFile = { $schema: 'urn:trip:schema:watermark', files: out };
  const generation = readGeneration(doc);
  if (generation !== undefined) watermark.generation = generation;
  return watermark;
}

function watermarkOf(text: string | undefined): WatermarkFile {
  return watermarkDoc(parsed(text));
}

const USER_WATERMARK_RE = /^(~[^/]+)\/state\/watermark\.json$/;

/** The ordering fields a bundle's `files` imply: `generation` and `watermark` (C19, R7-11). */
function orderingOf(files: Record<string, unknown>): {
  generation: number;
  watermark: Record<string, number>;
} {
  let generation = 0;
  const watermark: Record<string, number> = {};
  for (const path of Object.keys(files).sort(byString)) {
    const name = USER_WATERMARK_RE.exec(path)?.[1];
    if (name === undefined) continue;
    const doc = watermarkDoc(files[path]);
    generation = Math.max(generation, doc.generation ?? 0);
    for (const [file, n] of Object.entries(doc.files)) watermark[`${name}/${file}`] = n;
  }
  return { generation, watermark };
}

function quarantineOf(text: string | undefined): Omit<QuarantineFile, '$schema'> {
  const doc = parsed(text);
  const ops = isObject(doc) && isObject(doc['ops']) ? doc['ops'] : {};
  const lines = isObject(doc) && isObject(doc['lines']) ? doc['lines'] : {};
  return { ops: ops as QuarantineFile['ops'], lines: lines as QuarantineFile['lines'] };
}

function overlayEntry(
  name: string,
  files: Record<string, string>,
  skippedMachineOps: number,
): BundleOverlay {
  const watermark = watermarkOf(files[WATERMARK_FILE]);
  const tail: Record<string, BundleTail> = {};
  for (const path of Object.keys(files).sort(byString)) {
    if (!OP_FILE_RE.test(path)) continue;
    // The last piece is the unterminated line (or ''): the fold doesn't read it (C7).
    const terminated = (files[path] ?? '').split('\n').slice(0, -1);
    const from = watermark.files[path] ?? 0;
    const lines = terminated.slice(from);
    if (lines.length > 0) tail[`${name}/${path}`] = { from, lines };
  }
  return {
    foldedThrough: foldedThrough(files, watermark),
    quarantine: quarantineOf(files[QUARANTINE_FILE]),
    tail,
    skippedMachineOps,
  };
}

/** Canonical JSON: object keys sorted at every depth, arrays in order, no whitespace. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort(byString);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * A bundle's `version`: `sha256-<hex>` of the canonical JSON of `{format, schema, files,
 * overlays}` (C10-02). A reader computes it again to check a fetched bundle (C11-04); any other
 * member it is handed (`version`, `built`) is left out, and so is each overlay's
 * `skippedMachineOps` (C15): a re-run fold skips nothing new and counts 0, and must still build
 * the same version, so fold-push exits nothing-to-fold and the pushed bundle keeps its count.
 */
export function bundleVersion(b: Pick<Bundle, 'format' | 'schema' | 'files' | 'overlays'>): string {
  const { format, schema, files } = b;
  const overlays: Record<string, unknown> = {};
  for (const [name, overlay] of Object.entries(b.overlays as Record<string, unknown>)) {
    if (isObject(overlay)) {
      overlays[name] = Object.fromEntries(
        Object.entries(overlay).filter(([key]) => key !== 'skippedMachineOps'),
      );
    } else {
      overlays[name] = overlay;
    }
  }
  return `sha256-${sha256Hex(canonical({ format, schema, files, overlays }))}`;
}

/**
 * Assembles the bundle from a data dir's files (C10-02). A carried `.json` that doesn't parse
 * throws: the CLI's load has refused it already.
 */
export function assembleBundle(input: AssembleBundleInput): AssembledBundle {
  const files: Record<string, unknown> = {};
  const byOverlay = new Map<string, Record<string, string>>();
  for (const path of Object.keys(input.files).sort(byString)) {
    const text = input.files[path] ?? '';
    if (inFiles(path)) {
      try {
        files[path] = JSON.parse(text) as unknown;
      } catch (err) {
        throw new Error(
          `bundle: ${path} is not JSON: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
    }
    const name = overlayOf(path);
    if (name === undefined) continue;
    const own = byOverlay.get(name) ?? {};
    own[path.slice(name.length + 1)] = text;
    byOverlay.set(name, own);
  }
  const overlays: Record<string, BundleOverlay> = {};
  for (const name of [...byOverlay.keys()].sort(byString)) {
    overlays[name] = overlayEntry(
      name,
      byOverlay.get(name) ?? {},
      input.skippedMachineOps?.[name] ?? 0,
    );
  }
  const format = 1 as const;
  const version = bundleVersion({ format, schema: input.schema, files, overlays });
  const { generation, watermark } = orderingOf(files);
  const bundle: Bundle = {
    format,
    schema: input.schema,
    version,
    built: new Date(input.builtMs).toISOString(),
    generation,
    watermark,
    files,
    overlays,
  };
  const text = `${JSON.stringify(bundle)}\n`;
  return { bundle, text, bytes: new TextEncoder().encode(text).length, version };
}

// ---------- ordering: generation, then watermark (C19; DESIGN §10, §12.3, §13.2; R7-11) ----------

export type BundleOrderingCheck = { ok: true } | { ok: false; reason: string };

function sameCounts(a: Record<string, unknown>, b: Record<string, number>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

/**
 * Whether a bundle's top-level `generation` and `watermark` agree with the watermark files it
 * carries (C19). A field that is absent (a bundle built before C19) passes: readers derive it from
 * `files` (H9).
 */
export function checkBundleOrdering(bundle: unknown): BundleOrderingCheck {
  if (!isObject(bundle)) return { ok: false, reason: 'the bundle is not an object' };
  const files = isObject(bundle['files']) ? bundle['files'] : {};
  const derived = orderingOf(files);
  if (Object.hasOwn(bundle, 'generation') && bundle['generation'] !== derived.generation) {
    return {
      ok: false,
      reason: `generation ${JSON.stringify(bundle['generation'])} disagrees with the watermark files (${String(derived.generation)})`,
    };
  }
  if (Object.hasOwn(bundle, 'watermark')) {
    const w = bundle['watermark'];
    if (!isObject(w) || !sameCounts(w, derived.watermark)) {
      return { ok: false, reason: 'watermark disagrees with the watermark files' };
    }
  }
  return { ok: true };
}

/** A bundle as `compareBundles` orders it: where it came from, plus its ordering fields. */
export interface BundleCandidate {
  source: 'git' | 'mqtt';
  generation?: number;
  watermark?: Record<string, number>;
  files?: Record<string, unknown>;
}

/** What a bundle orders by: its rebase generation and its watermark counts (C19; H9). */
export interface BundleOrderKey {
  generation: number;
  watermark: Record<string, number>;
}

/**
 * A bundle's ordering key (C19; H9): its top-level `generation` and `watermark` when present,
 * each derived from its `files` when absent (a bundle built before C19; 0 and `{}` without
 * files). The one reader of those fields: `compareBundles` uses it, and so should any other.
 */
export function bundleOrderKey(bundle: unknown): BundleOrderKey {
  const b = isObject(bundle) ? bundle : {};
  const derived = orderingOf(isObject(b['files']) ? b['files'] : {});
  const g = b['generation'];
  const w = b['watermark'];
  const watermark: Record<string, number> = {};
  if (isObject(w)) {
    for (const [path, n] of Object.entries(w)) if (typeof n === 'number') watermark[path] = n;
  }
  return {
    generation: typeof g === 'number' ? g : derived.generation,
    watermark: isObject(w) ? watermark : derived.watermark,
  };
}

function candidateOrder(c: BundleCandidate): { generation: number; sum: number } {
  const { generation, watermark } = bundleOrderKey(c);
  let sum = 0;
  for (const n of Object.values(watermark)) sum += n;
  return { generation, sum };
}

/**
 * Which of two bundles wins (DESIGN §12.3 "Which bundle wins"): the higher rebase generation,
 * then the higher watermark sum, and on a full tie the git one (the first given when both share a
 * source). An absent field is derived from `files` (0 / none without them). `version` orders
 * nothing. Returns the winning object itself.
 */
export function compareBundles<T extends BundleCandidate>(a: T, b: T): T {
  const x = candidateOrder(a);
  const y = candidateOrder(b);
  if (x.generation !== y.generation) return x.generation > y.generation ? a : b;
  if (x.sum !== y.sum) return x.sum > y.sum ? a : b;
  if (a.source !== b.source) return a.source === 'git' ? a : b;
  return a;
}

/**
 * The op-log rebase's watermark (DESIGN §13.2; R7-11): the line counts reset (the rebase starts
 * fresh op files) and the generation incremented, so every post-rebase bundle orders above every
 * pre-rebase one. Pure; the one-off rebase script writes it.
 */
export function rebaseWatermark(watermark: WatermarkFile): WatermarkFile {
  return {
    $schema: 'urn:trip:schema:watermark',
    files: {},
    generation: (readGeneration(watermark) ?? 0) + 1,
  };
}

// ---------- SHA-256, synchronous and free of any runtime's crypto ----------

/** The first `n` primes. */
function primes(n: number): number[] {
  const out: number[] = [];
  for (let c = 2; out.length < n; c++) {
    if (out.every((p) => c % p !== 0)) out.push(c);
  }
  return out;
}

/** The first 32 bits of the fractional part of `x`. */
const fraction32 = (x: number): number => Math.floor((x - Math.floor(x)) * 2 ** 32) >>> 0;

/** The round constants: cube roots of the first 64 primes; the initial hash: square roots of 8. */
const ROUND = Uint32Array.from(primes(64), (p) => fraction32(p ** (1 / 3)));
const INITIAL = Uint32Array.from(primes(8), (p) => fraction32(p ** 0.5));

const rotate = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/** The lowercase hex SHA-256 of `text`'s UTF-8 bytes. */
export function sha256Hex(text: string): string {
  const data = new TextEncoder().encode(text);
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 128;
  const view = new DataView(padded.buffer);
  const bits = data.length * 8;
  view.setUint32(padded.length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = Uint32Array.from(INITIAL);
  const w = new Uint32Array(64);
  const v = new Uint32Array(8);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15] ?? 0;
      const y = w[i - 2] ?? 0;
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
      const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
      w[i] = (w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1;
    }
    v.set(h);
    for (let i = 0; i < 64; i++) {
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, k = 0] = v;
      const t1 =
        k +
        (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
        ((e & f) ^ (~e & g)) +
        (ROUND[i] ?? 0) +
        (w[i] ?? 0);
      const t2 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      v.copyWithin(1, 0, 7);
      v[0] = t1 + t2;
      v[4] = d + t1;
    }
    for (let i = 0; i < 8; i++) h[i] = (h[i] ?? 0) + (v[i] ?? 0);
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}
