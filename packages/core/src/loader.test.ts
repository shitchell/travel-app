/**
 * The loader (plan v0.1 C3; residue C3-03 to C3-06 and C3-08; DESIGN §2.1, §2.5, §9, §11.1;
 * design:D1, design:D2, design:D15, design:D16, design:D17, design:D77, design:D100).
 *
 * Core only, over `memorySource` fixtures: no files, no `node:` imports in the code under test.
 * The API is read off the module so this file compiles before it exists.
 *
 * Shapes pinned here (the brief left these to the test author):
 * - A load or refs finding is core's `Finding` with `check: 'load' | 'refs'` and a `code` field
 *   (`mount-collision`, `unregistered-file`, `root-not-allowed`, `schema-mismatch`, `bad-id`,
 *   `duplicate-id`, `owner-mismatch`, `dangling-ref`).
 * - `Finding.file` is the file's path under the data dir: the mount root without its leading
 *   `/`, then the path inside the source (`catalog/roles.json`, `~demo/trips/<id>.json`).
 * - A successful `LoadResult` also carries `files` (collection → ID → the file the record came
 *   from) and `manifest` (the effective manifest: built-in extended by `travel.json`).
 * - `findDanglingRefs(loaded, schemas, manifest)`: `loaded` is the successful `LoadResult`.
 * - `Parser.ext` lists extensions without the dot (`['json']`), as DESIGN §11.1's comment does.
 * - `createSource(kind, options)` builds a registered source; `memorySource` is kind `memory`.
 */
import { describe, expect, it } from 'vitest';
import * as core from './index.js';

interface Finding {
  check: string;
  file: string;
  path: string;
  message: string;
  code?: string;
}

interface Source {
  readonly id: string;
  readonly kind: string;
  readonly caps: { list: boolean; write: boolean; watch: boolean };
  head(): Promise<{ version: string }>;
  list?(prefix?: string): AsyncIterable<{ path: string; version: string }>;
  read(
    path: string,
    opts?: { ifNoneMatch?: string },
  ): Promise<{ bytes: Uint8Array; version: string } | 'not-modified'>;
}

interface Parser {
  readonly ext: string[];
  parse(bytes: Uint8Array, path: string): unknown;
}

interface Mount {
  root: string;
  source: Source;
  override?: boolean;
}

type Records = Record<string, Record<string, unknown>>;

interface LoadOk {
  ok: true;
  schema: number;
  collections: Record<string, Records>;
  owners: Record<string, Record<string, string>>;
  files: Record<string, Record<string, string>>;
  manifest: { collections: Record<string, unknown> };
  warnings: Finding[];
}

interface LoadFail {
  ok: false;
  errors: Finding[];
  refusal?: { code: string; dataSchema: number; appSchema: number; message: string };
}

type LoadResult = LoadOk | LoadFail;

interface LoadOptions {
  builtin: unknown;
  manifest?: unknown;
  mounts: Mount[];
}

interface Api {
  SCHEMA_VERSION: number;
  memorySource: (files: Record<string, unknown>) => Source;
  registerParser: (parser: Parser) => void;
  registerSource: (kind: string, factory: (options: unknown) => Source) => void;
  createSource: (kind: string, options: unknown) => Source;
  load: (opts: LoadOptions) => Promise<LoadResult>;
  findDanglingRefs: (
    loaded: LoadOk,
    schemas: { file: string; schema: unknown }[],
    manifest: unknown,
  ) => Finding[];
}

type ApiName =
  | 'SCHEMA_VERSION'
  | 'memorySource'
  | 'registerParser'
  | 'registerSource'
  | 'createSource'
  | 'load'
  | 'findDanglingRefs';

function api<K extends ApiName>(name: K): Api[K] {
  const value = (core as unknown as Partial<Api>)[name];
  if (value === undefined) throw new Error(`@trip/core does not export ${name} yet`);
  return value;
}

const memorySource = (files: Record<string, unknown>): Source => api('memorySource')(files);
const load = (opts: LoadOptions): Promise<LoadResult> => api('load')(opts);

const DOT_PATH = '^[a-z0-9]+(-[a-z0-9]+)*(\\.[a-z0-9]+(-[a-z0-9]+)*)*$';
const TRIP_ID = '^[0-9]{4}-(0[1-9]|1[0-2])-[a-z0-9]+(-[a-z0-9]+)*$';

