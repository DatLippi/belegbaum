'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const datev = require('../src/datev');

test.after(() => db.pool.end());

const { accounts } = datev.accountsOf({});
const item = (line_total, tax_rate, extra = {}) => ({ line_total, tax_rate, ...extra });
const invoice = (total, extra = {}) => ({
  number: 'RE-2026-0001', invoice_date: '2026-03-05', invoice_type: 'invoice', exchange_rate: 1, discount_total: 0, total,
  tax_mode: 'standard', client_name: 'Kunde', client_vat_number: '', ...extra,
});
const booked = (r) => r.bookings.map((b) => [b.gross, b.account, b.contra, b.key]);

test('columns and header follow the DATEV description (header 700, category 21, version 13)', () => {
  assert.equal(datev.COLUMNS.length, 125);
  // Positions from the numbered field list
  const at = { 1: 'Umsatz (ohne Soll/Haben-Kz)', 7: 'Konto', 9: 'BU-Schlüssel', 10: 'Belegdatum', 14: 'Buchungstext', 37: 'KOST1 - Kostenstelle', 40: 'EU-Land u. UStID (Bestimmung)', 88: 'Stück', 114: 'Festschreibung', 119: 'Steuersatz', 125: 'Abw. Skontokonto' };
  for (const [n, name] of Object.entries(at)) assert.equal(datev.COLUMNS[Number(n) - 1], name);

  const company = { name: 'Muster; GmbH', currency: 'EUR', datev_consultant_number: '29098', datev_client_number: '55003' };
  const f = datev.headerLine(company, datev.batchPeriod({ from: '2026-03-01', to: '2026-03-31' }), datev.accountsOf(company)).split(';');
  assert.equal(f.length, 31);
  // Expressions of the description, field by field
  const rules = [
    /^"EXTF"$/, /^700$/, /^21$/, /^"Buchungsstapel"$/, /^13$/, /^20\d{15}$/, /^$/, /^"\w{0,2}"$/, /^"\w{0,25}"$/, /^"\w{0,25}"$/,
    /^29098$/, /^55003$/, /^20260101$/, /^4$/, /^20260301$/, /^20260331$/, /^"[\w.\-/ ]{0,30}"$/, /^""$/, /^1$/, /^0$/, /^0$/, /^"EUR"$/,
    /^$/, /^""$/, /^$/, /^$/, /^"03"$/, /^$/, /^$/, /^""$/, /^""$/,
  ];
  rules.forEach((re, i) => assert.match(f[i], re, `header field ${i + 1}`));
});

test('invoice: one gross booking per tax rate, no separate VAT line', () => {
  // 1,000 at 19 % and 100 at 7 %: 1,190 + 107 = 1,297
  assert.deepEqual(booked(datev.invoiceBookings(invoice(1297), [item(1000, 19), item(100, 7)], accounts)), [
    [1190, '1410', '8400', ''],
    [107, '1410', '8300', ''],
  ]);
  // Document discount 10 %: 900 + 171 = 1,071
  assert.deepEqual(booked(datev.invoiceBookings(invoice(1071, { discount_total: 100 }), [item(1000, 19)], accounts)), [[1071, '1410', '8400', '']]);
  // The final invoice deducts a deposit of 500 net: 1,190 - 595 = 595
  const final = [item(1000, 19), item(-500, 19, { deposit_invoice_id: 7 })];
  assert.deepEqual(booked(datev.invoiceBookings(invoice(595), final, accounts)), [[595, '1410', '8400', '']]);
});

test('invoice: rounding goes to the largest amount, receivables equal the invoice total', () => {
  // 0.03 at 19 % = 0.0057, 0.07 at 7 % = 0.0049: per rate 0.01 + 0.00, over both 0.0106 = 0.01
  // 10.05 at 19 % = 1.9095 -> 1.91; 10.05 at 7 % = 0.7035 -> 0.70; sum 2.61, together 2.613 -> 2.61
  // 0.13 at 19 % = 0.0247 -> 0.02; 0.35 at 7 % = 0.0245 -> 0.02; sum 0.04, together 0.0492 -> 0.05
  const r = datev.invoiceBookings(invoice(0.53), [item(0.13, 19), item(0.35, 7)], accounts);
  assert.deepEqual(booked(r), [[0.15, '1410', '8400', ''], [0.38, '1410', '8300', '']]);
});

test('credit note reduces revenue, foreign currency is converted', () => {
  assert.deepEqual(booked(datev.invoiceBookings(invoice(119, { invoice_type: 'credit' }), [item(100, 19)], accounts)), [[-119, '1410', '8400', '']]);
  // 238 USD x 0.5 = 119
  assert.deepEqual(booked(datev.invoiceBookings(invoice(238, { exchange_rate: 0.5 }), [item(200, 19)], accounts)), [[119, '1410', '8400', '']]);
});

