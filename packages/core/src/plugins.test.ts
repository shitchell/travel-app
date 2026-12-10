/**
 * The plugin entry point's host side (DESIGN §10.1; design:D97; plan v0.1 C13 "Also C13's", D-16;
 * spec-gate digest `.ai/c13-spec.md` S2).
 *
 * Each plugin exports one `register(api)`; `loadPlugins` calls them in plugin-list order.
 * `registerDefaults(collection, records)` stores records at the built-in level: the same record
 * id from two plugins, the later one replaces the earlier (no merge) and a warning names both.
 */
import { describe, expect, it } from 'vitest';
import { loadPlugins } from './plugins.js';
import type { Plugin, PluginApi } from './plugins.js';

const plugin = (name: string, register: (api: PluginApi) => void): Plugin => ({ name, register });

const setting = {
  type: 'number',
  default: 1,
  tier: 'basic',
  description: 'd',
  levels: ['built-in', 'user'],
  section: 'S',
};

describe('loadPlugins and registerDefaults (design:D97)', () => {
  it("stores each collection's records at the built-in level", () => {
    const host = loadPlugins([
      plugin('core-plugins', (api) => {
        api.registerDefaults('layouts', { pages: { home: { widgets: [] } } });
        api.registerDefaults('tasks', { restock: { text: 'Restock' } });
      }),
    ]);
    expect(host.defaults('layouts')).toEqual({ pages: { home: { widgets: [] } } });
    expect(host.defaults('tasks')).toEqual({ restock: { text: 'Restock' } });
    expect(host.collections().sort()).toEqual(['layouts', 'tasks']);
    expect(host.warnings).toEqual([]);
  });

  it('a collection nobody registered has no defaults', () => {
    expect(loadPlugins([]).defaults('views')).toEqual({});
  });

  it('two calls for one collection with distinct ids accumulate', () => {
    const host = loadPlugins([
      plugin('p', (api) => {
        api.registerDefaults('views', { a: { n: 1 } });
        api.registerDefaults('views', { b: { n: 2 } });
      }),
    ]);
    expect(host.defaults('views')).toEqual({ a: { n: 1 }, b: { n: 2 } });
  });

  it('a $schema member is not a record', () => {
    const host = loadPlugins([
      plugin('p', (api) => {
        api.registerDefaults('tasks', { $schema: 'urn:trip:schema:tasks', t: { text: 'x' } });
      }),
    ]);
    expect(Object.keys(host.defaults('tasks'))).toEqual(['t']);
  });

  it('the same id from a later plugin replaces the earlier one (no merge), with a warning', () => {
    const host = loadPlugins([
      plugin('core-plugins', (api) => {
        api.registerDefaults('views', { now: { source: 'a', where: 'x' } });
      }),
      plugin('test-plugin', (api) => {
        api.registerDefaults('views', { now: { source: 'b' } });
      }),
    ]);
    expect(host.defaults('views')).toEqual({ now: { source: 'b' } });
    expect(host.warnings).toEqual([
      expect.objectContaining({
        code: 'duplicate-default',
        collection: 'views',
        id: 'now',
        plugins: ['core-plugins', 'test-plugin'],
      }),
    ]);
  });

  it('plugin-list order decides, not registration-call order within the host', () => {
    const first = plugin('first', (api) => {
      api.registerDefaults('views', { v: { by: 'first' } });
    });
    const second = plugin('second', (api) => {
      api.registerDefaults('views', { v: { by: 'second' } });
    });
    expect(loadPlugins([first, second]).defaults('views')).toEqual({ v: { by: 'second' } });
    expect(loadPlugins([second, first]).defaults('views')).toEqual({ v: { by: 'first' } });
  });

  it('the stored records are copies: mutating the input afterwards changes nothing', () => {
    const records = { a: { n: 1 } };
    const host = loadPlugins([
      plugin('p', (api) => {
        api.registerDefaults('views', records);
      }),
    ]);
    records.a.n = 2;
    expect(host.defaults('views')).toEqual({ a: { n: 1 } });
  });

  it("registerSettings reaches the host's settings registry, with the namespace given", () => {
    const host = loadPlugins([
      plugin('p', (api) => {
        api.registerSettings('demo', { 'demo.n': setting });
      }),
    ]);
    expect(host.settings.get('demo.n')).toMatchObject({ key: 'demo.n', namespace: 'demo' });
  });
});
