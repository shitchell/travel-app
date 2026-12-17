/**
 * Bundles the `trip` CLI into one ESM file (plan v0.1 C10; residue C10-06; BUILD §4.5 "one bundled
 * file"; design:D78, build:D6).
 *
 *   node scripts/bundle.mjs [--entry <path relative to packages/cli>] [--outfile <path>]
 *
 * esbuild bundles `--entry` (default `src/main.ts`; the broker suite's driver is
 * `e2e/broker/main.ts`, plan v0.2 C21, spec C21-01) for node 22, with every `@trip/<pkg>`
 * resolved to `packages/<pkg>/src/index.ts` (as vitest.config.ts resolves them), so no prior
 * `tsc` build is needed. An import with a `?raw` suffix loads the file as a string (as Vite
 * does; the broker suite embeds its fixture that way). A banner gives CommonJS dependencies a
 * `require`. The default outfile is `packages/cli/dist/trip.mjs`; the outfile's path is printed.
 * Any esbuild error exits non-zero. `__TRIP_APP_SHA__` is defined as `git rev-parse HEAD` in this
 * package's checkout, or null outside one (`GET v1/version` of `trip reminders serve`, residue
 * C22a-10).
 */
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const pkg = fileURLToPath(new URL('..', import.meta.url));
const packages = resolve(pkg, '..');

const args = process.argv.slice(2);
let outfile = resolve(pkg, 'dist', 'trip.mjs');
let entry = 'src/main.ts';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--outfile' && args[i + 1] !== undefined) {
    outfile = resolve(args[i + 1]);
    i++;
  } else if (args[i] === '--entry' && args[i + 1] !== undefined) {
    entry = args[i + 1];
    i++;
  } else {
    process.stderr.write(
      `usage: node scripts/bundle.mjs [--entry <path relative to packages/cli>] [--outfile <path>]\n`,
    );
    process.exit(2);
  }
}

const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: pkg, encoding: 'utf8' });
const sha =
  head.status === 0 && /^[0-9a-f]{40}$/.test(head.stdout.trim()) ? head.stdout.trim() : null;

await build({
  entryPoints: [resolve(pkg, entry)],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile,
  logLevel: 'warning',
  define: { __TRIP_APP_SHA__: JSON.stringify(sha) },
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
        // `<file>?raw`: the file's text as the default export (Vite's `?raw`).
        b.onResolve({ filter: /\?raw$/ }, (a) => ({
          path: resolve(a.resolveDir, a.path.slice(0, -'?raw'.length)),
          namespace: 'trip-raw',
        }));
        b.onLoad({ filter: /.*/, namespace: 'trip-raw' }, async (a) => ({
          contents: await readFile(a.path, 'utf8'),
          loader: 'text',
        }));
      },
    },
  ],
});

process.stdout.write(`${outfile}\n`);
