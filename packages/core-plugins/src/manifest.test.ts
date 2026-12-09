/**
 * The built-in collection manifest (plan v0.1 C3; residue C3-01, C3-02; DESIGN §2.3, §2.5, §10.1;
 * design:D1, design:D99). `defaults/manifest.json` is core-plugins' `meta.manifest`, read at
 * build time; `schema/manifest.json` (`$id` urn:trip:schema:manifest) is its schema. node:fs is
 * used here in the test only.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lintSchemas, validateDocuments } from '@trip/core';
import * as plugins from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCHEMA_DIR = join(ROOT, 'schema');

interface Registration {
  paths?: unknown;
  schema?: unknown;
  roots?: unknown;
  identity?: unknown;
  behaviors?: unknown;
}
interface Manifest {
  $schema?: unknown;
  schema?: unknown;
  collections: Record<string, Registration>;
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;
const defaultsManifest = (): Manifest =>
  readJson(join(ROOT, 'defaults', 'manifest.json')) as Manifest;
const manifestSchema = (): unknown => readJson(join(SCHEMA_DIR, 'manifest.json'));

function metaManifest(): Manifest {
  const meta = (plugins as unknown as { meta?: { manifest?: Manifest } }).meta;
  if (meta?.manifest === undefined)
    throw new Error('@trip/core-plugins does not export meta.manifest yet');
  return meta.manifest;
}

/** The `$id` of every schema file in schema/. */
function schemaIds(): string[] {
  return readdirSync(SCHEMA_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => (readJson(join(SCHEMA_DIR, f)) as { $id: string }).$id);
}

/** Validates `value` as a manifest document against schema/manifest.json alone. */
function checkManifest(value: unknown): { errors: unknown[] } {
  return validateDocuments([{ file: 'manifest.json', schema: manifestSchema() }], {
    'travel.json': { ok: true, value },
  });
}

/** The schema base names of DESIGN §2.3's collections, one file each in schema/ (R4-18). */
const SECTION_2_3_SCHEMAS = [
  'roles',
  'models',
  'owned',
  'kits',
  'relations',
  'presets',
  'trips',
  'locations',
  'languages',
  'phrases',
  'phrase-categories',
  'activities',
  'tasks',
  'calendar',
  'visits',
  'rating-dimensions',
  'ratings',
  'ticks',
  'ops',
  'users',
  'views',
  'scorers',
  'settings',
  'layouts',
  'profiles',
  'templates',
  'vocab',
];

/** §2.3 collections whose registered name is the plain table name. */
const PLAIN_NAMES = [
  'roles',
  'models',
  'owned',
  'kits',
  'relations',
  'presets',
  'trips',
  'locations',
  'languages',
  'phrases',
  'phrase-categories',
  'activities',
  'tasks',
  'calendar',
  'visits',
  'users',
  'views',
  'scorers',
  'settings',
  'layouts',
  'profiles',
  'templates',
  'vocab',
];

/** DESIGN §10.1: the collections that also take built-in default records. */
const SECTION_10_1 = ['layouts', 'views', 'scorers', 'templates', 'profiles', 'settings', 'tasks'];

describe('meta.manifest (DESIGN §10.1: the build reads defaults/manifest.json through it)', () => {
  it('deep-equals the repo-root defaults/manifest.json', () => {
    expect(metaManifest()).toEqual(defaultsManifest());
  });

  it('declares $schema urn:trip:schema:manifest and schema 1', () => {
    const m = metaManifest();
    expect(m.$schema).toBe('urn:trip:schema:manifest');
    expect(m.schema).toBe(1);
  });
});

describe('the built-in manifest registers every DESIGN §2.3 collection (C3-01, R4-18)', () => {
  it.each(SECTION_2_3_SCHEMAS)(
    'a collection is registered with schema urn:trip:schema:%s',
    (name) => {
      const schemas = Object.values(metaManifest().collections).map((c) => c.schema);
      expect(schemas).toContain(`urn:trip:schema:${name}`);
    },
  );

  it('registers the plain-named §2.3 collections under those names', () => {
    expect(Object.keys(metaManifest().collections)).toEqual(expect.arrayContaining(PLAIN_NAMES));
  });

  it('every registration names a schema that is the $id of a file in schema/', () => {
    const ids = schemaIds();
    for (const [name, reg] of Object.entries(metaManifest().collections)) {
      expect(ids, name).toContain(reg.schema);
    }
  });

  it('every registration has paths and roots drawn from catalog and user', () => {
    for (const [name, reg] of Object.entries(metaManifest().collections)) {
      expect(Array.isArray(reg.paths) && reg.paths.length > 0, name).toBe(true);
      expect(Array.isArray(reg.roots) && reg.roots.length > 0, name).toBe(true);
      for (const root of reg.roots as unknown[]) expect(['catalog', 'user'], name).toContain(root);
    }
  });

  it("registers each of §10.1's seven built-in-default collections", () => {
    expect(Object.keys(metaManifest().collections)).toEqual(expect.arrayContaining(SECTION_10_1));
  });

  it('tasks has identity ["id"] (DESIGN §10.1)', () => {
    expect(metaManifest().collections['tasks']?.identity).toEqual(['id']);
  });

  it('roles is annotatable and allowed in both roots (DESIGN §2.1, §2.5)', () => {
    const roles = metaManifest().collections['roles'];
    expect(roles?.behaviors).toContain('annotatable');
    expect(roles?.roots).toEqual(expect.arrayContaining(['catalog', 'user']));
  });
});

describe('schema/manifest.json (C3-02)', () => {
  it('has $id urn:trip:schema:manifest', () => {
    expect((manifestSchema() as { $id?: unknown }).$id).toBe('urn:trip:schema:manifest');
  });

  it('passes the restricted-dialect lint', () => {
    expect(lintSchemas([{ file: 'manifest.json', schema: manifestSchema() }])).toEqual([]);
  });

  it('accepts defaults/manifest.json', () => {
    expect(checkManifest(defaultsManifest()).errors).toEqual([]);
  });

  const base = {
    $schema: 'urn:trip:schema:manifest',
    schema: 1,
    collections: {
      gadgets: { paths: ['gadgets.json'], schema: 'urn:trip:schema:gadgets', roots: ['catalog'] },
    },
  };

  it('accepts a minimal data manifest, and extra top-level keys (expr, users, mounts)', () => {
    expect(checkManifest(base).errors).toEqual([]);
    expect(checkManifest({ ...base, expr: 'cel@1', users: ['~demo'], mounts: [] }).errors).toEqual(
      [],
    );
  });

  it.each([
    ['schema 0', { ...base, schema: 0 }],
    ['schema not an integer', { ...base, schema: 1.5 }],
    [
      'a collection without paths',
      {
        ...base,
        collections: { gadgets: { schema: 'urn:trip:schema:gadgets', roots: ['catalog'] } },
      },
    ],
    [
      'a collection without schema',
      { ...base, collections: { gadgets: { paths: ['g.json'], roots: ['catalog'] } } },
    ],
    [
      'a root other than catalog or user',
      {
        ...base,
        collections: {
          gadgets: { paths: ['g.json'], schema: 'urn:trip:schema:gadgets', roots: ['elsewhere'] },
        },
      },
    ],
    [
      'an unknown behavior',
      {
        ...base,
        collections: {
          gadgets: {
            paths: ['g.json'],
            schema: 'urn:trip:schema:gadgets',
            roots: ['catalog'],
            behaviors: ['sparkle'],
          },
        },
      },
    ],
  ])('rejects %s', (_label, value) => {
    expect(checkManifest(value).errors.length).toBeGreaterThan(0);
  });
});
