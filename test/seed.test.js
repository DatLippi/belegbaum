'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { productionRefusal, forceResetRefusal, daysFromNow, workdayFromNow, numberInYear, demoExpenses, DEMO_CLIENTS, DEMO_PRODUCTS, DEMO_INVOICES } = require('../src/seed');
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

test('seed: documents fall on workdays and carry the number of their own year', () => {
  for (let n = -14; n <= 0; n++) {
    const date = workdayFromNow(n);
    assert.ok(![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()), date);
    assert.ok(date <= daysFromNow(n) && date >= daysFromNow(n - 2), date);
  }
  const year = Number(businessToday().slice(0, 4));
  assert.strictEqual(numberInYear(`RE-${year}-0004`, `${year - 1}-11-20`), `RE-${year - 1}-0004`);
  assert.strictEqual(numberInYear(`RE-${year}-0004`, `${year}-01-02`), `RE-${year}-0004`);
});

test('seed: the demo company is plausible', () => {
  const ages = DEMO_INVOICES.map((i) => i.ago);
  assert.deepStrictEqual(ages, [...ages].sort((a, b) => b - a), 'numbers follow the dates');
  for (const invoice of DEMO_INVOICES) {
    assert.ok(DEMO_CLIENTS[invoice.client]);
    for (const [product] of invoice.items) assert.ok(DEMO_PRODUCTS[product], String(product));
    if (invoice.paidAfter) assert.ok(invoice.paidAfter < invoice.ago, 'paid in the past');
  }
  // Term of payment: 14 days. The project page and the dunning page show exactly one overdue invoice
  assert.strictEqual(DEMO_INVOICES.filter((i) => !i.draft && !i.paidAfter && i.ago > 14).length, 1);
  // Without VAT only for the client abroad with a VAT ID
  for (const client of DEMO_CLIENTS) assert.strictEqual(client.taxMode === 'reverse_charge', client.country !== 'Deutschland' && client.vat !== '');
  // Mail addresses under .example never reach anybody
  for (const client of DEMO_CLIENTS) assert.match(client.email, /\.example$/);
  const expenses = demoExpenses();
  assert.ok(expenses.length > 40);
  assert.ok(expenses.every((e, i) => i === 0 || expenses[i - 1].ago >= e.ago));
});
