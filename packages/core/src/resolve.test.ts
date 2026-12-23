/**
 * The resolver's review round-1 fixes (test-results/c6/contract.md "Pinned details"; residue
 * C6-03..C6-09). Each case builds a small data set in memory, loads it under
 * `defaults/manifest.json` and resolves it with `defaults/tasks.json` as the built-in templates,
 * then asserts on the `ResolvedTrip` or on `findResolveFindings`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  findResolveFindings,
  load,
  memorySource,
  resolveTrip,
  resolveTrips,
  tripTimeContext,
} from './index.js';
import type { LoadOk, ResolvedTrip } from './index.js';
import type { Finding } from './validator.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const readJson = (rel: string): unknown =>
  JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as unknown;

const TRIP = '2026-07-metro-trip';
const TRIP_FILE = `~demo/trips/${TRIP}.json`;
const NOW = Date.parse('2026-07-01T00:00:00Z');

type Records = Record<string, unknown>;
type Catalog = Record<string, Records>;
interface Data {
  catalog?: Catalog;
  trip: Records;
}

const BASE_LOCATIONS: Records = {
  metro: { name: 'Metro', kind: 'city', country: 'JP', tz: 'Asia/Tokyo' },
};

function builtinTasks(): Records {
  const doc = readJson('defaults/tasks.json') as Records;
  return Object.fromEntries(Object.entries(doc).filter(([k]) => k !== '$schema'));
}

async function loadData(data: Data): Promise<LoadOk> {
  const collections: Record<string, Records> = { locations: BASE_LOCATIONS, ...data.catalog };
  const catalog = Object.fromEntries(
    Object.entries(collections).map(([name, records]) => [
      `${name}.json`,
      { $schema: `urn:trip:schema:${name}`, ...records },
    ]),
  );
  const trip = {
    name: 'Metro trip',
    start: '2026-07-10',
    end: '2026-07-14',
    legs: [{ location: 'metro', from: '2026-07-10', to: '2026-07-14' }],
    ...data.trip,
  };
  const res = await load({
    builtin: readJson('defaults/manifest.json'),
    mounts: [
      { root: '/catalog', source: memorySource(catalog) },
      {
        root: '/~demo',
        source: memorySource({
          [`trips/${TRIP}.json`]: { $schema: 'urn:trip:schema:trips', [TRIP]: trip },
        }),
      },
    ],
  });
  if (!res.ok) throw new Error(`load failed: ${JSON.stringify(res)}`);
  return res;
}

const input = (l: LoadOk) => ({
  load: l,
  nowMs: NOW,
  deviceZone: 'UTC',
  builtinTasks: builtinTasks(),
});

async function resolve(data: Data): Promise<ResolvedTrip> {
  return resolveTrip(input(await loadData(data)), TRIP);
}

const codes = (list: readonly Finding[]): (string | undefined)[] => list.map((f) => f.code);
const at = (list: readonly Finding[], code: string): { file: string; path: string }[] =>
  list.filter((f) => f.code === code).map((f) => ({ file: f.file, path: f.path }));
const ids = (r: ResolvedTrip): string[] => r.derived.tasks.map((t) => t.id);
const taskById = (r: ResolvedTrip, id: string) => r.derived.tasks.find((t) => t.id === id);

const RINSE: Catalog = {
  roles: { rinse: { name: 'Rinse bottle' }, 'lens.solution': { name: 'Lens solution' } },
  kits: { base: { name: 'Base', items: ['rinse'] } },
  tasks: {
    'refill.rinse': { text: 'Refill the rinse bottle' },
    'restock.lens.solution': { text: 'Buy lens solution' },
  },
  relations: {
    'triggers.rinse-refill': {
      type: 'triggers',
      from: { role: 'rinse' },
      to: { task: 'refill.rinse' },
    },
    'consumes.rinse-solution': {
      type: 'consumes',
      from: { role: 'rinse' },
      to: { role: 'lens.solution' },
    },
  },
};

describe('SF1: an id-only entry over an inserted Task is not a task-id-clash', () => {
  it('amends a triggered Task by id alone', async () => {
    const r = await resolve({
      catalog: RINSE,
      trip: { kits: ['base'], tasks: [{ id: 'refill.rinse', amends: true, text: 'Refill it' }] },
    });
    expect(codes(r.findings.errors)).toEqual([]);
    expect(taskById(r, 'refill.rinse')).toMatchObject({
      source: 'triggered',
      amended: true,
      text: 'Refill it',
    });
  });

  it('switches off a restock Task by id alone when its per-role template exists', async () => {
    const r = await resolve({
      catalog: RINSE,
      trip: { kits: ['base'], tasks: [{ id: 'restock.lens.solution', amends: true, off: true }] },
    });
    expect(codes(r.findings.errors)).toEqual([]);
    expect(ids(r)).toEqual(['refill.rinse']);
    expect(r.explain.tasksOff).toEqual([
      { id: 'restock.lens.solution', by: ['consumes.rinse-solution'] },
    ]);
  });

  it('lists a triggered Task by id alone', async () => {
    const r = await resolve({
      catalog: RINSE,
      trip: { kits: ['base'], tasks: [{ id: 'refill.rinse' }] },
    });
    expect(codes(r.findings.errors)).toEqual([]);
    expect(taskById(r, 'refill.rinse')).toMatchObject({ source: 'triggered', listed: true });
  });

  it('still flags an id naming another template when nothing is inserted under it', async () => {
    const r = await resolve({
      catalog: RINSE,
      trip: { tasks: [{ id: 'refill.rinse', text: 'x' }] },
    });
    expect(at(r.findings.errors, 'task-id-clash')).toEqual([
      { file: TRIP_FILE, path: `/${TRIP}/tasks/0` },
    ]);
  });
});

describe('CR1: a relation-form one_of naming its own kit is a kit-cycle', () => {
  it('reports kit-cycle at the one_of item and resolves the rest', async () => {
    const r = await resolve({
      catalog: {
        roles: { x: { name: 'X' } },
        kits: { k: { name: 'K', items: [{ one_of: { relation: 'alt.k' } }] } },
        relations: { 'alt.k': { type: 'alternatives', a: { kit: 'k' }, b: { role: 'x' } } },
      },
      trip: { kits: ['k'] },
    });
    expect(at(r.findings.errors, 'kit-cycle')).toEqual([
      { file: 'catalog/kits.json', path: '/k/items/0' },
    ]);
  });
});

describe('CR2: a template-only Task in tasks+ over presets', () => {
  const catalog: Catalog = {
    ...RINSE,
    presets: { base: { kits: ['base'], tasks: [{ template: 'refill.rinse' }] } },
  };

  it('merges with the id defaulted to the template, keeping the presets', async () => {
    const r = await resolve({
      catalog,
      trip: { presets: ['base'], 'tasks+': [{ template: 'restock.lens.solution' }] },
    });
    expect(r.findings.errors).toEqual([]);
    expect(r.explain.layers).toEqual(['preset:base', 'trip']);
    expect(r.trip['kits']).toEqual(['base']);
    expect(r.trip['tasks']).toEqual([
      { id: 'refill.rinse', template: 'refill.rinse' },
      { id: 'restock.lens.solution', template: 'restock.lens.solution' },
    ]);
    expect(ids(r)).toEqual(['refill.rinse', 'restock.lens.solution']);
  });

  it('on a merge error keeps the clean presets, and the trip has no operator keys', async () => {
    const r = await resolve({
      catalog,
      trip: { presets: ['base'], 'legs+': [{ note: 'no identity' }] },
    });
    expect(codes(r.findings.errors)).toContain('no-identity');
    expect(r.trip['kits']).toEqual(['base']);
    expect(r.trip['name']).toBe('Metro trip');
    expect(Object.keys(r.trip).filter((k) => /^[+]|[-+=*@]$/.test(k))).toEqual([]);
  });
});

describe('CR3: off wins for a triggered id, whatever the order', () => {
  const listing = { template: 'refill.rinse' };
  const off = { template: 'refill.rinse', amends: true, off: true };
  it.each([
    ['listing first', [listing, off]],
    ['off first', [off, listing]],
    ['off twice', [off, off]],
  ])('%s', async (_name, tasks) => {
    const r = await resolve({ catalog: RINSE, trip: { kits: ['base'], tasks } });
    expect(ids(r)).not.toContain('refill.rinse');
    expect(r.explain.tasksOff).toEqual([{ id: 'refill.rinse', by: ['triggers.rinse-refill'] }]);
    expect(codes(r.findings.warnings)).not.toContain('amends-untriggered');
  });
});

describe('CR4: a list endpoint inserts every entity', () => {
  it('triggers to a list inserts each Task; consumes to a list each restock Task', async () => {
    const r = await resolve({
      catalog: {
        roles: { phone: { name: 'Phone' }, a: { name: 'A' }, b: { name: 'B' } },
        kits: { base: { name: 'Base', items: ['phone'] } },
        tasks: { 'buy.sim': { text: 'Buy a SIM' }, 'exchange.cash': { text: 'Exchange cash' } },
        relations: {
          'triggers.abroad': {
            type: 'triggers',
            from: { role: 'phone' },
            to: [{ task: 'buy.sim' }, { task: 'exchange.cash' }],
          },
          'consumes.phone': {
            type: 'consumes',
            from: { role: 'phone' },
            to: [{ role: 'a' }, { role: 'b' }],
          },
        },
      },
      trip: { kits: ['base'] },
    });
    expect(ids(r)).toEqual(['buy.sim', 'exchange.cash', 'restock.a', 'restock.b']);
    expect(taskById(r, 'exchange.cash')?.by).toEqual(['triggers.abroad']);
    expect(taskById(r, 'restock.b')).toMatchObject({ source: 'restock', text: 'Restock B' });
    expect(r.findings.warnings).toEqual([]);
  });
});

describe('CR5: a zone Intl rejects never escapes as an exception', () => {
  const catalog: Catalog = {
    locations: { metro: { name: 'Metro', kind: 'city', country: 'JP', tz: 'Example/Nowhere' } },
  };
  const trip = {
    tasks: [
      { id: 'stretch', text: 'Stretch', repeat: 'FREQ=DAILY;UNTIL=20260714T150000Z' },
      { id: 'buy', text: 'Buy', where: ['metro'], due: '2026-07-11T09:00' },
      { id: 'odd', text: 'Odd', due: '2026-02-30' },
    ],
  };

  it('resolves, with due-unreadable for the literal due in that zone', async () => {
    const l = await loadData({ catalog, trip });
    const r = resolveTrips(input(l))[TRIP];
    expect(r).toBeDefined();
    if (r === undefined) return;
    expect(taskById(r, 'buy')?.due).toBeNull();
    expect(at(r.findings.errors, 'due-unreadable')).toEqual([
      { file: TRIP_FILE, path: `/${TRIP}/tasks/1/due` },
    ]);
  });

  it('findResolveFindings reports unknown-zone at the location, and the impossible day once', async () => {
    const l = await loadData({ catalog, trip });
    const out = findResolveFindings(input(l));
    expect(at(out.errors, 'unknown-zone')).toEqual([
      { file: 'catalog/locations.json', path: '/metro/tz' },
    ]);
    expect(out.errors.find((f) => f.code === 'unknown-zone')?.check).toBe('resolve');
    expect(at(out.errors, 'impossible-date')).toEqual([
      { file: TRIP_FILE, path: `/${TRIP}/tasks/2/due` },
    ]);
    expect(at(out.errors, 'due-unreadable')).toEqual([
      { file: TRIP_FILE, path: `/${TRIP}/tasks/1/due` },
    ]);
  });

  it('turns an unexpected exception into one resolve/internal error', async () => {
    const l = await loadData({ trip: {} });
    const raw = l.collections['trips']?.[TRIP] as Records;
    Object.defineProperty(raw, 'kits', {
      enumerable: true,
      get: () => {
        throw new Error('boom');
      },
    });
    const r = resolveTrip(input(l), TRIP);
    expect(r.findings.errors.map((f) => [f.check, f.code, f.file, f.path])).toEqual([
      ['resolve', 'internal', TRIP_FILE, `/${TRIP}`],
    ]);
    expect(r.findings.errors[0]?.message).toContain('boom');
  });
});

describe('CR6: one id listed twice', () => {
  it('is task-duplicate-id at the second entry, merged into one Task', async () => {
    const r = await resolve({
      trip: {
        tasks: [
          { id: 'x', text: 'A', priority: 1 },
          { id: 'x', text: 'B' },
        ],
      },
    });
    expect(ids(r)).toEqual(['x']);
    expect(taskById(r, 'x')).toMatchObject({ text: 'B', priority: 1 });
    expect(at(r.findings.errors, 'task-duplicate-id')).toEqual([
      { file: TRIP_FILE, path: `/${TRIP}/tasks/1` },
    ]);
  });

  it('a triggered id listed twice appears once', async () => {
    const r = await resolve({
      catalog: RINSE,
      trip: { kits: ['base'], tasks: [{ id: 'refill.rinse' }, { id: 'refill.rinse', text: 'B' }] },
    });
    expect(ids(r).filter((id) => id === 'refill.rinse')).toHaveLength(1);
    expect(taskById(r, 'refill.rinse')?.text).toBe('B');
    expect(codes(r.findings.errors)).toEqual(['task-duplicate-id']);
  });
});

describe('CR7: a one_of nested in a one_of gets its own at', () => {
  it('labels the nested choice <parent at>:<label>/<index>', async () => {
    const r = await resolve({
      catalog: {
        roles: { a: { name: 'A' }, b: { name: 'B' }, c: { name: 'C' } },
        kits: { power: { name: 'Power', items: [{ one_of: [{ one_of: ['a', 'b'] }, 'c'] }] } },
      },
      trip: { kits: ['power'] },
    });
    expect(r.explain.oneOf.map((p) => p.at).sort()).toEqual(['power#0', 'power#0:0/0']);
    expect(r.derived.loadout).toEqual([
      { role: 'a', qty: 1, via: [{ kits: ['power'], oneOf: 'power#0:0/0:0' }] },
    ]);
    expect(r.explain.excluded).toContainEqual({
      kits: ['power'],
      item: 'b',
      reason: 'one_of',
      oneOf: 'power#0:0/0:1',
    });
  });
});

const ALT_KIT: Records = { k: { name: 'K', items: [{ one_of: { relation: 'alt' } }] } };

describe('CR8: a relation-form entity with qty 0 is excluded', () => {
  it('is qty-0 and triggers nothing', async () => {
    const r = await resolve({
      catalog: {
        roles: { x: { name: 'X' }, y: { name: 'Y' } },
        kits: ALT_KIT,
        tasks: { 'use.x': { text: 'Use X' } },
        relations: {
          alt: { type: 'alternatives', a: { role: 'x', qty: 0 }, b: { role: 'y' } },
          'triggers.x': { type: 'triggers', from: { role: 'x' }, to: { task: 'use.x' } },
        },
      },
      trip: { kits: ['k'] },
    });
    expect(r.derived.loadout).toEqual([]);
    expect(r.derived.tasks).toEqual([]);
    expect(r.explain.excluded).toContainEqual({
      kits: ['k'],
      item: { role: 'x', qty: 0 },
      reason: 'qty-0',
      oneOf: 'k#0:a',
    });
  });
});

describe('CR9: a relation-form one_of with no options', () => {
  const pair = { a: { role: 'x' }, b: { role: 'y' } };
  it.each([
    ['a relation type without one-of-source', { type: 'pairs_with', ...pair }, undefined],
    ['no matching prefer labels', { type: 'alternatives', ...pair }, ['c']],
    ['prefer: []', { type: 'alternatives', ...pair }, []],
  ])('%s: one-of-empty, no pick', async (_name, alt, prefer) => {
    const oneOf = prefer === undefined ? { relation: 'alt' } : { relation: 'alt', prefer };
    const r = await resolve({
      catalog: {
        roles: { x: { name: 'X' }, y: { name: 'Y' } },
        kits: { k: { name: 'K', items: [{ one_of: oneOf }] } },
        relations: { alt },
      },
      trip: { kits: ['k'] },
    });
    expect(r.explain.oneOf).toEqual([]);
    expect(at(r.findings.warnings, 'one-of-empty')).toEqual([
      { file: 'catalog/kits.json', path: '/k/items/0' },
    ]);
  });
});

describe('CR10: a model with no roles', () => {
  it('as a requirement target or an option entity is model-no-roles at the relation', async () => {
    const r = await resolve({
      catalog: {
        roles: { laptop: { name: 'Laptop' }, y: { name: 'Y' } },
        models: { 'm.bare': { name: 'Bare' } },
        kits: { base: { name: 'Base', items: ['laptop'] }, ...ALT_KIT },
        relations: {
          req: { type: 'requires', from: { role: 'laptop' }, to: { model: 'm.bare' } },
          alt: { type: 'alternatives', a: { model: 'm.bare' }, b: { role: 'y' } },
        },
      },
      trip: { kits: ['base', 'k'] },
    });
    const found = at(r.findings.warnings, 'model-no-roles');
    expect(found).toContainEqual({ file: 'catalog/relations.json', path: '/req' });
    expect(found).toContainEqual({ file: 'catalog/relations.json', path: '/alt' });
  });
});

describe('SF4: a hard model Requirement over a packed role', () => {
  const catalog = (items: unknown[]): Catalog => ({
    roles: { laptop: { name: 'Laptop' }, reader: { name: 'Reader' } },
    models: {
      'generic.reader.usb': { name: 'USB reader', roles: ['reader'] },
      'other.reader': { name: 'Other reader', roles: ['reader'] },
    },
    kits: { base: { name: 'Base', items } },
    relations: {
      req: { type: 'requires', from: { role: 'laptop' }, to: { model: 'generic.reader.usb' } },
    },
  });

  it('adopts the model on an entry with none', async () => {
    const r = await resolve({ catalog: catalog(['laptop', 'reader']), trip: { kits: ['base'] } });
    expect(r.derived.loadout[1]).toEqual({
      role: 'reader',
      model: 'generic.reader.usb',
      qty: 1,
      via: [{ kits: ['base'] }, { requires: 'req' }],
    });
    expect(r.explain.requirements).toEqual([
      {
        relation: 'req',
        strength: 'hard',
        active: true,
        evaluated: true,
        met: true,
        autoIncluded: true,
      },
    ]);
  });

  it('a different model leaves it unmet with requires-model-conflict', async () => {
    const r = await resolve({
      catalog: catalog(['laptop', { role: 'reader', model: 'other.reader' }]),
      trip: { kits: ['base'] },
    });
    expect(r.derived.loadout[1]).toEqual({
      role: 'reader',
      model: 'other.reader',
      qty: 1,
      via: [{ kits: ['base'] }],
    });
    expect(r.explain.requirements[0]).toMatchObject({ met: false, autoIncluded: false });
    expect(at(r.findings.warnings, 'requires-model-conflict')).toEqual([
      { file: 'catalog/relations.json', path: '/req' },
    ]);
  });
});

// ---- review round 2 ----

/** A golden's catalog file as records, without `$schema`. */
function goldenRecords(golden: string, name: string): Records {
  const doc = readJson(`packages/core/goldens/resolve/${golden}/catalog/${name}.json`) as Records;
  return Object.fromEntries(Object.entries(doc).filter(([k]) => k !== '$schema'));
}