/** A small built-in manifest in C3-02's shape, so these tests don't depend on core-plugins. */
const BUILTIN = {
  $schema: 'urn:trip:schema:manifest',
  schema: 1,
  collections: {
    roles: {
      paths: ['roles.json', 'roles/*.json', 'roles.txt'],
      schema: 'urn:trip:schema:roles',
      roots: ['catalog', 'user'],
      idPattern: DOT_PATH,
      behaviors: ['annotatable'],
    },
    presets: {
      paths: ['presets.json'],
      schema: 'urn:trip:schema:presets',
      roots: ['catalog', 'user'],
      idPattern: DOT_PATH,
    },
    locations: {
      paths: ['locations.json'],
      schema: 'urn:trip:schema:locations',
      roots: ['catalog', 'user'],
      idPattern: DOT_PATH,
    },
    trips: {
      paths: ['trips/*.json'],
      schema: 'urn:trip:schema:trips',
      roots: ['user'],
      idPattern: TRIP_ID,
    },
  },
};

const doc = (collection: string, records: Record<string, unknown>): Record<string, unknown> => ({
  $schema: `urn:trip:schema:${collection}`,
  ...records,
});

const catalog = (files: Record<string, unknown>, override?: boolean): Mount => ({
  root: '/catalog',
  source: memorySource(files),
  ...(override === undefined ? {} : { override }),
});
const overlay = (files: Record<string, unknown>): Mount => ({
  root: '/~demo',
  source: memorySource(files),
});

async function loadOk(opts: LoadOptions): Promise<LoadOk> {
  const res = await load(opts);
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
  return res;
}

async function loadFail(opts: LoadOptions): Promise<LoadFail> {
  const res = await load(opts);
  if (res.ok) throw new Error(`load succeeded, expected errors: ${JSON.stringify(res)}`);
  return res;
}

/** The load error with `code`; fails the test when there is none. */
function hit(res: LoadFail, code: string): Finding {
  const found = res.errors.find((e) => e.code === code);
  expect(found, JSON.stringify(res.errors)).toBeDefined();
  expect(found?.check).toBe('load');
  return found as Finding;
}

async function drain(entries: AsyncIterable<{ path: string }>): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of entries) out.push(entry.path);
  return out.sort();
}

const decoder = new TextDecoder();

describe('SCHEMA_VERSION (C3-04)', () => {
  it('is 1', () => {
    expect(api('SCHEMA_VERSION')).toBe(1);
  });
});

describe('memorySource (DESIGN §11.1 Source; the fake Source of testing-strategy §5)', () => {
  it('is a Source of kind memory that can list, with a string version from head()', async () => {
    const src = memorySource({ 'roles.json': doc('roles', {}) });
    expect(src.kind).toBe('memory');
    expect(typeof src.id).toBe('string');
    expect(src.caps.list).toBe(true);
    expect(typeof (await src.head()).version).toBe('string');
  });

  it('lists every path it holds, nested paths included', async () => {
    const src = memorySource({ 'roles.json': {}, 'trips/2026-11-harbor-visit.json': {} });
    if (src.list === undefined) throw new Error('memorySource has no list()');
    expect(await drain(src.list())).toEqual(['roles.json', 'trips/2026-11-harbor-visit.json']);
  });

  it('reads an object value back as its JSON bytes, with a version', async () => {
    const value = doc('roles', { 'example.lamp': { name: 'Lamp' } });
    const res = await memorySource({ 'roles.json': value }).read('roles.json');
    if (res === 'not-modified') throw new Error('unexpected not-modified');
    expect(JSON.parse(decoder.decode(res.bytes))).toEqual(value);
    expect(typeof res.version).toBe('string');
  });

  it('reads a string or a Uint8Array value as those exact bytes', async () => {
    const bytes = new TextEncoder().encode('{"a":1}');
    const src = memorySource({ 'a.md': '# notes\n', 'b.json': bytes });
    const a = await src.read('a.md');
    const b = await src.read('b.json');
    if (a === 'not-modified' || b === 'not-modified') throw new Error('unexpected not-modified');
    expect(decoder.decode(a.bytes)).toBe('# notes\n');
    expect([...b.bytes]).toEqual([...bytes]);
  });
});

