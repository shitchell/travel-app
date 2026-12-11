import { defineConfig } from 'vitest/config';
import { cli, golden, resolve, setupFiles } from './vitest.config';

/**
 * The tests Stryker runs (stryker.config.mjs): core's unit and golden tiers from vitest.config.ts,
 * narrowed to packages/core. The vitest runner has no project filter and ignores `dir` for projects.
 */
const coreGolden = golden.replace('packages/*/', 'packages/core/');

export default defineConfig({
  test: {
    projects: [
      {
        resolve,
        test: {
          name: 'unit',
          include: ['packages/core/src/**/*.test.ts'],
          exclude: [golden, cli, '**/node_modules/**'],
          setupFiles,
        },
      },
      { resolve, test: { name: 'golden', include: [coreGolden], setupFiles } },
    ],
  },
});
