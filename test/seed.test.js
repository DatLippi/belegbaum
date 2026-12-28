'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { productionRefusal, forceResetRefusal, daysFromNow } = require('../src/seed');
const { businessToday, addDays } = require('../src/utils');

test('seed --force: only a pure demo database outside production', () => {
  assert.strictEqual(forceResetRefusal({ env: {}, otherUsers: 0, otherCompanies: 0 }), null);
  assert.match(forceResetRefusal({ env: { NODE_ENV: 'production' }, otherUsers: 0, otherCompanies: 0 }), /Produktion/);
  assert.match(forceResetRefusal({ env: {}, otherUsers: 1, otherCompanies: 0 }), /1 Konto/);
  assert.match(forceResetRefusal({ env: {}, otherUsers: 0, otherCompanies: 2 }), /2 Firma/);
  assert.match(forceResetRefusal({ env: {}, otherUsers: 0, otherCompanies: 1 }), /1 Firma/);
});

test('seed: never demo data in production', () => {
  assert.match(productionRefusal({ NODE_ENV: 'production' }), /Produktion/);
  assert.strictEqual(productionRefusal({ NODE_ENV: 'development' }), null);
  assert.strictEqual(productionRefusal({}), null);
});

test('seed: demo data calculates from the business date, not from UTC', () => {
  assert.strictEqual(daysFromNow(0), businessToday());
  assert.strictEqual(daysFromNow(14), addDays(businessToday(), 14));
});