describe('registerSource / createSource (DESIGN §11.1: built-ins register the same way)', () => {
  it('memory is a registered kind: createSource builds a memory source', async () => {
    const src = api('createSource')('memory', { 'roles.json': doc('roles', {}) });
    expect(src.kind).toBe('memory');
    if (src.list === undefined) throw new Error('no list()');
    expect(await drain(src.list())).toEqual(['roles.json']);
  });

  it('a registered kind is built by its factory with the options given', () => {
    const made = memorySource({});
    let seen: unknown;
    api('registerSource')('example-kind', (options) => {
      seen = options;
      return made;
    });
    expect(api('createSource')('example-kind', { x: 1 })).toBe(made);
    expect(seen).toEqual({ x: 1 });
  });

  it('an unregistered kind throws, naming the kind', () => {
    expect(() => api('createSource')('no-such-kind', {})).toThrow(/no-such-kind/);
  });
});

describe('registerParser (DESIGN §11.1)', () => {
  it('a file whose extension has a registered parser loads through that parser', async () => {
    api('registerParser')({
      ext: ['txt'],
      parse: (bytes) => doc('roles', { 'example.from-text': { name: decoder.decode(bytes) } }),
    });
    const res = await loadOk({ builtin: BUILTIN, mounts: [catalog({ 'roles.txt': 'Lamp' })] });
    expect(res.collections['roles']?.['example.from-text']).toEqual({ name: 'Lamp' });
  });
});

describe('load: records and collections (C3-06, design:D2)', () => {
  it('records are the top-level keys other than $schema; every registered collection is present', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [catalog({ 'roles.json': doc('roles', { 'example.lamp': { name: 'Lamp' } }) })],
    });
    expect(res.collections['roles']).toEqual({ 'example.lamp': { name: 'Lamp' } });
    expect(Object.keys(res.collections).sort()).toEqual(['locations', 'presets', 'roles', 'trips']);
    expect(res.collections['trips']).toEqual({});
    expect(res.warnings).toEqual([]);
  });

  it("a collection's paths glob picks its files under the root; files records each record's file", async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        overlay({
          'trips/2026-11-harbor-visit.json': doc('trips', {
            '2026-11-harbor-visit': { start: '2026-11-06', end: '2026-11-12' },
          }),
          'trips/2026-12-summit-break.json': doc('trips', {
            '2026-12-summit-break': { start: '2026-12-01', end: '2026-12-04' },
          }),
        }),
      ],
    });
    expect(Object.keys(res.collections['trips'] ?? {}).sort()).toEqual([
      '2026-11-harbor-visit',
      '2026-12-summit-break',
    ]);
    expect(res.files['trips']?.['2026-11-harbor-visit']).toBe(
      '~demo/trips/2026-11-harbor-visit.json',
    );
  });

  it('skips files with no registered parser (.md, .jsonl): no error, nothing loaded from them', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        overlay({
          'trips/2026-11-harbor-visit/README.md': '# notes\n',
          'ops/01J0000000000000000000000A/2026-11.jsonl': '{"op":1}\n',
          'roles.json': doc('roles', { 'example.lamp': { name: 'Lamp' } }),
        }),
      ],
    });
    expect(res.collections['roles']).toEqual({ 'example.lamp': { name: 'Lamp' } });
    expect(res.collections['trips']).toEqual({});
  });

  it('a .json file matching no collection: unregistered-file, naming the file', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [overlay({ 'stray.json': doc('roles', {}) })],
    });
    expect(hit(res, 'unregistered-file').file).toBe('~demo/stray.json');
  });

  it("a file under a root its collection's roots don't allow: root-not-allowed", async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        catalog({
          'trips/2026-11-harbor-visit.json': doc('trips', {
            '2026-11-harbor-visit': { start: '2026-11-06', end: '2026-11-12' },
          }),
        }),
      ],
    });
    expect(hit(res, 'root-not-allowed').file).toBe('catalog/trips/2026-11-harbor-visit.json');
  });

  it("a file whose $schema isn't its collection's registered $id: schema-mismatch", async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [catalog({ 'roles.json': doc('presets', { 'example.lamp': {} }) })],
    });
    const f = hit(res, 'schema-mismatch');
    expect(f.file).toBe('catalog/roles.json');
    expect(f.message).toContain('urn:trip:schema:roles');
  });

  it("an ID failing the collection's idPattern: bad-id, naming the ID", async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [catalog({ 'roles.json': doc('roles', { 'Not A Dot Path': { name: 'x' } }) })],
    });
    expect(hit(res, 'bad-id').message).toContain('Not A Dot Path');
  });
});

