/**
 * The restricted-dialect lint (DESIGN §10.1 "Schemas for collections declared in data";
 * design:D98). It walks a schema the way a meta-schema check would and reports:
 *
 * - each `$dynamicRef` or `$dynamicAnchor`;
 * - each keyword that is neither a JSON Schema 2020-12 keyword nor a registered `x-*` keyword
 *   (residue R3-03, `keywords.ts`);
 * - each `format` outside the fixed list (residue R3-02, `formats.ts`).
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

const REGISTERED = new Set(REGISTERED_X_KEYWORDS);
const FORMAT_NAMES = Object.keys(FORMATS);

function escape(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function walk(node: unknown, path: string, out: DialectFinding[]): void {
  // Boolean schemas are valid anywhere a schema goes; anything else that isn't an object is left
  // to Ajv's own meta-schema check.
  if (!isObject(node)) return;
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
      }
    } else if (SCHEMA_MAP.has(keyword)) {
      if (isObject(value)) {
        for (const [name, s] of Object.entries(value)) walk(s, `${at}/${escape(name)}`, out);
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
