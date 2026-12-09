/**
 * CR2-1: rating tables are one record per file (residue C8-11; DESIGN §4.1, §13.1; design:D1,
 * design:D99).
 *
 * A registration may set `"recordPerFile": true`: each file its glob matches is one record, the ID
 * is the file name's stem (the `*` part), the value is the file's content without `$schema`, and
 * `idPattern`, when set, applies to that ID. The built-in `ratings` registration sets it, so
 * `collections.ratings` is `{usage: {<trip>: …}, importance: {<trip>: …}}` and two dimension files
 * holding the same trip no longer fail with `duplicate-id`. node:fs reads the repo's own manifest
 * and schema here, in the test only.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { load, memorySource } from './index.js';
import { validateDocuments } from './validator.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

interface Manifest {
  collections: Record<string, Record<string, unknown>>;
}
const builtin = (): Manifest => readJson(join(ROOT, 'defaults', 'manifest.json')) as Manifest;
const manifestSchema = (): unknown => readJson(join(ROOT, 'schema', 'manifest.json'));

const DOT = '^[a-z0-9]+(-[a-z0-9]+)*(\\.[a-z0-9]+(-[a-z0-9]+)*)*$';
const RATINGS = 'urn:trip:schema:ratings';
const TRIP = '2026-11-upcoming';

/** One rating leaf: trip → role → model → instance → {v}. */
const leaf = (v: number): Record<string, unknown> => ({
  'example.lamp': { 'example.lamp.basic': { _: { v } } },
});

const demoMount = (files: Record<string, unknown>) => ({
  root: '/~demo',
  source: memorySource(files),
});

/** The u and i ratings of one trip, plus the dimensions file. */
const ratingFiles = (): Record<string, unknown> => ({
  'ratings/dimensions.json': {
    $schema: 'urn:trip:schema:rating-dimensions',
    usage: { label: 'Usage' },
    importance: { label: 'Importance' },
  },
  'ratings/usage.json': { $schema: RATINGS, [TRIP]: leaf(2) },
  'ratings/importance.json': { $schema: RATINGS, [TRIP]: leaf(4) },
});

describe('the built-in ratings registration is one record per file (C8-11)', () => {
  it('defaults/manifest.json sets recordPerFile: true on ratings', () => {
    expect(builtin().collections['ratings']?.['recordPerFile']).toBe(true);
  });

  it('rating-dimensions does not set it (a dimensions file is a table of dimensions)', () => {
    expect(builtin().collections['rating-dimensions']?.['recordPerFile']).not.toBe(true);
  });

  it('u and i for one trip load ok: no duplicate-id', async () => {
    const res = await load({ builtin: builtin(), mounts: [demoMount(ratingFiles())] });
    expect(res.ok, JSON.stringify(res)).toBe(true);
  });

  it('collections.ratings is keyed by dimension, each value its file without $schema', async () => {
    const res = await load({ builtin: builtin(), mounts: [demoMount(ratingFiles())] });
    if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
    expect(res.collections['ratings']).toEqual({
      usage: { [TRIP]: leaf(2) },
      importance: { [TRIP]: leaf(4) },
    });
  });

  it('ratings/dimensions.json stays rating-dimensions, not a ratings record', async () => {
    const res = await load({ builtin: builtin(), mounts: [demoMount(ratingFiles())] });
    if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
    expect(Object.keys(res.collections['rating-dimensions'] ?? {}).sort()).toEqual([
      'importance',
      'usage',
    ]);
    expect(Object.keys(res.collections['ratings'] ?? {})).not.toContain('dimensions');
  });

  it('one dimension file alone: ratings is {usage: {...}}', async () => {
    const res = await load({
      builtin: builtin(),
      mounts: [demoMount({ 'ratings/usage.json': { $schema: RATINGS, [TRIP]: leaf(3) } })],
    });
    if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
    expect(res.collections['ratings']).toEqual({ usage: { [TRIP]: leaf(3) } });
  });
});

