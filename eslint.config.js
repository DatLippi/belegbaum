'use strict';

const js = require('@eslint/js');
const globals = require('globals');

const baseRules = {
  // Warnungen statt Fehler für übliche, tolerierte Muster im Bestandscode
  // `catch (_)` markiert bewusst verworfene Fehler
  'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-console': 'off',
  'no-constant-condition': 'off',
  'require-atomic-updates': 'off',
  // `x != null` prüft absichtlich null und undefined zugleich
  eqeqeq: ['warn', 'always', { null: 'ignore' }],
  // „Heute“ ist das Datum in der Geschäftszeitzone, nicht das UTC-Datum (bis 1 bzw. 2 Uhr noch der Vortag)
  'no-restricted-syntax': [
    'error',
    {
      selector: "CallExpression[callee.property.name='slice'][callee.object.callee.property.name='toISOString'][callee.object.callee.object.type='NewExpression'][callee.object.callee.object.arguments.length=0]",
      message: 'UTC-Datum statt Geschäftsdatum: businessToday() aus src/utils.js bzw. todayIso() aus public/js/ui.js verwenden.',
    },
  ],
};

module.exports = [
  // floorplan/: erzeugte Projektkarte (eigenes Skriptformat, kein Anwendungscode)
  { ignores: ['node_modules/**', 'data/**', 'work/**', 'public/js/package.json', 'floorplan/**', 'public/vendor/**', '.100x/**'] },
  js.configs.recommended,
  {
    // Backend, Tests, CLI-Skripte: CommonJS, Node-Globals
    files: ['src/**/*.js', 'test/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: baseRules,
  },
  {
    // Frontend: ES-Module, Browser-Globals
    files: ['public/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: baseRules,
  },
  {
    // ESM-Skripte (ui-smoke, jsdom-basiert)
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
    rules: baseRules,
  },
];
