/**
 * The restricted-dialect lint (DESIGN §10.1 "Schemas for collections declared in data";
 * design:D98; plan v0.1 C1). Over a schema object it reports each use of `$dynamicRef` or
 * `$dynamicAnchor`, each keyword that is neither a JSON Schema 2020-12 keyword nor a registered
 * `x-*` keyword (residue R3-03), and each `format` outside the fixed list (residue R3-02). Every
 * finding's `path` is a JSON Pointer to the offending keyword.
 */
import { describe, expect, it } from 'vitest';
import { lintSchemaDialect } from './dialect.js';
import { REGISTERED_X_KEYWORDS } from './keywords.js';

const META = 'https://json-schema.org/draft/2020-12/schema';

/** A schema wrapped in the usual header, so each case shows only what it tests. */
function schema(body: Record<string, unknown>): Record<string, unknown> {
  return { $schema: META, $id: 'urn:trip:schema:example', type: 'object', ...body };
}

function paths(s: unknown): string[] {
  return lintSchemaDialect(s)
    .map((f) => f.path)
    .sort();
}

describe('lintSchemaDialect: findings carry a pointer and a message', () => {
  it('returns an empty list for a clean schema', () => {
    expect(lintSchemaDialect(schema({ properties: { name: { type: 'string' } } }))).toEqual([]);
  });

  it('gives each finding a non-empty message string', () => {
    const findings = lintSchemaDialect(schema({ $dynamicAnchor: 'node' }));
    expect(findings.length).toBe(1);
    expect(typeof findings[0]?.message).toBe('string');
    expect(findings[0]?.message.length).toBeGreaterThan(0);
  });
});

describe('lintSchemaDialect: $dynamicRef and $dynamicAnchor are refused anywhere', () => {
  it('flags $dynamicRef at the root', () => {
    expect(paths(schema({ $dynamicRef: '#node' }))).toEqual(['/$dynamicRef']);
  });

  it('flags $dynamicRef nested under properties', () => {
    expect(paths(schema({ properties: { child: { $dynamicRef: '#node' } } }))).toEqual([
      '/properties/child/$dynamicRef',
    ]);
  });

  it('flags $dynamicAnchor at the root', () => {
    expect(paths(schema({ $dynamicAnchor: 'node' }))).toEqual(['/$dynamicAnchor']);
  });

  it('flags $dynamicAnchor inside $defs', () => {
    expect(paths(schema({ $defs: { node: { $dynamicAnchor: 'node', type: 'object' } } }))).toEqual([
      '/$defs/node/$dynamicAnchor',
    ]);
  });

  it('flags them inside items, prefixItems, allOf, anyOf, oneOf, not, if/then/else', () => {
    const bad = { $dynamicRef: '#node' };
    const s = schema({
      items: bad,
      prefixItems: [{ type: 'string' }, bad],
      allOf: [bad],
      anyOf: [{ type: 'string' }, bad],
      oneOf: [bad],
      not: bad,
      if: bad,
      then: bad,
      else: bad,
    });
    expect(paths(s)).toEqual(
      [
        '/items/$dynamicRef',
        '/prefixItems/1/$dynamicRef',
        '/allOf/0/$dynamicRef',
        '/anyOf/1/$dynamicRef',
        '/oneOf/0/$dynamicRef',
        '/not/$dynamicRef',
        '/if/$dynamicRef',
        '/then/$dynamicRef',
        '/else/$dynamicRef',
      ].sort(),
    );
  });

  it('flags them under additionalProperties, patternProperties and dependentSchemas', () => {
    const bad = { $dynamicRef: '#node' };
    const s = schema({
      additionalProperties: bad,
      patternProperties: { '^x-': bad },
      dependentSchemas: { name: bad },
    });
    expect(paths(s)).toEqual(
      [
        '/additionalProperties/$dynamicRef',
        '/patternProperties/^x-/$dynamicRef',
        '/dependentSchemas/name/$dynamicRef',
      ].sort(),
    );
  });
});

