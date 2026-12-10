/**
 * The propsSchema checker (DESIGN §15.2 "propsSchema validated before render"; design:D141; L0
 * ruling C13: no runtime ajv under a strict CSP, a checker for the subset the built-ins use that
 * refuses every other keyword).
 */
import { describe, expect, it } from 'vitest';
import { checkProps, schemaProblems } from './props-schema.js';

const SCHEMA = {
  type: 'object',
  required: ['mode'],
  properties: {
    mode: { enum: ['a', 'b'] },
    limit: { type: 'integer', minimum: 1, maximum: 9 },
    tags: { type: 'array', items: { type: 'string' } },
    label: { type: ['string', 'null'], description: 'shown above' },
  },
  additionalProperties: false,
};

describe('checkProps: the supported subset', () => {
  it('passes props that fit', () => {
    expect(checkProps(SCHEMA, { mode: 'a', limit: 3, tags: ['x'], label: null })).toEqual([]);
  });

  it.each([
    [{}, '/mode'],
    [{ mode: 'c' }, '/mode'],
    [{ mode: 'a', limit: 0 }, '/limit'],
    [{ mode: 'a', limit: 10 }, '/limit'],
    [{ mode: 'a', limit: 1.5 }, '/limit'],
    [{ mode: 'a', tags: ['x', 2] }, '/tags/1'],
    [{ mode: 'a', label: 3 }, '/label'],
    [{ mode: 'a', 'odd/key~': 1 }, '/odd~1key~0'],
  ])('%j fails at %s', (props, path) => {
    expect(checkProps(SCHEMA, props)[0]?.path).toBe(path);
  });

  it('a wrong top-level type fails at the root', () => {
    expect(checkProps(SCHEMA, [])).toEqual([{ path: '', message: 'must be object, not array' }]);
  });

  it('an additionalProperties schema checks the extra members', () => {
    const s = { type: 'object', additionalProperties: { type: 'number' } };
    expect(checkProps(s, { a: 1 })).toEqual([]);
    expect(checkProps(s, { a: 'x' })[0]?.path).toBe('/a');
  });

  it('the boolean schemas: true passes anything, false nothing', () => {
    expect(checkProps(true, { a: 1 })).toEqual([]);
    expect(checkProps(false, {})).toHaveLength(1);
  });
});

describe('checkProps refuses what it does not support', () => {
  it.each(['pattern', 'oneOf', '$ref', 'minLength', 'format'])(
    'a schema using %s fails every props at the root, naming the keyword',
    (keyword) => {
      const s = { type: 'object', properties: { a: { [keyword]: 'x' } } };
      expect(schemaProblems(s)).toEqual([`/properties/a: unsupported keyword ${keyword}`]);
      const [first] = checkProps(s, {});
      expect(first?.path).toBe('');
      expect(first?.message).toContain(keyword);
    },
  );

  it('an unknown type name is a schema problem', () => {
    expect(schemaProblems({ type: 'date' })).toEqual(['/type: unknown type date']);
  });
});
