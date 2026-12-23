/**
 * C23a, the generated settings pages' pure shapes (spec `.ai/reports/43-settings-pages-spec.md`
 * S1-S5; DESIGN §15.5, §15.9).
 *
 *   settingsPages(registry)             → SectionPage[]: `{section, slug, rows}` in S2 order
 *   controlFor(decl)                    → 'switch' | 'select' | 'text' | 'range' | 'number' | 'json'
 *   settingLabel(decl)                  → the description's first sentence (no period), else the key
 *   searchSettings(registry, query)     → rows matching key, label, description, section or group
 *   modifiedRows(registry, user)        → the user level's keys as rows, unknown ones `stale: true`
 *   resetIntents(registry, user, scope) → one `unset` intent per user-set key in the scope
 *
 * A row carries at least `{key, label, section, tier, control}` and `group` when it has one. A
 * page's slug is its section lower-cased with each run of other characters a `-`
 * (`UI › Theme` → `ui-theme`, `Data & sync` → `data-sync`). The page **Other** (slug `other`)
 * holds entries whose section names no S2 page and comes after the S2 pages.
 */
import { createSettingsRegistry, loadPlugins, withParamSettings } from '@trip/core';
import type { SettingDeclaration, SettingsRegistry } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import {
  controlFor,
  modifiedRows,
  resetIntents,
  searchSettings,
  settingLabel,
  settingsPages,
} from './settings-pages.js';

const ALL = ['built-in', 'catalog', 'user', 'trip', 'device'];
const TARGET = { collection: 'settings', key: { file: 'user' } };

const stock = (): SettingsRegistry =>
  loadPlugins([{ name: 'core-plugins', register: corePlugins }]).settings;

/** A registry of `key → partial declaration` under one namespace, with sane defaults. */
function registry(entries: Record<string, Record<string, unknown>>): SettingsRegistry {
  const reg = createSettingsRegistry();
  const base = { type: 'string', default: 'x', tier: 'basic', levels: ALL, section: 'Privacy' };
  const fragment: Record<string, unknown> = {};
  for (const [key, over] of Object.entries(entries)) fragment[key] = { ...base, ...over };
  reg.registerSettings('demo', fragment);
  return reg;
}

const decl = (over: Record<string, unknown>): SettingDeclaration => {
  const reg = registry({ 'demo.k': over });
  const d = reg.get('demo.k');
  if (d === undefined) throw new Error('fixture declaration did not register');
  return d;
};

const sectionsOf = (reg: SettingsRegistry): string[] => settingsPages(reg).map((p) => p.section);
const pageOf = (reg: SettingsRegistry, section: string) => {
  const page = settingsPages(reg).find((p) => p.section === section);
  if (page === undefined) throw new Error(`no page ${section}`);
  return page;
};

// ---------- S3: the theme selector keys (on the stock registry) ----------

describe('S3: the stock registry declares the three theme selector keys', () => {
  it('ui.theme.mode is a string enum auto/light/dark, default auto, every level', () => {
    const d = stock().get('ui.theme.mode');
    expect(d).toMatchObject({ type: 'string', default: 'auto', section: 'UI › Theme' });
    expect(d?.enum).toEqual(['auto', 'light', 'dark']);
    expect([...(d?.levels ?? [])].sort()).toEqual([...ALL].sort());
  });

  it('ui.theme.density is a string enum compact/comfortable/big, default comfortable, every level', () => {
    const d = stock().get('ui.theme.density');
    expect(d).toMatchObject({ type: 'string', default: 'comfortable', section: 'UI › Theme' });
    expect(d?.enum).toEqual(['compact', 'comfortable', 'big']);
    expect([...(d?.levels ?? [])].sort()).toEqual([...ALL].sort());
  });

  it('ui.theme.scheme is a string enum of the schemes present, defaulting to one of them', () => {
    const d = stock().get('ui.theme.scheme');
    expect(d).toMatchObject({ type: 'string', section: 'UI › Theme' });
    expect(Array.isArray(d?.enum) && d.enum.length > 0).toBe(true);
    expect(d?.enum).toContain(d?.default);
    expect([...(d?.levels ?? [])].sort()).toEqual([...ALL].sort());
  });
});

// ---------- S2: sections and placement ----------

