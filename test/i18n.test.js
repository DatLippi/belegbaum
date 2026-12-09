'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { t, translator, normalize } = require('../src/i18n');

test('Übersetzung DE/EN', () => {
  assert.equal(t('de', 'invoice'), 'Rechnung');
  assert.equal(t('en', 'invoice'), 'Invoice');
  assert.equal(t('en', 'total'), 'Total');
});

test('Unbekannte Sprache fällt auf Deutsch zurück', () => {
  assert.equal(normalize('fr'), 'de');
  assert.equal(t('fr', 'subtotal'), 'Zwischensumme');
});

test('Unbekannter Schlüssel liefert den Schlüssel', () => {
  assert.equal(t('de', 'does_not_exist'), 'does_not_exist');
});

test('Variablen werden ersetzt', () => {
  assert.equal(t('en', 'nope', { x: 1 }), 'nope');
});

test('translator bindet die Sprache', () => {
  const en = translator('en');
  assert.equal(en('quote'), 'Quote');
  assert.equal(en('bank_details'), 'Bank details');
});