test('0 %: the account depends on the tax mode; EU revenue carries the VAT ID', () => {
  const zero = (extra) => datev.invoiceBookings(invoice(100, extra), [item(100, 0)], accounts).bookings.map((b) => [b.contra, b.vatId])[0];
  assert.deepEqual(zero({}), ['8200', '']);
  assert.deepEqual(zero({ tax_mode: 'export' }), ['8120', '']);
  assert.deepEqual(zero({ tax_mode: 'reverse_charge', client_vat_number: 'DE133546770' }), ['8337', '']);
  assert.deepEqual(zero({ tax_mode: 'reverse_charge', client_vat_number: 'ATU 12345678' }), ['8336', 'ATU12345678']);
  const reverse = (extra) => zero({ tax_mode: 'reverse_charge', ...extra });
  assert.deepEqual(reverse({}), ['8337', '']);
  assert.deepEqual(reverse({ client_country: 'Deutschland' }), ['8337', '']);
  assert.deepEqual(reverse({ client_vat_number: 'CHE123456789' }), ['8338', '']);
  assert.deepEqual(reverse({ client_country: 'Schweiz' }), ['8338', '']);
  assert.deepEqual(reverse({ client_vat_number: 'XI123456789' }), ['8338', ''], 'Northern Ireland: EU for goods only');
  assert.deepEqual(zero({ tax_mode: 'intra_eu', client_vat_number: 'fr12345678901' }), ['8125', 'FR12345678901']);
});

test('dunning fee: always on the account for 0 %, without the VAT ID', () => {
  const fee = (amount) => item(amount, 0, { discount_exempt: true });
  const post = (total, items, extra) => datev.invoiceBookings(invoice(total, extra), items, accounts).bookings.map((b) => [b.gross, b.contra, b.vatId]);
  // 1,000 for the service and a fee of 5
  const lines = [item(1000, 0), fee(5)];
  assert.deepEqual(post(1005, lines, { tax_mode: 'reverse_charge', client_vat_number: 'ATU12345678' }), [[1000, '8336', 'ATU12345678'], [5, '8200', '']]);
  assert.deepEqual(post(1005, lines, { tax_mode: 'intra_eu', client_vat_number: 'FR12345678901' }), [[1000, '8125', 'FR12345678901'], [5, '8200', '']]);
  assert.deepEqual(post(1005, lines, { tax_mode: 'export' }), [[1000, '8120', ''], [5, '8200', '']]);
  assert.deepEqual(post(1005, lines, { tax_mode: 'small_business' }), [[1000, '8192', ''], [5, '8200', '']]);
  // Discount of 10 % on the service only: 900 + 5
  assert.deepEqual(post(905, lines, { tax_mode: 'export', discount_total: 100 }), [[900, '8120', ''], [5, '8200', '']]);
  // 1,000 x 0.5 = 500 and 5 x 0.5 = 2.50; the credit note takes both back
  assert.deepEqual(post(1005, lines, { tax_mode: 'export', exchange_rate: 0.5, invoice_type: 'credit' }), [[-500, '8120', ''], [-2.5, '8200', '']]);
  // Domestic: 1,190 at 19 %; a line at 0 % shares the account and the booking with the fee
  assert.deepEqual(post(1195, [item(1000, 19), fee(5)]), [[1190, '8400', ''], [5, '8200', '']]);
  assert.deepEqual(post(105, [item(100, 0), fee(5)]), [[105, '8200', '']]);
  // The invoice itself still needs its VAT ID
  assert.deepEqual(datev.invoiceBookings(invoice(1005, { tax_mode: 'intra_eu' }), lines, accounts), { reason: 'vat_id' });
});

test('invoices that cannot be posted are named, not guessed', () => {
  assert.deepEqual(datev.invoiceBookings(invoice(120), [item(100, 20)], accounts), { reason: 'tax_rate' });
  assert.deepEqual(datev.invoiceBookings(invoice(500), [item(100, 19)], accounts), { reason: 'total' });
  assert.deepEqual(datev.invoiceBookings(invoice(500), [], accounts), { reason: 'total' });
  assert.deepEqual(datev.invoiceBookings({ ...invoice(500), currency: 'CHF', exchange_rate: 1.05 }, [item(100, 19)], accounts), { reason: 'total' });
  const zero = (extra) => datev.invoiceBookings(invoice(100, extra), [item(100, 0)], accounts);
  assert.deepEqual(zero({ tax_mode: 'intra_eu' }), { reason: 'vat_id' });
  assert.deepEqual(zero({ tax_mode: 'reverse_charge', client_country: 'Österreich' }), { reason: 'vat_id' });
  assert.deepEqual(zero({ tax_mode: 'reverse_charge', client_country: 'Atlantis' }), { reason: 'country' });
  assert.deepEqual(zero({ currency: 'USD' }), { reason: 'currency' }, 'no exchange rate was given');
  // 347.66 at 19 % = 66.06, 98.79 at 7 % = 6.92; together 72.97 instead of 72.98, times 3.05
  const converted = datev.invoiceBookings(invoice(519.42, { exchange_rate: 3.05, currency: 'CHF' }), [item(347.66, 19), item(98.79, 7)], accounts);
  assert.equal(Math.round(converted.bookings.reduce((s, b) => s + b.gross, 0) * 100) / 100, 1584.23);
});

