/**
 * Generates `src/manifest.generated.ts` from the repo-root `defaults/manifest.json` and
 * `src/tasks.generated.ts` from `defaults/tasks.json`, so the built-in manifest and Task templates
 * are read at build time and core-plugins' `meta.manifest` and `meta.tasks` need no runtime file
 * read (DESIGN §10.1; residue C3-01; test-results/c6/contract.md "Core API"). Run by the
 * package's `build` before `tsc`; the generated files are committed, and `manifest.test.ts` and
 * `tasks.test.ts` fail when they drift from the JSON files. The JSON text sits in a template
 * literal, which the formatter leaves as it is.
 *
 *   node packages/core-plugins/scripts/gen-manifest.mjs [--check]
 *
 * `--check` writes nothing and exits 1 when a generated file is out of date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = (rel) => fileURLToPath(new URL(rel, import.meta.url));

function literal(source) {
  const json = JSON.stringify(JSON.parse(readFileSync(source, 'utf8')), null, 2);
  return json.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
}

const outputs = [
  {
    target: path('../src/manifest.generated.ts'),
    text: `// Generated from defaults/manifest.json by scripts/gen-manifest.mjs; do not edit.
import type { BuiltinManifest } from './manifest-types.js';

/** The built-in collection manifest (defaults/manifest.json), as read at build time. */
export const manifest = JSON.parse(\`${literal(path('../../../defaults/manifest.json'))}\`) as BuiltinManifest;
`,
  },
  {
    target: path('../src/tasks.generated.ts'),
    text: `// Generated from defaults/tasks.json by scripts/gen-manifest.mjs; do not edit.

/** The built-in Task template file (defaults/tasks.json, with its $schema), as read at build time. */
export const tasksFile = JSON.parse(\`${literal(path('../../../defaults/tasks.json'))}\`) as Record<string, unknown>;
`,
  },
];

if (process.argv.includes('--check')) {
  let stale = false;
  for (const { target, text } of outputs) {
    let current;
    try {
      current = readFileSync(target, 'utf8');
    } catch {
      current = undefined;
    }
    if (current !== text) {
      process.stderr.write(`${target} is out of date: run scripts/gen-manifest.mjs\n`);
      stale = true;
    }
  }
  if (stale) process.exit(1);
} else {
  for (const { target, text } of outputs) writeFileSync(target, text);
}
