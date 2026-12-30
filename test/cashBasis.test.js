'use strict';

/** Cash basis accounting (EÜR): worked examples for every rule in src/cashBasis.js. */
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db');
const { calculateTotals } = require('../src/utils');
const { CATEGORIES, VAT_PAYMENT, paymentColumns, paidOn } = require('../src/expensePayment');
const { FORMS, CATEGORY_CODE, INCOME_CODES, EXPENSE_CODES, buildReport, expenseYear } = require('../src/cashBasis');

test.after(() => db.pool.end());

const regular = { currency: 'EUR' };
const small = { currency: 'EUR', small_business: true };
let nextId = 1;

/**
 * Stored form of an invoice, like createInvoice() writes it.
 * @param {any[]} items
 * @param {Record<string, any>} [options]
 */
function invoice(items, { discount = 0, ...extra } = {}) {
  const calc = calculateTotals(items.map((i) => ({ quantity: 1, ...i })), discount, false);
  const id = nextId++;
  return {
    invoice: { id, number: `RE-${id}`, invoice_type: 'invoice', exchange_rate: 1, currency: 'EUR', tax_mode: 'standard', invoice_date: '2026-06-01', discount_total: calc.discount_total, total: calc.total, ...extra },
    items: calc.items,
    total: calc.total,
  };
}
const pay = (doc, amount, date) => ({ id: nextId++, number: 'ZA', date, amount, name: 'Kunde', invoice: doc ? doc.invoice : null, items: doc ? doc.items : [] });
const cost = (category, amount, tax_amount, extra = {}) => ({ id: nextId++, category, amount, tax_amount, expense_date: '2026-05-05', payment_date: '2026-05-05', payment_open: false, currency: 'EUR', ...extra });
const report = (company, payments, expenses = [], year = 2026) => buildReport(company, year, { payments, expenses });
const amounts = (rows) => Object.fromEntries(rows.map((r) => [r.code, r.amount]));

test('the day of the payment decides, not the date of the invoice', () => {
  const doc = invoice([{ unit_price: 1000, tax_rate: 19 }], { invoice_date: '2025-11-20' });
  const payments = [pay(doc, 1190, '2026-01-15')];
  assert.deepEqual(report(regular, payments, [], 2025).totals, { income: 0, expenses: 0, profit: 0 });
  const r = report(regular, payments);
  assert.deepEqual(amounts(r.income), { 112: 1000, 140: 190 });
  assert.deepEqual(r.income.map((x) => x.line), [15, 17]);
  assert.equal(r.totals.income, 1190);
});

test('part payments add up to net and VAT of the invoice to the cent, also across two years', () => {
  // 100.01 net + 19.00 VAT = 119.01, paid in three parts
  const doc = invoice([{ unit_price: 100.01, tax_rate: 19 }]);
  const payments = [pay(doc, 39.67, '2025-12-30'), pay(doc, 39.67, '2026-01-02'), pay(doc, 39.67, '2026-02-02')];
  const a = amounts(report(regular, payments, [], 2025).income);
  const b = amounts(report(regular, payments, [], 2026).income);
  assert.equal(a[112] + a[140], 39.67);
  assert.equal(Math.round((a[112] + b[112]) * 100), 10001);
  assert.equal(Math.round((a[140] + b[140]) * 100), 1900);
});

test('several tax rates and a discount: a half payment contains half of everything', () => {
  // 1000 at 19 % and 500 at 7 %, 10 % discount: 900 + 171 and 450 + 31.50 = 1552.50
  const doc = invoice([{ unit_price: 1000, tax_rate: 19 }, { unit_price: 500, tax_rate: 7 }], { discount: 10 });
  assert.equal(doc.total, 1552.5);
  const r = report(regular, [pay(doc, 776.25, '2026-06-10')]);
  assert.deepEqual(amounts(r.income), { 112: 675, 140: 101.25 });
});

