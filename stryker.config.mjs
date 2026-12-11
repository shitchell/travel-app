// Stryker: the mutation run on `core` (BUILD-v52 5.6 "mutation" row; residue R-05, R6-02), run by
// scripts/gates/mutation-floor (`pnpm test:mutate`), which reads the JSON report and applies the floor.
// `@trip/*` resolves to source (vitest.config.ts), so no build runs first.

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  // pnpm's strict node_modules hides the runner from core's default '@stryker-mutator/*' scan.
  plugins: ['@stryker-mutator/vitest-runner'],
  vitest: {
    // Core's unit and golden tests only (vitest.config.ts's projects, narrowed to packages/core).
    configFile: 'vitest.mutation.config.ts',
  },
  mutate: ['packages/core/src/**/*.ts', '!packages/core/src/**/*.test.ts'],
  // The sandbox copies the checkout; leave out other chunks' worktrees and build/test output.
  ignorePatterns: [
    '.claude/worktrees',
    '**/dist',
    '**/dist-test',
    'test-results',
    'playwright-report',
    'reports',
  ],
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'json'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  // Leave CPUs for the rest of the machine (12 here; an emulator may be running).
  concurrency: 8,
  // Time budget: the first full run found 9048 mutants, 2086 of them static (23%) taking 86% of
  // the run time (each static mutant reruns every test). Static mutants are reported as Ignored and
  // left out of the score (scripts/gates/mutation-floor counts only Killed/Timeout/Survived/NoCoverage).
  ignoreStatic: true,
  // The gate decides pass/fail against .ai/mutation-floor.json, not Stryker.
  thresholds: { high: 80, low: 60, break: null },
  tempDirName: '.stryker-tmp',
  cleanTempDir: true,
};
