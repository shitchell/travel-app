/**
 * The loader's edge rules (residue C3-09): mount collisions are per path, and a path several
 * collections' globs match goes to the one matching through a literal path.
 */
import { describe, expect, it } from 'vitest';
import { findDanglingRefs, load, memorySource } from './index.js';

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

describe('only annotatable collections layer across roots (C3-06; design:D16, design:D17)', () => {
  it('a ~demo tasks record sharing a catalog task ID is duplicate-id', async () => {
    const res = await load({
      builtin: BUILTIN,
      mounts: [
        catalogMount({ 'tasks.json': { $schema: 'urn:trip:schema:tasks', pack: { text: 'a' } } }),
        demoMount({ 'tasks.json': { $schema: 'urn:trip:schema:tasks', pack: { text: 'b' } } }),
      ],
    });
    expect(res.ok, JSON.stringify(res)).toBe(false);
    if (res.ok) return;
    const f = res.errors.find((e) => e.code === 'duplicate-id');
    expect(f?.check).toBe('load');
    expect(f?.file).toBe('~demo/tasks.json');
    expect(f?.path).toBe('/pack');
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
