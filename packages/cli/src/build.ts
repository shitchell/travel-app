/**
 * `trip build` (plan v0.1 C10; residue C10-01, C10-03, C10-04; DESIGN §10 "Bundle", §11.4).
 *
 *   trip build [--json] [--out <file>] [--at <iso>] [--apply-ops <file>] <data dir>
 *
 * `--apply-ops` names the `trip apply-ops --json` output of the fold this bundle follows: each
 * overlay's `skippedMachineOps` is that run's `diagnostics.skipped.count` for its user (DESIGN
 * §13.3, §21 phase 1 diagnostics; plan v0.1 C15); without it every overlay carries 0.
 *
 * Loads every overlay as `trip validate`'s load step does (load findings only: no schema, refs,
 * CEL or resolver checks) and refuses on any; then assembles the bundle with core's
 * `assembleBundle`, checks the budget and writes `--out` (default `bundle.json` in the working
 * directory). Nothing is written on a refusal, and an existing `--out` is left as it was: the
 * bundle goes to a sibling temp file renamed over it. It never folds and never runs git.
 *
 * The 8 MiB budget is checked on the padded wire size (core's `paddedSize`), so a bundle it
 * accepts fits on the relay as well as in git (plan v0.2 C19, D2-22; DESIGN §10 "Padding steps";
 * residue R7-02); the 2 MiB warning stays on the unpadded size (spec H4).
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import {
  BUNDLE_FAIL_BYTES,
  assembleBundle,
  bundleBudget,
  newerSchemaRefusal,
  paddedSize,
} from '@trip/core';
import type { Finding, Refusal } from '@trip/core';
import { readTree } from './files.js';
import { dataDirTarget, parseAt, parseFlags } from './options.js';
import { dataset, loadDataset } from './resolve.js';
import { textOf } from './apply-ops.js';

export interface BuildOptions {
  target: string;
  /** Absolute. */
  out: string;
  atMs: number;
  /** Absolute: the `trip apply-ops --json` output whose skipped counts the bundle carries. */
  applyOps?: string;
}

export interface BuildError {
  code: string;
  file?: string;
  message: string;
  bytes?: number;
  limit?: number;
  /** `bundle-too-large`: the bundle's padded wire size, which the limit is checked against. */
  paddedBytes?: number;
}

export type BuildOutput =
  | {
      ok: true;
      out: string;
      bytes: number;
      /** The bundle's padded wire size on the relay (core's `paddedSize`). */
      paddedBytes: number;
      version: string;
      built: string;
      schema: number;
      warnings: { code: 'bundle-large'; bytes: number; limit: number }[];
      overlays: Record<string, { tail: number; quarantined: number }>;
    }
  | { ok: false; refusal: Refusal }
  | { ok: false; errors: BuildError[] };

export function parseBuildOptions(args: readonly string[]): BuildOptions {
  const parsed = parseFlags(args, { '--out': 'value', '--at': 'value', '--apply-ops': 'value' });
  const at = parsed.values.get('--at');
  const atMs = at === undefined ? Date.now() : parseAt(at);
  const target = dataDirTarget(parsed, 'build');
  const applyOps = parsed.values.get('--apply-ops');
  return {
    target,
    out: resolvePath(parsed.values.get('--out') ?? 'bundle.json'),
    atMs,
    ...(applyOps === undefined ? {} : { applyOps: resolvePath(applyOps) }),
  };
}

/**
 * Each user's skipped machine-op count from a `trip apply-ops --json` output, or a build error
 * when the file can't be read as one.
 */
function skippedCounts(
  file: string,
): { ok: true; counts: Record<string, number> } | { ok: false; error: BuildError } {
  const bad = (why: string): { ok: false; error: BuildError } => ({
    ok: false,
    error: {
      code: 'apply-ops-unreadable',
      file,
      message: `${file} is not a trip apply-ops --json output: ${why}`,
    },
  });
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch (err) {
    return bad(err instanceof Error ? err.message : String(err));
  }
  const users = (doc as { users?: unknown } | null)?.users;
  if (typeof users !== 'object' || users === null || Array.isArray(users)) return bad('no users');
  const out: Record<string, number> = {};
  for (const [user, fold] of Object.entries(users as Record<string, unknown>)) {
    const count = (fold as { diagnostics?: { skipped?: { count?: unknown } } } | null)?.diagnostics
      ?.skipped?.count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      return bad(`${user} has no diagnostics.skipped.count`);
    }
    out[user] = count;
  }
  return { ok: true, counts: out };
}