describe('S2: the stock registry gives the theme, layout and Data & sync pages', () => {
  it('lists exactly UI › Theme, UI › Layout and Data & sync, in that order', () => {
    expect(sectionsOf(stock())).toEqual(['UI › Theme', 'UI › Layout', 'Data & sync']);
  });

  it('UI › Theme holds the three basic theme keys', () => {
    const rows = pageOf(stock(), 'UI › Theme').rows;
    expect(rows.map((r) => r.key).sort()).toEqual(
      ['ui.theme.density', 'ui.theme.mode', 'ui.theme.scheme'].sort(),
    );
    expect(rows.every((r) => r.tier === 'basic')).toBe(true);
  });

  it('UI › Layout holds ui.tab_cap, ui.rating_steppers and ui.profiles, all advanced', () => {
    const rows = pageOf(stock(), 'UI › Layout').rows;
    expect(rows.map((r) => r.key).sort()).toEqual(
      ['ui.profiles', 'ui.rating_steppers', 'ui.tab_cap'].sort(),
    );
    expect(rows.every((r) => r.tier === 'advanced')).toBe(true);
  });

  it('css-token entries (theme.color.*) appear on no page (they are C24 token editor)', () => {
    const keys = settingsPages(stock()).flatMap((p) => p.rows.map((r) => r.key));
    expect(stock().get('theme.color.surface')?.type).toBe('css-token');
    expect(keys.filter((k) => stock().get(k)?.type === 'css-token')).toEqual([]);
    expect(keys).not.toContain('theme.color.surface');
  });
});

describe('S2: placement rules', () => {
  const reg = registry({
    'demo.priv': { section: 'Privacy' },
    'demo.notify': { section: 'Notifications & calendar' },
    'demo.where': { section: 'Location & check-ins' },
    'demo.stuff': { section: 'Stuff To Do' },
    'demo.theme': { section: 'UI › Theme' },
    'demo.layout': { section: 'UI › Layout' },
  });

  it('pages come in the S2 order whatever the registration order', () => {
    expect(sectionsOf(reg)).toEqual([
      'UI › Theme',
      'UI › Layout',
      'Stuff To Do',
      'Location & check-ins',
      'Notifications & calendar',
      'Data & sync',
      'Privacy',
    ]);
  });

  it('each page has a slug from its section name', () => {
    expect(settingsPages(reg).map((p) => p.slug)).toEqual([
      'ui-theme',
      'ui-layout',
      'stuff-to-do',
      'location-check-ins',
      'notifications-calendar',
      'data-sync',
      'privacy',
    ]);
  });

  it('a section with no shown entry is not listed', () => {
    expect(sectionsOf(registry({ 'demo.priv': { section: 'Privacy' } }))).toEqual([
      'Data & sync',
      'Privacy',
    ]);
  });

  it('Data & sync is listed even with no entries', () => {
    const empty = createSettingsRegistry();
    expect(settingsPages(empty).map((p) => [p.section, p.slug])).toEqual([
      ['Data & sync', 'data-sync'],
    ]);
  });

  it('an entry whose section names no S2 page goes to Other, listed after the S2 pages', () => {
    const pages = settingsPages(registry({ 'demo.plugin': { section: 'Some plugin' } }));
    expect(pages.map((p) => p.section)).toEqual(['Data & sync', 'Other']);
    const other = pages.at(-1);
    expect(other?.slug).toBe('other');
    expect(other?.rows.map((r) => r.key)).toEqual(['demo.plugin']);
  });

  it('a section holding only css-token entries is not listed', () => {
    const reg2 = registry({
      'demo.token': { type: 'css-token', default: '#fff', section: 'Privacy', levels: ALL },
    });
    expect(sectionsOf(reg2)).toEqual(['Data & sync']);
  });

  it("an entry's group is carried on its row", () => {
    const page = pageOf(
      registry({ 'demo.g': { section: 'Privacy', group: 'Sharing' } }),
      'Privacy',
    );
    expect(page.rows[0]).toMatchObject({ key: 'demo.g', group: 'Sharing' });
  });

  it('basic rows come before advanced rows on a page', () => {
    const page = pageOf(
      registry({
        'demo.adv1': { tier: 'advanced' },
        'demo.basic1': { tier: 'basic' },
        'demo.adv2': { tier: 'advanced' },
        'demo.basic2': { tier: 'basic' },
      }),
      'Privacy',
    );
    expect(page.rows.map((r) => r.tier)).toEqual(['basic', 'basic', 'advanced', 'advanced']);
  });
});

