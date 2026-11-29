/** Raw style values are banned outside custom-property definitions (BUILD 6: strict-value). */
export default {
  extends: ['stylelint-config-standard'],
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
        'z-index',
      ],
      { ignoreValues: ['inherit', 'initial', 'unset', 'currentcolor', 'transparent', '0'] },
    ],
  },
};
