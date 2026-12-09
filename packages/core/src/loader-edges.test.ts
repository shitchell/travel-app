/**
 * The loader's edge rules (residue C3-09): mount collisions are per path, and a path several
 * collections' globs match goes to the one matching through a literal path.
 */
import { describe, expect, it } from 'vitest';
import { load, memorySource } from './index.js';

const DOT = '^[a-z0-9]+(-[a-z0-9]+)*(\\.[a-z0-9]+(-[a-z0-9]+)*)*$';

const BUILTIN = {
  $schema: 'urn:trip:schema:manifest',
  schema: 1,
  collections: {
    roles: { paths: ['roles.json'], schema: 'urn:trip:schema:roles', roots: ['catalog', 'user'] },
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