describe('load: duplicates and annotations (C3-06; design:D2, design:D15, design:D17)', () => {
  it('the same ID twice within one root: duplicate-id', async () => {
    const trip = { start: '2026-11-06', end: '2026-11-12' };
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        overlay({
          'trips/2026-11-harbor-visit.json': doc('trips', { '2026-11-harbor-visit': trip }),
          'trips/2026-11-harbor-again.json': doc('trips', { '2026-11-harbor-visit': trip }),
        }),
      ],
    });
    expect(hit(res, 'duplicate-id').message).toContain('2026-11-harbor-visit');
  });

  it('the same ID twice within the catalog root of an annotatable collection: still duplicate-id', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        catalog({
          'roles.json': doc('roles', { 'example.lamp': { name: 'Lamp' } }),
          'roles/more.json': doc('roles', { 'example.lamp': { name: 'Lamp again' } }),
        }),
      ],
    });
    expect(hit(res, 'duplicate-id').message).toContain('example.lamp');
  });

  it('the same ID in both roots of a collection that is not annotatable: duplicate-id', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'presets.json': doc('presets', { 'example.short': {} }) }),
        overlay({ 'presets.json': doc('presets', { 'example.short': {} }) }),
      ],
    });
    expect(hit(res, 'duplicate-id').message).toContain('example.short');
  });

  it('an annotation deep-merges onto the catalog record (objects merged, arrays and scalars replaced) and stays catalog-owned', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({
          'roles.json': doc('roles', {
            'example.lamp': {
              name: 'Lamp',
              tags: ['small', 'usb'],
              notes: 'catalog note',
              'x-detail': { size: 's', color: 'red', inner: { a: 1, b: 2 } },
            },
          }),
        }),
        overlay({
          'roles.json': doc('roles', {
            'example.lamp': {
              status: 'keep',
              tags: ['spare'],
              notes: 'my note',
              'x-detail': { color: 'blue', inner: { b: 3 } },
            },
          }),
        }),
      ],
    });
    expect(res.collections['roles']?.['example.lamp']).toEqual({
      name: 'Lamp',
      tags: ['spare'],
      notes: 'my note',
      status: 'keep',
      'x-detail': { size: 's', color: 'blue', inner: { a: 1, b: 3 } },
    });
    expect(res.owners['roles']?.['example.lamp']).toBe('catalog');
  });

  it('a user record whose ID the catalog lacks is a user addition, owned by the user', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'roles.json': doc('roles', { 'example.lamp': { name: 'Lamp' } }) }),
        overlay({ 'roles.json': doc('roles', { 'example.stove': { name: 'Stove' } }) }),
      ],
    });
    expect(res.collections['roles']?.['example.stove']).toEqual({ name: 'Stove' });
    expect(res.owners['roles']?.['example.stove']).toBe('~demo');
    expect(res.owners['roles']?.['example.lamp']).toBe('catalog');
  });
});

describe('load: mounts and ownership (C3-05; DESIGN §11.1; design:D16, design:D100)', () => {
  it('records under /catalog are owned by catalog, under /~demo by ~demo', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'locations.json': doc('locations', { 'example.harbor': { name: 'Harbor' } }) }),
        overlay({
          'trips/2026-11-harbor-visit.json': doc('trips', {
            '2026-11-harbor-visit': { start: '2026-11-06', end: '2026-11-12' },
          }),
        }),
      ],
    });
    expect(res.owners['locations']?.['example.harbor']).toBe('catalog');
    expect(res.owners['trips']?.['2026-11-harbor-visit']).toBe('~demo');
  });

  it('two mounts at one root yielding the same path: mount-collision', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'roles.json': doc('roles', { 'example.lamp': { name: 'First' } }) }),
        catalog({ 'roles.json': doc('roles', { 'example.lamp': { name: 'Second' } }) }),
      ],
    });
    expect(hit(res, 'mount-collision').file).toBe('catalog/roles.json');
  });

  it('the later mount sets override: it wins the collision, with no error', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'roles.json': doc('roles', { 'example.lamp': { name: 'First' } }) }),
        catalog({ 'roles.json': doc('roles', { 'example.lamp': { name: 'Second' } }) }, true),
      ],
    });
    expect(res.collections['roles']?.['example.lamp']).toEqual({ name: 'Second' });
  });

  it('an owner field disagreeing with the mount root: owner-mismatch', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [overlay({ 'roles.json': doc('roles', { 'example.stove': { owner: '~user' } }) })],
    });
    const f = hit(res, 'owner-mismatch');
    expect(f.file).toBe('~demo/roles.json');
    expect(f.message).toContain('example.stove');
  });

  it('an owner field agreeing with the mount root loads', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [overlay({ 'roles.json': doc('roles', { 'example.stove': { owner: '~demo' } }) })],
    });
    expect(res.owners['roles']?.['example.stove']).toBe('~demo');
  });
});