const ONE_OF: Catalog = {
  roles: goldenRecords('one-of', 'roles'),
  relations: goldenRecords('one-of', 'relations'),
};
const ONE_OF_KITS = goldenRecords('one-of', 'kits');

describe('SF2-1: a kit reached twice is flattened once, at its first reference', () => {
  const large = { kits: ['power'], oneOf: 'power#0:a' };

  it('listed directly and nested: one choice point, the later chain added as a via', async () => {
    const r = await resolve({
      catalog: {
        ...ONE_OF,
        kits: { ...ONE_OF_KITS, work: { name: 'Work', items: ['laptop', { kit: 'power' }] } },
      },
      trip: { kits: ['power', 'work'] },
    });
    expect(r.derived.loadout).toEqual([
      {
        role: 'power.bank.large',
        qty: 1,
        via: [large, { kits: ['work', 'power'], oneOf: 'power#0:a' }],
      },
      { role: 'power.wall', qty: 1, via: [{ kits: ['power'] }, { kits: ['work', 'power'] }] },
      { role: 'laptop', qty: 1, via: [{ kits: ['work'] }] },
    ]);
    expect(r.explain.oneOf).toEqual([
      {
        at: 'power#0',
        kits: ['power'],
        options: ['b', 'a'],
        unmet: { a: [], b: ['requires.laptop-large-bank'] },
        picked: 'a',
      },
    ]);
    expect(r.explain.excluded).toEqual([
      {
        kits: ['power'],
        item: { role: 'power.bank.small', qty: 2 },
        reason: 'one_of',
        oneOf: 'power#0:b',
      },
    ]);
    expect(r.findings).toEqual({ errors: [], warnings: [] });
  });

  it('nested under two parent kits: flattened under the first, the second adds vias', async () => {
    const r = await resolve({
      catalog: {
        ...ONE_OF,
        kits: {
          ...ONE_OF_KITS,
          day: { name: 'Day', items: [{ kit: 'power' }] },
          night: { name: 'Night', items: [{ kit: 'power' }, 'laptop'] },
        },
      },
      trip: { kits: ['day', 'night'] },
    });
    expect(r.explain.oneOf.map((p) => [p.at, p.kits, p.picked])).toEqual([
      ['power#0', ['day', 'power'], 'a'],
    ]);
    expect(r.derived.loadout.map((e) => [e.role, e.qty, e.via])).toEqual([
      [
        'power.bank.large',
        1,
        [
          { kits: ['day', 'power'], oneOf: 'power#0:a' },
          { kits: ['night', 'power'], oneOf: 'power#0:a' },
        ],
      ],
      ['power.wall', 1, [{ kits: ['day', 'power'] }, { kits: ['night', 'power'] }]],
      ['laptop', 1, [{ kits: ['night'] }]],
    ]);
    expect(r.explain.excluded).toHaveLength(1);
  });
});

