/**
 * The loader's edge rules (residue C3-09): mount collisions are per path, and a path several
 * collections' globs match goes to the one matching through a literal path.
 */
import { describe, expect, it } from 'vitest';
import { findDanglingRefs, load, memorySource } from './index.js';
import type { Source } from './index.js';

const DOT = '^[a-z0-9]+(-[a-z0-9]+)*(\\.[a-z0-9]+(-[a-z0-9]+)*)*$';

const BUILTIN = {
  $schema: 'urn:trip:schema:manifest',
  schema: 1,
  collections: {
    roles: {
      paths: ['roles.json'],
      schema: 'urn:trip:schema:roles',
      roots: ['catalog', 'user'],
      behaviors: ['annotatable'],
    },
    tasks: {
      paths: ['tasks.json'],
      schema: 'urn:trip:schema:tasks',
      roots: ['catalog', 'user'],
      behaviors: ['merge'],
    },
    presets: {
      paths: ['presets.json'],
      schema: 'urn:trip:schema:presets',
      roots: ['catalog', 'user'],
    },
    'rating-dimensions': {
      paths: ['ratings/dimensions.json'],
      schema: 'urn:trip:schema:rating-dimensions',
      roots: ['user'],
      idPattern: DOT,
    },
    ratings: { paths: ['ratings/*.json'], schema: 'urn:trip:schema:ratings', roots: ['user'] },
  },
};

describe('mount collisions are per path (C3-09)', () => {
  it('two mounts at one root yielding different files coexist', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        {
          root: '/catalog',
          source: memorySource({ 'roles.json': { $schema: 'urn:trip:schema:roles', lamp: {} } }),
        },
        {
          root: '/catalog',
          source: memorySource({
            'presets.json': { $schema: 'urn:trip:schema:presets', short: {} },
          }),
        },
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.collections['roles']).toEqual({ lamp: {} });
    expect(res.collections['presets']).toEqual({ short: {} });
  });
});

describe('a path several globs match (C3-09)', () => {
  it('ratings/dimensions.json is rating-dimensions, ratings/usage.json is ratings', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        {
          root: '/~demo',
          source: memorySource({
            'ratings/dimensions.json': {
              $schema: 'urn:trip:schema:rating-dimensions',
              usage: { label: 'Usage' },
            },
            'ratings/usage.json': { $schema: 'urn:trip:schema:ratings', '2026-11-trip': {} },
          }),
        },
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(Object.keys(res.collections['rating-dimensions'] ?? {})).toEqual(['usage']);
    expect(Object.keys(res.collections['ratings'] ?? {})).toEqual(['2026-11-trip']);
  });

  it('two literal matches are still an error, naming both collections', async () => {
    const manifest = {
      $schema: 'urn:trip:schema:manifest',
      schema: 1,
      collections: {
        gadgets: { paths: ['roles.json'], schema: 'urn:trip:schema:gadgets', roots: ['catalog'] },
      },
    };
    const res = await load({
      builtin: BUILTIN,
      manifest,
      mounts: [
        {
          root: '/catalog',
          source: memorySource({ 'roles.json': { $schema: 'urn:trip:schema:roles' } }),
        },
      ],
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const f = res.errors.find((e) => e.code === 'ambiguous-file');
    expect(f?.check).toBe('load');
    expect(f?.file).toBe('catalog/roles.json');
    expect(f?.message).toContain('roles');
    expect(f?.message).toContain('gadgets');
  });
});

const catalogMount = (files: Record<string, unknown>) => ({
  root: '/catalog',
  source: memorySource(files),
});
const demoMount = (files: Record<string, unknown>) => ({
  root: '/~demo',
  source: memorySource(files),
});

describe('annotatable and merge collections layer across roots (C3-06, C4-10; design:D16, design:D17)', () => {
  // C3 asserted duplicate-id here; C4-10 closes C3-06's hand-off by layering merge collections.
  it('a ~demo tasks record sharing a catalog task ID layers over it, catalog-owned', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        catalogMount({ 'tasks.json': { $schema: 'urn:trip:schema:tasks', pack: { text: 'a' } } }),
        demoMount({ 'tasks.json': { $schema: 'urn:trip:schema:tasks', pack: { text: 'b' } } }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.collections['tasks']).toEqual({ pack: { text: 'b' } });
    expect(res.owners['tasks']?.['pack']).toBe('catalog');
  });

  it('a ~demo presets record sharing a catalog preset ID is still duplicate-id', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        catalogMount({ 'presets.json': { $schema: 'urn:trip:schema:presets', short: { a: 1 } } }),
        demoMount({ 'presets.json': { $schema: 'urn:trip:schema:presets', short: { a: 2 } } }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(false);
    if (res.ok) return;
    const f = res.errors.find((e) => e.code === 'duplicate-id');
    expect(f?.check).toBe('load');
    expect(f?.file).toBe('~demo/presets.json');
    expect(f?.path).toBe('/short');
  });
});

