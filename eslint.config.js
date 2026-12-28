'use strict';

const js = require('@eslint/js');
const globals = require('globals');

const baseRules = {
  // Warnings instead of errors for common patterns tolerated in existing code
  // `catch (_)` marks errors that are discarded on purpose
  'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-console': 'off',
  'no-constant-condition': 'off',
  'require-atomic-updates': 'off',
  // `x != null` deliberately checks null and undefined at once
  eqeqeq: ['warn', 'always', { null: 'ignore' }],
  // "Today" is the date in the business time zone, not the UTC date (still the previous day until 1 or 2 am)
  'no-restricted-syntax': [
    'error',
    {
      selector: "CallExpression[callee.property.name='slice'][callee.object.callee.property.name='toISOString'][callee.object.callee.object.type='NewExpression'][callee.object.callee.object.arguments.length=0]",
      message: 'UTC date instead of the business date: use businessToday() from src/utils.js or todayIso() from public/js/ui.js.',
    },
  ],
};

module.exports = [
  // floorplan/: generated project map (its own script format, not application code)
  { ignores: ['node_modules/**', 'data/**', 'work/**', 'public/js/package.json', 'floorplan/**', 'public/vendor/**', 'website/dist/**', '.100x/**'] },
  js.configs.recommended,
  {
    // Backend, tests, CLI scripts: CommonJS, Node globals
    files: ['src/**/*.js', 'test/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: baseRules,
  },
  {
    // Frontend: ES modules, browser globals
    files: ['public/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: baseRules,
  },
  {
    // ESM scripts (ui-smoke, based on jsdom) and the project page
    files: ['scripts/**/*.mjs', 'website/**/*.mjs', 'website/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
    rules: baseRules,
  },
];
