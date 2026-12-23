/**
 * The schema pass of `trip validate` (DESIGN §9 pass 1; design:D74, design:D75, design:D3).
 *
 * Pure: the caller reads the files (the CLI, from `schema/` and a data directory, DESIGN §2.5),
 * so the app can share this module (`travel-app:P24`).
 *
 * - `lintSchemas` runs the restricted-dialect lint over the schemas (DESIGN §10.1).
 * - `validateDocuments` checks each data file against the schema whose `$id` is the file's own
 *   `$schema` (residue R3-01), compiled by Ajv 2020 in strict mode with the registered `x-*`
 *   keywords (R3-03) and the fixed formats from `ajv-formats` (R3-02, R3-11), and warns on unknown record fields
 *   (DESIGN §2.1: an `x-` prefix silences the warning). A `settings` file's keys are the settings
 *   registry's, not its schema's: given a registry, `settingsFindings` checks them instead
 *   (DESIGN §15.5; plan-v0.2 C23b).
 *
 * Runtime compilation is for Node (the CLI and CI); the browser's standalone validators are the
 * build's (DESIGN §9; residue R3-10).
 */
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { ErrorObject } from 'ajv/dist/2020.js';
import { lintSchemaDialect } from './dialect.js';
import { FORMAT_NAMES } from './formats.js';
import { X_KEYWORD_RULES } from './keywords.js';
import { validateSettingsChange } from './settings.js';
import type { Level, SettingsRegistry } from './settings.js';

/**
 * `load` and `refs` are the loader's and the dangling-refs check's (residue C3-08); `cel` is the
 * CEL-types check's (residue C5-10); `resolve`, `repeat` and `time` are the resolver's (residue
 * C6-08, C6-09, C6-14).
 */
export type Check =
  'dialect' | 'data' | 'load' | 'refs' | 'cel' | 'resolve' | 'repeat' | 'time' | 'ticks';

export interface Finding {
  check: Check;
  /** The file, relative to the schema or data directory, with `/` separators. */
  file: string;
  /** A JSON Pointer into the file ('' for the whole document). */
  path: string;
  message: string;
  /** What kind of load or refs finding it is (`duplicate-id`, `dangling-ref`, …). */
  code?: string;
}

export interface Findings {
  errors: Finding[];
  warnings: Finding[];
}

export interface SchemaFile {
  file: string;
  schema: unknown;
}

/** A data file: its parsed JSON, or the reason it couldn't be read. */
export type DataDocument = { ok: true; value: unknown } | { ok: false; message: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escape(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** The restricted-dialect lint over each schema. */
export function lintSchemas(schemas: readonly SchemaFile[]): Finding[] {
  return schemas.flatMap(({ file, schema }) =>
    lintSchemaDialect(schema).map((f) => ({ check: 'dialect' as const, file, ...f })),
  );
}

/** What `createAjv` takes beyond its fixed options: only the standalone code options. */
export interface CreateAjvOptions {
  /** Ajv's `code` options, for the build's standalone validators (DESIGN §9; residue R3-10). */
  code?: { source?: boolean; esm?: boolean };
}

/**
 * A fresh Ajv 2020 instance with the registered keywords and `ajv-formats`' full-mode checks
 * for exactly the fixed formats (residue R3-11).
 */
export function createAjv(opts: CreateAjvOptions = {}): Ajv2020 {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    ...(opts.code === undefined ? {} : { code: { ...opts.code } }),
  });
  for (const [keyword, metaSchema] of Object.entries(X_KEYWORD_RULES)) {
    ajv.addKeyword({ keyword, schemaType: 'string', metaSchema });
  }
  addFormats(ajv, { mode: 'full', formats: [...FORMAT_NAMES] });
  return ajv;
}

function ajvMessage(e: ErrorObject): string {
  const allowed = e.params['allowedValues'] as unknown;
  const extra =
    e.keyword === 'enum' && Array.isArray(allowed)
      ? ` (${allowed.map((v: unknown) => JSON.stringify(v)).join(', ')})`
      : '';
  return `${e.message ?? `fails ${e.keyword}`}${extra}`;
}

/** Follows a same-document `$ref` (`#/…`); other refs, and non-object nodes, give `undefined`. */
export function resolveRef(root: unknown, node: unknown): Record<string, unknown> | undefined {
  let current = node;
  for (let hops = 0; hops < 16 && isObject(current); hops++) {
    const ref = current['$ref'];
    if (typeof ref !== 'string') return current;
    if (!ref.startsWith('#')) return undefined;
    let target: unknown = root;
    for (const raw of ref.slice(1).split('/').slice(1)) {
      const token = raw.replace(/~1/g, '/').replace(/~0/g, '~');
      target = isObject(target) ? target[token] : undefined;
    }
    current = target;
  }
  return undefined;
}

/**
 * Unknown-field warnings (DESIGN §2.1). Where a schema declares `properties` and leaves
 * additional properties open (records, design:D3), each data key it doesn't declare, match by
 * `patternProperties`, or prefix with `x-` is reported. Where `additionalProperties` is a schema
 * (a collection's ID-keyed records), the extra keys are IDs, not fields: each is walked against
 * that schema instead. A schema that declares no `properties` makes no claim, so it warns on
 * nothing.
 */