describe('recordPerFile is generic: any registration may set it (C8-11; P10)', () => {
  const manifest = (idPattern?: string) => ({
    $schema: 'urn:trip:schema:manifest',
    schema: 1,
    collections: {
      gadgets: {
        paths: ['gadgets/*.json'],
        schema: 'urn:trip:schema:gadgets',
        roots: ['user'],
        recordPerFile: true,
        ...(idPattern === undefined ? {} : { idPattern }),
      },
    },
  });
  const gadget = (extra: Record<string, unknown>) => ({
    $schema: 'urn:trip:schema:gadgets',
    color: 'red',
    ...extra,
  });

  it('each file is one record keyed by its stem', async () => {
    const res = await load({
      builtin: manifest(),
      mounts: [
        demoMount({
          'gadgets/lamp.json': gadget({ size: 's' }),
          'gadgets/stove.json': gadget({ size: 'l' }),
        }),
      ],
    });
    if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
    expect(res.collections['gadgets']).toEqual({
      lamp: { color: 'red', size: 's' },
      stove: { color: 'red', size: 'l' },
    });
  });

  it('a stem matching idPattern loads as that record', async () => {
    const res = await load({
      builtin: manifest(DOT),
      mounts: [demoMount({ 'gadgets/lamp-small.json': gadget({}) })],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.collections['gadgets']).toEqual({ 'lamp-small': { color: 'red' } });
  });

  it('a stem failing idPattern is a bad-id load error on that file', async () => {
    const res = await load({
      builtin: manifest(DOT),
      mounts: [demoMount({ 'gadgets/Bad_Name.json': gadget({}) })],
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const f = res.errors.find((e) => e.code === 'bad-id');
    expect(f, JSON.stringify(res.errors)).toBeDefined();
    expect(f?.check).toBe('load');
    expect(f?.file).toBe('~demo/gadgets/Bad_Name.json');
    expect(f?.message).toContain('Bad_Name');
  });

  it("idPattern applies to the stem, not the file's keys", async () => {
    // The keys (color, Size_Key) would fail DOT; the stem passes, so the load is ok.
    const res = await load({
      builtin: manifest(DOT),
      mounts: [demoMount({ 'gadgets/lamp.json': gadget({ Size_Key: 's' }) })],
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.collections['gadgets']).toEqual({ lamp: { color: 'red', Size_Key: 's' } });
  });
});

describe('schema/manifest.json takes recordPerFile (C8-11)', () => {
  const check = (recordPerFile: unknown): unknown[] =>
    validateDocuments([{ file: 'manifest.json', schema: manifestSchema() }], {
      'travel.json': {
        ok: true,
        value: {
          $schema: 'urn:trip:schema:manifest',
          schema: 1,
          collections: {
            gadgets: {
              paths: ['gadgets/*.json'],
              schema: 'urn:trip:schema:gadgets',
              roots: ['user'],
              recordPerFile,
            },
          },
        },
      },
    }).errors;

  it('declares recordPerFile as a boolean property of a registration', () => {
    const schema = manifestSchema() as {
      $defs: { collection: { properties: Record<string, { type?: unknown }> } };
    };
    expect(schema.$defs.collection.properties['recordPerFile']?.type).toBe('boolean');
  });

  it('accepts recordPerFile: true', () => {
    expect(check(true)).toEqual([]);
  });

  it('accepts recordPerFile: false', () => {
    expect(check(false)).toEqual([]);
  });

  it('rejects a non-boolean recordPerFile', () => {
    expect(check('yes').length).toBeGreaterThan(0);
    expect(check(1).length).toBeGreaterThan(0);
  });

  it('accepts the built-in manifest with recordPerFile on ratings', () => {
    const errors = validateDocuments([{ file: 'manifest.json', schema: manifestSchema() }], {
      'manifest.json': { ok: true, value: builtin() },
    }).errors;
    expect(errors).toEqual([]);
    expect(builtin().collections['ratings']?.['recordPerFile']).toBe(true);
  });
});