test('a dunning fee added later leaves the payments before it unchanged, also those of the year before', () => {
  // 200 + 38 VAT, half of it paid in December; the fee of 5 comes in January, the rest with the fee in February
  const fee = { unit_price: 5, tax_rate: 0, discount_exempt: true };
  const doc = invoice([{ unit_price: 200, tax_rate: 19 }, fee], { invoice_date: '2025-11-02' });
  const payments = [pay(doc, 119, '2025-12-01'), pay(doc, 124, '2026-02-01')];
  assert.deepEqual(amounts(report(regular, payments, [], 2025).income), { 112: 100, 140: 19 });
  assert.deepEqual(amounts(report(regular, payments, [], 2026).income), { 112: 100, 103: 5, 140: 19 });
});

test('cash discount on an invoice with a dunning fee: the discount reduces the supply, the fee is paid in full', () => {
  // 100 + 19 VAT + fee 5 = 124; 2 % of 119 = 2.38 (2.00 + 0.38), paid 121.62 = 98.00 + 18.62 + 5.00
  const doc = invoice([{ unit_price: 100, tax_rate: 19 }, { unit_price: 5, tax_rate: 0, discount_exempt: true }]);
  assert.deepEqual(amounts(report(regular, [{ ...pay(doc, 121.62, '2026-07-01'), cash_discount: 2.38 }]).income), { 112: 98, 103: 5, 140: 18.62 });
});

test('dunning fee on an invoice from version 0.13.1: its stored total counts, not the one of its tax rates', () => {
  // 10.02 at 19 % and 10.06 at 7 %: rates 1.90 + 0.70 = 22.68, stored 22.69. The last cent belongs to the supply, not to the fee
  const doc = invoice([{ unit_price: 10.02, tax_rate: 19 }, { unit_price: 10.06, tax_rate: 7 }, { unit_price: 5, tax_rate: 0, discount_exempt: true }], { total: 27.69, invoice_date: '2025-11-02' });
  const payments = [pay(doc, 22.69, '2025-12-01'), pay(doc, 5, '2026-02-01')];
  assert.deepEqual(amounts(report(regular, payments, [], 2025).income), { 112: 20.09, 140: 2.6 });
  assert.deepEqual(amounts(report(regular, payments, [], 2026).income), { 103: 5 });
  // Cash discount 0.45, paid 27.24: the fee stays 5.00
  assert.equal(amounts(report(regular, [{ ...pay(doc, 27.24, '2026-02-01'), cash_discount: 0.45 }]).income)[103], 5);
});

test('foreign currency with dunning fee and cash discount: the fee is not reduced by rounding', () => {
  // 1765 + fee 40, discount 35.30, paid 1769.70 at 1.0998 = 1946.32 = 1902.32 + 44.00
  const doc = invoice([{ unit_price: 1765, tax_rate: 0 }, { unit_price: 40, tax_rate: 0, discount_exempt: true }], { currency: 'USD', exchange_rate: 1.0998, tax_mode: 'reverse_charge' });
  assert.deepEqual(amounts(report(regular, [{ ...pay(doc, 1769.7, '2026-07-01'), cash_discount: 35.3 }]).income), { 103: 1902.32 + 44 });
});

test('without VAT: line 16 (reverse charge, export, items at 0 %)', () => {
  const abroad = invoice([{ unit_price: 800, tax_rate: 0 }], { tax_mode: 'reverse_charge' });
  const mixed = invoice([{ unit_price: 100, tax_rate: 19 }, { unit_price: 5, tax_rate: 0 }]);
  const r = report(regular, [pay(abroad, 800, '2026-03-01'), pay(mixed, 124, '2026-03-02')]);
  assert.deepEqual(amounts(r.income), { 112: 100, 103: 805, 140: 19 });
});

test('final invoice with an applied deposit: only what is still paid counts', () => {
  // 1000 net minus a deposit of 300 net: 700 + 133 VAT
  const doc = invoice([{ unit_price: 1000, tax_rate: 19 }, { unit_price: -300, tax_rate: 19, deposit_invoice_id: 7 }]);
  assert.deepEqual(amounts(report(regular, [pay(doc, 833, '2026-07-01')]).income), { 112: 700, 140: 133 });
});

test('a paid out credit note reduces the receipts', () => {
  const doc = invoice([{ unit_price: 1000, tax_rate: 19 }]);
  const credit = invoice([{ unit_price: 100, tax_rate: 19 }], { invoice_type: 'credit' });
  assert.deepEqual(amounts(report(regular, [pay(doc, 1190, '2026-03-01'), pay(credit, 119, '2026-04-01')]).income), { 112: 900, 140: 171 });
});