function unknownFields(root: unknown, node: unknown, data: unknown, path: string): string[] {
  const schema = resolveRef(root, node);
  if (schema === undefined) return [];
  const out: string[] = [];
  if (isObject(data)) {
    const props = isObject(schema['properties']) ? schema['properties'] : undefined;
    const patterns = isObject(schema['patternProperties'])
      ? Object.keys(schema['patternProperties']).map((p) => new RegExp(p, 'u'))
      : [];
    const additional = schema['additionalProperties'];
    for (const [key, value] of Object.entries(data)) {
      const at = `${path}/${escape(key)}`;
      if (props !== undefined && Object.hasOwn(props, key)) {
        out.push(...unknownFields(root, props[key], value, at));
      } else if (patterns.some((p) => p.test(key))) {
        continue;
      } else if (isObject(additional)) {
        out.push(...unknownFields(root, additional, value, at));
      } else if (props !== undefined && additional !== false && !key.startsWith('x-')) {
        out.push(at);
      }
    }
  } else if (Array.isArray(data) && schema['items'] !== undefined) {
    data.forEach((item: unknown, i) => {
      out.push(...unknownFields(root, schema['items'], item, `${path}/${String(i)}`));
    });
  }
  return out;
}

/** The `$id` of a stored settings file's schema. */
export const SETTINGS_SCHEMA = 'urn:trip:schema:settings';

const UNKNOWN_FIELD = 'unknown field (an x- prefix keeps it without a warning)';

/**
 * The level a settings file sits at, by its path: `catalog/settings/*.json` is the catalog's,
 * `~<user>/settings/*.json` the user's; anything else (a lone `--file`) is unknown.
 */
export function settingsLevel(file: string): Level | undefined {
  if (/(^|\/)catalog\/settings\/[^/]+$/.test(file)) return 'catalog';
  if (/(^|\/)~[^/]+\/settings\/[^/]+$/.test(file)) return 'user';
  return undefined;
}

/**
 * A stored settings file checked against the settings registry (DESIGN §15.5; the queued v0.1
 * defect): one warning per key the registry doesn't know (the unknown-field wording; an `x-`
 * prefix keeps it quiet), per value of the wrong type, and, when the file's level is known, per
 * key that level can't set. `$schema` and `v` are the file's own members.
 */
export function settingsFindings(
  registry: SettingsRegistry,
  file: string,
  value: unknown,
  level: Level | undefined = settingsLevel(file),
): Finding[] {
  if (!isObject(value)) return [];
  const changes = Object.fromEntries(Object.entries(value).filter(([k]) => !k.startsWith('x-')));
  return validateSettingsChange(registry, level ?? 'built-in', changes)
    .filter((p) => level !== undefined || p.code !== 'level-not-allowed')
    .map((p) => ({
      check: 'data' as const,
      code: p.code,
      file,
      path: `/${escape(p.key)}`,
      message: p.code === 'unknown-key' ? UNKNOWN_FIELD : p.message,
    }));
}

/** What `validateDocuments` takes beyond the schemas and documents. */
export interface ValidateDocumentsOptions {
  /**
   * For a settings file: the registry its keys are checked against instead of the schema's
   * unknown-field walk, or `undefined` when the caller checks them later (with a dataset's Views).
   * Without this option a settings file gets the unknown-field walk, as before C23b.
   */
  settings?: (file: string) => SettingsRegistry | undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Validates each data document against the schema whose `$id` is the document's `$schema`.
 * A document with no `$schema`, or one naming no loaded `$id`, is an error (residue R3-01).
 * Schemas compile on first use, so one that can't compile only fails the files that name it.
 */
export function validateDocuments(
  schemas: readonly SchemaFile[],
  documents: Readonly<Record<string, DataDocument>>,
  opts: ValidateDocumentsOptions = {},
): Findings {
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  const ajv = createAjv();
  const byId = new Map<string, SchemaFile>();
  for (const s of schemas) {
    const id = isObject(s.schema) ? s.schema['$id'] : undefined;
    if (!isObject(s.schema) || typeof id !== 'string') {
      errors.push({ check: 'data', file: s.file, path: '/$id', message: 'schema has no $id' });
      continue;
    }
    try {
      ajv.addSchema(s.schema);
      byId.set(id, s);
    } catch (err) {
      errors.push({
        check: 'data',
        file: s.file,
        path: '',
        message: `bad schema: ${errorMessage(err)}`,
      });
    }
  }

  for (const [file, doc] of Object.entries(documents)) {
    if (!doc.ok) {
      errors.push({ check: 'data', file, path: '', message: `not JSON: ${doc.message}` });
      continue;
    }
    const id = isObject(doc.value) ? doc.value['$schema'] : undefined;
    if (typeof id !== 'string') {
      errors.push({ check: 'data', file, path: '', message: 'the file declares no $schema' });
      continue;
    }
    const source = byId.get(id);
    if (source === undefined) {
      errors.push({ check: 'data', file, path: '/$schema', message: `no schema has $id ${id}` });
      continue;
    }
    let validate: ReturnType<Ajv2020['getSchema']>;
    try {
      validate = ajv.getSchema(id);
    } catch (err) {
      errors.push({
        check: 'data',
        file,
        path: '/$schema',
        message: `schema ${id} (${source.file}) does not compile: ${errorMessage(err)}`,
      });
      continue;
    }
    if (validate === undefined) {
      errors.push({ check: 'data', file, path: '/$schema', message: `no schema has $id ${id}` });
      continue;
    }
    if (validate(doc.value) !== true) {
      for (const e of validate.errors ?? []) {
        errors.push({ check: 'data', file, path: e.instancePath, message: ajvMessage(e) });
      }
    }
    if (id === SETTINGS_SCHEMA && opts.settings !== undefined) {
      const registry = opts.settings(file);
      if (registry !== undefined) warnings.push(...settingsFindings(registry, file, doc.value));
      continue;
    }
    for (const path of unknownFields(source.schema, source.schema, doc.value, '')) {
      warnings.push({
        check: 'data',
        file,
        path,
        message: 'unknown field (an x- prefix keeps it without a warning)',
      });
    }
  }
  return { errors, warnings };
}
