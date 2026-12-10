/**
 * Design tokens as settings, their CSS and their use (DESIGN §15.1, §15.8; design:D140,
 * design:D165, design:D166; spec-gate digest `.ai/c13-spec.md` T1, T2, GAP-T2, GAP-T3).
 *
 * - `tokenDeclarations(registry)`: the registered `css-token` settings, in registration order.
 * - `generateTokensCss(registry)`: the token CSS the app ships: every token's built-in value in
 *   `:root`; a `mode`-qualified `{light, dark}` default puts `light` in `:root` and `dark` under
 *   `@media (prefers-color-scheme: dark)`. A value or var that could break out of its
 *   declaration is refused (throws).
 * - `checkTokenUse({registered, files})`: every `var(--…)` the CSS uses is registered, every
 *   registered token is used, and no file but the generated one declares a registered var.
 *
 * Pure, no `node:` imports (`travel-app:P24`).
 */
import type { SettingsRegistry } from './settings.js';

/** One registered token: its setting key, CSS var, `token_kind` and token layer. */
export interface TokenDeclaration {
  key: string;
  var: string;
  kind: string;
  layer: string;
  default: unknown;
}

export function tokenDeclarations(registry: SettingsRegistry): TokenDeclaration[] {
  const out: TokenDeclaration[] = [];
  for (const key of registry.keys()) {
    const decl = registry.get(key);
    if (decl?.type !== 'css-token') continue;
    out.push({
      key,
      var: String(decl['var']),
      kind: String(decl['token_kind']),
      layer: String(decl['layer']),
      default: decl.default,
    });
  }
  return out;
}

const VAR_NAME = /^--[A-Za-z0-9_-]+$/;
/** Characters that would end a declaration or a block. */
const BREAKOUT = /[;{}]|\/\*|\*\//;

/** A token's value checked for use in a declaration, or a throw naming the token. */
function safeValue(token: TokenDeclaration, value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || BREAKOUT.test(value)) {
    throw new Error(
      `token ${token.key} (${token.var}): ${JSON.stringify(value)} is not a CSS value it can take`,
    );
  }
  return value.trim();
}

/** The `:root` value and the dark value (if any) of a token's built-in default. */
function values(token: TokenDeclaration): { base: string; dark?: string } {
  const d = token.default;
  if (typeof d === 'object' && d !== null && !Array.isArray(d)) {
    const modes = d as Record<string, unknown>;
    const first = Object.values(modes)[0];
    const base = safeValue(token, Object.hasOwn(modes, 'light') ? modes['light'] : first);
    return Object.hasOwn(modes, 'dark')
      ? { base, dark: safeValue(token, modes['dark']) }
      : { base };
  }
  return { base: safeValue(token, d) };
}

export function generateTokensCss(registry: SettingsRegistry): string {
  const root: string[] = [];
  const dark: string[] = [];
  for (const token of tokenDeclarations(registry)) {
    if (!VAR_NAME.test(token.var)) {
      throw new Error(
        `token ${token.key}: ${JSON.stringify(token.var)} is not a CSS custom property`,
      );
    }
    const v = values(token);
    root.push(`  ${token.var}: ${v.base};`);
    if (v.dark !== undefined) dark.push(`    ${token.var}: ${v.dark};`);
  }
  let css =
    '/* Generated from the registered css-token settings (scripts/gen-tokens.mjs); do not edit. */\n' +
    `:root {\n${root.join('\n')}\n}\n`;
  if (dark.length > 0) {
    css += `\n@media (prefers-color-scheme: dark) {\n  :root {\n${dark.join('\n')}\n  }\n}\n`;
  }
  return css;
}

/** A problem the token validator finds. */
export interface TokenProblem {
  code: 'unregistered-var' | 'unused-token' | 'token-redefined';
  var: string;
  file?: string;
  message: string;
}

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

export function checkTokenUse(input: {
  registered: readonly string[];
  files: Record<string, string>;
}): TokenProblem[] {
  const registered = new Set(input.registered);
  const used = new Set<string>();
  const problems: TokenProblem[] = [];
  for (const file of Object.keys(input.files).sort()) {
    const css = stripComments(input.files[file] ?? '');
    const unregistered = new Set<string>();
    for (const m of css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
      const name = m[1] ?? '';
      used.add(name);
      if (!registered.has(name)) unregistered.add(name);
    }
    for (const name of unregistered) {
      problems.push({
        code: 'unregistered-var',
        var: name,
        file,
        message: `${file} uses var(${name}), which no css-token setting registers`,
      });
    }
    const redefined = new Set<string>();
    for (const m of css.matchAll(/(?:^|[;{\s])(--[A-Za-z0-9_-]+)\s*:/g)) {
      const name = m[1] ?? '';
      if (registered.has(name)) redefined.add(name);
    }
    for (const name of redefined) {
      problems.push({
        code: 'token-redefined',
        var: name,
        file,
        message: `${file} declares ${name}, which shadows its css-token setting`,
      });
    }
  }
  for (const name of input.registered) {
    if (!used.has(name)) {
      problems.push({
        code: 'unused-token',
        var: name,
        message: `${name} is registered but no CSS uses it`,
      });
    }
  }
  return problems;
}