test('foreign currency: with the exchange rate of the invoice, without one the payment is named and left out', () => {
  const usd = invoice([{ unit_price: 100, tax_rate: 0 }], { currency: 'USD', exchange_rate: 0.9 });
  const unknown = invoice([{ unit_price: 100, tax_rate: 0 }], { currency: 'USD', exchange_rate: 1 });
  const r = report(regular, [pay(usd, 100, '2026-03-01'), pay(unknown, 100, '2026-03-01')], [cost('Material', 50, 0, { currency: 'CHF' })]);
  assert.deepEqual(amounts(r.income), { 103: 90 });
  assert.deepEqual(r.skipped.map((s) => [s.type, s.reason]), [['payment', 'currency'], ['expense', 'currency']]);
  assert.deepEqual(r.expenses, []);
});

test('a payment without an invoice counts, but in no line of the form', () => {
  const r = report(regular, [pay(null, 50, '2026-03-01')]);
  assert.deepEqual(r.income, [{ code: 'unassigned', line: null, amount: 50 }]);
  assert.deepEqual(amounts(report(small, [pay(null, 50, '2026-03-01')]).income), { 111: 50 });
});

test('small business: gross in line 12, services taxable abroad again in line 13, no input tax', () => {
  const home = invoice([{ unit_price: 500, tax_rate: 0 }], { tax_mode: 'small_business' });
  const abroad = invoice([{ unit_price: 200, tax_rate: 0 }], { tax_mode: 'reverse_charge' });
  const r = report(small, [pay(home, 500, '2026-03-01'), pay(abroad, 200, '2026-03-02')], [cost('Bürobedarf', 119, 19)]);
  assert.deepEqual(r.income, [{ code: '111', line: 12, amount: 700, not_taxable: { code: '119', line: 13, amount: 200 } }]);
  assert.deepEqual(amounts(r.expenses), { 229: 119 });
  assert.equal(r.totals.profit, 581);
  // The single amounts name the part abroad in a column of its own, so nothing is counted twice
  assert.deepEqual(r.entries.filter((e) => e.type === 'payment').map((e) => [e.amount, e.not_taxable || 0]), [[500, 0], [200, 200]]);
});

test('change to the exemption: supplies from before keep VAT, whenever they are paid', () => {
  const company = { ...small, small_business_from: '2026-01-01' };
  const before = invoice([{ unit_price: 100, tax_rate: 19 }], { invoice_date: '2025-12-20' });
  const late = invoice([{ unit_price: 100, tax_rate: 19 }], { invoice_date: '2026-01-05', service_to: '2025-12-31' });
  assert.deepEqual(amounts(report(company, [pay(before, 119, '2026-02-01'), pay(late, 119, '2026-02-02')]).income), { 112: 200, 140: 38 });
});

test('expenses: net in the line of the category, input tax in line 58', () => {
  const r = report(regular, [], [cost('Bürobedarf', 119, 19), cost('Telefon/Internet', 59.5, 9.5), cost('Miete', 600, 0), cost('Material', -23.8, -3.8)]);
  assert.deepEqual(r.expenses.map((x) => [x.line, x.code, x.amount]), [
    [29, '100', -20], [40, '150', 600], [44, '280', 50], [52, '229', 100], [58, '185', 24.7],
  ]);
  assert.equal(r.totals.expenses, 754.7);
});

test('business entertainment: 70 % of the net amount, the whole input tax', () => {
  // 100 net + 19 VAT: 70 deductible, 30 not, 19 input tax
  const r = report(regular, [], [cost('Bewirtung', 119, 19)]);
  assert.deepEqual(r.expenses, [
    { code: '185', line: 58, amount: 19 },
    { code: '175', line: 64, amount: 70, non_deductible: 30 },
  ]);
  // Small business: 70 % of the gross amount
  assert.deepEqual(report(small, [], [cost('Bewirtung', 119, 19)]).expenses, [{ code: '175', line: 64, amount: 83.3, non_deductible: 35.7 }]);
});

