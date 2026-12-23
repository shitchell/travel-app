/**
 * C23a S6, export and import of settings and layouts (spec `.ai/reports/43-settings-pages-spec.md`
 * S6), in `export.ts`'s style:
 *
 *   exportSettings({device, settings, layouts, nowMs}) → {fileName, text}
 *     fileName `trip-settings-<device>-<UTC time, digits only>.json`; text the envelope
 *     `{kind: 'trip-settings', v: 1, exportedAt, settings, layouts}` as 2-space JSON plus a newline.
 *     `settings` is the user level's key/value pairs (its file's `$schema`/`v` dropped); `layouts`
 *     the user layout files as held, by file stem.
 *
 *   planImport({text, registry, current}) → {intents, applied, refused, error?}
 *     Merge: one `set` intent per acceptable key of `settings` (target settings/user), none for keys
 *     the file doesn't mention. Each layout's `pages.<page>.widgets@.<id>` position becomes a `set`
 *     intent on `{collection: 'layouts', key: {file, page}}`; anything else in a layout is refused
 *     `layout-not-importable`. A refused setting is `{key, reason}`, reason `unknown-key`,
 *     `wrong-type` or `level-not-allowed`. `applied` counts the settings set. The wrong `kind` or
 *     `v`, or text that doesn't parse, is refused whole: `error` set, no intents.
 */
import { loadPlugins, withParamSettings } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import { settingLabel } from './settings-pages.js';
import { exportSettings, importSummary, planImport, refusalText } from './settings-transfer.js';
import type { Refused } from './settings-transfer.js';

const registry = loadPlugins([{ name: 'core-plugins', register: corePlugins }]).settings;
const SETTINGS = { collection: 'settings', key: { file: 'user' } };
const NOW = Date.parse('2026-11-01T00:00:00Z');
const DEV = '01JC000000000000000000CC01';

const LAYOUT = {
  $schema: 'urn:trip:schema:layouts',
  pages: { home: { 'widgets@.trips': { first: true } } },
};

const envelope = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: 'trip-settings',
    v: 1,
    exportedAt: '2026-11-01T00:00:00.000Z',
    settings: {},
    layouts: {},
    ...over,
  });

const plan = (text: string, current: Record<string, unknown> = {}, reg = registry) =>
  planImport({ text, registry: reg, current });

// ---------- export ----------

describe('S6 export: the envelope and file name', () => {
  const out = () =>
    exportSettings({
      device: DEV,
      settings: { $schema: 'urn:trip:schema:settings', v: 1, 'ui.tab_cap': 2 },
      layouts: { user: LAYOUT },
      nowMs: NOW,
    });

  it('names the file trip-settings-<device>-<UTC digits>.json', () => {
    expect(out().fileName).toBe(`trip-settings-${DEV}-20261101000000000.json`);
  });

  it("the body is {kind: 'trip-settings', v: 1, exportedAt, settings, layouts}", () => {
    expect(JSON.parse(out().text)).toEqual({
      kind: 'trip-settings',
      v: 1,
      exportedAt: '2026-11-01T00:00:00.000Z',
      settings: { 'ui.tab_cap': 2 },
      layouts: { user: LAYOUT },
    });
  });

  it("settings holds the user level's pairs only, not its file's $schema and v", () => {
    const settings = (JSON.parse(out().text) as { settings: Record<string, unknown> }).settings;
    expect(Object.keys(settings)).toEqual(['ui.tab_cap']);
  });

  it('the text is 2-space JSON ending in a newline, like the outbox export', () => {
    const { text } = out();
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
  });

  it('an export with nothing set holds empty settings and layouts', () => {
    const body = JSON.parse(
      exportSettings({ device: DEV, settings: {}, layouts: {}, nowMs: NOW }).text,
    ) as Record<string, unknown>;
    expect(body).toMatchObject({ settings: {}, layouts: {} });
  });
});

// ---------- import: settings ----------

