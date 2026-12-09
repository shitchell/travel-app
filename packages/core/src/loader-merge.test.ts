/**
 * The loader layers records with the §8 engine (plan v0.1 C4; DESIGN §2.1, §10.1, §15;
 * design:D16, design:D17, design:D72; residue C4-10, closing C3-06's hand-off).
 *
 * A `merge` collection's record with the same ID in catalog and user is layered, catalog then
 * user, with the collection's identity, instead of `duplicate-id`. `annotatable` collections use
 * the same engine instead of the plain deep merge. The layered record stays its first owner's, a
 * later layer's `owner` must name that owner, and a record with one layer is stored verbatim.
 * Over `memorySource` mounts, as the C3 tests do.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { load, memorySource } from './index.js';
import type { LoadFail, LoadOk, LoadOptions, Mount } from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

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
      identity: ['id'],
      behaviors: ['merge'],
    },
    layouts: {
      paths: ['layouts/*.json'],
      schema: 'urn:trip:schema:layouts',
      roots: ['catalog', 'user'],
      identity: ['id'],
      behaviors: ['merge'],
    },
    presets: {
      paths: ['presets.json'],
      schema: 'urn:trip:schema:presets',
      roots: ['catalog', 'user'],
    },
  },
};

const doc = (collection: string, records: Record<string, unknown>): Record<string, unknown> => ({
  $schema: `urn:trip:schema:${collection}`,
  ...records,
});
const catalog = (files: Record<string, unknown>): Mount => ({
  root: '/catalog',
  source: memorySource(files),
});
const demo = (files: Record<string, unknown>): Mount => ({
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

describe('a merge collection layers across roots (C4-10)', () => {
  const layered = (): Promise<LoadOk> =>
    loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({
          'tasks.json': doc('tasks', {
            pack: { text: 'Pack', tags: ['home'], note: 'catalog note', steps: [{ id: 'a' }] },
          }),
        }),
        demo({
          'tasks.json': doc('tasks', {
            pack: {
              text: 'Pack the bag',
              'tags+': ['travel'],
              note: null,
              'steps*': [{ id: 'b', before: 'a' }],
            },
          }),
        }),
      ],
    });

  it('the same ID in catalog and user loads layered, not duplicate-id', async () => {
    const res = await layered();
    expect(res.collections['tasks']?.['pack']).toEqual({
      text: 'Pack the bag',
      tags: ['home', 'travel'],
      steps: [{ id: 'b' }, { id: 'a' }],
    });
  });

  it("the layered record stays the catalog's, and its layers are catalog then user", async () => {
    const res = await layered();
    expect(res.owners['tasks']?.['pack']).toBe('catalog');
    expect(res.files['tasks']?.['pack']).toBe('catalog/tasks.json');
    expect(res.layers['tasks']?.['pack']?.map((l) => l.file)).toEqual([
      'catalog/tasks.json',
      '~demo/tasks.json',
    ]);
  });

  it("the layers keep each file's record as written, operators and nulls included", async () => {
    const res = await layered();
    expect(res.layers['tasks']?.['pack']?.[1]?.record).toEqual({
      text: 'Pack the bag',
      'tags+': ['travel'],
      note: null,
      'steps*': [{ id: 'b', before: 'a' }],
    });
  });

  it("a layout's user changes apply over the catalog's with the collection's identity (DESIGN §15)", async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({
          'layouts/home.json': doc('layouts', {
            home: {
              pages: [
                {
                  id: 'main',
                  widgets: [{ id: 'lang-peek' }, { id: 'clock' }, { id: 'todo-main' }],
                },
              ],
            },
          }),
        }),
        demo({
          'layouts/home.json': doc('layouts', {
            home: {
              'pages*': [
                {
                  id: 'main',
                  'widgets@': [{ id: 'lang-peek', after: 'todo-main' }],
                  'widgets*': [{ id: 'todo-main', props: { dense: true } }],
                },
              ],
            },
          }),
        }),
      ],
    });
    expect(res.collections['layouts']?.['home']).toEqual({
      pages: [
        {
          id: 'main',
          widgets: [
            { id: 'clock' },
            { id: 'todo-main', props: { dense: true } },
            { id: 'lang-peek' },
          ],
        },
      ],
    });
  });

  it("with the built-in manifest (defaults/manifest.json), layouts layer by their declared ['id']", async () => {
    const builtin = JSON.parse(
      readFileSync(join(ROOT, 'defaults', 'manifest.json'), 'utf8'),
    ) as unknown;
    const res = await loadOk({
      builtin,
      mounts: [
        catalog({
          'layouts/home.json': doc('layouts', {
            home: { pages: [{ id: 'main', widgets: [{ id: 'clock' }, { id: 'weather' }] }] },
          }),
        }),
        demo({
          'layouts/home.json': doc('layouts', {
            home: { 'pages*': [{ id: 'main', 'widgets@': [{ id: 'clock', last: true }] }] },
          }),
        }),
      ],
    });
    expect(res.collections['layouts']?.['home']).toEqual({
      pages: [{ id: 'main', widgets: [{ id: 'weather' }, { id: 'clock' }] }],
    });
  });

  it("a travel.json registration's map identity is used for its lists (C4-02)", async () => {
    const manifest = {
      $schema: 'urn:trip:schema:manifest',
      schema: 1,
      collections: {
        gadgets: {
          paths: ['gadgets.json'],
          schema: 'urn:trip:schema:gadgets',
          roots: ['catalog', 'user'],
          identity: { parts: ['role', 'instance'] },
          behaviors: ['merge'],
        },
      },
    };
    const res = await loadOk({
      builtin: BUILTIN,
      manifest,
      mounts: [
        catalog({
          'gadgets.json': doc('gadgets', {
            widget: { parts: [{ role: 'example.lamp', instance: 1 }] },
          }),
        }),
        demo({
          'gadgets.json': doc('gadgets', {
            widget: {
              'parts+': [
                { role: 'example.lamp', instance: 1, note: 'dup' },
                { role: 'example.lamp', instance: 2 },
              ],
            },
          }),
        }),
      ],
    });
    expect(res.collections['gadgets']?.['widget']).toEqual({
      parts: [
        { role: 'example.lamp', instance: 1 },
        { role: 'example.lamp', instance: 2 },
      ],
    });
  });

  it("a MergeError while layering is a load error: the error's code, the later layer's file, /<id> + the error's path", async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'tasks.json': doc('tasks', { pack: { text: 'Pack', tags: ['home'] } }) }),
        demo({ 'tasks.json': doc('tasks', { pack: { meta: { 'tags+': 'travel' } } }) }),
      ],
    });
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        check: 'load',
        code: 'bad-operand',
        file: '~demo/tasks.json',
        path: '/pack/meta/tags+',
      }),
    );
  });

  it('a MergeError while layering an annotation is a load error too', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'roles.json': doc('roles', { 'example.lamp': { name: 'Lamp', tags: 'x' } }) }),
        demo({ 'roles.json': doc('roles', { 'example.lamp': { 'tags+': ['usb'] } }) }),
      ],
    });
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        check: 'load',
        code: 'bad-operand',
        file: '~demo/roles.json',
        path: '/example.lamp/tags+',
      }),
    );
  });

  it('the same ID twice within one root of a merge collection is still duplicate-id', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        catalog({
          'layouts/a.json': doc('layouts', { home: { pages: [] } }),
          'layouts/b.json': doc('layouts', { home: { pages: [] } }),
        }),
      ],
    });
    expect(res.errors).toContainEqual(
      expect.objectContaining({ check: 'load', code: 'duplicate-id', path: '/home' }),
    );
  });

  it('a collection neither merge nor annotatable is still duplicate-id across roots', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'presets.json': doc('presets', { short: {} }) }),
        demo({ 'presets.json': doc('presets', { short: {} }) }),
      ],
    });
    expect(res.errors).toContainEqual(
      expect.objectContaining({ check: 'load', code: 'duplicate-id', file: '~demo/presets.json' }),
    );
  });
});

describe("a travel.json registration's identity is checked (C4-02; residue C3-09 (6))", () => {
  const withIdentity = (identity: unknown): LoadOptions => ({
    builtin: BUILTIN,
    manifest: {
      $schema: 'urn:trip:schema:manifest',
      schema: 1,
      collections: {
        gadgets: {
          paths: ['gadgets.json'],
          schema: 'urn:trip:schema:gadgets',
          roots: ['catalog'],
          identity,
        },
      },
    },
    mounts: [catalog({})],
  });

  for (const [label, identity] of [
    ['a string', 'id'],
    ['a list holding a number', ['id', 1]],
    ['a map value that is not a list', { parts: 'role' }],
    ['a map value holding a number', { parts: [1] }],
  ] as const) {
    it(`${label} is bad-manifest`, async () => {
      const res = await loadFail(withIdentity(identity));
      expect(res.errors).toContainEqual(
        expect.objectContaining({
          check: 'load',
          code: 'bad-manifest',
          file: 'travel.json',
          path: '/collections/gadgets/identity',
        }),
      );
    });
  }

  it('both well-formed shapes load', async () => {
    const list = await loadOk(withIdentity(['id']));
    expect(list.manifest.collections['gadgets']?.identity).toEqual(['id']);
    const map = await loadOk(withIdentity({ parts: ['role', 'instance'], 'parts.bits': ['id'] }));
    expect(map.manifest.collections['gadgets']?.identity).toEqual({
      parts: ['role', 'instance'],
      'parts.bits': ['id'],
    });
  });
});

describe('annotatable collections use the engine (C4-10)', () => {
  const lamp = (): Mount =>
    catalog({
      'roles.json': doc('roles', {
        'example.lamp': { name: 'Lamp', notes: 'catalog note', tags: ['small'], size: { w: 1 } },
      }),
    });

  it('null in an annotation deletes a catalog field', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [lamp(), demo({ 'roles.json': doc('roles', { 'example.lamp': { notes: null } }) })],
    });
    expect(res.collections['roles']?.['example.lamp']).toEqual({
      name: 'Lamp',
      tags: ['small'],
      size: { w: 1 },
    });
  });

  it('an operator in an annotation applies, and is not stored', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        lamp(),
        demo({
          'roles.json': doc('roles', { 'example.lamp': { 'tags+': ['usb'], status: 'keep' } }),
        }),
      ],
    });
    expect(res.collections['roles']?.['example.lamp']).toEqual({
      name: 'Lamp',
      notes: 'catalog note',
      tags: ['small', 'usb'],
      size: { w: 1 },
      status: 'keep',
    });
  });
});

describe('owner rules for layered records (C4-10; design:D16)', () => {
  const pack = (): Mount => catalog({ 'tasks.json': doc('tasks', { pack: { text: 'Pack' } }) });

  it('a user layer naming itself as owner of a catalog-owned merge record: owner-mismatch', async () => {
    const res = await loadFail({
      builtin: BUILTIN,
      mounts: [pack(), demo({ 'tasks.json': doc('tasks', { pack: { owner: '~demo', n: 1 } }) })],
    });
    expect(res.errors).toContainEqual(
      expect.objectContaining({
        check: 'load',
        code: 'owner-mismatch',
        file: '~demo/tasks.json',
        path: '/pack/owner',
      }),
    );
  });

  it('a user layer naming the catalog as owner loads, catalog-owned', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [pack(), demo({ 'tasks.json': doc('tasks', { pack: { owner: 'catalog', n: 1 } }) })],
    });
    expect(res.collections['tasks']?.['pack']).toEqual({ text: 'Pack', owner: 'catalog', n: 1 });
    expect(res.owners['tasks']?.['pack']).toBe('catalog');
  });
});

describe('a record with one layer is stored verbatim (C4-10)', () => {
  it('a user-only merge record keeps its operator keys and nulls as written', async () => {
    const record = { text: 'Charge', 'tags+': ['power'], due: null, 'steps@': [] };
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [
        catalog({ 'tasks.json': doc('tasks', { pack: { text: 'Pack' } }) }),
        demo({ 'tasks.json': doc('tasks', { charge: record }) }),
      ],
    });
    expect(res.collections['tasks']?.['charge']).toEqual(record);
    expect(res.owners['tasks']?.['charge']).toBe('~demo');
  });

  it('a catalog-only record with a null field keeps it', async () => {
    const res = await loadOk({
      builtin: BUILTIN,
      mounts: [catalog({ 'tasks.json': doc('tasks', { pack: { text: 'Pack', due: null } }) })],
    });
    expect(res.collections['tasks']?.['pack']).toEqual({ text: 'Pack', due: null });
  });
});
