/**
 * A small JSON Schema checker for widget `propsSchema`s (DESIGN §15.2 "propsSchema validated
 * before render"; design:D141). Not ajv: ajv compiles with `new Function`, which a strict CSP
 * (`script-src 'self'`, no `unsafe-eval`) refuses (L0 ruling, C13). It knows only the subset the
 * built-in widgets use and refuses any other keyword, so a schema can't silently pass a check
 * it never made.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The keywords this checker applies, plus annotations it ignores. */
export const SUPPORTED_KEYWORDS: readonly string[] = [
  'type',
  'required',
  'properties',
  'enum',
  'additionalProperties',
  'items',
  'minimum',
  'maximum',
  'title',
  'description',
  'default',
  '$comment',
];
const SUPPORTED = new Set(SUPPORTED_KEYWORDS);
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

/** One reason the props fail: `path` a JSON pointer into the props (`''` the whole). */
export interface PropsProblem {
  path: string;
  message: string;
}

const escape = (key: string): string => key.replace(/~/g, '~0').replace(/\//g, '~1');

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function hasType(v: unknown, type: string): boolean {
  if (type === 'integer') return Number.isInteger(v);
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v);
  return typeOf(v) === type;
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Every unsupported keyword or malformed value in `schema`, as `<schema path>: <why>`. */
export function schemaProblems(schema: unknown, at = ''): string[] {
  if (typeof schema === 'boolean') return [];
  if (!isObj(schema)) return [`${at || '/'}: a schema must be an object or a boolean`];
  const out: string[] = [];
  for (const key of Object.keys(schema)) {
    if (!SUPPORTED.has(key)) out.push(`${at || '/'}: unsupported keyword ${key}`);
  }
  const type = schema['type'];
  const types = Array.isArray(type) ? type : type === undefined ? [] : [type];
  for (const t of types) {
    if (typeof t !== 'string' || !TYPES.has(t)) out.push(`${at}/type: unknown type ${String(t)}`);
  }
  const req = schema['required'];
  if (req !== undefined && !(Array.isArray(req) && req.every((r) => typeof r === 'string'))) {
    out.push(`${at}/required: must be an array of strings`);
  }
  if (schema['enum'] !== undefined && !Array.isArray(schema['enum'])) {
    out.push(`${at}/enum: must be an array`);
  }
  for (const k of ['minimum', 'maximum']) {
    if (schema[k] !== undefined && typeof schema[k] !== 'number')
      out.push(`${at}/${k}: not a number`);
  }
  const props = schema['properties'];
  if (props !== undefined) {
    if (!isObj(props)) out.push(`${at}/properties: must be an object`);
    else {
      for (const [k, sub] of Object.entries(props)) {
        out.push(...schemaProblems(sub, `${at}/properties/${escape(k)}`));
      }
    }
  }
  for (const k of ['additionalProperties', 'items']) {
    if (schema[k] !== undefined) out.push(...schemaProblems(schema[k], `${at}/${k}`));
  }
  return out;
}

function check(schema: unknown, value: unknown, path: string, out: PropsProblem[]): void {
  if (schema === true) return;
  if (schema === false) {
    out.push({ path, message: 'is not allowed' });
    return;
  }
  if (!isObj(schema)) return;
  const type = schema['type'];
  if (type !== undefined) {
    const types = (Array.isArray(type) ? type : [type]) as string[];
    if (!types.some((t) => hasType(value, t))) {
      out.push({ path, message: `must be ${types.join(' or ')}, not ${typeOf(value)}` });
      return;
    }
  }
  const allowed = schema['enum'];
  if (Array.isArray(allowed) && !allowed.some((a) => equal(a, value))) {
    out.push({ path, message: `must be one of ${JSON.stringify(allowed)}` });
  }
  if (typeof value === 'number') {
    const min = schema['minimum'];
    const max = schema['maximum'];
    if (typeof min === 'number' && value < min)
      out.push({ path, message: `must be >= ${String(min)}` });
    if (typeof max === 'number' && value > max)
      out.push({ path, message: `must be <= ${String(max)}` });
  }
  if (isObj(value)) {
    const props = isObj(schema['properties']) ? schema['properties'] : {};
    const req = schema['required'];
    if (Array.isArray(req)) {
      for (const r of req) {
        if (typeof r === 'string' && !(r in value)) {
          out.push({ path: `${path}/${escape(r)}`, message: 'is required' });
        }
      }
    }
    for (const [k, v] of Object.entries(value)) {
      const at = `${path}/${escape(k)}`;
      if (k in props) check(props[k], v, at, out);
      else if (schema['additionalProperties'] !== undefined) {
        check(schema['additionalProperties'], v, at, out);
      }
    }
  }
  if (Array.isArray(value) && schema['items'] !== undefined) {
    value.forEach((v, i) => {
      check(schema['items'], v, `${path}/${String(i)}`, out);
    });
  }
}

/**
 * The problems with `value` against `schema`, in document order; `[]` when it passes. A schema
 * using a keyword this checker doesn't know fails at path `''`, naming the keyword.
 */
export function checkProps(schema: unknown, value: unknown): PropsProblem[] {
  const bad = schemaProblems(schema);
  if (bad.length > 0)
    return bad.map((message) => ({ path: '', message: `propsSchema ${message}` }));
  const out: PropsProblem[] = [];
  check(schema, value, '', out);
  return out;
}
