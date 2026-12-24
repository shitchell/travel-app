/**
 * The built-ins' plugin entry point (DESIGN §10.1, §15.2, §15.5, §15.8; design:D97, design:D143,
 * design:D155, design:D165; plan v0.1 C13 "Also C13's", D-16; spec-gate digest
 * `.ai/c13-spec.md` S2, T1, GAP-W1, GAP-T2).
 *
 * `register(api)` loads every `defaults/<collection>/*.json` (and `defaults/tasks.json`) through
 * `api.registerDefaults(collection, records)` and every `defaults/settings/*.json` through
 * `api.registerSettings(namespace, fragment)`; `defaults/manifest.json` goes through neither.
 * The expected calls are read from the files here (node:fs in the test only), so a file the
 * package forgets, or a stale generated copy, shows.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildSettingsStack,
  createAjv,
  layoutInstances,
  loadPlugins,
  paramFragments,
  resolveLayout,
  resolveSetting,
  validateLayout,
} from '@trip/core';
import type { PluginApi } from '@trip/core';
import { meta, register } from './index.js';

type Obj = Record<string, unknown>;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DEFAULTS = join(ROOT, 'defaults');

const readJson = (path: string): Obj => JSON.parse(readFileSync(path, 'utf8')) as Obj;
const withoutSchema = (o: Obj): Obj =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== '$schema'));

/** Every `defaults/<dir>/*.json` file's records, merged per dir (`settings` excluded). */
function expectedDefaults(): Record<string, Obj> {
  const out: Record<string, Obj> = {};
  for (const dir of readdirSync(DEFAULTS).sort()) {
    const full = join(DEFAULTS, dir);
    if (!statSync(full).isDirectory() || dir === 'settings') continue;
    for (const file of readdirSync(full)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      out[dir] = { ...(out[dir] ?? {}), ...withoutSchema(readJson(join(full, file))) };
    }
  }
  out['tasks'] = withoutSchema(readJson(join(DEFAULTS, 'tasks.json')));
  return out;
}

function expectedSettings(): Obj {
  const dir = join(DEFAULTS, 'settings');
  let all: Obj = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    all = { ...all, ...withoutSchema(readJson(join(dir, file))) };
  }
  return all;
}

interface Calls {
  defaults: { collection: string; records: Obj }[];
  settings: { namespace: string; fragment: Obj }[];
}

function recordCalls(): Calls {
  const calls: Calls = { defaults: [], settings: [] };
  const api = {
    registerDefaults: (collection: string, records: Obj) => {
      calls.defaults.push({ collection, records });
    },
    registerSettings: (namespace: string, fragment: Obj) => {
      calls.settings.push({ namespace, fragment });
    },
    registerWidget: () => undefined,
  } as unknown as PluginApi;
  register(api);
  return calls;
}

const host = () => loadPlugins([{ name: 'core-plugins', register }]);

describe('core-plugins register(api) (design:D97; S2)', () => {
  it('is the package entry point', () => {
    expect(typeof register).toBe('function');
  });

  it('the built-in files it needs exist', () => {
    expect(existsSync(join(DEFAULTS, 'layouts', 'default.json'))).toBe(true);
    expect(existsSync(join(DEFAULTS, 'settings', 'theme-tokens.json'))).toBe(true);
    expect(readdirSync(join(DEFAULTS, 'settings')).length).toBeGreaterThan(1);
  });

  it('registers every defaults/<collection>/*.json and defaults/tasks.json through registerDefaults', () => {
    const got: Record<string, Obj> = {};
    for (const { collection, records } of recordCalls().defaults) {
      got[collection] = { ...(got[collection] ?? {}), ...records };
    }
    expect(got).toEqual(expectedDefaults());
  });

  it('the tasks it registers are meta.tasks', () => {
    const tasks = recordCalls().defaults.filter((c) => c.collection === 'tasks');
    expect(Object.assign({}, ...tasks.map((c) => c.records))).toEqual(meta.tasks);
  });

  it('never registers the manifest or settings as default records, nor any $schema', () => {
    const calls = recordCalls().defaults;
    expect(calls.map((c) => c.collection)).not.toContain('manifest');
    expect(calls.map((c) => c.collection)).not.toContain('settings');
    for (const c of calls) expect(Object.keys(c.records)).not.toContain('$schema');
  });

  it('registers every defaults/settings/*.json fragment through registerSettings', () => {
    const calls = recordCalls().settings;
    for (const c of calls) expect(c.namespace).toMatch(/^[a-z][a-z0-9.-]*$/);
    expect(Object.assign({}, ...calls.map((c) => c.fragment))).toEqual(expectedSettings());
  });

  it('every built-in fragment passes registration in core (no bad-declaration, no duplicate)', () => {
    const h = host();
    // Plus the settings generated from the built-in Views' and scorers' params (C23b; chunk 47's
    // now View is the first built-in with params).
    const defaults = expectedDefaults();
    const generated = [
      ...paramFragments('view', defaults['views'] ?? {}),
      ...paramFragments('scorer', defaults['scorers'] ?? {}),
    ].flatMap((f) => Object.keys(f.fragment));
    expect(generated.length).toBeGreaterThan(0);
    expect(h.settings.keys().sort()).toEqual(
      [...Object.keys(expectedSettings()), ...generated].sort(),
    );
    expect(h.warnings).toEqual([]);
  });

  it('a test plugin after core-plugins registering a built-in layout id wins, with a warning', () => {
    const h = loadPlugins([
      { name: 'core-plugins', register },
      {
        name: 'test-plugin',
        register: (api) => {
          api.registerDefaults('layouts', { pages: { only: { widgets: [] } } });
        },
      },
    ]);
    expect(h.defaults('layouts')['pages']).toEqual({ only: { widgets: [] } });
    expect(h.warnings).toContainEqual(
      expect.objectContaining({
        code: 'duplicate-default',
        collection: 'layouts',
        id: 'pages',
        plugins: ['core-plugins', 'test-plugin'],
      }),
    );
  });
});