describe('lintSchemaDialect: unknown keywords', () => {
  it('flags a made-up keyword at the root', () => {
    expect(paths(schema({ sortOrder: 'name' }))).toEqual(['/sortOrder']);
  });

  it('flags a made-up keyword nested under properties, with the full pointer', () => {
    expect(paths(schema({ properties: { start: { type: 'string', sortOrder: 1 } } }))).toEqual([
      '/properties/start/sortOrder',
    ]);
  });

  it('flags a made-up keyword inside an array element of allOf', () => {
    expect(paths(schema({ allOf: [{ type: 'object' }, { sortOrder: 1 }] }))).toEqual([
      '/allOf/1/sortOrder',
    ]);
  });

  it('flags draft-07 keywords that 2020-12 dropped (definitions, dependencies)', () => {
    expect(
      paths(schema({ definitions: { a: { type: 'string' } }, dependencies: { a: ['b'] } })),
    ).toEqual(['/definitions', '/dependencies']);
  });

  it('flags an x- keyword that is not registered', () => {
    expect(paths(schema({ 'x-made-up': true }))).toEqual(['/x-made-up']);
  });

  it('escapes ~ and / in a pointer to an unknown keyword (RFC 6901)', () => {
    expect(paths(schema({ properties: { 'a/b~c': { sortOrder: 1 } } }))).toEqual([
      '/properties/a~1b~0c/sortOrder',
    ]);
  });
});

describe('lintSchemaDialect: registered x- keywords (R3-03)', () => {
  it('registers x-ref and x-visibility', () => {
    expect(REGISTERED_X_KEYWORDS).toContain('x-ref');
    expect(REGISTERED_X_KEYWORDS).toContain('x-visibility');
  });

  it('registers only x- prefixed names', () => {
    expect(REGISTERED_X_KEYWORDS.length).toBeGreaterThan(0);
    for (const k of REGISTERED_X_KEYWORDS) expect(k.startsWith('x-')).toBe(true);
  });

  it('accepts every registered x- keyword, at the root and nested', () => {
    for (const k of REGISTERED_X_KEYWORDS) {
      const value = k === 'x-ref' ? 'roles' : k === 'x-visibility' ? 'private' : 'value';
      expect(paths(schema({ [k]: value })), k).toEqual([]);
      expect(paths(schema({ properties: { field: { type: 'string', [k]: value } } })), k).toEqual(
        [],
      );
    }
  });
});

describe('lintSchemaDialect: names are not keywords', () => {
  it('does not flag property names that look like keywords or are made up', () => {
    const s = schema({
      properties: {
        format: { type: 'string' },
        items: { type: 'array', items: { type: 'string' } },
        type: { type: 'string' },
        sortOrder: { type: 'integer' },
      },
    });
    expect(paths(s)).toEqual([]);
  });

  it('does not flag $defs names, patternProperties patterns or dependent* names', () => {
    const s = schema({
      $defs: { sortOrder: { type: 'integer' }, format: { type: 'string' } },
      patternProperties: { '^sortOrder$': { type: 'integer' } },
      dependentSchemas: { sortOrder: { required: ['name'] } },
      dependentRequired: { sortOrder: ['name'] },
    });
    expect(paths(s)).toEqual([]);
  });

  it('does not flag keys inside instance values (const, enum, default, examples)', () => {
    const s = schema({
      properties: {
        label: {
          type: 'object',
          const: { sortOrder: 1 },
          enum: [{ sortOrder: 1 }, { format: 'email' }],
          default: { sortOrder: 1, $dynamicRef: '#node' },
          examples: [{ sortOrder: 2, format: 'email' }],
        },
      },
    });
    expect(paths(s)).toEqual([]);
  });

  it('accepts boolean schemas in schema positions', () => {
    expect(paths(schema({ additionalProperties: true, properties: { a: false } }))).toEqual([]);
  });
});

