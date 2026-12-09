/**
 * `trip resolve` before the resolver (plan v0.1 C3; residue C3-05, C3-07, C3-09, R4-21), and
 * the load the dangling-refs check of `trip validate` shares (C3-08).
 *
 *   trip resolve [--json] [--user ~name] [--seed N] [--at <iso>] <demo | data dir>
 *
 * A dataset is a map of path to content under the data dir: `travel.json` is the data manifest,
 * `catalog/…` is mounted at `/catalog` and `~<user>/…` at `/~<user>`; any other file with a
 * registered parser (a stray `.json`) is an `unregistered-file` load error. One load is for one
 * user: `--user`, or else the only overlay present. The loading itself is core's
 * (`travel-app:P24`), under the built-in manifest core-plugins carries (`meta.manifest`).
 */
import { statSync } from 'node:fs';
import { findCelFindings, findDanglingRefs, load, memorySource, parserFor } from '@trip/core';
import type { Finding, LoadResult, Mount, Refusal, SchemaFile } from '@trip/core';
import { meta } from '@trip/core-plugins';
import { demoFiles } from './demo.js';
import { readTree } from './files.js';

/** A problem with the command's arguments or inputs (exit 2), not with the data. */
export class ResolveInputError extends Error {}

export interface Dataset {
  /** `travel.json`, parsed, or `undefined` when there is none. */
  manifest: unknown;
  catalog: Record<string, unknown>;
  /** Overlay name (`~demo`) → its files. */
  overlays: Map<string, Record<string, unknown>>;
  /** Load errors found before core's load: strays, an unreadable `travel.json`. */
  problems: Finding[];
}

const decoder = new TextDecoder();