describe('defaults/layouts/default.json (design:D143, design:D144; GAP-W1)', () => {
  const file = (): Obj => readJson(join(DEFAULTS, 'layouts', 'default.json'));
  const layout = (): Obj => withoutSchema(file());
  const GAP_W1 = [
    'Stack',
    'Columns',
    'Banner',
    'CollectionIndex',
    'CollectionList',
    'RecordDetail',
    'SettingsRaw',
    'TripList',
    // Chunk 26 A4: Home's "All data" link.
    'PageLink',
    // C14's trip page (`.ai/c14-spec.md` GAP-B3, GAP-B4).
    'QueryList',
    'TaskList',
    // Chunk 26 C3: the trip page's ratings.
    'TripRatings',
    // Chunk 43 (C23a): the generated settings pages, the stock layout's settings page.
    'SettingsPages',
    // Chunk 47 (C26): Stuff To Do's "Where you are" override.
    'WhereYouAre',
    // Chunk 47 (C26): the search page's box and results.
    'Search',
    // Chunk 50 (C29): the "how we use your data" page's generated list.
    'DataUse',
  ];

  it('is a layouts document the schema accepts', () => {
    const doc = file();
    expect(doc['$schema']).toBe('urn:trip:schema:layouts');
    const ajv = createAjv();
    const validate = ajv.compile(readJson(join(ROOT, 'schema', 'layouts.json')));
    expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
  });

  it('validates as a layout: every page and instance has an id, no duplicates', () => {
    expect(validateLayout(layout())).toEqual([]);
  });

  it('resolves, with nothing stored, as the default with no problems', () => {
    const r = resolveLayout({ builtin: host().defaults('layouts') });
    expect(r.source).toBe('default');
    expect(r.problems).toEqual([]);
    expect(r.instances).toEqual(layoutInstances(layout()));
  });

  it('the layout menu orders every page but trip and data-use (chunk 47; chunk 50: data-use is reached from Settings › Privacy, and the rendered menu still lists it after these, DESIGN §15.3); every tab is a page', () => {
    const pages = Object.keys(layout()['pages'] as Obj);
    expect([...(layout()['menu'] as string[])].sort()).toEqual(
      pages.filter((p) => p !== 'trip' && p !== 'data-use').sort(),
    );
    for (const tab of layout()['tabs'] as string[]) expect(pages).toContain(tab);
  });

  it('has an "All data" page that jumps to any collection, and a Trips page (chunk 26 A4)', () => {
    const inst = layoutInstances(layout());
    expect(inst).toContainEqual(expect.objectContaining({ page: 'data', w: 'CollectionIndex' }));
    const pages = layout()['pages'] as Record<string, Obj>;
    expect(pages['trips']?.['title']).toBe('Trips');
    expect(inst).toContainEqual(expect.objectContaining({ page: 'trips', w: 'TripList' }));
  });

  it('the start page (home, the first page; `#/`) holds the trip list ("Trips") then the "All data" link (chunk 26 A4)', () => {
    expect(Object.keys(layout()['pages'] as Obj)[0]).toBe('home');
    expect(layoutInstances(layout()).filter((i) => i.page === 'home')).toEqual([
      { page: 'home', id: 'trips', w: 'TripList', props: { title: 'Trips' } },
      { page: 'home', id: 'all-data', w: 'PageLink', props: { page: 'data', label: 'All data' } },
    ]);
  });

  it('the trip page holds "Packing list", then "To-dos", then "Ratings" (chunk 26 C2, C3)', () => {
    expect(layoutInstances(layout()).filter((i) => i.page === 'trip')).toEqual([
      {
        page: 'trip',
        id: 'loadout',
        w: 'QueryList',
        props: { view: 'loadout', title: 'Packing list' },
      },
      { page: 'trip', id: 'tasks', w: 'TaskList', props: { title: 'To-dos' } },
      { page: 'trip', id: 'ratings', w: 'TripRatings', props: { title: 'Ratings' } },
    ]);
  });

  it('uses only the built-in widget names (GAP-W1)', () => {
    for (const i of layoutInstances(layout())) expect(GAP_W1, i.id).toContain(i.w);
  });
});