describe('lintSchemaDialect: every 2020-12 keyword is accepted', () => {
  const cases: [string, unknown][] = [
    ['$schema', META],
    ['$id', 'urn:trip:schema:example'],
    ['$ref', '#/$defs/name'],
    ['$anchor', 'name'],
    ['$comment', 'a note'],
    ['$defs', { name: { type: 'string' } }],
    ['$vocabulary', { 'https://json-schema.org/draft/2020-12/vocab/core': true }],
    ['allOf', [{ type: 'object' }]],
    ['anyOf', [{ type: 'object' }]],
    ['oneOf', [{ type: 'object' }]],
    ['not', { type: 'string' }],
    ['if', { type: 'object' }],
    ['then', { type: 'object' }],
    ['else', { type: 'object' }],
    ['dependentSchemas', { a: { required: ['b'] } }],
    ['prefixItems', [{ type: 'string' }]],
    ['items', { type: 'string' }],
    ['contains', { type: 'string' }],
    ['properties', { a: { type: 'string' } }],
    ['patternProperties', { '^a': { type: 'string' } }],
    ['additionalProperties', true],
    ['propertyNames', { pattern: '^[a-z]' }],
    ['unevaluatedItems', true],
    ['unevaluatedProperties', true],
    ['type', 'object'],
    ['enum', ['a', 'b']],
    ['const', 'a'],
    ['multipleOf', 2],
    ['maximum', 10],
    ['exclusiveMaximum', 10],
    ['minimum', 0],
    ['exclusiveMinimum', 0],
    ['maxLength', 10],
    ['minLength', 1],
    ['pattern', '^a'],
    ['maxItems', 10],
    ['minItems', 1],
    ['uniqueItems', true],
    ['maxContains', 2],
    ['minContains', 1],
    ['maxProperties', 10],
    ['minProperties', 1],
    ['required', ['a']],
    ['dependentRequired', { a: ['b'] }],
    ['title', 'Example'],
    ['description', 'An example'],
    ['default', {}],
    ['deprecated', false],
    ['readOnly', false],
    ['writeOnly', false],
    ['examples', [{}]],
    ['format', 'date'],
    ['contentEncoding', 'base64'],
    ['contentMediaType', 'application/json'],
    ['contentSchema', { type: 'object' }],
  ];

  it.each(cases)('accepts %s', (keyword, value) => {
    expect(paths({ [keyword]: value })).toEqual([]);
  });
});

describe('lintSchemaDialect: the fixed format list (R3-02)', () => {
  it.each(['date', 'time', 'date-time', 'uri'])('accepts format %s', (format) => {
    expect(paths(schema({ properties: { at: { type: 'string', format } } }))).toEqual([]);
  });

  it.each(['email', 'uri-reference', 'duration', 'ipv4', 'uuid', 'hostname'])(
    'flags format %s with a pointer to the format keyword',
    (format) => {
      expect(paths(schema({ properties: { at: { type: 'string', format } } }))).toEqual([
        '/properties/at/format',
      ]);
    },
  );

  it('flags a format at the root', () => {
    expect(paths({ $schema: META, type: 'string', format: 'email' })).toEqual(['/format']);
  });
});

describe('lintSchemaDialect: $ref is local or a urn:trip:schema id (R3-09)', () => {
  it.each([
    '#',
    '#/$defs/name',
    '#name',
    'urn:trip:schema:roles',
    'urn:trip:schema:roles#/$defs/role',
    'urn:trip:schema:rating-dimensions#',
  ])('accepts $ref %s', (ref) => {
    expect(paths(schema({ properties: { x: { $ref: ref } } }))).toEqual([]);
  });

  it.each([
    'https://json-schema.org/draft/2020-12/meta/applicator',
    'https://json-schema.org/draft/2020-12/schema',
    'http://json-schema.org/draft-07/schema#',
    'other.json',
    'urn:other:schema:roles',
    'urn:trip:schema:',
    'urn:trip:schema:Roles',
    '',
  ])('flags $ref %j at its pointer', (ref) => {
    expect(paths(schema({ properties: { x: { $ref: ref } } }))).toEqual(['/properties/x/$ref']);
  });

  it('flags a $ref that is not a string', () => {
    expect(paths(schema({ $ref: 7 }))).toEqual(['/$ref']);
  });
});

describe('lintSchemaDialect: $schema is the 2020-12 meta-schema', () => {
  it('accepts the 2020-12 meta-schema at the root and nested', () => {
    expect(paths(schema({ $defs: { a: { $schema: META, type: 'string' } } }))).toEqual([]);
  });

  it.each([
    'http://json-schema.org/draft-07/schema#',
    'https://json-schema.org/draft/2019-09/schema',
    'https://json-schema.org/draft/2020-12/schema#',
    'urn:trip:schema:trips',
  ])('flags $schema %s', (value) => {
    expect(paths({ $schema: value, type: 'object' })).toEqual(['/$schema']);
  });

  it('flags a $schema that is not a string', () => {
    expect(paths({ $schema: true })).toEqual(['/$schema']);
  });
});

