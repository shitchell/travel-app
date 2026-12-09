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
import { MergeError, identityFor, merge } from './merge.js';
import { parserFor } from './sources.js';
import type { ReadResult, Source } from './sources.js';

/** The data schema version this app reads (DESIGN §9; residue C3-04). */
export const SCHEMA_VERSION = 1;

export type Root = 'catalog' | 'user';

/** One collection's registration (residue C3-02). */
export interface Registration {
  paths: string[];
  schema: string;
  roots: Root[];
  idPattern?: string;
  /** Fields for every list, or a map from a dotted list path to its fields (residue C4-02). */
  identity?: string[] | Record<string, string[]>;
  behaviors?: string[];
  /**
   * Each matched file is one record: its ID is the file name's stem (the `*` part), its value the
   * file's content without `$schema`; `idPattern` applies to that ID (residue C8-11).
   */
  recordPerFile?: boolean;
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

/** One file's contribution to a record. */
export interface Layer {
  file: string;
  record: unknown;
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
  /**
   * Collection → ID → each contributing layer in merge order: the record as its file holds it
   * (without `$schema`) and that file. An annotated record has the catalog's layer, then the
   * overlay's (residue C3-09 (7)).
   */
  layers: Record<string, Record<string, Layer[]>>;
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

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === 'string');

/** Whether `value` is a well-formed identity: a list of fields, or a map of lists (C4-02). */
function isIdentity(value: unknown): boolean {
  return isStrings(value) || (isObject(value) && Object.values(value).every(isStrings));
}

/** A registration's identity, read leniently: malformed entries are dropped. */
function readIdentity(value: unknown): string[] | Record<string, string[]> | undefined {
  if (Array.isArray(value)) return strings(value);
  if (!isObject(value)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [path, fields] of Object.entries(value)) if (isStrings(fields)) out[path] = fields;
  return out;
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
    const identity = readIdentity(reg['identity']);
    if (identity !== undefined) r.identity = identity;
    if (Array.isArray(reg['behaviors'])) r.behaviors = strings(reg['behaviors']);
    if (reg['recordPerFile'] === true) r.recordPerFile = true;
    out.collections[name] = r;
  }
  return out;
}

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1;

/**
 * The `bad-manifest` findings for a data manifest (residue C3-09 (6)): a `schema` that isn't a
 * positive integer, or a registration lacking a string `schema`, non-empty string `paths` or
 * non-empty `roots` of `catalog`/`user`. A malformed registration is reported, never dropped.
 */
function manifestProblems(value: unknown): Finding[] {
  const out: Finding[] = [];
  const bad = (path: string, message: string): void => {
    out.push({ check: 'load', code: 'bad-manifest', file: 'travel.json', path, message });
  };
  if (!isObject(value)) {
    bad('', 'travel.json is not an object');
    return out;
  }
  if (!isPositiveInteger(value['schema'])) {
    bad('/schema', `schema must be a positive integer, not ${JSON.stringify(value['schema'])}`);
  }
  const collections = value['collections'];
  if (collections === undefined) return out;
  if (!isObject(collections)) {
    bad('/collections', 'collections must be an object of registrations');
    return out;
  }
  for (const [name, reg] of Object.entries(collections)) {
    const at = `/collections/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
    if (!isObject(reg)) {
      bad(at, `the ${name} registration is not an object`);
      continue;
    }
    if (typeof reg['schema'] !== 'string') bad(`${at}/schema`, `${name} needs a string schema`);
    const paths = reg['paths'];
    if (!Array.isArray(paths) || paths.length === 0 || paths.some((p) => typeof p !== 'string')) {
      bad(`${at}/paths`, `${name} needs a non-empty list of path globs`);
    }
    const roots = reg['roots'];
    if (
      !Array.isArray(roots) ||
      roots.length === 0 ||
      roots.some((r) => r !== 'catalog' && r !== 'user')
    ) {
      bad(`${at}/roots`, `${name} needs a non-empty list of roots, each catalog or user`);
    }
    if (reg['identity'] !== undefined && !isIdentity(reg['identity'])) {
      bad(
        `${at}/identity`,
        `${name}'s identity is a list of fields or a map from list path to fields`,
      );
    }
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

/** An empty map with no prototype, so an ID such as `constructor` or `__proto__` is just a key. */
function dict<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/**
 * Whether a collection's records layer across roots: `annotatable` and `merge` ones, both with
 * the §8 engine and the collection's identity (design:D17; residue C4-10, closing C3-06's
 * hand-off).
 */
function layers(reg: Registration): boolean {
  const behaviors = reg.behaviors ?? [];
  return behaviors.includes('annotatable') || behaviors.includes('merge');
}

interface Placed {
  record: unknown;
  file: string;
}

/** A path a mount yields: its source and, for a list-less source, the bytes already probed. */
interface Listed {
  source: Source;
  probed?: ReadResult;
}

/**
 * The paths a mount yields. A list-less source is probed at each of the manifest's literal paths
 * (DESIGN §11.1), and only the paths that read are yielded, with what was read, so a missing
 * file is neither a collision nor read twice (residue C3-09 (9)).
 */
async function listPaths(mount: Mount, manifest: Manifest): Promise<[string, Listed][]> {
  const source = mount.source;
  if (source.list === undefined) {
    const literal = new Set<string>();
    for (const reg of Object.values(manifest.collections)) {
      for (const g of reg.paths) if (isLiteral(g)) literal.add(g);
    }
    const out: [string, Listed][] = [];
    for (const path of literal) {
      try {
        out.push([path, { source, probed: await source.read(path) }]);
      } catch {
        // Not there: a list-less source simply lacks most of the literal paths.
      }
    }
    return out;
  }
  const out: [string, Listed][] = [];
  for await (const entry of source.list()) out.push([entry.path, { source }]);
  return out;
}