describe('built-in settings fragments (design:D155, design:D165; T1, GAP-T2)', () => {
  const tokens = (): Obj =>
    withoutSchema(readJson(join(DEFAULTS, 'settings', 'theme-tokens.json')));

  it('ui.tab_cap: a number, default 4, settable at user level', () => {
    const d = host().settings.get('ui.tab_cap');
    expect(d).toMatchObject({ type: 'number', default: 4 });
    expect(d?.levels).toContain('user');
  });

  it.each([
    ['ui.theme.scheme', 'Color scheme'],
    ['ui.theme.mode', 'Light or dark'],
    ['ui.theme.density', 'Density'],
    ['ui.tab_cap', 'Tab bar pages'],
    ['ui.rating_steppers', 'Rating steppers'],
    ['ui.profiles', 'Profiles'],
  ])('%s has the short label %j (C23a review UX2)', (key, label) => {
    expect(host().settings.get(key)?.['label']).toBe(label);
  });

  it.each([
    ['ui.theme.scheme', { base: 'Default', aqua: 'Aqua' }],
    ['ui.theme.mode', { auto: 'Match the system', light: 'Light', dark: 'Dark' }],
    ['ui.theme.density', { compact: 'Compact', comfortable: 'Comfortable', big: 'Big' }],
  ])('%s labels every enum value (C23a review UX3)', (key, labels) => {
    const d = host().settings.get(key);
    expect(d?.['enum_labels']).toEqual(labels);
    expect(Object.keys(labels).sort()).toEqual([...(d?.enum ?? [])].map(String).sort());
  });

  it.each(['ui.theme.scheme', 'ui.theme.mode', 'ui.theme.density'])(
    '%s no longer says it is not active yet (chunk 44 S1: the selectors now apply)',
    (key) => {
      const text = String(host().settings.get(key)?.description);
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/not active yet|arrives in a later update/i);
      expect(text).not.toContain('theme work');
    },
  );

  it('ui.theme.scheme offers exactly base and aqua, in that order, default base (chunk 44 S1)', () => {
    const d = host().settings.get('ui.theme.scheme');
    expect(d?.enum).toEqual(['base', 'aqua']);
    expect(d?.default).toBe('base');
  });

  it('ui.profiles: an array, default [], settable at user, trip and device', () => {
    const d = host().settings.get('ui.profiles');
    expect(d).toMatchObject({ type: 'array', default: [] });
    expect(d?.levels).toEqual(expect.arrayContaining(['user', 'trip', 'device']));
  });

  it('every theme token is a css-token entry with its kind, layer, var, label, section, tier and levels', () => {
    const entries = Object.entries(tokens());
    expect(entries.length).toBeGreaterThan(0);
    for (const [key, raw] of entries) {
      const t = raw as Obj;
      expect(key).toMatch(/^theme\./);
      expect(t['type'], key).toBe('css-token');
      expect(['color', 'length', 'number', 'font', 'shadow'], key).toContain(t['token_kind']);
      expect(['primitive', 'semantic', 'component'], key).toContain(t['layer']);
      expect(t['var'], key).toMatch(/^--[a-z0-9-]+$/);
      expect(typeof t['label'], key).toBe('string');
      expect(typeof t['section'], key).toBe('string');
      expect(['basic', 'advanced'], key).toContain(t['tier']);
      expect(t['levels'], key).toContain('built-in');
    }
  });

  it('every color token is mode-qualified with a {light, dark} default; others a string or that pair (GAP-T2)', () => {
    for (const [key, raw] of Object.entries(tokens())) {
      const t = raw as Obj;
      const d = t['default'];
      if (t['token_kind'] === 'color') {
        expect(t['qualifiers'], key).toContain('mode');
        expect(typeof (d as Obj)['light'], key).toBe('string');
        expect(typeof (d as Obj)['dark'], key).toBe('string');
      } else if (typeof d !== 'string') {
        expect(t['qualifiers'], key).toContain('mode');
        expect(typeof (d as Obj)['light'], key).toBe('string');
        expect(typeof (d as Obj)['dark'], key).toBe('string');
      }
    }
  });

  it("registers the app's existing CSS variables as tokens (T2: every var used is registered)", () => {
    const vars = Object.values(tokens()).map((t) => (t as Obj)['var']);
    expect(vars).toEqual(
      expect.arrayContaining(['--color-surface', '--color-text', '--space-page']),
    );
  });

  it('each token var is registered once', () => {
    const vars = Object.values(tokens()).map((t) => (t as Obj)['var']);
    expect(new Set(vars).size).toBe(vars.length);
  });

  it('theme.color.surface resolves to its built-in default, layer built-in (T4 in core)', () => {
    const stack = buildSettingsStack({ registry: host().settings });
    expect(resolveSetting(stack, 'theme.color.surface')).toMatchObject({
      key: 'theme.color.surface',
      layer: 'built-in',
      value: (tokens()['theme.color.surface'] as Obj)['default'],
    });
  });
});
