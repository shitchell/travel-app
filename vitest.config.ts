import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Test tiers (BUILD 5.6): each tier is its own project, picked by file suffix. */
export const golden = 'packages/*/src/**/*.golden.test.ts';
export const cli = 'packages/*/src/**/*.cli.test.ts';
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
          include: ['packages/*/src/**/*.test.ts'],
          exclude: [golden, cli, '**/node_modules/**'],
          setupFiles,
        },
      },
      { resolve, test: { name: 'golden', include: [golden], setupFiles } },
      { resolve, test: { name: 'cli', include: [cli], setupFiles } },
    ],
  },
});
