/**
 * `calendar.add_on_items` (chunk 48, plan-v0.2 C27; DESIGN-v25 §14.2 "Settings": "whether 'Add to
 * calendar' appears on every item"): a boolean, default true, declared in
 * `defaults/settings/calendar.json` beside the other `calendar.*` settings.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildSettingsStack,
  createSettingsRegistry,
  resolveSetting,
  validateSettingsChange,
} from './index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function registry() {
  const reg = createSettingsRegistry();
  const json = JSON.parse(
    readFileSync(join(ROOT, 'defaults', 'settings', 'calendar.json'), 'utf8'),
  ) as Record<string, unknown>;
  reg.registerSettings('calendar', json);
  return reg;
}

const KEY = 'calendar.add_on_items';

describe('calendar.add_on_items', () => {
  it('is a boolean that resolves to true by default', () => {
    expect(registry().get(KEY)?.type).toBe('boolean');
    expect(resolveSetting(buildSettingsStack({ registry: registry() }), KEY)?.value).toBe(true);
  });

  it('can be turned off at the user level', () => {
    expect(validateSettingsChange(registry(), 'user', { [KEY]: false })).toEqual([]);
  });

  it('refuses a non-boolean', () => {
    const codes = validateSettingsChange(registry(), 'user', { [KEY]: 'yes' }).map((p) => p.code);
    expect(codes).toEqual(['wrong-type']);
  });
});
