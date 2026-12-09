/**
 * Manifest identity (DESIGN §2.1 "Each collection's registration declares its identity", §8, §10.1,
 * §15; design:D72; residue C4-02).
 *
 * A registration's `identity` is an array of fields for every object list in the collection, or a
 * map from a dotted list path to that list's fields. `identityFor(registration)` (in `./merge.js`
 * and the package index) turns it into the engine's `opts.identity(path)`. node:fs reads the repo's
 * own manifest and schema here, in the test only.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as core from './index.js';
import { identityFor } from './merge.js';
import { validateDocuments } from './validator.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

interface Manifest {
  collections: Record<string, { identity?: unknown }>;
}
const builtin = (): Manifest => readJson(join(ROOT, 'defaults', 'manifest.json')) as Manifest;
const manifestSchema = (): unknown => readJson(join(ROOT, 'schema', 'manifest.json'));

const reg = (identity?: unknown): Record<string, unknown> => ({
  paths: ['gadgets.json'],
  schema: 'urn:trip:schema:gadgets',
  roots: ['catalog'],
  ...(identity === undefined ? {} : { identity }),
});

/** `identityFor` over a registration of any shape (the shapes under test are the point). */
const lookup = (registration: unknown): ((path: readonly string[]) => string[] | undefined) =>
  identityFor(registration as Parameters<typeof identityFor>[0]);

describe('identityFor (C4-02)', () => {
  it('is re-exported from the package index', () => {
    expect((core as unknown as Record<string, unknown>)['identityFor']).toBe(identityFor);
  });

  it('the array form applies to every list path in the collection', () => {
    const identity = lookup(reg(['id']));
    expect(identity(['widgets'])).toEqual(['id']);
    expect(identity(['pages'])).toEqual(['id']);
    expect(identity(['pages', 'widgets'])).toEqual(['id']);
  });

  it('the map form gives each listed path its own fields', () => {
    const identity = lookup(
      reg({ legs: ['location', 'from'], tasks: ['id'], optional_activities: ['activity'] }),
    );
    expect(identity(['legs'])).toEqual(['location', 'from']);
    expect(identity(['tasks'])).toEqual(['id']);
    expect(identity(['optional_activities'])).toEqual(['activity']);
  });

  it('the map form gives undefined for a path it does not list', () => {
    const identity = lookup(reg({ legs: ['location', 'from'] }));
    expect(identity(['kits'])).toBeUndefined();
    expect(identity(['legs', 'stops'])).toBeUndefined();
  });

  it('map keys are dotted list paths: "pages.widgets" is the list path ["pages","widgets"]', () => {
    const identity = lookup(reg({ pages: ['id'], 'pages.widgets': ['slot'] }));
    expect(identity(['pages'])).toEqual(['id']);
    expect(identity(['pages', 'widgets'])).toEqual(['slot']);
    expect(identity(['widgets'])).toBeUndefined();
  });

  it('a registration with no identity gives undefined everywhere', () => {
    const identity = lookup(reg());
    expect(identity(['items'])).toBeUndefined();
    expect(identity(['pages', 'widgets'])).toBeUndefined();
  });
});

describe('the built-in manifest declares the C4-02 identities (defaults/manifest.json)', () => {
  const TRIP_LISTS = {
    legs: ['location', 'from'],
    tasks: ['id'],
    optional_activities: ['activity'],
  };

  it('trips: legs by location and from, tasks by id, optional_activities by activity', () => {
    expect(builtin().collections['trips']?.identity).toEqual(TRIP_LISTS);
  });

  it('presets: the same identities as trips (a preset is a partial trip, DESIGN §8)', () => {
    expect(builtin().collections['presets']?.identity).toEqual(TRIP_LISTS);
  });

  it('kits: items by role and instance', () => {
    expect(builtin().collections['kits']?.identity).toEqual({ items: ['role', 'instance'] });
  });

  it('layouts: ["id"] for every page and widget list (DESIGN §15)', () => {
    expect(builtin().collections['layouts']?.identity).toEqual(['id']);
  });

  it('tasks: still ["id"] (DESIGN §10.1)', () => {
    expect(builtin().collections['tasks']?.identity).toEqual(['id']);
  });

  it("identityFor over the built-in trips registration finds a leg's identity", () => {
    const trips = builtin().collections['trips'];
    expect(lookup(trips)(['legs'])).toEqual(['location', 'from']);
  });
});

describe('schema/manifest.json takes both identity forms (C4-02)', () => {
  const check = (identity: unknown): unknown[] =>
    validateDocuments([{ file: 'manifest.json', schema: manifestSchema() }], {
      'travel.json': {
        ok: true,
        value: {
          $schema: 'urn:trip:schema:manifest',
          schema: 1,
          collections: { gadgets: reg(identity) },
        },
      },
    }).errors;

  it('accepts the array form', () => {
    expect(check(['id'])).toEqual([]);
  });

  it('accepts the map form with dotted path keys', () => {
    expect(check({ legs: ['location', 'from'], 'pages.widgets': ['id'] })).toEqual([]);
  });

  it('accepts the built-in manifest with its new identities', () => {
    const errors = validateDocuments([{ file: 'manifest.json', schema: manifestSchema() }], {
      'manifest.json': { ok: true, value: builtin() },
    }).errors;
    expect(errors).toEqual([]);
  });

  it('rejects a number', () => {
    expect(check(5).length).toBeGreaterThan(0);
  });

  it('rejects a string', () => {
    expect(check('id').length).toBeGreaterThan(0);
  });

  it('rejects a map whose value is not a list of strings', () => {
    expect(check({ legs: 'location' }).length).toBeGreaterThan(0);
    expect(check({ legs: [1] }).length).toBeGreaterThan(0);
  });
});
