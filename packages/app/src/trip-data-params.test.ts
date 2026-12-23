/**
 * C23a S8 (residue C23b-07): the app feeds View params into Views (spec
 * `.ai/reports/43-settings-pages-spec.md` S8; DESIGN §15.5 "Scorers and Views own their
 * parameters"; design:D146, design:D159).
 *
 * `tripPage` takes the current settings stack as `stack`, and its `view(name)` evaluates the View
 * with `params: paramValues(stack, 'view', name, view.params)`, so a user-level
 * `view.<name>.<param>` changes the evaluated rows. The stack's registry is the param-extended one
 * (`withParamSettings`, S1).
 */
import { buildSettingsStack, loadPlugins, withParamSettings } from '@trip/core';
import type { LoadOk, SettingsStack, ViewResult } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import { tripPage } from './trip-data.js';
import { loadFiles } from './view.js';

type Obj = Record<string, unknown>;
const USER = '~demo';
const TRIP = '2026-11-pack';

/** One numeric param in the `where`: rows with at least `min_qty` items. */
const VIEWS: Obj = {
  heavy: {
    source: 'loadout',
    where: 'row.qty >= params.min_qty',
    params: { min_qty: { default: 1, min: 1, max: 5 } },
  },
};

const FILES: Obj = {
  'travel.json': { $schema: 'urn:trip:schema:manifest', schema: 1 },
  'catalog/users.json': { $schema: 'urn:trip:schema:users', [USER]: { name: 'Demo' } },
  'catalog/roles.json': {
    $schema: 'urn:trip:schema:roles',
    'bag.daypack': { name: 'Daypack', category: 'Bag' },
    'clothing.sock': { name: 'Sock', category: 'Clothing' },
  },
  [`${USER}/kits.json`]: {
    $schema: 'urn:trip:schema:kits',
    carry: {
      name: 'Carry',
      items: [{ role: 'bag.daypack' }, { role: 'clothing.sock', qty: 3 }],
    },
  },
  [`${USER}/trips/${TRIP}.json`]: {
    $schema: 'urn:trip:schema:trips',
    [TRIP]: { name: 'Pack trip', start: '2026-11-06', end: '2026-11-08', kits: ['carry'] },
  },
};

const registry = () =>
  withParamSettings(loadPlugins([{ name: 'core-plugins', register: corePlugins }]).settings, {
    view: VIEWS,
  });

const stackWith = (user: Obj): SettingsStack =>
  buildSettingsStack({ registry: registry(), levels: { user } });

async function loaded(): Promise<LoadOk> {
  const res = await loadFiles(FILES, USER);
  if (!res.ok) throw new Error(`fixture did not load: ${JSON.stringify(res.errors)}`);
  return res;
}

async function heavyRoles(stack: SettingsStack): Promise<unknown[]> {
  const page = tripPage({
    loaded: await loaded(),
    files: FILES,
    user: USER,
    views: VIEWS,
    id: TRIP,
    nowMs: Date.parse('2026-11-01T00:00:00Z'),
    deviceZone: 'UTC',
    stack,
  });
  if (page === undefined) throw new Error('no trip page');
  const result: ViewResult = page.view('heavy');
  if (!result.ok) throw new Error(`view failed: ${JSON.stringify(result.error)}`);
  return result.sections.flatMap((s) => s.items.map((row) => row['role'])).sort();
}

describe("S8: tripPage's view() passes the View's params from the settings stack", () => {
  it("with no user value the param's default applies (every row has qty >= 1)", async () => {
    expect(await heavyRoles(stackWith({}))).toEqual(['bag.daypack', 'clothing.sock']);
  });

  it('a user-level view.<name>.<param> changes the evaluated rows', async () => {
    expect(await heavyRoles(stackWith({ 'view.heavy.min_qty': 2 }))).toEqual(['clothing.sock']);
  });

  it('a user value above every row leaves none', async () => {
    expect(await heavyRoles(stackWith({ 'view.heavy.min_qty': 5 }))).toEqual([]);
  });
});