test('expenses: input tax through the tax key, credited to payables', () => {
  const e = (amount, tax_amount, extra = {}) => datev.expenseBookings({ id: 4, amount, tax_amount, expense_date: '2026-03-05', currency: 'EUR', ...extra }, accounts, 'EUR');
  assert.deepEqual(e(500, 0, { category: 'Umsatzsteuer ans Finanzamt' }), { reason: 'vat_payment' });
  assert.deepEqual(booked(e(119, 19)), [[-119, '1610', '4900', '9']]);
  assert.deepEqual(booked(e(107, 7)), [[-107, '1610', '4900', '8']]);
  assert.deepEqual(booked(e(50, 0)), [[-50, '1610', '4900', '']]);
  // Credit note of a supplier
  assert.deepEqual(booked(e(-119, -19)), [[119, '1610', '4900', '9']]);
  // 119 with 19 tax and 107 with 7 tax on one receipt: tax 26 = 19 % of 136.84, gross 162.84; the rest without key
  assert.equal(e(226, 26).review, 'split');
  // 124.50 contains 19.88 at 19 %; two cents more are rounding per item
  assert.deepEqual(booked(e(124.5, 19.9)), [[-124.5, '1610', '4900', '9']]);
  const mixed = booked(e(226, 26));
  assert.deepEqual(mixed, [[-162.84, '1610', '4900', '9'], [-63.16, '1610', '4900', '']]);
  assert.equal(Math.round((162.84 * 19) / 1.19) / 100, 26);
  assert.deepEqual(e(120, 20), { reason: 'tax_rate' });
  assert.deepEqual(e(100, -5), { reason: 'tax_rate' });
  assert.deepEqual(e(100, 0, { currency: 'USD' }), { reason: 'currency' });
  assert.deepEqual(e(0, 0), { bookings: [] });
});

test('booking line: fields match the expressions of the description', () => {
  const line = datev.bookingLine({ gross: -1234.5, account: '1410', contra: '8400', key: '9', date: '2026-03-05', document: 'RE 2026.ä/1', text: `=A1;"x"\n${'y'.repeat(80)}`, vatId: 'ATU12345678' });
  const f = line.split(';');
  assert.equal(f.length, 125);
  assert.deepEqual(f.slice(0, 11), ['1234,50', '"H"', '', '', '', '', '1410', '8400', '"9"', '0503', '"RE-2026-/1"']);
  assert.match(f[13], /^"'=A1 x y+"$/);
  assert.equal(f[13].length, 62);
  assert.equal(f[39], '"ATU12345678"');
  assert.equal(f[113], '0', 'not finalised');
  assert.equal(datev.bookingLine({ gross: 1, account: '1', contra: '2', key: '', date: '2026-12-31', document: '', text: null, vatId: '' }).split(';')[1], '"S"');
});

test('period: within one calendar year, because the lines carry only day and month', () => {
  assert.deepEqual(datev.batchPeriod({ from: '2025-02-01' }), { from: '2025-02-01', to: '2025-12-31' });
  assert.deepEqual(datev.batchPeriod({ to: '2025-02-01' }), { from: '2025-01-01', to: '2025-02-01' });
  for (const bad of [{ from: '2025-12-01', to: '2026-01-31' }, { from: '2026-02-02', to: '2026-02-01' }, { from: '2026-02-30' }, { from: 'x' }, { from: ['2026-01-01'] }]) {
    assert.throws(() => datev.batchPeriod(/** @type {any} */ (bad)), (e) => /** @type {any} */ (e).status === 400, JSON.stringify(bad));
  }
});

test('accounts: chart, own accounts, account length', () => {
  assert.equal(datev.accountsOf({ datev_chart: '04' }).accounts.datev_account_revenue, '4400');
  const own = datev.accountsOf({ datev_account_revenue: '84001', datev_account_debit: '100000' });
  assert.equal(own.length, 5);
  assert.equal(own.accounts.datev_account_revenue_reduced, '83000');
  assert.equal(own.accounts.datev_account_debit, '100000', 'personal account: one digit longer');
  assert.equal(datev.accountsOf({ datev_account_debit: '1000000' }).length, 6, 'a personal account sets the length');
  for (const [key, v, ok] of [['datev_account_expense', '4900', true], ['datev_account_expense', '420', false], ['datev_account_expense', '490000000', false], ['datev_account_debit', '100000000', true], ['datev_account_debit', '0000', false]]) {
    assert.equal(datev.isAccount(key, v), ok, `${key} ${v}`);
  }
});

test('the settings show the same default accounts as the export uses', async () => {
  const { DATEV_ACCOUNTS } = await import('../public/js/datevAccounts.js');
  assert.deepEqual(DATEV_ACCOUNTS, datev.ACCOUNTS);
});