/**
 * A file's records as `[id, record, pointer]`: each key but `$schema`, or, under `recordPerFile`,
 * the whole file (without `$schema`) as one record keyed by the file name's stem (residue C8-11).
 */
function recordsOf(
  doc: Record<string, unknown>,
  path: string,
  reg: Registration,
): [string, unknown, string][] {
  if (reg.recordPerFile === true) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const record: Record<string, unknown> = dict<unknown>();
    for (const [k, v] of Object.entries(doc)) if (k !== '$schema') record[k] = v;
    return [[stem, { ...record }, '']];
  }
  return Object.entries(doc)
    .filter(([id]) => id !== '$schema')
    .map(([id, record]): [string, unknown, string] => [id, record, pointer(id)]);
}

const byPath = ([a]: [string, unknown], [b]: [string, unknown]): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** Loads the mounts under the effective manifest; see the module comment. */
export async function load(opts: LoadOptions): Promise<LoadResult> {
  const refusal = opts.manifest === undefined ? undefined : newerSchemaRefusal(opts.manifest);
  if (refusal !== undefined) return { ok: false, errors: [], refusal };
  const problems = opts.manifest === undefined ? [] : manifestProblems(opts.manifest);
  if (problems.length > 0) return { ok: false, errors: problems };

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
  const byRoot = new Map<string, Map<string, Listed>>();
  for (const mount of opts.mounts) {
    const paths = byRoot.get(mount.root) ?? new Map<string, Listed>();
    byRoot.set(mount.root, paths);
    const name = mount.root.replace(/^\//, '');
    for (const [path, listed] of await listPaths(mount, manifest)) {
      if (paths.has(path) && mount.override !== true) {
        fail('mount-collision', `${name}/${path}`, '', `two mounts at ${mount.root} yield ${path}`);
        continue;
      }
      paths.set(path, listed);
    }
  }

  // Collection → owner root → ID → record.
  const placed = new Map<string, Map<string, Map<string, Placed>>>();
  for (const [root, paths] of byRoot) {
    const owner = root.replace(/^\//, '');
    const kind: Root | undefined =
      owner === 'catalog' ? 'catalog' : owner.startsWith('~') ? 'user' : undefined;
    for (const [path, { source, probed }] of [...paths].sort(byPath)) {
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
        const res = probed ?? (await source.read(path));
        if (res === 'not-modified') continue;
        doc = parser.parse(res.bytes, path);
      } catch (err) {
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
      for (const [id, record, at] of recordsOf(doc, path, reg)) {
        if (pattern !== undefined && !pattern.test(id)) {
          fail('bad-id', file, at, `${name} ID ${id} does not match ${reg.idPattern ?? ''}`);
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

  // Every map keyed by a collection name or an ID has no prototype (see `dict`).
  const collections = dict<Record<string, unknown>>();
  const owners = dict<Record<string, string>>();
  const files = dict<Record<string, string>>();
  const layered = dict<Record<string, Layer[]>>();
  for (const [name, reg] of Object.entries(manifest.collections)) {
    const records = dict<unknown>();
    const own = dict<string>();
    const from = dict<string>();
    const stack = dict<Layer[]>();
    const ids = placed.get(name) ?? new Map<string, Map<string, Placed>>();
    const opts = { identity: identityFor(reg) };
    // The catalog first, then each overlay in mount order (later layers go on top).
    const order = [...ids.keys()].sort((a, b) => (a === 'catalog' ? -1 : b === 'catalog' ? 1 : 0));
    for (const owner of order) {
      for (const [id, p] of ids.get(owner) ?? []) {
        const first = from[id];
        const annotates = first !== undefined && layers(reg);
        // A layered record stays its first owner's (design:D16; residue C4-10), so a later
        // layer's owner field must name that owner, not the overlay.
        const expected = annotates ? (own[id] ?? owner) : owner;
        const recordOwner = isObject(p.record) ? p.record['owner'] : undefined;
        if (recordOwner !== undefined && recordOwner !== expected) {
          const why = annotates
            ? `it layers over a record ${expected} owns`
            : `${p.file} is under ${owner}`;
          fail(
            'owner-mismatch',
            p.file,
            `${pointer(id)}/owner`,
            `${name} ${id} has owner ${JSON.stringify(recordOwner)}, but ${why}`,
          );
          continue;
        }
        if (first === undefined) {
          records[id] = p.record;
          own[id] = owner;
          from[id] = p.file;
          stack[id] = [{ file: p.file, record: p.record }];
        } else if (annotates) {
          // The left fold from {} (residue C4-01): a record with one layer stays verbatim, and
          // the first layer is merged onto {} once a second arrives. A MergeError is a load
          // error at the layer that raised it (residue C4-10).
          const below = stack[id] ?? [];
          let step: Layer | undefined;
          try {
            let acc = records[id];
            if (below.length === 1) {
              step = below[0];
              acc = merge({}, step?.record, opts);
            }
            step = { file: p.file, record: p.record };
            records[id] = merge(acc, p.record, opts);
          } catch (err) {
            if (!(err instanceof MergeError)) throw err;
            fail(err.code, step?.file ?? p.file, `${pointer(id)}${err.path}`, err.message);
            continue;
          }
          below.push({ file: p.file, record: p.record });
        } else {
          fail('duplicate-id', p.file, pointer(id), `${name} ID ${id} is also in ${first}`);
        }
      }
    }
    collections[name] = records;
    owners[name] = own;
    files[name] = from;
    layered[name] = stack;
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    schema,
    collections,
    owners,
    files,
    layers: layered,
    manifest,
    warnings: [],
  };
}
