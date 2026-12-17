import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Test tiers (BUILD 5.6): each tier is its own project, picked by file suffix. */
export const golden = 'packages/*/src/**/*.golden.test.ts';
export const cli = 'packages/*/src/**/*.cli.test.ts';
/** The broker suite's tests (plan v0.2 C21; spec C21-09): pure parts unit, the baseline cli. */
export const e2eUnit = 'packages/cli/e2e/**/*.test.ts';
export const e2eCli = 'packages/cli/e2e/**/*.cli.test.ts';
export const setupFiles = ['./vitest.setup.ts'];

/**
 * `@trip/<pkg>` resolves to the package's source, as tsconfig.json's `paths` does, so the tests
 * don't need a prior build (ci-checks runs them before `build`).
 */
export const resolve = {
  alias: [
    {
      find: /^@trip\/([a-z-]+)$/,
      replacement: fileURLToPath(new URL('./packages/$1/src/index.ts', import.meta.url)),
    },
  ],
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve,
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.test.ts', e2eUnit],
          exclude: [golden, cli, e2eCli, '**/node_modules/**'],
          setupFiles,
        },
      },
      { resolve, test: { name: 'golden', include: [golden], setupFiles } },
      { resolve, test: { name: 'cli', include: [cli, e2eCli], setupFiles } },
    ],
  },
});
