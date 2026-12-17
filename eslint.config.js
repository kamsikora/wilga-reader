import globals from 'globals';

export default [
  {
    ignores: [
      'src/vendor/',
      'public/vendor/',
      'dist/',
      'node_modules/',
      '.maister/',
    ],
  },
  {
    files: ['**/*.{js,mjs}'],
    rules: {
      'no-undef': 'error',
      'no-global-assign': 'error',
    },
  },
  {
    files: ['src/main.js'],
    languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } },
  },
  {
    files: ['public/background.js'],
    languageOptions: {
      globals: { ...globals.serviceworker, chrome: 'readonly' },
    },
  },
  {
    files: ['src/tts.worker.js'],
    languageOptions: { globals: globals.worker },
  },
  {
    files: ['src/wav.js'],
    languageOptions: { globals: { Blob: 'readonly' } },
  },
  {
    files: ['scripts/**/*.{js,mjs}', 'test/**/*.{js,mjs}', '*.config.{js,mjs}'],
    languageOptions: { globals: globals.nodeBuiltin },
  },
];
