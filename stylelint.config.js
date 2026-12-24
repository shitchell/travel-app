/**
 * Raw style values are banned outside custom-property definitions (BUILD 6: strict-value;
 * DESIGN §15.8 "color, size and font properties"; C13 GAP-T1 adds sizes, radius, line-height,
 * insets, font-weight and shadows, with `0`, `auto`, `100%` and `none` still allowed).
 */
export default {
  extends: ['stylelint-config-standard'],
  // Build output is minified and gitignored; lint the source CSS only (as eslint.config.js does).
  ignoreFiles: ['**/dist/**', '**/dist-test/**', '.claude/worktrees/**'],
  plugins: ['stylelint-declaration-strict-value'],
  rules: {
    'scale-unlimited/declaration-strict-value': [
      [
        '/color$/',
        'fill',
        'stroke',
        'margin',
        'padding',
        'gap',
        'font-size',
        'font-family',
        'font-weight',
        'line-height',
        'z-index',
        '/^(min-|max-)?(width|height)$/',
        'border-radius',
        'inset',
        'top',
        'right',
        'bottom',
        'left',
        'box-shadow',
      ],
      {
        ignoreValues: [
          'inherit',
          'initial',
          'unset',
          'currentcolor',
          'transparent',
          '0',
          'auto',
          '100%',
          // The screen's height (the shell's floor under the tab bar, UX47-4): not a scale value.
          '100vh',
          '100dvh',
          'none',
        ],
      },
    ],
  },
};