test('VAT for December paid by 10 January belongs to the year before (example from the official instructions)', () => {
  const on = (date) => cost(VAT_PAYMENT, 500, 0, { expense_date: date, payment_date: date });
  assert.equal(expenseYear(on('2027-01-10')), 2026);
  assert.equal(expenseYear(on('2027-01-11')), 2027);
  assert.equal(expenseYear(cost('Miete', 500, 0, { payment_date: '2027-01-02' })), 2027);
  const r = report(regular, [], [on('2026-01-08'), on('2026-02-10'), on('2027-01-10')]);
  assert.deepEqual(r.expenses, [{ code: '186', line: 59, amount: 1000 }]);
  assert.deepEqual(r.notices.vat_shifted.map((v) => v.date), ['2027-01-10']);
});

test('a VAT refund is a receipt (line 18); without any VAT payment the report points that out', () => {
  const doc = invoice([{ unit_price: 100, tax_rate: 19 }]);
  const paid = pay(doc, 119, '2026-03-01');
  assert.equal(report(regular, [paid]).notices.vat_payments_missing, true);
  const r = report(regular, [paid], [cost(VAT_PAYMENT, -40, 0)]);
  assert.deepEqual(amounts(r.income), { 112: 100, 140: 19, 141: 40 });
  assert.equal(r.notices.vat_payments_missing, false);
});

test('no payment date: open expenses do not count, unknown ones count on the document date', () => {
  const open = cost('Miete', 600, 0, { payment_date: null, payment_open: true });
  const unknown = cost('Miete', 500, 0, { payment_date: null });
  const r = report(regular, [], [open, unknown]);
  assert.deepEqual(amounts(r.expenses), { 150: 500 });
  assert.deepEqual(r.notices.payment_open, { count: 1, total: 600 });
  assert.deepEqual(r.notices.payment_assumed, { count: 1, total: 500 });
  assert.equal(paidOn(open), null);
  assert.equal(paidOn(unknown), '2026-05-05');
});

test('hints: no category, and purchases over 800 euros net that may be assets', () => {
  const r = report(regular, [], [cost('', 10, 0), cost('Bürobedarf', 1190, 190), cost('Bürobedarf', 952, 152), cost('Miete', 2000, 0)]);
  assert.equal(r.notices.without_category, 1);
  const own = report(regular, [], [cost('Hardware', 2380, 380), cost('constructor', 10, 0)]).notices;
  assert.deepEqual([own.without_category, own.possible_assets], [2, 1]);
  assert.equal(r.notices.possible_assets, 1);
  assert.equal(r.expenses.find((x) => x.code === '183').amount, 10);
});

test('line numbers follow the form of the year; unknown years have none', () => {
  const lines = (year) => report(regular, [], [cost('Miete', 10, 0, { payment_date: `${year}-03-01` })], year);
  assert.equal(lines(2025).expenses[0].line, 39);
  assert.equal(lines(2026).expenses[0].line, 40);
  assert.equal(lines(2030).expenses[0].line, null);
  assert.equal(lines(2030).form, null);
  for (const [year, form] of Object.entries(FORMS)) {
    for (const code of [...INCOME_CODES, ...EXPENSE_CODES, '119']) if (code !== 'unassigned') assert.ok(form.lines[code], `${year}: line for ${code}`);
  }
});

test('every category has a line, and the single amounts add up to the report', () => {
  for (const c of CATEGORIES) if (c !== VAT_PAYMENT) assert.ok(EXPENSE_CODES.includes(CATEGORY_CODE[c]), c);
  const doc = invoice([{ unit_price: 33.33, tax_rate: 19 }]);
  const r = report(regular, [pay(doc, 20, '2026-01-20')], CATEGORIES.map((c) => cost(c, 33.33, 5.32)));
  const sum = (type) => Math.round(r.entries.filter((e) => e.type === type).reduce((s, e) => s + e.amount, 0) * 100);
  assert.equal(sum('payment'), Math.round(r.totals.income * 100));
  assert.equal(sum('expense'), Math.round(r.totals.expenses * 100));
});

test('payment date from a request: date, empty, missing, invalid', () => {
  assert.deepEqual(paymentColumns('2026-02-28'), { payment_date: '2026-02-28', payment_open: false });
  assert.deepEqual(paymentColumns(null), { payment_date: null, payment_open: true });
  assert.equal(paymentColumns(undefined), null);
  assert.throws(() => paymentColumns('2026-02-30'), { status: 400 });
});
