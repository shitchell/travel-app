/**
 * The references pass (DESIGN §9 pass 2; residue C3-08): every string a collection's schema marks
 * with `x-ref: <collection>` must name a record of that collection in the loaded data. Each value
 * naming none is a `refs` finding at its JSON Pointer in the record's file. Browser-safe.
 */
import type { LoadOk } from './loader.js';
import { resolveRef } from './validator.js';
import type { Finding, SchemaFile } from './validator.js';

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

interface Ref {
  path: string;
  target: string;
  value: string;
}

/**
 * Collects each `x-ref` string in `data` against `node`, following local `$ref`s, `properties`,
 * `patternProperties`, `additionalProperties`, `items` and every branch of `allOf`/`anyOf`/`oneOf`
 * (a value found through two branches is reported once, by the caller's dedupe).
 */
function collect(root: unknown, node: unknown, data: unknown, path: string, out: Ref[]): void {
  const schema = resolveRef(root, node);
  if (schema === undefined) return;
  const target = schema['x-ref'];
  if (typeof target === 'string' && typeof data === 'string') {
    out.push({ path, target, value: data });
  }
  for (const key of ['allOf', 'anyOf', 'oneOf']) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      for (const b of branches) collect(root, b, data, path, out);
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
        collect(root, props[key], value, at, out);
        continue;
      }
      // A merge-operator key (DESIGN §8: `kits+`, `+kits`, `kits-`…) holds values of the
      // property it operates on, so it is walked against that property's schema.
      const base = operand(key);
      if (base !== undefined && Object.hasOwn(props, base))
        collect(root, props[base], value, at, out);
      const matched = patterns.filter(([re]) => re.test(key));
      for (const [, s] of matched) collect(root, s, value, at, out);
      if (matched.length === 0 && isObject(additional)) collect(root, additional, value, at, out);
    }
  } else if (Array.isArray(data) && schema['items'] !== undefined) {
    data.forEach((item: unknown, i) => {
      collect(root, schema['items'], item, `${path}/${String(i)}`, out);
    });
  }
}

/**
 * The dangling references in a successful load: for each registered collection whose schema is
 * among `schemas`, each record is walked as `{ <id>: record }` against that schema, so pointers
 * start at the record's ID as they do in its file.
 */
export function findDanglingRefs(
  loaded: LoadOk,
  schemas: readonly SchemaFile[],
  manifest: unknown,
): Finding[] {
  const byId = new Map<string, unknown>();
  for (const s of schemas) {
    const id = isObject(s.schema) ? s.schema['$id'] : undefined;
    if (typeof id === 'string') byId.set(id, s.schema);
  }
  const registered =
    isObject(manifest) && isObject(manifest['collections']) ? manifest['collections'] : {};
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const [name, reg] of Object.entries(registered)) {
    const schemaId = isObject(reg) ? reg['schema'] : undefined;
    const schema = typeof schemaId === 'string' ? byId.get(schemaId) : undefined;
    if (schema === undefined) continue;
    // Each contributing layer is walked on its own, so a ref is reported against the file that
    // holds it: an overlay annotation's ref on the overlay file (residue C3-09 (7)).
    const pieces = Object.entries(loaded.layers[name] ?? {}).flatMap(([id, layers]) =>
      layers.map((layer) => ({ id, ...layer })),
    );
    for (const { id, file, record } of pieces) {
      const refs: Ref[] = [];
      collect(schema, schema, { [id]: record }, '', refs);
      for (const ref of refs) {
        const key = `${file}#${ref.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const targets = loaded.collections[ref.target];
        if (targets !== undefined && Object.hasOwn(targets, ref.value)) continue;
        out.push({
          check: 'refs',
          code: 'dangling-ref',
          file,
          path: ref.path,
          message:
            targets === undefined
              ? `refers to ${ref.target} ${ref.value}, but no ${ref.target} collection is registered`
              : `refers to ${ref.target} ${ref.value}, which is not in ${ref.target}`,
        });
      }
    }
  }
  return out;
}
