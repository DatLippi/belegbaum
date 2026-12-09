'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { forceResetRefusal, daysFromNow } = require('../src/seed');
const { businessToday, addDays } = require('../src/utils');

test('seed --force: nur reine Demo-Datenbank außerhalb der Produktion', () => {
  assert.strictEqual(forceResetRefusal({ env: {}, otherUsers: 0, otherCompanies: 0 }), null);
  assert.match(forceResetRefusal({ env: { NODE_ENV: 'production' }, otherUsers: 0, otherCompanies: 0 }), /Produktion/);
  assert.match(forceResetRefusal({ env: {}, otherUsers: 1, otherCompanies: 0 }), /1 Konto/);
  assert.match(forceResetRefusal({ env: {}, otherUsers: 0, otherCompanies: 2 }), /2 Firma/);
});

test('seed: Demo-Daten rechnen vom Geschäftsdatum, nicht von UTC', () => {
  assert.strictEqual(daysFromNow(0), businessToday());
  assert.strictEqual(daysFromNow(14), addDays(businessToday(), 14));
});
