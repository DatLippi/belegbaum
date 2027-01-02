'use strict';

/** One calculation for the form, the stored invoice, the PDF and the e-invoice: they must never differ, not even by a cent. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const db = require('../src/db');
const { calculateTotals, billedPrice, lineTotal, round } = require('../src/utils');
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

test('amounts are calculated with what the columns store', async () => {
  const { documentTotals } = await load();
  const items = [{ quantity: 1.00004, unit_price: 0.1234567, tax_rate: 19.0004, discount: 0.00049 }, { quantity: 1000, unit_price: 0.125, tax_rate: 19 }, { quantity: 1 / 3, unit_price: 1000, tax_rate: 19 }];
  for (const t of [calculateTotals(items, 33.333), documentTotals(items, 33.333)]) {
    assert.deepEqual(t.items.map((it) => [it.quantity, it.unit_price, it.line_total]), [[1, 0.123457, 0.12], [1000, 0.125, 125], [0.3333, 1000, 333.3]]);
    assert.equal(t.discount_total, round(458.42 * 0.3333));
  }
});

test('the billed price of an older item gives its amount again, in the form as on the server', async () => {
  const form = await load();
  const old = (quantity, price, discount = 0) => ({ quantity, unit_price: round(price), discount, line_total: round(quantity * price * (1 - discount / 100)) });
  /** @type {[any, number][]} */
  const cases = [[old(1000, 0.125), 0.125], [old(1000, 0.125, 10), 0.125], [old(-40, 0.0375), 0.0375], [old(1000, 8.403361), 8.40336], [old(3, 19.99), 19.99], [old(0, 5), 5], [old(2, 5, 100), 5]];
  for (const [item, price] of cases) {
    assert.equal(billedPrice(item), price, JSON.stringify(item));
    assert.equal(form.billedPrice(item), price, JSON.stringify(item));
    assert.equal(lineTotal({ ...item, unit_price: price }), item.line_total);
  }
});