describe('load: the manifest (C3-01 to C3-04; design:D1, design:D77, design:D99)', () => {
  const lamp = (): Mount =>
    catalog({ 'roles.json': doc('roles', { 'example.lamp': { name: 'Lamp' } }) });

  it('no travel.json: loads with the built-in manifest alone', async () => {
    const res = await loadOk({ builtin: BUILTIN, mounts: [lamp()] });
    expect(res.schema).toBe(1);
    expect(Object.keys(res.manifest.collections).sort()).toEqual(
      Object.keys(BUILTIN.collections).sort(),
    );
  });

  it('travel.json adds a collection: its records load and its key is present', async () => {
    const manifest = {
      $schema: 'urn:trip:schema:manifest',
      schema: 1,
      collections: {
        gadgets: {
          paths: ['gadgets.json'],
          schema: 'urn:trip:schema:gadgets',
          roots: ['catalog'],
        },
      },
    };
    const res = await loadOk({
      builtin: BUILTIN,
      manifest,
      mounts: [catalog({ 'gadgets.json': doc('gadgets', { 'example.widget': { size: 2 } }) })],
    });
    expect(res.collections['gadgets']).toEqual({ 'example.widget': { size: 2 } });
    expect(Object.keys(res.collections)).toEqual(expect.arrayContaining(['roles', 'gadgets']));
  });

  it('travel.json replaces a built-in registration by name', async () => {
    const manifest = {
      $schema: 'urn:trip:schema:manifest',
      schema: 1,
      collections: {
        presets: {
          paths: ['presets/*.json'],
          schema: 'urn:trip:schema:presets',
          roots: ['catalog'],
        },
      },
    };
    const ok = await loadOk({
      builtin: BUILTIN,
      manifest,
      mounts: [catalog({ 'presets/coast.json': doc('presets', { 'example.short': {} }) })],
    });
    expect(ok.collections['presets']).toEqual({ 'example.short': {} });
    // The built-in path is gone, so the old location is no longer registered.
    const fail = await loadFail({
      builtin: BUILTIN,
      manifest,
      mounts: [catalog({ 'presets.json': doc('presets', { 'example.short': {} }) })],
    });
    expect(hit(fail, 'unregistered-file').file).toBe('catalog/presets.json');
  });

  it('travel.json at the same schema version as the app loads', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      manifest: { $schema: 'urn:trip:schema:manifest', schema: 1, collections: {} },
      mounts: [lamp()],
    });
    expect(res.schema).toBe(1);
    expect(res.collections['roles']).toEqual({ 'example.lamp': { name: 'Lamp' } });
  });

  it('travel.json at a newer schema: refused with the refusal object, naming both numbers', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      manifest: { $schema: 'urn:trip:schema:manifest', schema: 2, collections: {} },
      mounts: [lamp()],
    });
    expect(res.refusal).toEqual({
      code: 'newer-schema',
      dataSchema: 2,
      appSchema: 1,
      message: expect.any(String) as unknown,
    });
    expect(res.refusal?.message).toMatch(/\b2\b/);
    expect(res.refusal?.message).toMatch(/\b1\b/);
    expect(res.refusal?.message).toMatch(/update/i);
  });

  it('a newer schema is refused before anything else is read: no source is touched', async () => {
    const touched: string[] = [];
    const spy: Source = {
      id: 'spy',
      kind: 'spy',
      caps: { list: true, write: false, watch: false },
      head: () => {
        touched.push('head');
        return Promise.resolve({ version: '1' });
      },
      list: () => {
        touched.push('list');
        return (async function* () {})();
      },
      read: (path) => {
        touched.push(`read ${path}`);
        return Promise.reject(new Error('read'));
      },
    };
    const res = await load({
      builtin: BUILTIN,
      manifest: { $schema: 'urn:trip:schema:manifest', schema: 3, collections: {} },
      mounts: [{ root: '/catalog', source: spy }],
    });
    expect(res.ok).toBe(false);
    expect(touched).toEqual([]);
  });
});

