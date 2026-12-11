import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      // Chunk worktrees are gitignored, but eslint's flat config doesn't read .gitignore: from the
      // main checkout `eslint .` would lint every chunk's in-progress code.
      '.claude/worktrees/**',
      '**/dist/**',
      '**/dist-test/**',
      'docs/**',
      'tests/fixtures/**',
      'coverage/**',
      'test-results/**',
      'playwright-report/**',
      'reports/**',
      '.stryker-tmp/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [...tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // The stage 2 phone-check kit's test page runs in Chrome on the phone, not in node.
    files: ['.ai/spikes/phone-check/page/**'],
    languageOptions: { globals: { ...globals.browser, ...globals.serviceworker } },
  },
  {
    // C0's blank fixture page and its service worker run in the browser, not in node.
    files: ['tests/e2e/fixtures/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.serviceworker } },
  },
);