describe('CR2-1: an amends entry is never a task-id-clash', () => {
  it('an untriggered amends by id alone gives only amends-untriggered', async () => {
    const r = await resolve({
      catalog: RINSE,
      trip: { tasks: [{ id: 'refill.rinse', amends: true, text: 'x' }] },
    });
    expect(r.findings.errors).toEqual([]);
    expect(at(r.findings.warnings, 'amends-untriggered')).toEqual([
      { file: TRIP_FILE, path: `/${TRIP}/tasks/0` },
    ]);
  });
});

describe('CR2-3: template-only anchors are given their id', () => {
  const catalog: Catalog = {
    tasks: { a: { text: 'A' }, b: { text: 'B' } },
    presets: { base: { tasks: [{ template: 'a' }, { template: 'b' }] } },
  };

  it('tasks@ with an after anchor written by template', async () => {
    const r = await resolve({
      catalog,
      trip: { presets: ['base'], 'tasks@': [{ template: 'a', after: { template: 'b' } }] },
    });
    expect(r.findings.errors).toEqual([]);
    expect(ids(r)).toEqual(['b', 'a']);
  });

  it('tasks* with a before anchor written by template', async () => {
    const r = await resolve({
      catalog,
      trip: {
        presets: ['base'],
        'tasks*': [{ template: 'b', text: 'B2', before: { template: 'a' } }],
      },
    });
    expect(r.findings.errors).toEqual([]);
    expect(ids(r)).toEqual(['b', 'a']);
    expect(taskById(r, 'b')?.text).toBe('B2');
  });
});

