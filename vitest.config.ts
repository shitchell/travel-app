import { defineConfig } from 'vitest/config';

/** Test tiers (BUILD 5.6): each tier is its own project, picked by file suffix. */
const golden = 'packages/*/src/**/*.golden.test.ts';
const cli = 'packages/*/src/**/*.cli.test.ts';
const setupFiles = ['./vitest.setup.ts'];

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.test.ts'],
          exclude: [golden, cli, '**/node_modules/**'],
          setupFiles,
        },
      },
      { test: { name: 'golden', include: [golden], setupFiles } },
      { test: { name: 'cli', include: [cli], setupFiles } },
    ],
  },
});