describe('lintSchemaDialect: a value that is not a schema where one belongs', () => {
  it.each([
    ['items as an array (the draft-07 form)', { items: [{ $dynamicRef: '#a' }] }, '/items'],
    ['items as a string', { items: 'string' }, '/items'],
    ['not as null', { not: null }, '/not'],
    ['additionalProperties as a number', { additionalProperties: 0 }, '/additionalProperties'],
    ['allOf as an object', { allOf: { type: 'string' } }, '/allOf'],
    ['an allOf element as a string', { allOf: [{ type: 'string' }, 'string'] }, '/allOf/1'],
    ['prefixItems element as null', { prefixItems: [null] }, '/prefixItems/0'],
    ['properties as an array', { properties: [{ type: 'string' }] }, '/properties'],
    ['$defs as a string', { $defs: 'none' }, '/$defs'],
    ['a properties entry as a string', { properties: { a: 'string' } }, '/properties/a'],
    ['a $defs entry as an array', { $defs: { a: [] } }, '/$defs/a'],
    [
      'a patternProperties entry as a number',
      { patternProperties: { '^a': 1 } },
      '/patternProperties/^a',
    ],
  ])('flags %s', (_label, body, pointer) => {
    expect(paths(schema(body))).toEqual([pointer]);
  });

  it('flags a root that is neither an object nor a boolean', () => {
    expect(paths([])).toEqual(['']);
    expect(paths('schema')).toEqual(['']);
  });

  it('accepts boolean roots', () => {
    expect(paths(true)).toEqual([]);
    expect(paths(false)).toEqual([]);
  });
});

describe('lintSchemaDialect: keyword values the 2020-12 meta-schema refuses', () => {
  it.each([
    ['a type that is no type name', { properties: { a: { type: 'text' } } }, '/properties/a/type'],
    ['required as a string', { required: 'a' }, '/required'],
    ['$anchor as a number', { $anchor: 7 }, '/$anchor'],
    ['allOf as an empty array', { allOf: [] }, '/allOf'],
    [
      'minLength as a negative number',
      { properties: { a: { minLength: -1 } } },
      '/properties/a/minLength',
    ],
    ['enum as a string', { enum: 'a' }, '/enum'],
  ])('flags %s at its pointer, once', (_label, body, pointer) => {
    expect(paths(schema(body))).toEqual([pointer]);
  });

  it('names the meta-schema in the message', () => {
    const findings = lintSchemaDialect(schema({ required: 'a' }));
    expect(findings[0]?.message).toMatch(/meta-schema/);
  });

  it('checks a bad value in a $defs schema too', () => {
    expect(paths(schema({ $defs: { a: { type: 'text' } } }))).toEqual(['/$defs/a/type']);
  });
});

describe('lintSchemaDialect: registered x- keyword values', () => {
  it.each([
    [
      'x-ref as a number',
      { properties: { a: { type: 'string', 'x-ref': 7 } } },
      '/properties/a/x-ref',
    ],
    ['x-visibility as a number', { 'x-visibility': 1 }, '/x-visibility'],
    ['x-visibility outside its classes', { 'x-visibility': 'secret' }, '/x-visibility'],
  ])('flags %s', (_label, body, pointer) => {
    expect(paths(schema(body))).toEqual([pointer]);
  });

  it.each(['private', 'shareable', 'public'])('accepts x-visibility %s', (value) => {
    expect(paths(schema({ 'x-visibility': value }))).toEqual([]);
  });
});

describe('lintSchemaDialect: regular expressions', () => {
  it('flags a pattern that is not a valid regular expression', () => {
    expect(paths(schema({ properties: { a: { type: 'string', pattern: '(' } } }))).toEqual([
      '/properties/a/pattern',
    ]);
  });

  it('flags a pattern that is invalid only with the u flag', () => {
    expect(paths(schema({ properties: { a: { type: 'string', pattern: '\\-' } } }))).toEqual([
      '/properties/a/pattern',
    ]);
  });

  it('flags a patternProperties name that is not a valid regular expression', () => {
    expect(paths(schema({ patternProperties: { '[a': { type: 'string' } } }))).toEqual([
      '/patternProperties/[a',
    ]);
  });

  it('accepts valid patterns', () => {
    const s = schema({
      patternProperties: { '^x-': true },
      properties: { a: { pattern: '^\\p{L}+$' } },
    });
    expect(paths(s)).toEqual([]);
  });
});

describe('lintSchemaDialect: several findings in one schema', () => {
  it('reports every finding, not only the first', () => {
    const s = schema({
      $dynamicAnchor: 'node',
      sortOrder: 1,
      properties: { at: { type: 'string', format: 'email' }, child: { $dynamicRef: '#node' } },
    });
    expect(paths(s)).toEqual(
      [
        '/$dynamicAnchor',
        '/sortOrder',
        '/properties/at/format',
        '/properties/child/$dynamicRef',
      ].sort(),
    );
  });
});