/** Every ordering of `list`. */
function permutations<T>(list: readonly T[]): T[][] {
  if (list.length <= 1) return [[...list]];
  return list.flatMap((x, i) =>
    permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest]),
  );
}

describe('CR2-4: findings do not depend on where an off sits', () => {
  const off = { template: 'refill.rinse', amends: true, off: true };
  const listing = { template: 'refill.rinse' };
  const sets: [string, Records[], string[]][] = [
    [
      'a listing with an unsupported repeat',
      [{ template: 'refill.rinse', repeat: 'FREQ=YEARLY' }, off],
      ['repeat-unsupported'],
    ],
    ['a listing twice', [listing, listing, off], ['task-duplicate-id']],
    [
      'an amends with a bad repeat and a listing',
      [{ id: 'refill.rinse', amends: true, repeat: 'COUNT=2' }, listing, off],
      ['repeat-unsupported'],
    ],
  ];
  it.each(sets)('%s', async (_name, entries, expected) => {
    for (const tasks of permutations(entries)) {
      const r = await resolve({ catalog: RINSE, trip: { kits: ['base'], tasks } });
      expect(codes(r.findings.errors).sort()).toEqual(expected);
      expect(ids(r)).not.toContain('refill.rinse');
      expect(r.explain.tasksOff).toEqual([{ id: 'refill.rinse', by: ['triggers.rinse-refill'] }]);
    }
  });
});

