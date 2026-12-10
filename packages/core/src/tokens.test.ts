/**
 * Design tokens as settings, their CSS and their use (DESIGN §15.1, §15.8; design:D140,
 * design:D165, design:D166; spec-gate digest `.ai/c13-spec.md` T1, T2, GAP-T2, GAP-T3).
 *
 * - `tokenDeclarations(registry)`: the registered `css-token` settings, in registration order, as
 *   `{key, var, kind, layer}` (`kind` is the declaration's `token_kind`).
 * - `generateTokensCss(registry)`: the token CSS the app ships (GAP-T3): every token's built-in
 *   value in `:root`; a `mode`-qualified `{light, dark}` default puts `light` in `:root` and `dark`
 *   in `@media (prefers-color-scheme: dark) { :root { … } }` (GAP-T2). A value that could break
 *   out of its declaration (`;`, `{`, `}`) is refused (throws).
 * - `checkTokenUse({registered, files})`: the validator (§15.8 "every `var(--…)` used in the app's
 *   CSS is registered, and every registered token is used"). `files` are the CSS files that use
 *   tokens (path → text; the generated token file is not among them). Problems:
 *   `unregistered-var` (a `var(--x)` whose `--x` is not registered, with the file),
 *   `unused-token` (a registered var no file uses), `token-redefined` (a file other than the
 *   generated one declares a registered var, which would shadow the setting).
 */
import { describe, expect, it } from 'vitest';
import { createSettingsRegistry } from './settings.js';
import type { SettingsRegistry } from './settings.js';
import * as tokens from './tokens.js';

const LEVELS = ['built-in', 'catalog', 'device'];
const base = { type: 'css-token', tier: 'advanced', levels: LEVELS, label: 'L', section: 'Theme' };

function registry(extra: Record<string, unknown> = {}): SettingsRegistry {
  const reg = createSettingsRegistry();
  reg.registerSettings('theme-tokens', {
    'theme.color.surface': {
      ...base,
      token_kind: 'color',
      layer: 'semantic',
      var: '--color-surface',
      qualifiers: ['mode'],
      default: { light: '#fff', dark: '#121212' },
    },
    'theme.space.page': {
      ...base,
      token_kind: 'length',
      layer: 'semantic',
      var: '--space-page',
      default: '16px',
    },
    ...extra,
  });
  reg.registerSettings('ui', {
    'ui.tab_cap': { type: 'number', default: 4, tier: 'basic', levels: LEVELS, section: 'Layout' },
  });
  return reg;
}

/** The body of the first block opened by `opener` (up to its matching `}`). */
function block(css: string, opener: RegExp): string | undefined {
  const m = opener.exec(css);
  if (m === null) return undefined;
  let depth = 0;
  const start = m.index + m[0].length;
  for (let i = start; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      if (depth === 0) return css.slice(start, i);
      depth--;
    }
  }
  return undefined;
}

const ROOT = /^:root\s*\{/m;
const DARK = /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{/;

describe('tokenDeclarations', () => {
  it('lists the css-token settings only, in registration order, with var, kind and layer', () => {
    expect(tokens.tokenDeclarations(registry())).toEqual([
      expect.objectContaining({
        key: 'theme.color.surface',
        var: '--color-surface',
        kind: 'color',
        layer: 'semantic',
      }),
      expect.objectContaining({
        key: 'theme.space.page',
        var: '--space-page',
        kind: 'length',
        layer: 'semantic',
      }),
    ]);
  });
});

describe('generateTokensCss (GAP-T2, GAP-T3)', () => {
  it('says it is generated', () => {
    expect(tokens.generateTokensCss(registry())).toMatch(/generated/i);
  });

  it('puts every token in :root with its light (or only) value', () => {
    const root = block(tokens.generateTokensCss(registry()), ROOT);
    expect(root).toBeDefined();
    expect(root).toMatch(/--color-surface:\s*#fff;/);
    expect(root).toMatch(/--space-page:\s*16px;/);
  });

  it('puts the dark value of a mode-qualified token under prefers-color-scheme: dark', () => {
    const media = block(tokens.generateTokensCss(registry()), DARK);
    expect(media).toBeDefined();
    const root = block(media ?? '', /:root\s*\{/);
    expect(root).toMatch(/--color-surface:\s*#121212;/);
  });

  it('leaves a token with one value out of the dark block', () => {
    const media = block(tokens.generateTokensCss(registry()), DARK) ?? '';
    expect(media).not.toContain('--space-page');
  });

  it('emits no setting that is not a css-token', () => {
    expect(tokens.generateTokensCss(registry())).not.toContain('tab_cap');
  });

  it('is deterministic: the same registry gives the same text', () => {
    expect(tokens.generateTokensCss(registry())).toBe(tokens.generateTokensCss(registry()));
  });

  it('refuses a value that would break out of its declaration (new: no CSS injection)', () => {
    const reg = registry({
      'theme.color.bad': {
        ...base,
        token_kind: 'color',
        layer: 'semantic',
        var: '--color-bad',
        default: 'red; } body { display: none',
      },
    });
    expect(() => tokens.generateTokensCss(reg)).toThrow(/--color-bad|theme\.color\.bad/);
  });
});

describe('checkTokenUse: the token validator (T2, design:D166)', () => {
  const registered = ['--color-surface', '--space-page'];
  const good =
    'body {\n  padding: var(--space-page);\n  background-color: var(--color-surface);\n}\n';

  it('passes when every var used is registered and every token is used', () => {
    expect(tokens.checkTokenUse({ registered, files: { 'a.css': good } })).toEqual([]);
  });

  it('bite: a var(--x) that is not registered is an unregistered-var naming the file', () => {
    const files = { 'a.css': good, 'w.css': '.w {\n  color: var(--color-nope);\n}\n' };
    expect(tokens.checkTokenUse({ registered, files })).toEqual([
      expect.objectContaining({ code: 'unregistered-var', var: '--color-nope', file: 'w.css' }),
    ]);
  });

  it('bite: a registered token no file uses is an unused-token', () => {
    const files = { 'a.css': 'body {\n  padding: var(--space-page);\n}\n' };
    expect(tokens.checkTokenUse({ registered, files })).toEqual([
      expect.objectContaining({ code: 'unused-token', var: '--color-surface' }),
    ]);
  });

  it('counts a use spread across files, with a fallback, and with inner spaces', () => {
    const files = {
      'a.css': 'body {\n  padding: var( --space-page );\n}\n',
      'b.css': '.x {\n  color: var(--color-surface, currentcolor);\n}\n',
    };
    expect(tokens.checkTokenUse({ registered, files })).toEqual([]);
  });

  it('a declaration of a var is not a use of it', () => {
    const files = {
      'a.css': ':root {\n  --color-surface: #fff;\n}\nbody {\n  padding: var(--space-page);\n}\n',
    };
    const problems = tokens.checkTokenUse({ registered, files });
    expect(problems).toContainEqual(
      expect.objectContaining({ code: 'unused-token', var: '--color-surface' }),
    );
  });

  it('bite: a file redeclaring a registered token is a token-redefined naming the file (new)', () => {
    const files = { 'a.css': good, 'b.css': ':root {\n  --space-page: 8px;\n}\n' };
    expect(tokens.checkTokenUse({ registered, files })).toEqual([
      expect.objectContaining({ code: 'token-redefined', var: '--space-page', file: 'b.css' }),
    ]);
  });
});
