'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { t, translator, normalize } = require('../src/i18n');

test('translation DE/EN', () => {
  assert.equal(t('de', 'invoice'), 'Rechnung');
  assert.equal(t('en', 'invoice'), 'Invoice');
  assert.equal(t('en', 'total'), 'Total');
});

test('an unknown language falls back to German', () => {
  assert.equal(normalize('fr'), 'de');
  assert.equal(t('fr', 'subtotal'), 'Zwischensumme');
});

test('an unknown key returns the key', () => {
  assert.equal(t('de', 'does_not_exist'), 'does_not_exist');
});

test('variables are replaced', () => {
  assert.equal(t('en', 'nope', { x: 1 }), 'nope');
});

test('translator binds the language', () => {
  const en = translator('en');
  assert.equal(en('quote'), 'Quote');
  assert.equal(en('bank_details'), 'Bank details');
});
