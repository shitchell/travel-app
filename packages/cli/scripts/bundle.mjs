/**
 * Bundles the `trip` CLI into one ESM file (plan v0.1 C10; residue C10-06; BUILD §4.5 "one bundled
 * file"; design:D78, build:D6).
 *
 *   node scripts/bundle.mjs [--outfile <path>]
 *
 * esbuild bundles `src/main.ts` for node 22, with every `@trip/<pkg>` resolved to
 * `packages/<pkg>/src/index.ts` (as vitest.config.ts resolves them), so no prior `tsc` build is
 * needed. A banner gives CommonJS dependencies a `require`. The default outfile is
 * `packages/cli/dist/trip.mjs`; the outfile's path is printed. Any esbuild error exits non-zero.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const pkg = fileURLToPath(new URL('..', import.meta.url));
const packages = resolve(pkg, '..');

const args = process.argv.slice(2);
let outfile = resolve(pkg, 'dist', 'trip.mjs');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--outfile' && args[i + 1] !== undefined) {
    outfile = resolve(args[i + 1]);
    i++;
  } else {
    process.stderr.write(`usage: node scripts/bundle.mjs [--outfile <path>]\n`);
    process.exit(2);
  }
}

await build({
  entryPoints: [resolve(pkg, 'src', 'main.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile,
  logLevel: 'warning',
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  plugins: [
    {
      name: 'trip-workspace',
      setup(b) {
        b.onResolve({ filter: /^@trip\/[a-z-]+$/ }, (a) => ({
          path: resolve(packages, a.path.slice('@trip/'.length), 'src', 'index.ts'),
        }));
      },
    },
  ],
});

process.stdout.write(`${outfile}\n`);
