/**
 * The loader (plan v0.1 C3; DESIGN §2.1, §2.5, §9, §11.1; design:D1, design:D2, design:D15,
 * design:D16, design:D17, design:D77, design:D99, design:D100; residue C3-02 to C3-06, C3-09).
 *
 * `load` reads ordered mounts (`/catalog`, `/~<user>`) through their sources, maps each file to
 * the collection whose `paths` glob matches it under the effective manifest (the built-in one
 * extended by `travel.json`), and returns every registered collection keyed by ID, with each
 * record's owner (the mount root) and file. A `travel.json` whose `schema` is newer than
 * `SCHEMA_VERSION` refuses the load before any source is touched. Browser-safe.
 */
import type { Finding } from './validator.js';
import { parserFor } from './sources.js';
import type { Source } from './sources.js';

/** The data schema version this app reads (DESIGN §9; residue C3-04). */
export const SCHEMA_VERSION = 1;

export type Root = 'catalog' | 'user';

/** One collection's registration (residue C3-02). */
export interface Registration {
  paths: string[];
  schema: string;
  roots: Root[];
  idPattern?: string;
  identity?: string[];
  behaviors?: string[];
}

/** A manifest, built-in or `travel.json` (residue C3-02); other keys are kept and unread. */
export interface Manifest {
  $schema?: string;
  schema?: number;
  collections: Record<string, Registration>;
  [key: string]: unknown;
}

export interface Mount {
  /** `/catalog` or `/~<user>`. */
  root: string;
  source: Source;
  /** A later mount with `override` wins a path an earlier mount at the same root also yields. */
  override?: boolean;
}

export interface LoadOptions {
  /** The built-in manifest (core-plugins' `meta.manifest`). */
  builtin: unknown;
  /** The data dir's `travel.json`, when it has one. */
  manifest?: unknown;
  mounts: Mount[];
}

export interface Refusal {
  code: 'newer-schema';
  dataSchema: number;
  appSchema: number;
  message: string;
}

export interface LoadOk {
  ok: true;
  schema: number;
  /** Collection → ID → record (without `$schema`). */
  collections: Record<string, Record<string, unknown>>;
  /** Collection → ID → owner: `catalog` or `~<user>`. */
  owners: Record<string, Record<string, string>>;
  /** Collection → ID → the file the record came from (`catalog/roles.json`). */
  files: Record<string, Record<string, string>>;
  /** The effective manifest: built-in extended by `travel.json`. */
  manifest: Manifest;
  warnings: Finding[];
}

export interface LoadFail {
  ok: false;
  errors: Finding[];
  refusal?: Refusal;
}

export type LoadResult = LoadOk | LoadFail;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** An ID as a JSON Pointer token under the file root. */
function pointer(id: string): string {
  return `/${id.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

/** Reads a manifest value leniently: entries without a schema are dropped. */
function readManifest(value: unknown): Manifest {
  const out: Manifest = { collections: {} };
  if (!isObject(value)) return out;
  Object.assign(out, value);
  out.collections = {};
  const collections = isObject(value['collections']) ? value['collections'] : {};
  for (const [name, reg] of Object.entries(collections)) {
    if (!isObject(reg) || typeof reg['schema'] !== 'string') continue;
    const r: Registration = {
      paths: strings(reg['paths']),
      schema: reg['schema'],
      roots: strings(reg['roots']).filter((x): x is Root => x === 'catalog' || x === 'user'),
    };
    if (typeof reg['idPattern'] === 'string') r.idPattern = reg['idPattern'];
    if (Array.isArray(reg['identity'])) r.identity = strings(reg['identity']);
    if (Array.isArray(reg['behaviors'])) r.behaviors = strings(reg['behaviors']);
    out.collections[name] = r;
  }
  return out;
}

/** The refusal for a `travel.json` newer than this app (design:D77), if it is. */
export function newerSchemaRefusal(manifest: unknown): Refusal | undefined {
  const dataSchema = isObject(manifest) ? manifest['schema'] : undefined;
  if (typeof dataSchema !== 'number' || dataSchema <= SCHEMA_VERSION) return undefined;
  return {
    code: 'newer-schema',
    dataSchema,
    appSchema: SCHEMA_VERSION,
    message:
      `this data uses schema ${String(dataSchema)}, newer than the ${String(SCHEMA_VERSION)} ` +
      'this app reads; update the app to read it',
  };
}

/** A glob (`*` within a segment, `**` across segments) as an anchored regular expression. */
function globRegExp(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === '*' && glob.charAt(i + 1) === '*') {
      i++;
      if (glob.charAt(i + 1) === '/') {
        i++;
        out += '(?:.*/)?';
      } else {
        out += '.*';
      }
    } else if (c === '*') {
      out += '[^/]*';
    } else if (c === '?') {
      out += '[^/]';
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`, 'u');
}

