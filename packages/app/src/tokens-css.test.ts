/**
 * The app's token CSS is generated from the built-in token settings and its CSS uses only those
 * tokens (DESIGN §15.8; design:D165, design:D166; spec-gate digest `.ai/c13-spec.md` T2, GAP-T3).
 *
 * - `packages/app/src/tokens.css` is `generateTokensCss` (core) over the settings registry the
 *   built-ins register (core-plugins `register` → `defaults/settings/theme-tokens.json`); this test
 *   fails when it drifts, as `manifest.test.ts` does for the generated manifest.
 * - Every other `packages/**\/*.css` file (not `dist*`, not `node_modules`) passes `checkTokenUse`
 *   against the registered vars: no unregistered `var(--…)`, no unused token, no redefinition of
 *   a token (so the raw `:root` block in `styles.css` moves to the generated file).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTokenUse, generateTokensCss, loadPlugins, tokenDeclarations } from '@trip/core';
import { register } from '@trip/core-plugins';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TOKENS_CSS = 'packages/app/src/tokens.css';

const builtins = (): ReturnType<typeof loadPlugins> =>
  loadPlugins([{ name: 'core-plugins', register }]);

/** Every CSS file under packages/ (repo-relative), skipping build output and node_modules. */
function cssFiles(): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('dist')) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) visit(full);
      else if (e.name.endsWith('.css')) out.push(relative(ROOT, full).split(sep).join('/'));
    }
  };
  visit(join(ROOT, 'packages'));
  return out.sort();
}

describe('the generated token CSS (GAP-T3)', () => {
  it('packages/app/src/tokens.css is up to date with defaults/settings/theme-tokens.json', () => {
    const want = generateTokensCss(builtins().settings);
    expect(readFileSync(join(ROOT, TOKENS_CSS), 'utf8')).toBe(want);
  });

  it('defines every built-in token var', () => {
    const css = readFileSync(join(ROOT, TOKENS_CSS), 'utf8');
    const vars = tokenDeclarations(builtins().settings).map((t) => t.var);
    expect(vars.length).toBeGreaterThan(0);
    for (const v of vars) expect(css).toContain(`${v}:`);
  });
});

describe("the app's CSS uses only registered tokens, and every token (T2)", () => {
  it('checkTokenUse over every packages/**/*.css except the generated file finds nothing', () => {
    const files = Object.fromEntries(
      cssFiles()
        .filter((f) => f !== TOKENS_CSS)
        .map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]),
    );
    expect(Object.keys(files).length).toBeGreaterThan(0);
    const registered = tokenDeclarations(builtins().settings).map((t) => t.var);
    expect(checkTokenUse({ registered, files })).toEqual([]);
  });
});
