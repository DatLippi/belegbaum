'use strict';

/** One calculation for the form, the stored invoice, the PDF and the e-invoice: they must never differ, not even by a cent. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const db = require('../src/db');
const { calculateTotals, round } = require('../src/utils');
const { xrechnungTotals } = require('../src/exports');

test.after(() => db.pool.end());

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public/js/documentTotals.js')).href);

test('two tax rates: each tax is rounded, the total is their sum', () => {
  // 10.02 × 19 % = 1.9038 → 1.90; 10.06 × 7 % = 0.7042 → 0.70. Rounded only at the end it was 2.61, a cent more than on the PDF
  const t = calculateTotals([{ quantity: 1, unit_price: 10.02, tax_rate: 19 }, { quantity: 1, unit_price: 10.06, tax_rate: 7 }]);
  assert.deepEqual(t.tax_breakdown, [{ rate: 19, net: 10.02, tax: 1.9 }, { rate: 7, net: 10.06, tax: 0.7 }]);
  assert.deepEqual([t.tax_total, t.total], [2.6, 22.68]);
});

test('two tax rates and a discount: the net amounts add up to the discounted total', () => {
  // 10 % of 66.66 = 6.67, of which 3.34 (3.335 rounded) at 19 % and the rest of 3.33 at 7 %
  const items = [{ quantity: 1, unit_price: 33.33, tax_rate: 7 }, { quantity: 1, unit_price: 33.33, tax_rate: 19 }];
  for (const list of [items, [...items].reverse()]) {
    const t = calculateTotals(list, 10);
    assert.deepEqual(t.tax_breakdown, [{ rate: 19, net: 29.99, tax: 5.7 }, { rate: 7, net: 30, tax: 2.1 }], 'whatever the order of the items');
    assert.equal(t.total, 67.79);
  }
});

test('form, stored invoice and e-invoice agree for any items', async () => {
  const { documentTotals } = await load();
  let seed = 62;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let i = 0; i < 5000; i++) {
    const items = Array.from({ length: 1 + random(5) }, () => ({
      quantity: (1 + random(400)) / 100, unit_price: random(50000) / 100, tax_rate: [19, 7, 0][random(3)], discount: random(4) ? 0 : random(30),
    }));
    if (!random(4)) items.push(/** @type {any} */ ({ quantity: -1, unit_price: random(100), tax_rate: 19, discount: 0, deposit_invoice_id: 1 }));
    if (!random(4)) items.push(/** @type {any} */ ({ quantity: 1, unit_price: 5, tax_rate: 0, discount: 0, discount_exempt: true }));
    if (!random(4)) items.push({ quantity: -1, unit_price: random(20000) / 100, tax_rate: [19, 7, 0][random(3)], discount: 0 });
    const isAmount = !random(2);
    const discount = random(2) ? 0 : random(3000) / 100;
    const label = JSON.stringify({ items, discount, isAmount });
    const stored = calculateTotals(items, discount, isAmount);
    const form = documentTotals(items, discount, isAmount);
    for (const key of ['subtotal', 'discount_total', 'tax_total', 'total']) assert.equal(form[key], stored[key], `${key} ${label}`);
    const sum = (key) => round(stored.tax_breakdown.reduce((s, g) => s + g[key], 0));
    assert.deepEqual([sum('tax'), sum('net')], [stored.tax_total, round(stored.subtotal - stored.discount_total)], label);
    const einvoice = xrechnungTotals(stored, stored.items);
    assert.deepEqual([einvoice.taxTotal, einvoice.payable], [stored.tax_total, stored.total], label);
  }
});