/** Whether a glob is a literal path (no `*` or `?`). */
const isLiteral = (glob: string): boolean => !/[*?]/.test(glob);

/**
 * The collections whose `paths` match `path`. When several match, the ones matching through a
 * literal path win (`ratings/dimensions.json` over `ratings/*.json`; residue C3-09).
 */
function collectionsFor(manifest: Manifest, path: string): string[] {
  const literal: string[] = [];
  const patterned: string[] = [];
  for (const [name, reg] of Object.entries(manifest.collections)) {
    const globs = reg.paths.filter((g) => globRegExp(g).test(path));
    if (globs.some(isLiteral)) literal.push(name);
    else if (globs.length > 0) patterned.push(name);
  }
  return literal.length > 0 ? literal : patterned;
}

/** Deep merge for annotations (residue C3-06): plain objects recursively, anything else replaced. */
function deepMerge(base: unknown, over: unknown): unknown {
  if (!isObject(base) || !isObject(over)) return over;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? deepMerge(out[k], v) : v;
  return out;
}

/** Whether a collection's records layer across roots (an annotation, or a layered default). */
function layers(reg: Registration): boolean {
  return (reg.behaviors ?? []).some((b) => b === 'annotatable' || b === 'merge');
}

interface Placed {
  record: unknown;
  file: string;
}

async function listPaths(mount: Mount, manifest: Manifest): Promise<string[]> {
  if (mount.source.list === undefined) {
    // A list-less source: the manifest's literal paths are the ones to try (DESIGN §11.1).
    const literal = new Set<string>();
    for (const reg of Object.values(manifest.collections)) {
      for (const g of reg.paths) if (isLiteral(g)) literal.add(g);
    }
    return [...literal];
  }
  const out: string[] = [];
  for await (const entry of mount.source.list()) out.push(entry.path);
  return out;
}

