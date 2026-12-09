/**
 * `trip fmt` (plan v0.1 C8 "reports, never renames"; residue C8-10; design:D76).
 *
 *   trip fmt [--json] [--write] <data dir>
 *
 * Checks every `*.json` under the dir whose `$schema` is a `urn:trip:schema:` id (a top-level
 * `.git` skipped, symlinks not followed, `*.jsonl` op logs never read) against the canonical form
 * (see `canonical`), arrays in order, two-space indent, LF, one trailing newline: the fold's own
 * bytes (C7-08). Reports by default; `--write` rewrites only the files not in that form. IDs that
 * fail their collection's `idPattern` (the loader's `bad-id`) are reported, never renamed. A
 * newer `travel.json` is refused before anything is read or written (C8-14).
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { newerSchemaRefusal } from '@trip/core';
import type { Finding, Refusal } from '@trip/core';
import { readTree } from './files.js';
import { dataDirTarget, parseFlags } from './options.js';
import { dataset, loadDataset } from './resolve.js';
import type { Dataset } from './resolve.js';

export interface FmtOptions {
  target: string;
  write: boolean;
}

export interface FmtReport {
  ok: boolean;
  write: boolean;
  unformatted: string[];
  formatted: string[];
  unreadable: { file: string; message: string }[];
  ids: Finding[];
}

/** The report, or a refusal of a newer `travel.json` (nothing read further, nothing written). */
export type FmtOutput = FmtReport | { ok: false; refusal: Refusal };

export function parseFmtOptions(args: readonly string[]): FmtOptions {
  const parsed = parseFlags(args, { '--write': 'bool' });
  return { target: dataDirTarget(parsed, 'fmt'), write: parsed.flags.has('--write') };
}

const TRIP_SCHEMA = 'urn:trip:schema:';
/** A trip `$schema` in text that doesn't parse (as `validate --file`, residue R3-07). */
const TRIP_SCHEMA_TEXT = /"\$schema"\s*:\s*"urn:trip:schema:/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Code-point order (C7-08's key order), not UTF-16 code-unit order. */
function byCodePoint(a: string, b: string): number {
  const x = Array.from(a, (c) => c.codePointAt(0) ?? 0);
  const y = Array.from(b, (c) => c.codePointAt(0) ?? 0);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/**
 * The value in canonical key order, at every depth (C8-14, SF8): keys that are array indexes
 * (`"9"`, `"10"`) first, in numeric order; then `$schema`; then the rest by code point. The
 * keys are sorted with `$schema` first and by code point, but a JS object always lists array-index
 * keys first in ascending numeric order, so that is what `JSON.stringify` emits, here as in the
 * fold's bytes: a fold-owned table stays fmt-clean whatever its instance labels.
 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  const keys = Object.keys(value).sort((a, b) =>
    a === '$schema' ? -1 : b === '$schema' ? 1 : byCodePoint(a, b),
  );
  const out: Record<string, unknown> = {};
  // Own properties only, so a `__proto__` key stays a key.
  for (const k of keys) {
    Object.defineProperty(out, k, {
      value: canonical(value[k]),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** The canonical file text of a JSON value (C8-10). */
export const canonicalText = (value: unknown): string =>
  `${JSON.stringify(canonical(value), null, 2)}\n`;

/** Every `*.json` file under `dir` (a top-level `.git` skipped, symlinks not followed), sorted. */
function jsonFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (d !== dir || e.name !== '.git') visit(full);
      } else if (e.isFile() && e.name.endsWith('.json')) {
        out.push(relative(dir, full).split(sep).join('/'));
      }
    }
  };
  visit(dir);
  return out.sort();
}

/** The loader's `bad-id` findings for every overlay (or the catalog alone), each once. */
async function badIds(data: Dataset): Promise<Finding[]> {
  const users = data.overlays.size === 0 ? [undefined] : [...data.overlays.keys()].sort();
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const user of users) {
    const res = await loadDataset(data, user);
    if (res.ok) continue;
    for (const f of res.errors) {
      const key = JSON.stringify(f);
      if (f.code !== 'bad-id' || seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
  }
  return out;
}

/** Runs `trip fmt` and returns what it prints as JSON. */
export async function fmt(opts: FmtOptions): Promise<FmtOutput> {
  const data = dataset(readTree(opts.target).files);
  // A newer travel.json is refused as by every data command (C8-14, SF2).
  const refusal = data.manifest === undefined ? undefined : newerSchemaRefusal(data.manifest);
  if (refusal !== undefined) return { ok: false, refusal };
  const ids = await badIds(data);
  const unformatted: string[] = [];
  const formatted: string[] = [];
  const unreadable: { file: string; message: string }[] = [];
  for (const path of jsonFiles(opts.target)) {
    const full = join(opts.target, ...path.split('/'));
    const text = readFileSync(full, 'utf8');
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch (err) {
      if (TRIP_SCHEMA_TEXT.test(text)) {
        unreadable.push({ file: path, message: err instanceof Error ? err.message : String(err) });
      }
      continue;
    }
    const schema = isObject(value) ? value['$schema'] : undefined;
    if (typeof schema !== 'string' || !schema.startsWith(TRIP_SCHEMA)) continue;
    const want = canonicalText(value);
    if (text === want) continue;
    if (opts.write) {
      writeFileSync(full, want);
      formatted.push(path);
    } else {
      unformatted.push(path);
    }
  }
  return {
    ok: unformatted.length === 0 && unreadable.length === 0 && ids.length === 0,
    write: opts.write,
    unformatted,
    formatted,
    unreadable,
    ids,
  };
}

/** The output as human text. */
export function fmtText(out: FmtOutput): string {
  if ('refusal' in out) return `refused: ${out.refusal.message}\n`;
  const lines: string[] = [];
  for (const p of out.formatted) lines.push(`formatted ${p}`);
  for (const p of out.unformatted) lines.push(`not formatted ${p}`);
  for (const u of out.unreadable) lines.push(`unreadable ${u.file}: ${u.message}`);
  for (const f of out.ids) lines.push(`id ${f.file}#${f.path}: ${f.message}`);
  lines.push(out.ok ? 'formatted: ok' : 'not ok');
  return `${lines.join('\n')}\n`;
}