describe('an annotation names no owner but the catalog (C3-05; design:D16)', () => {
  const lamp = catalogMount({ 'roles.json': { $schema: 'urn:trip:schema:roles', lamp: {} } });

  it('owner "~demo" on an annotation of a catalog record: owner-mismatch', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        lamp,
        demoMount({ 'roles.json': { $schema: 'urn:trip:schema:roles', lamp: { owner: '~demo' } } }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(false);
    if (res.ok) return;
    const f = res.errors.find((e) => e.code === 'owner-mismatch');
    expect(f?.check).toBe('load');
    expect(f?.file).toBe('~demo/roles.json');
    expect(f?.path).toBe('/lamp/owner');
  });

  it('owner "catalog" on an annotation of a catalog record loads, catalog-owned', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        lamp,
        demoMount({
          'roles.json': { $schema: 'urn:trip:schema:roles', lamp: { owner: 'catalog', n: 1 } },
        }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.collections['roles']).toEqual({ lamp: { owner: 'catalog', n: 1 } });
    expect(res.owners['roles']?.['lamp']).toBe('catalog');
  });
});

describe('a dangling ref is reported against the layer that added it (C3-09 (7))', () => {
  it('a ref an overlay annotation adds is reported on the overlay file', async () => {
    const manifest = {
      $schema: 'urn:trip:schema:manifest',
      schema: 1,
      collections: {
        gadgets: {
          paths: ['gadgets.json'],
          schema: 'urn:trip:schema:gadgets',
          roots: ['catalog', 'user'],
          behaviors: ['annotatable'],
        },
      },
    };
    const schema = {
      $id: 'urn:trip:schema:gadgets',
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: { role: { type: 'string', 'x-ref': 'roles' } },
      },
    };
    const res = await load({
      builtin: BUILTIN,
      manifest,
      mounts: [
        catalogMount({ 'gadgets.json': { $schema: 'urn:trip:schema:gadgets', widget: {} } }),
        demoMount({
          'gadgets.json': { $schema: 'urn:trip:schema:gadgets', widget: { role: 'missing' } },
        }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const found = findDanglingRefs(res, [{ file: 'gadgets.json', schema }], res.manifest);
    expect(found).toEqual([
      expect.objectContaining({
        check: 'refs',
        code: 'dangling-ref',
        file: '~demo/gadgets.json',
        path: '/widget/role',
      }),
    ]);
  });
});

describe('a merge-operator key is walked as its property (C3-09 (8); DESIGN §8)', () => {
  it('"kits+": ["no-such-kit"] is one dangling-ref at /<tripId>/kits+/0', async () => {
    const manifest = {
      $schema: 'urn:trip:schema:manifest',
      schema: 1,
      collections: {
        trips: { paths: ['trips.json'], schema: 'urn:trip:schema:trips', roots: ['user'] },
        kits: { paths: ['kits.json'], schema: 'urn:trip:schema:kits', roots: ['catalog'] },
      },
    };
    // The shape of schema/trips.json: operator keys match a `true` patternProperties schema.
    const schema = {
      $id: 'urn:trip:schema:trips',
      type: 'object',
      additionalProperties: { $ref: '#/$defs/trip' },
      $defs: {
        trip: {
          type: 'object',
          properties: {
            kits: { type: ['array', 'null'], items: { type: 'string', 'x-ref': 'kits' } },
          },
          patternProperties: { '^([+][a-z_]+|[a-z_]+[+*@=-])$': true },
        },
      },
    };
    const res = await load({
      builtin: BUILTIN,
      manifest,
      mounts: [
        catalogMount({ 'kits.json': { $schema: 'urn:trip:schema:kits', formal: {} } }),
        demoMount({
          'trips.json': {
            $schema: 'urn:trip:schema:trips',
            '2026-11-trip': { kits: ['formal'], 'kits+': ['no-such-kit'] },
          },
        }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const found = findDanglingRefs(res, [{ file: 'trips.json', schema }], res.manifest);
    expect(found).toEqual([
      expect.objectContaining({
        check: 'refs',
        code: 'dangling-ref',
        file: '~demo/trips.json',
        path: '/2026-11-trip/kits+/0',
      }),
    ]);
  });
});

/** A source over `files` with no `list`: the loader must probe the manifest's literal paths. */
function listless(files: Record<string, unknown>): Source {
  const m = memorySource(files);
  return {
    id: m.id,
    kind: 'listless',
    caps: { ...m.caps, list: false },
    head: () => m.head(),
    read: (path, opts) => m.read(path, opts),
  };
}

describe('a list-less source (DESIGN §11.1; C3-09 (9))', () => {
  it('invalid JSON in a literal path is an unreadable load error', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [{ root: '/catalog', source: listless({ 'roles.json': '{ not json' }) }],
    });
    expect(res.ok, JSON.stringify(res)).toBe(false);
    if (res.ok) return;
    expect(res.errors).toContainEqual(
      expect.objectContaining({ check: 'load', code: 'unreadable', file: 'catalog/roles.json' }),
    );
  });

  it('two list-less mounts at one root with different files coexist', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        {
          root: '/catalog',
          source: listless({ 'roles.json': { $schema: 'urn:trip:schema:roles', lamp: {} } }),
        },
        {
          root: '/catalog',
          source: listless({ 'presets.json': { $schema: 'urn:trip:schema:presets', short: {} } }),
        },
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.collections['roles']).toEqual({ lamp: {} });
    expect(res.collections['presets']).toEqual({ short: {} });
  });
});

describe('IDs that name Object.prototype members load as records (C3-09)', () => {
  it('constructor, toString and __proto__ are each a record, with no duplicate-id', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        catalogMount({
          'presets.json':
            '{"$schema":"urn:trip:schema:presets","constructor":{"n":1},' +
            '"toString":{"n":2},"__proto__":{"n":3}}',
        }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const presets = res.collections['presets'] ?? {};
    expect(Object.keys(presets).sort()).toEqual(['__proto__', 'constructor', 'toString']);
    expect(Object.getOwnPropertyDescriptor(presets, '__proto__')?.value).toEqual({ n: 3 });
  });

  it('an annotation carrying a __proto__ key merges it as data', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        catalogMount({ 'roles.json': { $schema: 'urn:trip:schema:roles', lamp: { a: 1 } } }),
        demoMount({
          'roles.json': '{"$schema":"urn:trip:schema:roles","lamp":{"__proto__":{"x":1}}}',
        }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    const lamp = res.collections['roles']?.['lamp'] as Record<string, unknown>;
    expect(Object.keys(lamp).sort()).toEqual(['__proto__', 'a']);
    expect(Object.getPrototypeOf(lamp)).toBe(Object.prototype);
  });
});

describe('a malformed travel.json is bad-manifest (C3-09 (6))', () => {
  const lamp = catalogMount({ 'roles.json': { $schema: 'urn:trip:schema:roles', lamp: {} } });

  it.each([
    ['a string schema', { schema: '2', collections: {} }, '/schema'],
    ['no schema', { collections: {} }, '/schema'],
    [
      'a registration without paths',
      {
        schema: 1,
        collections: { gadgets: { schema: 'urn:trip:schema:gadgets', roots: ['catalog'] } },
      },
      '/collections/gadgets/paths',
    ],
    [
      'a registration without a schema',
      { schema: 1, collections: { gadgets: { paths: ['gadgets.json'], roots: ['catalog'] } } },
      '/collections/gadgets/schema',
    ],
    [
      'a registration with a bad root',
      {
        schema: 1,
        collections: {
          gadgets: { paths: ['gadgets.json'], schema: 'urn:trip:schema:gadgets', roots: ['x'] },
        },
      },
      '/collections/gadgets/roots',
    ],
  ])('%s: a load error, code bad-manifest', async (_label, body, path) => {
    const res = await load({
      builtin: BUILTIN,
      manifest: { $schema: 'urn:trip:schema:manifest', ...body },
      mounts: [lamp],
    });
    expect(res.ok, JSON.stringify(res)).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBeUndefined();
    const f = res.errors.find((e) => e.code === 'bad-manifest');
    expect(f?.check).toBe('load');
    expect(f?.file).toBe('travel.json');
    expect(f?.path).toBe(path);
  });
});