/** Splits a data dir's files into the manifest, the catalog and the overlays. */
export function dataset(files: Record<string, unknown>): Dataset {
  const out: Dataset = { manifest: undefined, catalog: {}, overlays: new Map(), problems: [] };
  for (const [path, value] of Object.entries(files)) {
    const slash = path.indexOf('/');
    const top = slash < 0 ? '' : path.slice(0, slash);
    const rest = path.slice(slash + 1);
    if (path === 'travel.json') {
      try {
        out.manifest = value instanceof Uint8Array ? JSON.parse(decoder.decode(value)) : value;
      } catch (err) {
        out.problems.push({
          check: 'load',
          code: 'unreadable',
          file: path,
          path: '',
          message: `travel.json is not JSON: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    } else if (top === 'catalog') {
      out.catalog[rest] = value;
    } else if (top.startsWith('~')) {
      const overlay = out.overlays.get(top) ?? {};
      overlay[rest] = value;
      out.overlays.set(top, overlay);
    } else if (parserFor(path) !== undefined) {
      out.problems.push({
        check: 'load',
        code: 'unregistered-file',
        file: path,
        path: '',
        message: `${path} is outside catalog/ and every ~<user>/ overlay`,
      });
    }
  }
  return out;
}

/** Loads the dataset for one overlay (`undefined`: the catalog alone). */
export async function loadDataset(data: Dataset, user: string | undefined): Promise<LoadResult> {
  const mounts: Mount[] = [{ root: '/catalog', source: memorySource(data.catalog) }];
  const overlay = user === undefined ? undefined : data.overlays.get(user);
  if (user !== undefined && overlay !== undefined) {
    mounts.push({ root: `/${user}`, source: memorySource(overlay) });
  }
  const res = await load({
    builtin: meta.manifest,
    ...(data.manifest === undefined ? {} : { manifest: data.manifest }),
    mounts,
  });
  if (data.problems.length === 0 || (!res.ok && res.refusal !== undefined)) return res;
  return { ok: false, errors: [...data.problems, ...(res.ok ? [] : res.errors)] };
}

/**
 * The load, refs and CEL findings for every overlay of the dataset (or the catalog alone), each
 * once (residue C3-08, C5-10). A refusal is one `load` error with code `newer-schema` (residue
 * C3-09). The CEL check's warnings (C5-11) are the only warnings.
 */
export async function loadFindings(
  data: Dataset,
  schemas: SchemaFile[],
): Promise<{ errors: Finding[]; warnings: Finding[] }> {
  const users = data.overlays.size === 0 ? [undefined] : [...data.overlays.keys()].sort();
  const out: Finding[] = [];
  const warnings: Finding[] = [];
  const seen = new Set<string>();
  const once =
    (into: Finding[]) =>
    (f: Finding): void => {
      const key = JSON.stringify(f);
      if (seen.has(key)) return;
      seen.add(key);
      into.push(f);
    };
  const add = once(out);
  const warn = once(warnings);
  for (const user of users) {
    const res = await loadDataset(data, user);
    if (res.ok) {
      for (const f of findDanglingRefs(res, schemas, res.manifest)) add(f);
      const cel = findCelFindings(res, schemas, res.manifest);
      for (const f of cel.errors) add(f);
      for (const f of cel.warnings) warn(f);
    } else if (res.refusal !== undefined) {
      add({
        check: 'load',
        code: res.refusal.code,
        file: 'travel.json',
        path: '/schema',
        message: res.refusal.message,
      });
    } else {
      for (const f of res.errors) add(f);
    }
  }
  return { errors: out, warnings };
}

export interface ResolveOptions {
  target: string;
  user: string | undefined;
  seed: number;
  atMs: number;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The target's files: `demo` (residue R4-19) or a data dir, with the data dir's symlinks, which
 * are not followed (residue C3-09 (10)).
 */
export function targetFiles(
  target: string,
  seed: number,
  atMs: number,
): { files: Record<string, unknown>; symlinks: string[] } {
  if (target === 'demo') return { files: demoFiles(seed, atMs), symlinks: [] };
  if (!isDirectory(target)) {
    throw new ResolveInputError(`target ${target} is neither demo nor a directory`);
  }
  return readTree(target);
}

/** The overlay to load: `--user`, or else the only one present (residue C3-05, C3-09). */
export function pickUser(data: Dataset, user: string | undefined): string | undefined {
  const names = [...data.overlays.keys()].sort();
  if (user !== undefined) {
    if (!data.overlays.has(user)) {
      const have = names.length === 0 ? 'none' : names.join(', ');
      throw new ResolveInputError(`--user ${user}: no such overlay (present: ${have})`);
    }
    return user;
  }
  if (names.length > 1) {
    throw new ResolveInputError(
      `several overlays are present (${names.join(', ')}): pick one with --user`,
    );
  }
  return names[0];
}

export type ResolveOutput =
  | { ok: true; schema: number; collections: Record<string, Record<string, unknown>> }
  | { ok: false; errors: Finding[] }
  | { ok: false; refusal: Refusal };

/** Runs `trip resolve` and returns what it prints as JSON (residue C3-07). */
export async function resolve(opts: ResolveOptions): Promise<ResolveOutput> {
  const { files, symlinks } = targetFiles(opts.target, opts.seed, opts.atMs);
  const data = dataset(files);
  for (const link of symlinks) {
    data.problems.push({
      check: 'load',
      code: 'symlink',
      file: link,
      path: '',
      message: `${link} is a symlink; symlinks in a data dir are not followed`,
    });
  }
  const res = await loadDataset(data, pickUser(data, opts.user));
  if (res.ok) return { ok: true, schema: res.schema, collections: res.collections };
  if (res.refusal !== undefined) return { ok: false, refusal: res.refusal };
  return { ok: false, errors: res.errors };
}

/** The output as human text. */
export function resolveText(out: ResolveOutput): string {
  if (out.ok) {
    const lines = [`resolved (schema ${String(out.schema)}):`];
    for (const [name, records] of Object.entries(out.collections)) {
      const n = Object.keys(records).length;
      if (n > 0) lines.push(`  ${name}: ${String(n)} record(s)`);
    }
    return `${lines.join('\n')}\n`;
  }
  if ('refusal' in out) return `refused: ${out.refusal.message}\n`;
  const lines = ['errors:'];
  for (const f of out.errors) lines.push(`  ${f.file}#${f.path}: ${f.message}`);
  lines.push(`not loaded: ${String(out.errors.length)} error(s)`);
  return `${lines.join('\n')}\n`;
}
