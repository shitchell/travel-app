/**
 * The token editor's words (chunk 44 S6; review UX-06): where a token's value comes from.
 */
import { loadPlugins } from '@trip/core';
import { register as corePlugins } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';
import { tokenSourceText } from './theme-editor.js';

const registry = loadPlugins([{ name: 'core-plugins', register: corePlugins }]).settings;

describe('tokenSourceText: a token value source in plain words', () => {
  it.each([
    [undefined, 'Default'],
    ['built-in', 'Default'],
    ['catalog', 'Set by your data'],
    ['override', 'Changed on this device'],
    [{ scheme: 'aqua' }, 'From Aqua'],
    [{ scheme: 'other' }, 'From other'],
    [{ density: 'big' }, 'From Density: Big'],
  ] as const)('%j → %s', (source, text) => {
    expect(tokenSourceText(registry, source)).toBe(text);
  });
});