const byPath = ([a]: [string, unknown], [b]: [string, unknown]): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** Loads the mounts under the effective manifest; see the module comment. */
export async function load(opts: LoadOptions): Promise<LoadResult> {
  const refusal = opts.manifest === undefined ? undefined : newerSchemaRefusal(opts.manifest);
  if (refusal !== undefined) return { ok: false, errors: [], refusal };

  const builtin = readManifest(opts.builtin);
  const data = opts.manifest === undefined ? undefined : readManifest(opts.manifest);
  const manifest: Manifest = {
    ...builtin,
    ...(data ?? {}),
    collections: { ...builtin.collections, ...(data?.collections ?? {}) },
  };
  const schema = data?.schema ?? builtin.schema ?? SCHEMA_VERSION;
  const errors: Finding[] = [];
  const fail = (code: string, file: string, path: string, message: string): void => {
    errors.push({ check: 'load', code, file, path, message });
  };

  // Each root's paths, a later override mount winning a path (DESIGN §11.1; residue C3-05).
  const byRoot = new Map<string, Map<string, Source>>();
  for (const mount of opts.mounts) {
    const paths = byRoot.get(mount.root) ?? new Map<string, Source>();
    byRoot.set(mount.root, paths);
    const name = mount.root.replace(/^\//, '');
    for (const path of await listPaths(mount, manifest)) {
      if (paths.has(path) && mount.override !== true) {
        fail('mount-collision', `${name}/${path}`, '', `two mounts at ${mount.root} yield ${path}`);
        continue;
      }
      paths.set(path, mount.source);
    }
  }

  // Collection → owner root → ID → record.
  const placed = new Map<string, Map<string, Map<string, Placed>>>();
  for (const [root, paths] of byRoot) {
    const owner = root.replace(/^\//, '');
    const kind: Root | undefined =
      owner === 'catalog' ? 'catalog' : owner.startsWith('~') ? 'user' : undefined;
    for (const [path, source] of [...paths].sort(byPath)) {
      const file = `${owner}/${path}`;
      const parser = parserFor(path);
      if (parser === undefined) continue;
      const names = collectionsFor(manifest, path);
      if (names.length === 0) {
        fail('unregistered-file', file, '', `${path} matches no registered collection`);
        continue;
      }
      if (names.length > 1) {
        fail(
          'ambiguous-file',
          file,
          '',
          `${path} matches several collections: ${names.join(', ')}`,
        );
        continue;
      }
      const name = names[0] ?? '';
      const reg = manifest.collections[name];
      if (reg === undefined) continue;
      if (kind === undefined || !reg.roots.includes(kind)) {
        fail(
          'root-not-allowed',
          file,
          '',
          `${name} may not be stored under ${root} (allowed: ${reg.roots.join(', ')})`,
        );
        continue;
      }
      let doc: unknown;
      try {
        const res = await source.read(path);
        if (res === 'not-modified') continue;
        doc = parser.parse(res.bytes, path);
      } catch (err) {
        // A list-less source simply lacks most of the literal paths it was asked for.
        if (source.list === undefined) continue;
        fail('unreadable', file, '', err instanceof Error ? err.message : String(err));
        continue;
      }
      if (!isObject(doc)) {
        fail('schema-mismatch', file, '', `the file is not an object of ${name} records`);
        continue;
      }
      if (doc['$schema'] !== reg.schema) {
        fail(
          'schema-mismatch',
          file,
          '/$schema',
          `${name} files declare $schema ${reg.schema}, not ${JSON.stringify(doc['$schema'])}`,
        );
        continue;
      }
      const ids = placed.get(name) ?? new Map<string, Map<string, Placed>>();
      placed.set(name, ids);
      const mine = ids.get(owner) ?? new Map<string, Placed>();
      ids.set(owner, mine);
      let pattern: RegExp | undefined;
      try {
        pattern = reg.idPattern === undefined ? undefined : new RegExp(reg.idPattern, 'u');
      } catch {
        fail(
          'bad-id',
          file,
          '',
          `${name}'s idPattern ${reg.idPattern ?? ''} is not a valid pattern`,
        );
        continue;
      }
      for (const [id, record] of Object.entries(doc)) {
        if (id === '$schema') continue;
        const at = pointer(id);
        if (pattern !== undefined && !pattern.test(id)) {
          fail('bad-id', file, at, `${name} ID ${id} does not match ${reg.idPattern ?? ''}`);
          continue;
        }
        const recordOwner = isObject(record) ? record['owner'] : undefined;
        if (recordOwner !== undefined && recordOwner !== owner) {
          fail(
            'owner-mismatch',
            file,
            `${at}/owner`,
            `${name} ${id} has owner ${JSON.stringify(recordOwner)}, but ${file} is under ${owner}`,
          );
          continue;
        }
        const earlier = mine.get(id);
        if (earlier !== undefined) {
          fail('duplicate-id', file, at, `${name} ID ${id} is also in ${earlier.file}`);
          continue;
        }
        mine.set(id, { record, file });
      }
    }
  }

  const collections: Record<string, Record<string, unknown>> = {};
  const owners: Record<string, Record<string, string>> = {};
  const files: Record<string, Record<string, string>> = {};
  for (const [name, reg] of Object.entries(manifest.collections)) {
    const records: Record<string, unknown> = {};
    const own: Record<string, string> = {};
    const from: Record<string, string> = {};
    const ids = placed.get(name) ?? new Map<string, Map<string, Placed>>();
    // The catalog first, then each overlay in mount order (annotations layer on top).
    const order = [...ids.keys()].sort((a, b) => (a === 'catalog' ? -1 : b === 'catalog' ? 1 : 0));
    for (const owner of order) {
      for (const [id, p] of ids.get(owner) ?? []) {
        const first = from[id];
        if (first === undefined) {
          records[id] = p.record;
          own[id] = owner;
          from[id] = p.file;
        } else if (layers(reg)) {
          records[id] = deepMerge(records[id], p.record);
        } else {
          fail('duplicate-id', p.file, pointer(id), `${name} ID ${id} is also in ${first}`);
        }
      }
    }
    collections[name] = records;
    owners[name] = own;
    files[name] = from;
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, schema, collections, owners, files, manifest, warnings: [] };
}
