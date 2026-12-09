/**
 * Builds the browser's standalone validators (DESIGN §9; residue R3-10; design:D74). Run by
 * `@trip/core`'s `build` after `tsc`, so `createAjv` comes from `dist/`.
 *
 * Compiles every `schema/*.json` (repo root) with the Ajv instance `createAjv` makes plus only
 * the standalone code options, generates standalone code for all of them, and bundles it with
 * esbuild to `dist/validators.js`, which exports `validators`: a frozen object mapping each
 * schema's `$id` to its validator. The metafile goes to `dist/validators.meta.json` for the
 * ajv-build gate. The generated standalone code is never written to disk: esbuild reads it from
 * a virtual module. Any esbuild error exits non-zero.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import standaloneCode from 'ajv/dist/standalone/index.js';
import { build } from 'esbuild';
import { createAjv } from '../dist/validator.js';

const pkg = fileURLToPath(new URL('..', import.meta.url));
const schemaDir = join(pkg, '..', '..', 'schema');
const dist = join(pkg, 'dist');
const GENERATED = 'trip-validators:standalone';

const ids = [];
const ajv = createAjv({ code: { source: true, esm: true } });
for (const file of readdirSync(schemaDir)
  .filter((f) => f.endsWith('.json'))
  .sort()) {
  const schema = JSON.parse(readFileSync(join(schemaDir, file), 'utf8'));
  if (typeof schema.$id !== 'string') throw new Error(`schema/${file} has no $id`);
  ajv.addSchema(schema);
  ids.push(schema.$id);
}

// Standalone exports must be identifiers, so each `$id` gets an index name; the entry maps back.
const exportNames = Object.fromEntries(ids.map((id, i) => [`v${String(i)}`, id]));
const generated = standaloneCode(ajv, exportNames);
const entry = [
  `import * as generated from ${JSON.stringify(GENERATED)};`,
  'export const validators = Object.freeze({',
  ...ids.map((id, i) => `  ${JSON.stringify(id)}: generated.v${String(i)},`),
  '});',
  '',
].join('\n');

const result = await build({
  stdin: { contents: entry, resolveDir: pkg, sourcefile: 'validators-entry.mjs' },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  metafile: true,
  outfile: join(dist, 'validators.js'),
  logLevel: 'warning',
  plugins: [
    {
      name: 'standalone-validators',
      setup(b) {
        b.onResolve({ filter: /^trip-validators:standalone$/ }, (args) => ({
          path: args.path,
          namespace: 'trip-validators',
        }));
        b.onLoad({ filter: /.*/, namespace: 'trip-validators' }, () => ({
          contents: generated,
          loader: 'js',
          resolveDir: pkg,
        }));
      },
    },
  ],
});

writeFileSync(join(dist, 'validators.meta.json'), `${JSON.stringify(result.metafile, null, 2)}\n`);
writeFileSync(
  join(dist, 'validators.d.ts'),
  `import type { ErrorObject } from 'ajv';

/** A standalone validator: true when the data is valid; on false, \`errors\` says why. */
export interface StandaloneValidator {
  (data: unknown): boolean;
  errors?: ErrorObject[] | null;
}

/** Each schema's \`$id\` mapped to its compiled validator (frozen). */
export declare const validators: Readonly<Record<string, StandaloneValidator>>;
`,
);
