/**
 * The pieces `trip validate`'s settings pass is built from (plan-v0.2 C23b; DESIGN §15.5):
 * `settingsLevel` (a file's level by its path), `settingsFindings` (a settings file against the
 * registry) and `withParamSettings` (the registry plus a dataset's View and scorer params).
 */
import { describe, expect, it } from 'vitest';
import {
  createSettingsRegistry,
  paramSettings,
  settingsFindings,
  settingsLevel,
  withParamSettings,
} from './index.js';

function registry() {
  const reg = createSettingsRegistry();
  reg.registerSettings('demo', {
    'demo.flag': {
      type: 'boolean',
      default: false,
      tier: 'basic',
      levels: ['built-in', 'user'],
      section: 'S',
    },
    'demo.device': {
      type: 'number',
      default: 1,
      tier: 'basic',
      levels: ['built-in', 'device'],
      section: 'S',
    },
  });
  reg.registerSettings('view.near', paramSettings('view', 'near', { max_km: 2.5 }));
  return reg;
}

describe('settingsLevel: a settings file’s level by its path', () => {
  it.each([
    ['catalog/settings/ui.json', 'catalog'],
    ['/data/catalog/settings/ui.json', 'catalog'],
    ['~demo/settings/user.json', 'user'],
    ['/data/~demo/settings/user.json', 'user'],
    ['/tmp/x/user.json', undefined],
    ['catalog/settings/deep/ui.json', undefined],
  ])('%s → %s', (file, level) => {
    expect(settingsLevel(file)).toBe(level);
  });
});

describe('settingsFindings: a settings file against the registry', () => {
  it('a known key at an allowed level, $schema and v: nothing', () => {
    const value = { $schema: 'urn:trip:schema:settings', v: 1, 'demo.flag': true };
    expect(settingsFindings(registry(), '~demo/settings/user.json', value)).toEqual([]);
  });

  it('an unknown key: one unknown-field warning at its pointer', () => {
    const found = settingsFindings(registry(), '~demo/settings/user.json', { 'demo.nope': 1 });
    expect(found).toEqual([
      {
        check: 'data',
        code: 'unknown-key',
        file: '~demo/settings/user.json',
        path: '/demo.nope',
        message: 'unknown field (an x- prefix keeps it without a warning)',
      },
    ]);
  });

  it('an x- key is kept quiet, as the wording says', () => {
    expect(settingsFindings(registry(), '~demo/settings/user.json', { 'x-mine': 1 })).toEqual([]);
  });

  it('a level the key can’t be set at warns only when the level is known', () => {
    const value = { 'demo.device': 2 };
    const atUser = settingsFindings(registry(), '~demo/settings/user.json', value);
    expect(atUser.map((f) => f.code)).toEqual(['level-not-allowed']);
    expect(settingsFindings(registry(), '/tmp/user.json', value)).toEqual([]);
  });

  it('the wrong type warns with or without a level', () => {
    expect(settingsFindings(registry(), '/tmp/user.json', { 'demo.flag': 'yes' })).toMatchObject([
      { code: 'wrong-type', path: '/demo.flag' },
    ]);
  });

  it('a non-object file gives nothing (the schema pass reports it)', () => {
    expect(settingsFindings(registry(), '/tmp/user.json', [1, 2])).toEqual([]);
  });
});

describe('withParamSettings: the registry plus a dataset’s View and scorer params', () => {
  it('adds a new View’s and scorer’s params and keeps the base keys', () => {
    const out = withParamSettings(registry(), {
      view: { far: { source: 'places', params: { min_km: 9.5 } } },
      scorer: { relevance: { expr: 'x', params: { hard: 3 } } },
    });
    expect(out.get('view.far.min_km')).toMatchObject({ type: 'number', default: 9.5 });
    expect(out.get('scorer.relevance.hard')).toMatchObject({ default: 3 });
    expect(out.get('demo.flag')).toMatchObject({ type: 'boolean', namespace: 'demo' });
    expect(out.get('view.near.max_km')).toMatchObject({ default: 2.5 });
  });

  it('a same-ID View replaces the base View’s params (a dropped param is no longer a key)', () => {
    const out = withParamSettings(registry(), {
      view: { near: { source: 'places', params: { radius: true } } },
    });
    expect(out.get('view.near.max_km')).toBeUndefined();
    expect(out.get('view.near.radius')).toMatchObject({ type: 'boolean', default: true });
  });

  it('leaves the base registry as it was', () => {
    const base = registry();
    withParamSettings(base, { view: { far: { params: { min_km: 9.5 } } } });
    expect(base.get('view.far.min_km')).toBeUndefined();
  });

  it('a param with no usable default gives no setting', () => {
    const out = withParamSettings(registry(), { view: { far: { params: { gone: null } } } });
    expect(out.keys().filter((k) => k.startsWith('view.far.'))).toEqual([]);
  });
});