describe('findDanglingRefs (C3-08; DESIGN §9 pass 2; x-ref)', () => {
  /** Minimal schemas shaped like schema/trips.json and schema/locations.json, $refs included. */
  const SCHEMAS = [
    {
      file: 'trips.json',
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        $id: 'urn:trip:schema:trips',
        type: 'object',
        additionalProperties: { $ref: '#/$defs/trip' },
        $defs: {
          trip: {
            type: 'object',
            properties: {
              presets: { type: 'array', items: { type: 'string', 'x-ref': 'presets' } },
              legs: { type: 'array', items: { $ref: '#/$defs/leg' } },
            },
          },
          leg: {
            type: 'object',
            properties: { location: { type: 'string', 'x-ref': 'locations' } },
          },
        },
      },
    },
    {
      file: 'locations.json',
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        $id: 'urn:trip:schema:locations',
        type: 'object',
        additionalProperties: {
          type: 'object',
          properties: { parent: { type: 'string', 'x-ref': 'locations' } },
        },
      },
    },
  ];
  const TRIP_FILE = '~demo/trips/2026-11-harbor-visit.json';

  function loaded(trip: Record<string, unknown>): Promise<LoadOk> {
    return loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({
          'locations.json': doc('locations', { 'example.harbor': { name: 'Harbor' } }),
          'presets.json': doc('presets', { 'example.short': {} }),
        }),
        overlay({
          'trips/2026-11-harbor-visit.json': doc('trips', { '2026-11-harbor-visit': trip }),
        }),
      ],
    });
  }

  it('a leg naming no location: a refs finding at its JSON pointer, naming the collection and ID', async () => {
    const res = await loaded({
      start: '2026-11-06',
      end: '2026-11-12',
      legs: [{ location: 'example.harbor' }, { location: 'example.nowhere' }],
    });
    const found = api('findDanglingRefs')(res, SCHEMAS, BUILTIN);
    expect(found).toHaveLength(1);
    const f = found[0] as Finding;
    expect(f.check).toBe('refs');
    expect(f.code).toBe('dangling-ref');
    expect(f.file).toBe(TRIP_FILE);
    expect(f.path).toBe('/2026-11-harbor-visit/legs/1/location');
    expect(f.message).toContain('locations');
    expect(f.message).toContain('example.nowhere');
  });

  it('a list of refs: each missing item is reported at its index', async () => {
    const res = await loaded({
      start: '2026-11-06',
      end: '2026-11-12',
      presets: ['example.short', 'example.missing'],
    });
    const found = api('findDanglingRefs')(res, SCHEMAS, BUILTIN);
    expect(found.map((f) => f.path)).toEqual(['/2026-11-harbor-visit/presets/1']);
    expect(found[0]?.message).toContain('presets');
  });

  it('every ref resolving gives no findings', async () => {
    const res = await loaded({
      start: '2026-11-06',
      end: '2026-11-12',
      presets: ['example.short'],
      legs: [{ location: 'example.harbor' }],
    });
    expect(api('findDanglingRefs')(res, SCHEMAS, BUILTIN)).toEqual([]);
  });

  it('a ref to a user addition in the overlay resolves', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'locations.json': doc('locations', { 'example.harbor': { name: 'Harbor' } }) }),
        overlay({
          'locations.json': doc('locations', { 'example.cove': { parent: 'example.harbor' } }),
          'trips/2026-11-harbor-visit.json': doc('trips', {
            '2026-11-harbor-visit': {
              start: '2026-11-06',
              end: '2026-11-12',
              legs: [{ location: 'example.cove' }],
            },
          }),
        }),
      ],
    });
    expect(api('findDanglingRefs')(res, SCHEMAS, BUILTIN)).toEqual([]);
  });
});