describe('S6 import: settings merge through the intent path', () => {
  it('each key of settings is one set intent on settings/user', () => {
    const r = plan(envelope({ settings: { 'ui.tab_cap': 2, 'ui.rating_steppers': true } }));
    expect(r.error).toBeUndefined();
    expect(r.intents).toEqual([
      { target: SETTINGS, field: 'ui.tab_cap', op: 'set', value: 2 },
      { target: SETTINGS, field: 'ui.rating_steppers', op: 'set', value: true },
    ]);
    expect(r.applied).toBe(2);
    expect(r.refused).toEqual([]);
  });

  it('merge, not replace: a current key the file does not mention gets no intent (no unset)', () => {
    const r = plan(envelope({ settings: { 'ui.tab_cap': 2 } }), {
      'ui.profiles': ['desk'],
      'ui.rating_steppers': true,
    });
    expect(r.intents.map((i) => i.field)).toEqual(['ui.tab_cap']);
    expect(r.intents.some((i) => i.op === 'unset')).toBe(false);
  });

  it('an unregistered key is refused unknown-key; the rest still apply', () => {
    const r = plan(envelope({ settings: { 'ui.no_such_key': 1, 'ui.tab_cap': 2 } }));
    expect(r.refused).toEqual([{ key: 'ui.no_such_key', reason: 'unknown-key' }]);
    expect(r.intents.map((i) => i.field)).toEqual(['ui.tab_cap']);
    expect(r.applied).toBe(1);
  });

  it('a value of the wrong type is refused wrong-type', () => {
    const r = plan(envelope({ settings: { 'ui.tab_cap': 'four' } }));
    expect(r.refused).toEqual([{ key: 'ui.tab_cap', reason: 'wrong-type' }]);
    expect(r.intents).toEqual([]);
    expect(r.applied).toBe(0);
  });

  it('a key the user level may not set (a theme token) is refused level-not-allowed', () => {
    const r = plan(envelope({ settings: { 'theme.color.surface': { light: '#eee' } } }));
    expect(r.refused).toEqual([{ key: 'theme.color.surface', reason: 'level-not-allowed' }]);
    expect(r.intents).toEqual([]);
  });

  it('a View param is accepted against the param-extended registry', () => {
    const reg = withParamSettings(registry, {
      view: { near: { source: 'loadout', where: 'true', params: { max_km: 2.5 } } },
    });
    const r = plan(envelope({ settings: { 'view.near.max_km': 4 } }), {}, reg);
    expect(r.refused).toEqual([]);
    expect(r.intents).toEqual([
      { target: SETTINGS, field: 'view.near.max_km', op: 'set', value: 4 },
    ]);
  });

  it('an export imports back as one set per exported setting', () => {
    const { text } = exportSettings({
      device: DEV,
      settings: { 'ui.tab_cap': 3, 'ui.profiles': ['desk'] },
      layouts: {},
      nowMs: NOW,
    });
    const r = plan(text);
    expect(r.error).toBeUndefined();
    expect(r.applied).toBe(2);
    expect(r.intents).toEqual([
      { target: SETTINGS, field: 'ui.tab_cap', op: 'set', value: 3 },
      { target: SETTINGS, field: 'ui.profiles', op: 'set', value: ['desk'] },
    ]);
  });
});

// ---------- import: layouts ----------

describe('S6 import: layouts apply what the layouts field registry can express', () => {
  it('a widget position becomes a set intent on layouts/<file> for its page', () => {
    const r = plan(envelope({ layouts: { user: LAYOUT } }));
    expect(r.intents).toEqual([
      {
        target: { collection: 'layouts', key: { file: 'user', page: 'home' } },
        field: 'widgets@.trips',
        op: 'set',
        value: { first: true },
      },
    ]);
    expect(r.refused).toEqual([]);
  });

  it('any other layout part (a page title) is refused layout-not-importable, the position still applies', () => {
    const r = plan(
      envelope({
        layouts: { user: { pages: { home: { title: 'Mine', 'widgets@.trips': { last: true } } } } },
      }),
    );
    expect(r.intents.map((i) => i.field)).toEqual(['widgets@.trips']);
    expect(r.refused).toHaveLength(1);
    expect(r.refused[0]?.reason).toBe('layout-not-importable');
    expect(r.refused[0]?.key).toMatch(/home/);
    expect(r.refused[0]?.key).toMatch(/title/);
  });

  it('a top-level layout member other than pages is refused layout-not-importable', () => {
    const r = plan(envelope({ layouts: { user: { tabs: ['home'] } } }));
    expect(r.intents).toEqual([]);
    expect(r.refused.map((x) => x.reason)).toEqual(['layout-not-importable']);
    expect(r.refused[0]?.key).toMatch(/tabs/);
  });

  it('a widget value that is not a valid position is refused layout-not-importable', () => {
    const r = plan(
      envelope({ layouts: { user: { pages: { home: { 'widgets@.trips': { first: false } } } } } }),
    );
    expect(r.intents).toEqual([]);
    expect(r.refused.map((x) => x.reason)).toEqual(['layout-not-importable']);
  });

  it('layouts do not count toward the settings applied', () => {
    expect(plan(envelope({ layouts: { user: LAYOUT } })).applied).toBe(0);
  });
});

