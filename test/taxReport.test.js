'use strict';

/** VAT report: amounts per tax rate from stored invoices, with worked examples (src/taxReport.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { calculateTotals } = require('../src/utils');
const { addInvoice, toRows } = require('../src/taxReport');

test.after(() => db.pool.end());

/** Stored form of an invoice: totals from calculateTotals(), like createInvoice() writes them. */
function stored(items, { discount = 0, isAmount = false, type = 'invoice', rate = 1 } = {}) {
  const calc = calculateTotals(items, discount, isAmount);
  return { calc, invoice: { invoice_type: type, exchange_rate: rate, discount_total: calc.discount_total }, items: calc.items };
}
function report(...docs) {
  const groups = new Map();
  for (const d of docs) addInvoice(groups, d.invoice, d.items);
  return toRows(groups);
}
const line = (unit_price, tax_rate, extra = {}) => ({ quantity: 1, unit_price, tax_rate, ...extra });

test('10 % on the whole invoice: 1000 net at 19 % is 900 net and 171 VAT', () => {
  assert.deepEqual(report(stored([line(1000, 19)], { discount: 10 })), [{ tax_rate: 19, net: 900, tax: 171 }]);
});

test('discount as an amount is spread over the tax rates in proportion', () => {
  // 30 off 300 + 100 = 7.5 %: 277.50 at 19 % = 52.725 -> 52.73, 92.50 at 7 % = 6.475 -> 6.48
  assert.deepEqual(report(stored([line(300, 19), line(100, 7)], { discount: 30, isAmount: true })), [
    { tax_rate: 7, net: 92.5, tax: 6.48 },
    { tax_rate: 19, net: 277.5, tax: 52.73 },
  ]);
});

test('every item is rounded before the sum, like on the invoice', () => {
  // 3 x (0.5 x 0.33 = 0.165 -> 0.17) = 0.51, not 0.495 -> 0.50
  const items = Array.from({ length: 3 }, () => ({ quantity: 0.5, unit_price: 0.33, tax_rate: 19 }));
  assert.deepEqual(report(stored(items)), [{ tax_rate: 19, net: 0.51, tax: 0.1 }]);
});

test('the stored item total counts, not the unit price cut to two decimals', () => {
  // 1000 x 0.125 = 125.00; the column keeps 0.13 as the unit price
  const doc = stored([{ quantity: 1000, unit_price: 0.125, tax_rate: 19 }]);
  doc.items[0].unit_price = 0.13;
  assert.deepEqual(report(doc), [{ tax_rate: 19, net: 125, tax: 23.75 }]);
});

test('the deposit deduction of a final invoice is not discounted', () => {
  // 1000 - 10 % = 900, minus the deposit of 450 = 450 net, 85.50 VAT
  const doc = stored([line(1000, 19), { quantity: -1, unit_price: 450, tax_rate: 19, deposit_invoice_id: 7 }], { discount: 10 });
  assert.deepEqual(report(doc), [{ tax_rate: 19, net: 450, tax: 85.5 }]);
});

test('a dunning fee is not discounted', () => {
  const doc = stored([line(1000, 19), { ...line(5, 0), discount_exempt: true }], { discount: 100, isAmount: true });
  assert.deepEqual(report(doc), [{ tax_rate: 0, net: 5, tax: 0 }, { tax_rate: 19, net: 900, tax: 171 }]);
});

test('a credit note with a discount cancels its invoice, foreign currency uses the exchange rate', () => {
  const items = [line(1000, 19)];
  const invoice = stored(items, { discount: 10 });
  const credit = stored(items, { discount: 10, type: 'credit' });
  assert.deepEqual(report(invoice, credit), [{ tax_rate: 19, net: 0, tax: 0 }]);
  // 200 - 10 % = 180 net, 34.20 VAT; at 0.5 = 90 and 17.10
  assert.deepEqual(report(stored([line(200, 19)], { discount: 10, rate: 0.5 })), [{ tax_rate: 19, net: 90, tax: 17.1 }]);
});
