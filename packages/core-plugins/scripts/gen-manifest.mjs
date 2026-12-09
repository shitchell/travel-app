/**
 * Generates `src/manifest.generated.ts` from the repo-root `defaults/manifest.json`, so the
 * built-in manifest is read at build time and core-plugins' `meta.manifest` needs no runtime file
 * read (DESIGN §10.1; residue C3-01). Run by the package's `build` before `tsc`; the generated
 * file is committed, and `manifest.test.ts` fails when it drifts from the JSON file. The JSON
 * text sits in a template literal, which the formatter leaves as it is.
 *
 *   node packages/core-plugins/scripts/gen-manifest.mjs [--check]
 *
 * `--check` writes nothing and exits 1 when the generated file is out of date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../../../defaults/manifest.json', import.meta.url));
const target = fileURLToPath(new URL('../src/manifest.generated.ts', import.meta.url));

const json = JSON.stringify(JSON.parse(readFileSync(source, 'utf8')), null, 2);
const literal = json.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
const text = `// Generated from defaults/manifest.json by scripts/gen-manifest.mjs; do not edit.
import type { BuiltinManifest } from './manifest-types.js';

/** The built-in collection manifest (defaults/manifest.json), as read at build time. */
export const manifest = JSON.parse(\`${literal}\`) as BuiltinManifest;
`;

if (process.argv.includes('--check')) {
  let current;
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    current = undefined;
  }
  if (current !== text) {
    process.stderr.write(`${target} is out of date: run scripts/gen-manifest.mjs\n`);
    process.exit(1);
  }
} else {
  writeFileSync(target, text);
}
