/**
 * The app's built-in widgets register through the plugin entry point, the same `register(api)`
 * any plugin uses (DESIGN §10.1 "Built-ins use the same entry point", §15.2 "`registerWidget(spec,
 * component)` … built-ins register the same way"; design:D97, design:D141; spec-gate digest
 * `.ai/c13-spec.md` W1, GAP-W1).
 *
 * GAP-W1: `Stack`, `Columns`, `Banner`, `CollectionIndex`, `CollectionList`, `RecordDetail`,
 * `SettingsRaw`, `TripList`.
 */
import { createAjv, layoutInstances, loadPlugins } from '@trip/core';
import type { PluginApi } from '@trip/core';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PUSH_ONLY_KEYS } from '../settings-pages.js';
import { pairLinkText, register } from './index.js';
import { hiddenKeys } from './settings-pages.js';

const GAP_W1 = [
  'Stack',
  'Columns',
  'Banner',
  'CollectionIndex',
  'CollectionList',
  'RecordDetail',
  'SettingsRaw',
  'TripList',
];
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

const host = () => loadPlugins([{ name: 'app-widgets', register }]);

describe('widgets register(api) (W1, GAP-W1)', () => {
  it('registers every GAP-W1 widget, each name once, with no warnings', () => {
    const h = host();
    const names = h.widgets().map((w) => w.spec.name);
    expect(names).toEqual(expect.arrayContaining(GAP_W1));
    expect(new Set(names).size).toBe(names.length);
    expect(h.warnings).toEqual([]);
  });

  it('every spec has a version (number or string) and a component', () => {
    for (const w of host().widgets()) {
      expect(['number', 'string'], w.spec.name).toContain(typeof w.spec.version);
      expect(typeof w.component, w.spec.name).toBe('function');
    }
  });

  it('every propsSchema a widget declares compiles as JSON Schema (it is validated before render)', () => {
    const ajv = createAjv();
    for (const w of host().widgets()) {
      if (w.spec.propsSchema === undefined) continue;
      expect(() => ajv.compile(w.spec.propsSchema as object), w.spec.name).not.toThrow();
    }
  });

  it('registers only through registerWidget: no defaults, no settings', () => {
    const calls: string[] = [];
    const api: PluginApi = {
      registerDefaults: () => calls.push('registerDefaults'),
      registerSettings: () => calls.push('registerSettings'),
      registerWidget: () => calls.push('registerWidget'),
    };
    register(api);
    expect(calls.length).toBeGreaterThanOrEqual(GAP_W1.length);
    expect(new Set(calls)).toEqual(new Set(['registerWidget']));
  });

  it('every widget the built-in default layout names is registered', () => {
    const layout = JSON.parse(
      readFileSync(join(ROOT, 'defaults', 'layouts', 'default.json'), 'utf8'),
    ) as unknown;
    const names = new Set(
      host()
        .widgets()
        .map((w) => w.spec.name),
    );
    const used = layoutInstances(layout).map((i) => i.w);
    expect(used.length).toBeGreaterThan(0);
    for (const w of used) expect(names, w).toContain(w);
  });
});

describe("SettingsRaw's link to the pairing screen (C22b round 1, UX-05)", () => {
  it('without a push block: "Pair or add live updates"', () => {
    expect(pairLinkText(false)).toBe('Pair or add live updates');
  });
  it('with a push block stored: names notifications', () => {
    expect(pairLinkText(true)).toMatch(/notifications/i);
  });
});

describe('the push-only settings need push paired and notifications on (C28 UX-01)', () => {
  it('hides them while either is missing', () => {
    expect(hiddenKeys({})).toBe(PUSH_ONLY_KEYS);
    expect(hiddenKeys({ pushPaired: true })).toBe(PUSH_ONLY_KEYS);
    expect(hiddenKeys({ pushPaired: true, notificationsOn: false })).toBe(PUSH_ONLY_KEYS);
    expect(hiddenKeys({ notificationsOn: true })).toBe(PUSH_ONLY_KEYS);
  });
  it('offers them with both', () => {
    expect(hiddenKeys({ pushPaired: true, notificationsOn: true }).size).toBe(0);
  });
});