const asError = (f: Finding): BuildError => ({
  code: f.code ?? f.check,
  ...(f.file === '' ? {} : { file: f.file }),
  message: f.message,
});

/** Builds the bundle and writes it, or says why not (C10-01). */
export async function build(opts: BuildOptions): Promise<BuildOutput> {
  const tree = readTree(opts.target);
  const data = dataset(tree.files);
  const refusal = data.manifest === undefined ? undefined : newerSchemaRefusal(data.manifest);
  if (refusal !== undefined) return { ok: false, refusal };
  for (const link of tree.symlinks) {
    data.problems.push({
      check: 'load',
      code: 'symlink',
      file: link,
      path: '',
      message: `${link} is a symlink; symlinks in a data dir are not followed`,
    });
  }

  // The load step of `trip validate` (loadFindings): every overlay, or the catalog alone.
  const users = data.overlays.size === 0 ? [undefined] : [...data.overlays.keys()].sort();
  const errors: BuildError[] = [];
  const seen = new Set<string>();
  let schema: number | undefined;
  for (const user of users) {
    const res = await loadDataset(data, user);
    if (res.ok) {
      schema ??= res.schema;
      continue;
    }
    if (res.refusal !== undefined) return { ok: false, refusal: res.refusal };
    for (const f of res.errors) {
      const e = asError(f);
      const key = JSON.stringify(e);
      if (seen.has(key)) continue;
      seen.add(key);
      errors.push(e);
    }
  }
  if (errors.length > 0 || schema === undefined) return { ok: false, errors };

  const files: Record<string, string> = {};
  for (const [path, bytes] of Object.entries(tree.files)) files[path] = textOf(bytes);
  let skippedMachineOps: Record<string, number> | undefined;
  if (opts.applyOps !== undefined) {
    const counts = skippedCounts(opts.applyOps);
    if (!counts.ok) return { ok: false, errors: [counts.error] };
    skippedMachineOps = counts.counts;
  }
  const built = assembleBundle({
    files,
    schema,
    builtMs: opts.atMs,
    ...(skippedMachineOps === undefined ? {} : { skippedMachineOps }),
  });
  const budget = bundleBudget(built.bytes);
  const paddedBytes = paddedSize(built.bytes);
  if (paddedBytes > BUNDLE_FAIL_BYTES) {
    const limit = BUNDLE_FAIL_BYTES;
    return {
      ok: false,
      errors: [
        {
          code: 'bundle-too-large',
          bytes: built.bytes,
          limit,
          paddedBytes,
          message:
            `the bundle is ${String(built.bytes)} bytes, ${String(paddedBytes)} padded for the ` +
            `relay, over the ${String(limit)}-byte limit`,
        },
      ],
    };
  }

  const temp = `${opts.out}.tmp-${String(process.pid)}`;
  try {
    writeFileSync(temp, built.text);
    renameSync(temp, opts.out);
  } catch (err) {
    rmSync(temp, { force: true });
    const message = `${opts.out} can't be written: ${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, errors: [{ code: 'unwritable', file: opts.out, message }] };
  }

  const overlays: Record<string, { tail: number; quarantined: number }> = {};
  for (const [name, o] of Object.entries(built.bundle.overlays)) {
    let tail = 0;
    for (const t of Object.values(o.tail)) tail += t.lines.length;
    const quarantined =
      Object.keys(o.quarantine.ops).length + Object.keys(o.quarantine.lines).length;
    overlays[name] = { tail, quarantined };
  }
  return {
    ok: true,
    out: opts.out,
    bytes: built.bytes,
    paddedBytes,
    version: built.version,
    built: built.bundle.built,
    schema,
    warnings:
      budget.status === 'warn'
        ? [{ code: 'bundle-large', bytes: built.bytes, limit: budget.limit ?? 0 }]
        : [],
    overlays,
  };
}

/** The output as one line of text (C8-13). */
export function buildText(out: BuildOutput): string {
  if (out.ok) {
    const warned = out.warnings.map((w) => `; warning ${w.code}: over ${String(w.limit)} bytes`);
    return `built ${out.out}: ${String(out.bytes)} bytes, ${out.version}${warned.join('')}\n`;
  }
  if ('refusal' in out) return `refused: ${out.refusal.message}\n`;
  const first = out.errors[0];
  const where = first?.file === undefined ? '' : `${first.file}: `;
  return `not built: ${String(out.errors.length)} error(s); ${where}${first?.message ?? ''}\n`;
}
