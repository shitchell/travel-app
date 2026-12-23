/**
 * The built-in `loadout` View reaches the plugin host through `register(api)` (DESIGN §10.1
 * "`registerDefaults(collection, records)` at the built-in level (views, …)", §21 phase 1;
 * design:D97, design:D38; plan v0.1 C14 part A; `.ai/c14-spec.md` GAP-7).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadPlugins } from '@trip/core';
import type { PluginApi } from '@trip/core';
import { register } from './index.js';

type Obj = Record<string, unknown>;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FILE = join(ROOT, 'defaults', 'views', 'loadout.json');

const readJson = (path: string): Obj => JSON.parse(readFileSync(path, 'utf8')) as Obj;

function viewCalls(): Obj[] {
  const calls: Obj[] = [];
  const api = {
    registerDefaults: (collection: string, records: Obj) => {
      if (collection === 'views') calls.push(records);
    },
    registerSettings: () => undefined,
    registerWidget: () => undefined,
  } as unknown as PluginApi;
  register(api);
  return calls;
}

describe('core-plugins registers the built-in loadout View (GAP-7)', () => {
  it('ships defaults/views/loadout.json', () => {
    expect(existsSync(FILE)).toBe(true);
  });

  it('hands the file’s records, without $schema, to registerDefaults("views", …)', () => {
    const calls = viewCalls();
    // One call per defaults/views/*.json file (chunk 47 adds now.json).
    expect(calls).toHaveLength(
      readdirSync(dirname(FILE)).filter((f) => f.endsWith('.json')).length,
    );
    const records = Object.fromEntries(
      Object.entries(readJson(FILE)).filter(([k]) => k !== '$schema'),
    );
    expect(calls).toContainEqual(records);
    for (const c of calls) expect(Object.keys(c)).not.toContain('$schema');
  });

  it('the plugin host serves it as the built-in views default "loadout", with no warning', () => {
    const host = loadPlugins([{ name: 'core-plugins', register }]);
    expect(host.defaults('views')['loadout']).toEqual(
      expect.objectContaining({ source: 'loadout', group_by: 'kit' }),
    );
    expect(host.warnings).toEqual([]);
  });

  it('a later plugin registering a loadout View wins over the built-in, with a duplicate-default warning', () => {
    const host = loadPlugins([
      { name: 'core-plugins', register },
      {
        name: 'test-plugin',
        register: (api) => {
          api.registerDefaults('views', { loadout: { source: 'loadout', group_by: 'role' } });
        },
      },
    ]);
    expect(host.defaults('views')['loadout']).toEqual({ source: 'loadout', group_by: 'role' });
    expect(host.warnings).toContainEqual(
      expect.objectContaining({ code: 'duplicate-default', collection: 'views', id: 'loadout' }),
    );
  });
});
