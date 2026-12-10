/**
 * Generates `src/tokens.css` from the built-in css-token settings (core-plugins `register` →
 * `defaults/settings/theme-tokens.json`) with core's `generateTokensCss` (DESIGN §15.8;
 * design:D165; spec-gate digest `.ai/c13-spec.md` GAP-T3). Run by the package's `build` and
 * `build:test` before Vite, from the built `@trip/core` and `@trip/core-plugins`; the generated
 * file is committed, and `tokens-css.test.ts` fails when it drifts.
 *
 *   node packages/app/scripts/gen-tokens.mjs [--check]
 *
 * `--check` writes nothing and exits 1 when `src/tokens.css` is out of date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateTokensCss, loadPlugins } from '@trip/core';
import { register } from '@trip/core-plugins';

const target = fileURLToPath(new URL('../src/tokens.css', import.meta.url));
const text = generateTokensCss(loadPlugins([{ name: 'core-plugins', register }]).settings);

if (process.argv.includes('--check')) {
  let current;
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    current = undefined;
  }
  if (current !== text) {
    process.stderr.write(`${target} is out of date: run scripts/gen-tokens.mjs\n`);
    process.exit(1);
  }
} else {
  writeFileSync(target, text);
}
