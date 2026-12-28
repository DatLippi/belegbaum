'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { effectivePrice, fillProductDefaults } = require('../src/pricing');

const ctx = (o = {}) => ({ clientPrices: new Map(), groupPrices: new Map(), discount: 0, ...o });
const product = { id: 7, name: 'Beratung', description: '', price: 100, tax_rate: 19 };

test('effectivePrice: client price → group price → discount → list price', () => {
  assert.deepEqual(effectivePrice(ctx(), product), { price: 100, source: 'standard' });
  assert.deepEqual(effectivePrice(ctx({ discount: 12.5 }), product), { price: 87.5, source: 'group' });
  assert.deepEqual(effectivePrice(ctx({ discount: 10, groupPrices: new Map([[7, 80]]) }), product), { price: 80, source: 'group' });
  assert.deepEqual(effectivePrice(ctx({ discount: 10, groupPrices: new Map([[7, 80]]), clientPrices: new Map([[7, 0]]) }), product), { price: 0, source: 'client' });
});

test('fillProductDefaults: no database query without product lines', async () => {
  const q = { all: async () => assert.fail('no query expected'), get: async () => assert.fail('no query expected') };
  const items = [{ description: 'Frei', quantity: 1, unit_price: 5 }, { product_id: 7, description: 'X', unit_price: 0, tax_rate: 0 }];
  assert.deepEqual(await fillProductDefaults(q, 1, 2, items), items);
  assert.deepEqual(await fillProductDefaults(q, 1, 2, undefined), []);
});
