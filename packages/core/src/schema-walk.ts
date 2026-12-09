/**
 * The schema walk the data passes share (DESIGN §9 pass 2; residue C3-08, C5-10): each record of
 * a successful load is walked against its collection's schema, and every string at a node that
 * carries a given annotation keyword (`x-ref`, `x-cel`) is collected with that keyword's value and
 * its JSON Pointer in the file holding it. Generic: it reads collection names only from the
 * manifest (P10). Browser-safe.
 */
import type { LoadOk } from './loader.js';
import { resolveRef } from './validator.js';
import type { SchemaFile } from './validator.js';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escape(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** The property a merge-operator key names (`<name>+`, `-`, `*`, `@`, `=`, or `+<name>`). */
function operand(key: string): string | undefined {
  if (key.length < 2) return undefined;
  if (key.startsWith('+')) return key.slice(1);
  return '+-*@='.includes(key.charAt(key.length - 1)) ? key.slice(0, -1) : undefined;
}

/** One marked string: the file holding it, its pointer there, the keyword's value, the string. */
export interface Marked {
  file: string;
  path: string;
  mark: string;
  value: string;
}

/**
 * Collects each string in `data` at a node carrying `keyword`, following local `$ref`s,
 * `properties`, `patternProperties`, `additionalProperties`, `items` and every branch of
 * `allOf`/`anyOf`/`oneOf` (a value found through two branches is reported once, by the caller's
 * dedupe).
 */
function collect(
  keyword: string,
  root: unknown,
  node: unknown,
  data: unknown,
  path: string,
  out: { path: string; mark: string; value: string }[],
): void {
  const schema = resolveRef(root, node);
  if (schema === undefined) return;
  const mark = schema[keyword];
  if (typeof mark === 'string' && typeof data === 'string') out.push({ path, mark, value: data });
  for (const key of ['allOf', 'anyOf', 'oneOf']) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      for (const b of branches) collect(keyword, root, b, data, path, out);
    }
  }
  if (isObject(data)) {
    const props = isObject(schema['properties']) ? schema['properties'] : {};
    const patterns = isObject(schema['patternProperties'])
      ? Object.entries(schema['patternProperties']).map(
          ([p, s]) => [new RegExp(p, 'u'), s] as const,
        )
      : [];
    const additional = schema['additionalProperties'];
    for (const [key, value] of Object.entries(data)) {
      const at = `${path}/${escape(key)}`;
      if (Object.hasOwn(props, key)) {
        collect(keyword, root, props[key], value, at, out);
        continue;
      }
      // A merge-operator key (DESIGN §8: `kits+`, `+kits`, `kits-`…) holds values of the
      // property it operates on, so it is walked against that property's schema.
      const base = operand(key);
      if (base !== undefined && Object.hasOwn(props, base))
        collect(keyword, root, props[base], value, at, out);
      const matched = patterns.filter(([re]) => re.test(key));
      for (const [, s] of matched) collect(keyword, root, s, value, at, out);
      if (matched.length === 0 && isObject(additional))
        collect(keyword, root, additional, value, at, out);
    }
  } else if (Array.isArray(data) && schema['items'] !== undefined) {
    data.forEach((item: unknown, i) => {
      collect(keyword, root, schema['items'], item, `${path}/${String(i)}`, out);
    });
  }
}

/**
 * Every string marked with `keyword` in a successful load, once per file and pointer: for each
 * registered collection whose schema is among `schemas`, each contributing layer of each record
 * is walked on its own as `{ <id>: record }`, so pointers start at the record's ID as they do in
 * its file and a value is reported against the file that holds it (an overlay annotation's on
 * the overlay file, residue C3-09 (7)).
 */
export function collectMarked(
  loaded: LoadOk,
  schemas: readonly SchemaFile[],
  manifest: unknown,
  keyword: string,
): Marked[] {
  const byId = new Map<string, unknown>();
  for (const s of schemas) {
    const id = isObject(s.schema) ? s.schema['$id'] : undefined;
    if (typeof id === 'string') byId.set(id, s.schema);
  }
  const registered =
    isObject(manifest) && isObject(manifest['collections']) ? manifest['collections'] : {};
  const out: Marked[] = [];
  const seen = new Set<string>();
  for (const [name, reg] of Object.entries(registered)) {
    const schemaId = isObject(reg) ? reg['schema'] : undefined;
    const schema = typeof schemaId === 'string' ? byId.get(schemaId) : undefined;
    if (schema === undefined) continue;
    const pieces = Object.entries(loaded.layers[name] ?? {}).flatMap(([id, layers]) =>
      layers.map((layer) => ({ id, ...layer })),
    );
    for (const { id, file, record } of pieces) {
      const found: { path: string; mark: string; value: string }[] = [];
      collect(keyword, schema, schema, { [id]: record }, '', found);
      for (const f of found) {
        const key = `${file}#${f.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ file, ...f });
      }
    }
  }
  return out;
}