// ---------- import: refused whole ----------

describe('S6 import: a file of the wrong kind or v, or unparseable, is refused whole', () => {
  const refusedWhole = (text: string) => {
    const r = plan(text);
    expect(typeof r.error).toBe('string');
    expect(r.error).not.toBe('');
    expect(r.intents).toEqual([]);
    expect(r.applied).toBe(0);
  };

  it('text that is not JSON', () => {
    refusedWhole('{not json');
  });

  it('JSON that is not an object', () => {
    refusedWhole('[1, 2]');
  });

  it('another kind (an outbox export) even with valid settings', () => {
    refusedWhole(envelope({ kind: 'trip-outbox', settings: { 'ui.tab_cap': 2 } }));
  });

  it('a v other than 1, even with valid settings', () => {
    refusedWhole(envelope({ v: 2, settings: { 'ui.tab_cap': 2 } }));
  });

  it('no kind at all', () => {
    refusedWhole(JSON.stringify({ v: 1, settings: { 'ui.tab_cap': 2 } }));
  });
});

// ---------- Fix round 1: COR-3, UX10 ----------

describe('COR-3: an app-written layout imports whole', () => {
  it("the layout file's metadata ($schema, v) is skipped, not refused", () => {
    const r = plan(envelope({ layouts: { user: { ...LAYOUT, v: 1 } } }));
    expect(r.refused).toEqual([]);
    expect(r.intents.map((i) => i.field)).toEqual(['widgets@.trips']);
  });

  it('an exported app layout round-trips with nothing refused', () => {
    const out = exportSettings({
      device: DEV,
      settings: { v: 1, 'ui.tab_cap': 2 },
      layouts: { user: { ...LAYOUT, v: 1 } },
      nowMs: NOW,
    });
    expect(plan(out.text).refused).toEqual([]);
  });
});

describe('UX10: the import summary counts layout changes and words refusals plainly', () => {
  it('layoutChanges counts the layout intents', () => {
    expect(plan(envelope({ layouts: { user: LAYOUT } })).layoutChanges).toBe(1);
  });

  it.each([
    [2, 1, '2 settings and 1 layout change applied'],
    [1, 0, '1 setting applied'],
    [0, 2, '2 layout changes applied'],
    [0, 0, 'Nothing applied'],
  ])('%i settings, %i layout changes: %s', (applied, layoutChanges, text) => {
    expect(importSummary({ intents: [], applied, layoutChanges, refused: [] })).toBe(text);
  });

  it('a refused setting is named by its label', () => {
    const [r] = plan(envelope({ settings: { 'ui.tab_cap': 'many' } })).refused;
    const label = registry.get('ui.tab_cap');
    expect(refusalText(registry, r as Refused)).toBe(
      `${label === undefined ? '' : settingLabel(label)}: not a valid value`,
    );
  });

  it('an unknown key is named by its key', () => {
    const [r] = plan(envelope({ settings: { 'demo.gone': 1 } })).refused;
    expect(refusalText(registry, r as Refused)).toBe('demo.gone: not a known setting');
  });

  it('a layout part is "the <page> page\'s <part>"', () => {
    const [r] = plan(
      envelope({ layouts: { user: { pages: { home: { title: 'Mine' } } } } }),
    ).refused;
    expect(refusalText(registry, r as Refused)).toBe("The home page's title: can't be imported");
  });

  it('a layout member outside pages is "the <file> layout\'s <member>"', () => {
    const [r] = plan(envelope({ layouts: { user: { tabs: ['home'] } } })).refused;
    expect(refusalText(registry, r as Refused)).toBe("The user layout's tabs: can't be imported");
  });
});
