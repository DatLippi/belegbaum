'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { effectivePrice, fillProductDefaults } = require('../src/pricing');

const ctx = (o = {}) => ({ clientPrices: new Map(), groupPrices: new Map(), discount: 0, ...o });
const product = { id: 7, name: 'Beratung', description: '', price: 100, tax_rate: 19 };

test('effectivePrice: Kundenpreis → Gruppenpreis → Rabatt → Listenpreis', () => {
  assert.deepEqual(effectivePrice(ctx(), product), { price: 100, source: 'standard' });
  assert.deepEqual(effectivePrice(ctx({ discount: 12.5 }), product), { price: 87.5, source: 'group' });
  assert.deepEqual(effectivePrice(ctx({ discount: 10, groupPrices: new Map([[7, 80]]) }), product), { price: 80, source: 'group' });
  assert.deepEqual(effectivePrice(ctx({ discount: 10, groupPrices: new Map([[7, 80]]), clientPrices: new Map([[7, 0]]) }), product), { price: 0, source: 'client' });
});

test('fillProductDefaults: ohne Produktpositionen keine DB-Abfrage', async () => {
  const q = { all: async () => assert.fail('keine Abfrage erwartet'), get: async () => assert.fail('keine Abfrage erwartet') };
  const items = [{ description: 'Frei', quantity: 1, unit_price: 5 }, { product_id: 7, description: 'X', unit_price: 0, tax_rate: 0 }];
  assert.deepEqual(await fillProductDefaults(q, 1, 2, items), items);
  assert.deepEqual(await fillProductDefaults(q, 1, 2, undefined), []);
});
