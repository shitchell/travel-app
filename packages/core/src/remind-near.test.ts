/**
 * The Task's location half, `remind_near` (chunk 48, plan-v0.2 C27; DESIGN-v25 §14.1 "What a
 * reminder is", "How the location half fires", §5.2 the Task schema; residue R7-01: the field name
 * is L0's decision, recorded as a Decision by the implementer).
 *
 * `remind_near` is an optional Task field holding exactly one key:
 *   {"location": <Location id>} | {"activity": <Activity id>} | {"geo": {lat, lon, radius_m}}
 * `where` keeps its meaning (zone and relevance) and never makes a reminder location-gated.
 *
 * The API this file pins:
 *
 *   remindTarget(load: LoadOk, near: unknown, opts?: { settings?: Record<string, unknown> })
 *     : { lat: number; lon: number; radius_m: number } | null
 *
 * The radius is `geo.radius_m` for the `geo` form; for a Location or Activity it is that record's
 * own `geo.radius_m`, else `checkin.max_accuracy_m` (default 100), the same rule C25a's check-in
 * detection uses (`checkin.ts` `detect`: `candidate.geo.radius_m ?? maxAcc`). An unknown id, a
 * record with no `geo`, or a malformed value is `null`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as core from './index.js';
import { findDanglingRefs, load, memorySource, validateDocuments } from './index.js';
import type { DataDocument, LoadOk, SchemaFile } from './index.js';

type Obj = Record<string, unknown>;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel: string): Obj => JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as Obj;

function exported(name: string): (...args: unknown[]) => unknown {
  const fn = (core as unknown as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`@trip/core does not export ${name} yet`);
  return fn as (...args: unknown[]) => unknown;
}

function schemas(): SchemaFile[] {
  const dir = join(ROOT, 'schema');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => ({ file, schema: readJson(`schema/${file}`) }));
}

const TRIP = '2026-11-harbor-visit';
const TASK_PATH = `/${TRIP}/tasks/0/remind_near`;

const tripWith = (tasks: unknown[]): Record<string, DataDocument> => ({
  [`trips/${TRIP}.json`]: {
    ok: true,
    value: {
      $schema: 'urn:trip:schema:trips',
      [TRIP]: { start: '2026-11-06', end: '2026-11-08', tasks },
    },
  },
});

const taskNear = (near: unknown): Record<string, DataDocument> =>
  tripWith([{ id: 'sim', text: 'Buy a SIM', remind_near: near }]);

describe('remind_near in the Task schema: the three one-key forms', () => {
  it.each([
    ['a Location id', { location: 'example.market' }],
    ['an Activity id', { activity: 'demo.deck' }],
    ['a geo with lat, lon and radius_m', { geo: { lat: 20, lon: 20, radius_m: 300 } }],
  ])('%s is accepted', (_what, near) => {
    expect(validateDocuments(schemas(), taskNear(near)).errors).toEqual([]);
  });

  it('a Task with remind_near, due and where together is accepted', () => {
    const docs = tripWith([
      {
        id: 'deck',
        due: '2026-11-07T18:00',
        where: ['example.harbor'],
        remind_near: { activity: 'demo.deck' },
      },
    ]);
    expect(validateDocuments(schemas(), docs).errors).toEqual([]);
  });
});

describe('remind_near in the Task schema: malformed values are data errors', () => {
  it.each([
    ['two keys (location and activity)', { location: 'example.market', activity: 'demo.deck' }],
    ['an empty object', {}],
    ['a geo missing radius_m', { geo: { lat: 20, lon: 20 } }],
    ['a geo with a negative radius_m', { geo: { lat: 20, lon: 20, radius_m: -5 } }],
    ['a geo missing lat', { geo: { lon: 20, radius_m: 300 } }],
    ['an unknown key', { place: 'example.market' }],
    ['a bare string instead of an object', 'example.market'],
    ['a location that is not a string', { location: 42 }],
  ])('%s is rejected at the remind_near path', (_what, near) => {
    const { errors } = validateDocuments(schemas(), taskNear(near));
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(e).toMatchObject({ check: 'data' });
    expect(errors.some((e) => e.path.startsWith(TASK_PATH))).toBe(true);
  });
});

const catalog = {
  'locations.json': {
    $schema: 'urn:trip:schema:locations',
    'example.harbor': { name: 'Harbor', tz: 'Asia/Kolkata', geo: { lat: 10, lon: -40 } },
    'example.market': {
      name: 'Market',
      tz: 'Asia/Kolkata',
      geo: { lat: 20, lon: 20, radius_m: 300 },
    },
    'example.nogeo': { name: 'Somewhere', tz: 'Asia/Kolkata' },
  },
  'activities.json': {
    $schema: 'urn:trip:schema:activities',
    'demo.deck': { name: 'Sunset deck', geo: { lat: 10.012, lon: -40 } },
  },
};

async function loadTasks(tasks: unknown[]): Promise<LoadOk> {
  const res = await load({
    builtin: readJson('defaults/manifest.json'),
    mounts: [
      { root: '/catalog', source: memorySource(catalog) },
      {
        root: '/~demo',
        source: memorySource({
          [`trips/${TRIP}.json`]: {
            $schema: 'urn:trip:schema:trips',
            [TRIP]: { name: 'Harbor visit', start: '2026-11-06', end: '2026-11-08', tasks },
          },
        }),
      },
    ],
  });
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
  return res;
}

describe('findDanglingRefs over remind_near', () => {
  it('flags a remind_near naming an unknown Location and an unknown Activity', async () => {
    const res = await loadTasks([
      { id: 'a', text: 'A', remind_near: { location: 'example.nowhere' } },
      { id: 'b', text: 'B', remind_near: { activity: 'demo.nothing' } },
    ]);
    const found = findDanglingRefs(res, schemas(), res.manifest);
    const paths = found.filter((f) => f.code === 'dangling-ref').map((f) => f.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        `/${TRIP}/tasks/0/remind_near/location`,
        `/${TRIP}/tasks/1/remind_near/activity`,
      ]),
    );
  });

  it('flags nothing for a remind_near naming a known Location, a known Activity or a geo', async () => {
    const res = await loadTasks([
      { id: 'a', text: 'A', remind_near: { location: 'example.market' } },
      { id: 'b', text: 'B', remind_near: { activity: 'demo.deck' } },
      { id: 'c', text: 'C', remind_near: { geo: { lat: 1, lon: 2, radius_m: 50 } } },
    ]);
    const found = findDanglingRefs(res, schemas(), res.manifest);
    expect(found.filter((f) => f.path.includes('remind_near'))).toEqual([]);
  });
});

describe('remindTarget: where a location half points, with its radius', () => {
  let loaded: LoadOk;
  beforeAll(async () => {
    loaded = await loadTasks([]);
  });
  const target = (near: unknown, settings?: Obj): unknown =>
    exported('remindTarget')(loaded, near, settings === undefined ? {} : { settings });

  it('a geo is its own lat, lon and radius_m', () => {
    expect(target({ geo: { lat: 1.5, lon: -2.5, radius_m: 75 } })).toEqual({
      lat: 1.5,
      lon: -2.5,
      radius_m: 75,
    });
  });

  it('a Location with its own radius_m uses that radius', () => {
    expect(target({ location: 'example.market' })).toEqual({ lat: 20, lon: 20, radius_m: 300 });
  });

  it('a Location without a radius uses checkin.max_accuracy_m, default 100', () => {
    expect(target({ location: 'example.harbor' })).toEqual({ lat: 10, lon: -40, radius_m: 100 });
  });

  it('a Location without a radius follows a resolved checkin.max_accuracy_m', () => {
    expect(target({ location: 'example.harbor' }, { 'checkin.max_accuracy_m': 250 })).toEqual({
      lat: 10,
      lon: -40,
      radius_m: 250,
    });
  });

  it("a Location's own radius_m wins over checkin.max_accuracy_m", () => {
    expect(target({ location: 'example.market' }, { 'checkin.max_accuracy_m': 900 })).toEqual({
      lat: 20,
      lon: 20,
      radius_m: 300,
    });
  });

  it('an Activity uses its geo, with checkin.max_accuracy_m as the radius', () => {
    expect(target({ activity: 'demo.deck' })).toEqual({ lat: 10.012, lon: -40, radius_m: 100 });
  });

  it.each([
    ['an unknown Location', { location: 'example.nowhere' }],
    ['an unknown Activity', { activity: 'demo.nothing' }],
    ['a Location with no geo', { location: 'example.nogeo' }],
    ['no location half', undefined],
    ['a malformed value', 'example.harbor'],
  ])('%s is null', (_what, near) => {
    expect(target(near)).toBeNull();
  });
});