describe('S2: View and scorer params go to Stuff To Do, grouped by owner, advanced', () => {
  const reg = withParamSettings(stock(), {
    view: {
      near: {
        source: 'loadout',
        where: 'true',
        params: { max_km: { default: 2, min: 0, max: 10 } },
      },
    },
    scorer: { fit: { params: { weight: 1 } } },
  });

  it('view.<name>.<param> is on Stuff To Do in group "View: <name>"', () => {
    const row = pageOf(reg, 'Stuff To Do').rows.find((r) => r.key === 'view.near.max_km');
    expect(row).toMatchObject({ group: 'View: near', tier: 'advanced', section: 'Stuff To Do' });
  });

  it('scorer.<name>.<param> is on Stuff To Do in group "Scorer: <name>"', () => {
    const row = pageOf(reg, 'Stuff To Do').rows.find((r) => r.key === 'scorer.fit.weight');
    expect(row).toMatchObject({ group: 'Scorer: fit', tier: 'advanced', section: 'Stuff To Do' });
  });

  it('no page is named after a View or scorer (they are groups, not sections)', () => {
    expect(sectionsOf(reg)).toEqual(['UI › Theme', 'UI › Layout', 'Stuff To Do', 'Data & sync']);
  });

  it('a bounded param is a range control, an unbounded number a number field', () => {
    const rows = pageOf(reg, 'Stuff To Do').rows;
    expect(rows.find((r) => r.key === 'view.near.max_km')?.control).toBe('range');
    expect(rows.find((r) => r.key === 'scorer.fit.weight')?.control).toBe('number');
  });
});

// ---------- S4: controls and labels ----------

describe('S4: controlFor picks the control by type', () => {
  it.each([
    ['boolean', 'switch', { type: 'boolean', default: false }],
    ['string with enum', 'select', { type: 'string', default: 'a', enum: ['a', 'b'] }],
    ['plain string', 'text', { type: 'string', default: 'a' }],
    ['number with min and max', 'range', { type: 'number', default: 2, min: 0, max: 5 }],
    ['number with min only', 'number', { type: 'number', default: 2, min: 0 }],
    ['number with max only', 'number', { type: 'number', default: 2, max: 5 }],
    ['number with no bounds', 'number', { type: 'number', default: 2 }],
    ['array', 'json', { type: 'array', default: [] }],
    ['object', 'json', { type: 'object', default: {} }],
  ])('%s → %s', (_what, control, over) => {
    expect(controlFor(decl(over))).toBe(control);
  });
});

describe('S4: settingLabel is the first sentence of the description, else the key', () => {
  it('a one-sentence description, without its period', () => {
    expect(settingLabel(decl({ description: 'Show the rating steppers.' }))).toBe(
      'Show the rating steppers',
    );
  });

  it('the first sentence of several', () => {
    expect(
      settingLabel(
        decl({ description: 'Spacing and target size. Takes effect with the theme work.' }),
      ),
    ).toBe('Spacing and target size');
  });

  it('no description: the key', () => {
    expect(settingLabel(decl({}))).toBe('demo.k');
  });

  it("a row's label is settingLabel of its entry", () => {
    const row = pageOf(registry({ 'demo.x': { description: 'Hide it. More.' } }), 'Privacy')
      .rows[0];
    expect(row?.label).toBe('Hide it');
  });
});

// ---------- S5: search ----------

describe('S5: searchSettings', () => {
  it('"density" on the stock registry gives exactly ui.theme.density', () => {
    expect(searchSettings(stock(), 'density').map((r) => r.key)).toEqual(['ui.theme.density']);
  });

  it('is case-insensitive', () => {
    expect(searchSettings(stock(), 'DeNsItY').map((r) => r.key)).toEqual(['ui.theme.density']);
  });

  const reg = registry({
    'demo.alpha': { description: 'Plain words here.', section: 'Privacy' },
    'demo.beta': { description: 'Mentions zephyr in the body.', section: 'Privacy' },
    'demo.gamma': { description: 'Nothing.', section: 'Notifications & calendar' },
    'demo.delta': { description: 'Nothing.', section: 'Privacy', group: 'Quokka group' },
    'demo.hidden': { description: 'Deep option.', section: 'Privacy', tier: 'advanced' },
  });
  const keys = (q: string): string[] =>
    searchSettings(reg, q)
      .map((r) => r.key)
      .sort();

  it('matches the key', () => {
    expect(keys('demo.alpha')).toEqual(['demo.alpha']);
  });

  it('matches the label', () => {
    expect(keys('plain words')).toEqual(['demo.alpha']);
  });

  it('matches the description beyond the label', () => {
    expect(keys('zephyr')).toEqual(['demo.beta']);
  });

  it('matches the section', () => {
    expect(keys('notifications')).toEqual(['demo.gamma']);
  });

  it('matches the group', () => {
    expect(keys('quokka')).toEqual(['demo.delta']);
  });

  it('covers advanced entries too', () => {
    expect(keys('deep option')).toEqual(['demo.hidden']);
    expect(searchSettings(reg, 'deep option')[0]?.tier).toBe('advanced');
  });

  it('results are rows with their control', () => {
    expect(searchSettings(stock(), 'density')[0]).toMatchObject({
      key: 'ui.theme.density',
      control: 'select',
      section: 'UI › Theme',
    });
  });

  it('never returns css-token entries', () => {
    expect(searchSettings(stock(), 'theme.color')).toEqual([]);
  });

  it('a query matching nothing gives no rows', () => {
    expect(searchSettings(stock(), 'no-such-thing-anywhere')).toEqual([]);
  });
});