describe('CR2-5: findings that differ only by message are both kept', () => {
  it('a relation when and a target qty failing at one path', async () => {
    const r = await resolve({
      catalog: {
        roles: { laptop: { name: 'Laptop' }, bank: { name: 'Bank' } },
        kits: { base: { name: 'Base', items: ['laptop'] } },
        relations: {
          req: {
            type: 'requires',
            from: { role: 'laptop' },
            to: { role: 'bank', qty: "'many'" },
            when: '1',
          },
        },
      },
      trip: { kits: ['base'] },
    });
    expect(at(r.findings.errors, 'cel-eval')).toEqual([
      { file: 'catalog/relations.json', path: '/req' },
      { file: 'catalog/relations.json', path: '/req' },
    ]);
  });
});

describe("SF3: a UTC UNTIL is bounded in the zone of the Task's own where", () => {
  it('uses the where zone, and the trip zone without a where', async () => {
    const until = 'FREQ=DAILY;UNTIL=20260715T050000Z';
    const r = await resolve({
      catalog: {
        locations: {
          ...BASE_LOCATIONS,
          far: { name: 'Far', kind: 'city', country: 'US', tz: 'America/Los_Angeles' },
        },
      },
      trip: {
        tasks: [
          { id: 'here', text: 'Here', repeat: until },
          { id: 'there', text: 'There', where: ['far'], repeat: until },
        ],
      },
    });
    expect(at(r.findings.errors, 'repeat-until-after-trip')).toEqual([
      { file: TRIP_FILE, path: `/${TRIP}/tasks/0/repeat` },
    ]);
  });
});

