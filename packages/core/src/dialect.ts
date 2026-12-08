/**
 * The restricted-dialect lint (DESIGN §10.1 "Schemas for collections declared in data";
 * design:D98). It walks a schema the way a meta-schema check would and reports:
 *
 * - each `$dynamicRef` or `$dynamicAnchor`;
 * - each keyword that is neither a JSON Schema 2020-12 keyword nor a registered `x-*` keyword
 *   (residue R3-03, `keywords.ts`);
 * - each `format` outside the fixed list (residue R3-02, `formats.ts`);
 * - each `$ref` that is neither local nor a `urn:trip:schema:` id (residue R3-09);
 * - each `$schema` other than the 2020-12 meta-schema;
 * - each value in a schema position that isn't a schema (an object or a boolean), and each
 *   array-of-schemas or map-of-schemas keyword whose value isn't an array or an object.
 *
 * Every finding's `path` is a JSON Pointer (RFC 6901) to the offending keyword. Names under
 * `properties`, `patternProperties`, `$defs` and `dependentSchemas`, and instance values under
 * `const`, `enum`, `default` and `examples`, are not keywords and are never flagged.
 */
import { FORMATS } from './formats.js';
import { REGISTERED_X_KEYWORDS } from './keywords.js';

export interface DialectFinding {
  path: string;
  message: string;
}

/** Keywords whose value is one schema. */
const SCHEMA_VALUED = new Set([
  'additionalProperties',
  'contains',
  'contentSchema',
  'else',
  'if',
  'items',
  'not',
  'propertyNames',
  'then',
  'unevaluatedItems',
  'unevaluatedProperties',
]);

/** Keywords whose value is an array of schemas. */
const SCHEMA_ARRAY = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);

/** Keywords whose value maps names to schemas. */
const SCHEMA_MAP = new Set(['$defs', 'dependentSchemas', 'patternProperties', 'properties']);

/** The other 2020-12 keywords: their values are not schemas. */
const PLAIN = new Set([
  '$anchor',
  '$comment',
  '$id',
  '$ref',
  '$schema',
  '$vocabulary',
  'const',
  'contentEncoding',
  'contentMediaType',
  'default',
  'dependentRequired',
  'deprecated',
  'description',
  'enum',
  'examples',
  'exclusiveMaximum',
  'exclusiveMinimum',
  'format',
  'maxContains',
  'maxItems',
  'maxLength',
  'maxProperties',
  'maximum',
  'minContains',
  'minItems',
  'minLength',
  'minProperties',
  'minimum',
  'multipleOf',
  'pattern',
  'readOnly',
  'required',
  'title',
  'type',
  'uniqueItems',
  'writeOnly',
]);

/** 2020-12 keywords the restricted dialect refuses. */
const REFUSED = new Set(['$dynamicAnchor', '$dynamicRef']);

/** The one meta-schema a schema may name. */
const META_SCHEMA = 'https://json-schema.org/draft/2020-12/schema';

/**
 * A `$ref` stays inside the schema set: a local fragment, or a `urn:trip:schema:<name>` id with
 * an optional fragment (residue R3-09). Anything else could reach a schema Ajv loads on its own,
 * such as the 2020-12 meta-schemas, which use `$dynamicRef`.
 */
const ALLOWED_REF = /^(#.*|urn:trip:schema:[a-z][a-z0-9-]*(#.*)?)$/s;

const REGISTERED = new Set(REGISTERED_X_KEYWORDS);
const FORMAT_NAMES = Object.keys(FORMATS);

function escape(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  return value === null ? 'null' : Array.isArray(value) ? 'an array' : `a ${typeof value}`;
}

function walk(node: unknown, path: string, out: DialectFinding[]): void {
  // A schema is an object or a boolean; the lint reports anything else itself, since the
  // schema-dialect gate runs it without Ajv's meta-schema check.
  if (typeof node === 'boolean') return;
  if (!isObject(node)) {
    out.push({
      path,
      message: `expected a schema (an object or a boolean), got ${describe(node)}`,
    });
    return;
  }
  for (const [keyword, value] of Object.entries(node)) {
    const at = `${path}/${escape(keyword)}`;
    if (REFUSED.has(keyword)) {
      out.push({ path: at, message: `${keyword} is not allowed in the restricted dialect` });
    } else if (SCHEMA_VALUED.has(keyword)) {
      walk(value, at, out);
    } else if (SCHEMA_ARRAY.has(keyword)) {
      if (Array.isArray(value)) {
        value.forEach((s: unknown, i) => {
          walk(s, `${at}/${String(i)}`, out);
        });
      } else {
        out.push({ path: at, message: `${keyword} must be an array of schemas` });
      }
    } else if (SCHEMA_MAP.has(keyword)) {
      if (isObject(value)) {
        for (const [name, s] of Object.entries(value)) walk(s, `${at}/${escape(name)}`, out);
      } else {
        out.push({ path: at, message: `${keyword} must be an object of schemas` });
      }
    } else if (keyword === '$ref') {
      if (typeof value !== 'string' || !ALLOWED_REF.test(value)) {
        out.push({
          path: at,
          message: `$ref ${JSON.stringify(value)} must be local (#…) or a urn:trip:schema:<name> id`,
        });
      }
    } else if (keyword === '$schema') {
      if (value !== META_SCHEMA) {
        out.push({ path: at, message: `$schema ${JSON.stringify(value)} must be ${META_SCHEMA}` });
      }
    } else if (keyword === 'format') {
      if (typeof value !== 'string' || !FORMAT_NAMES.includes(value)) {
        out.push({
          path: at,
          message: `format ${JSON.stringify(value)} is not one of ${FORMAT_NAMES.join(', ')}`,
        });
      }
    } else if (!PLAIN.has(keyword) && !REGISTERED.has(keyword)) {
      out.push({
        path: at,
        message: keyword.startsWith('x-')
          ? `${keyword} is not a registered x- keyword (${REGISTERED_X_KEYWORDS.join(', ')})`
          : `${keyword} is not a JSON Schema 2020-12 keyword`,
      });
    }
  }
}

/** Lints one schema against the restricted dialect; an empty list means it passes. */
export function lintSchemaDialect(schema: unknown): DialectFinding[] {
  const out: DialectFinding[] = [];
  walk(schema, '', out);
  return out;
}
