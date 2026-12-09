/**
 * File reading for `trip validate` (plan v0.1 C1): the schemas in one directory (`schema/`,
 * DESIGN §2.5) and every data file under a target directory. The checks themselves are core's
 * (`travel-app:P24`); these shapes match core's `SchemaFile` and `DataDocument`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export interface SchemaFile {
  file: string;
  schema: unknown;
}

/** A file's parsed JSON, or the reason it couldn't be read. */
export type DataDocument = { ok: true; value: unknown } | { ok: false; message: string };

function readJson(path: string): DataDocument {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) as unknown };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Every `*.json` file directly in `dir`, sorted by name, parsed or with its read error. */
export function readSchemaDir(dir: string): Record<string, DataDocument> {
  const out: Record<string, DataDocument> = {};
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort(byName)) {
    out[file] = readJson(join(dir, file));
  }
  return out;
}

/** What `readDataDir` found: the data files, and the symlinks it did not follow. */
export interface DataDir {
  documents: Record<string, DataDocument>;
  symlinks: string[];
}

/**
 * Every `*.json` file under `dir`, recursively, keyed by its path relative to `dir` with `/`
 * separators. Other files (`.jsonl` op logs, markdown notes) are skipped. Symlinks, to files or
 * directories, are not followed: each is listed in `symlinks` for the caller to report.
 */
export function readDataDir(dir: string): DataDir {
  const documents: Record<string, DataDocument> = {};
  const symlinks: string[] = [];
  const visit = (d: string): void => {
    const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => byName(a.name, b.name));
    for (const e of entries) {
      const full = join(d, e.name);
      const key = relative(dir, full).split(sep).join('/');
      if (e.isSymbolicLink()) symlinks.push(key);
      else if (e.isDirectory()) visit(full);
      else if (e.isFile() && e.name.endsWith('.json')) documents[key] = readJson(full);
    }
  };
  visit(dir);
  return { documents, symlinks };
}

/**
 * Every file under `dir`, recursively, as bytes keyed by its `/`-separated path relative to
 * `dir`: what the loader mounts (residue C3-05). Symlinks are not followed (`readDataDir`
 * reports them).
 */
export function readTree(dir: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const visit = (d: string): void => {
    const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => byName(a.name, b.name));
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) visit(full);
      else if (e.isFile()) out[relative(dir, full).split(sep).join('/')] = readFileSync(full);
    }
  };
  visit(dir);
  return out;
}

/** One file, parsed or with its read error (`trip validate --file`). */
export function readDataFile(path: string): DataDocument {
  return readJson(path);
}