// ---------- S5: modified-only ----------

describe('S5: modifiedRows lists the user-set keys, unknown ones as stale', () => {
  const user = {
    $schema: 'urn:trip:schema:settings',
    v: 1,
    'ui.tab_cap': 2,
    'ui.theme.density': 'compact',
    'view.gone.max_km': 3,
    'ui.retired_option': true,
  };

  it('lists each registered user-set key, not stale', () => {
    const rows = modifiedRows(stock(), user);
    const known = rows
      .filter((r) => r.stale !== true)
      .map((r) => r.key)
      .sort();
    expect(known).toEqual(['ui.tab_cap', 'ui.theme.density']);
  });

  it('lists each unregistered user key as stale (never silently dropped)', () => {
    const rows = modifiedRows(stock(), user);
    const stale = rows
      .filter((r) => r.stale === true)
      .map((r) => r.key)
      .sort();
    expect(stale).toEqual(['ui.retired_option', 'view.gone.max_km']);
  });

  it('skips the file envelope ($schema, v)', () => {
    const keys = modifiedRows(stock(), user).map((r) => r.key);
    expect(keys).not.toContain('$schema');
    expect(keys).not.toContain('v');
  });

  it('lists nothing when the user level sets nothing', () => {
    expect(modifiedRows(stock(), { $schema: 'urn:trip:schema:settings', v: 1 })).toEqual([]);
  });
});

// ---------- S5: reset ----------

describe('S5: resetIntents gives one unset per user-set key in scope', () => {
  const user = {
    v: 1,
    'ui.tab_cap': 2,
    'ui.profiles': ['desk'],
    'ui.theme.density': 'compact',
    'ui.retired_option': true,
  };
  const unset = (field: string) => ({ target: TARGET, field, op: 'unset' });
  const fields = (intents: { field: string }[]): string[] => intents.map((i) => i.field).sort();

  it('per setting: an unset of that key', () => {
    expect(resetIntents(stock(), user, { kind: 'setting', key: 'ui.tab_cap' })).toEqual([
      unset('ui.tab_cap'),
    ]);
  });

  it('per setting: none when the user level does not set it', () => {
    expect(resetIntents(stock(), user, { kind: 'setting', key: 'ui.rating_steppers' })).toEqual([]);
  });

  it("per section: that page's user-set keys only", () => {
    const intents = resetIntents(stock(), user, { kind: 'section', slug: 'ui-layout' });
    expect(fields(intents)).toEqual(['ui.profiles', 'ui.tab_cap']);
    expect(intents.every((i) => i.op === 'unset' && i.target.collection === 'settings')).toBe(true);
  });

  it('per section: another page is untouched', () => {
    expect(fields(resetIntents(stock(), user, { kind: 'section', slug: 'ui-theme' }))).toEqual([
      'ui.theme.density',
    ]);
  });

  it('everything: every user-set key, stale ones included, envelope excluded', () => {
    const intents = resetIntents(stock(), user, { kind: 'everything' });
    expect(fields(intents)).toEqual(
      ['ui.profiles', 'ui.retired_option', 'ui.tab_cap', 'ui.theme.density'].sort(),
    );
    expect(intents).toContainEqual(unset('ui.retired_option'));
  });

  it('a stale key can be reset on its own', () => {
    expect(resetIntents(stock(), user, { kind: 'setting', key: 'ui.retired_option' })).toEqual([
      unset('ui.retired_option'),
    ]);
  });
});