describe('homeTz (chunk 46; design:D164): the zone chain step before the device zone', () => {
  // A trip with no Legs: its own times fall through to homeTz, then the device zone (UTC here).
  // UNTIL 05:00Z on the 15th is the 15th in UTC (after the trip) but the 14th in Los Angeles.
  const data: Data = {
    trip: {
      legs: [],
      tasks: [{ id: 'here', text: 'Here', repeat: 'FREQ=DAILY;UNTIL=20260715T050000Z' }],
    },
  };

  it('without homeTz the device zone reads the UNTIL', async () => {
    const r = resolveTrip(input(await loadData(data)), TRIP);
    expect(at(r.findings.errors, 'repeat-until-after-trip')).toHaveLength(1);
  });

  it('with homeTz the home zone reads it instead', async () => {
    const r = resolveTrip({ ...input(await loadData(data)), homeTz: 'America/Los_Angeles' }, TRIP);
    expect(at(r.findings.errors, 'repeat-until-after-trip')).toEqual([]);
  });

  it('tripTimeContext carries homeTz when given, and none otherwise', async () => {
    const l = await loadData(data);
    expect(tripTimeContext(l, TRIP, 'UTC', 'Asia/Tokyo').homeTz).toBe('Asia/Tokyo');
    expect(Object.hasOwn(tripTimeContext(l, TRIP, 'UTC'), 'homeTz')).toBe(false);
  });
});
