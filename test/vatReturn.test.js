'use strict';

/** Advance VAT return: worked examples for every rule in src/vatReturn.js. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const { calculateTotals } = require('../src/utils');
const { CODES, FORMS, buildReturn, movedTo, returnPeriod, taxedElsewhere, vatMethod, waitingCredit } = require('../src/vatReturn');
const { readVatCase } = require('../src/vatCase');
const { accountsOf, expenseBookings } = require('../src/datev');

test.after(() => db.pool.end());

const supplies = { currency: 'EUR' };
const receipts = { currency: 'EUR', vat_on_receipts: true };
let nextId = 1;

/**
 * Stored form of an invoice with its payments, like vatReturn() loads it.
 * @param {any[]} items
 * @param {Record<string, any>} [options]
 */
function invoice(items, { discount = 0, payments = [], ...extra } = {}) {
  const calc = calculateTotals(items.map((i) => ({ quantity: 1, ...i })), discount, false);
  const id = nextId++;
  return {
    id, number: `RE-${id}`, invoice_type: 'invoice', exchange_rate: 1, currency: 'EUR', tax_mode: 'standard', invoice_date: '2026-03-10',
    discount_total: calc.discount_total, items: calc.items, total: calc.total,
    payments: payments.map(([payment_date, amount, cash_discount = 0]) => ({ payment_date, amount, cash_discount })), ...extra,
  };
}
const at19 = (net) => [{ unit_price: net, tax_rate: 19 }];
const at0 = (net) => [{ unit_price: net, tax_rate: 0 }];
/**
 * The invoice that a credit note corrects, like vatReturn() loads it.
 * @param {number} net
 * @param {Record<string, any>} [options]
 */
const open = (net, { payments = [], ...extra } = {}) => ({ ...invoice(at19(net), { payments }), is_deposit: false, is_legacy: false, legacy_paid: 0, fees: 0, credits: [], ...extra });
const cost = (amount, tax_amount, extra = {}) => ({ id: nextId++, category: 'Material', amount, tax_amount, expense_date: '2026-03-05', currency: 'EUR', vat_case: '', ...extra });
const report = (company, period, invoices, expenses = [], payments = []) => buildReturn(company, returnPeriod(period), { invoices, expenses, payments });
/** Field code → [base, tax] */
const figures = (r) => Object.fromEntries(r.rows.map((x) => [x.code, [x.base, x.tax]]));
const of = (company, period, ...docs) => figures(report(company, period, docs));

test('period: months, quarters, leap year; other formats and years without a form are refused', () => {
  assert.deepEqual(returnPeriod('2026-02'), { period: '2026-02', year: 2026, from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(returnPeriod('2027-Q4'), { period: '2027-Q4', year: 2027, from: '2027-10-01', to: '2027-12-31' });
  for (const bad of ['', '2026', '2026-13', '2026-Q5', '2026-1', ['2026-01', '2026-02'], '2025-12', '2028-01']) assert.throws(() => returnPeriod(bad), { status: 400 });
});

test('codes and lines follow the form; the years are those that were checked', () => {
  assert.deepEqual(Object.keys(FORMS), ['2026', '2027']);
  const lines = CODES.map((c) => c.line);
  assert.deepEqual(lines, [...lines].sort((a, b) => a - b));
  assert.equal(new Set(CODES.map((c) => c.code)).size, CODES.length);
});

test('on supplies: the end of the supply decides, not the invoice date; a later invoice is reported', () => {
  const doc = invoice(at19(1000), { service_from: '2026-02-01', service_to: '2026-02-28' });
  assert.deepEqual(of(supplies, '2026-02', doc), { 81: [1000, 190] });
  assert.deepEqual(of(supplies, '2026-03', doc), {});
  assert.deepEqual(report(supplies, '2026-02', [doc]).notices.invoiced_later, [{ id: doc.id, number: doc.number, invoice_date: '2026-03-10' }]);
  assert.deepEqual(report(supplies, '2026-Q1', [doc]).notices.invoiced_later, []);
  assert.deepEqual(of(supplies, '2026-03', invoice(at19(1000))), { 81: [1000, 190] }, 'without a date of supply the invoice date counts');
});

test('turn of the year: an invoice from January for December is named in January, with the lock of December', () => {
  const doc = invoice(at19(1000), { service_from: '2026-12-01', service_to: '2026-12-31', invoice_date: '2027-01-05' });
  const january = (company) => report(company, '2027-01', [doc]);
  assert.deepEqual([figures(january(supplies)), of(supplies, '2026-12', doc)], [{}, { 81: [1000, 190] }]);
  const named = (locked) => [{ id: doc.id, number: doc.number, month: '2026-12', locked }];
  assert.deepEqual(january(supplies).notices.earlier_periods, named(false));
  assert.deepEqual(january({ ...supplies, lock_date: '2026-12-30' }).notices.earlier_periods, named(false), 'only a month that is locked as a whole');
  assert.deepEqual(january({ ...supplies, lock_date: '2026-12-31' }).notices.earlier_periods, named(true));
  assert.deepEqual([report(supplies, '2026-12', [doc]).locked, report({ ...supplies, lock_date: '2026-12-31' }, '2026-12', [doc]).locked], [false, true]);
  assert.deepEqual(january(receipts).notices.earlier_periods, [], 'on receipts nothing changes before the payment');
});

test('earlier periods: nothing without a date of supply, for a credit note or for a supply still to come; an advance payment counts', () => {
  const dates = { service_from: '2026-02-10', service_to: '2026-02-10' };
  const credit = invoice(at19(100), { ...dates, invoice_type: 'credit', credit_for: open(100, { invoice_date: '2026-02-12' }) });
  const none = [invoice(at19(100)), credit, invoice(at19(100), { service_from: '2026-04-10' })];
  assert.deepEqual(report(supplies, '2026-03', none).notices.earlier_periods, []);
  const usd = invoice(at19(100), { ...dates, currency: 'USD' });
  assert.deepEqual(report(supplies, '2026-03', [usd]).notices.earlier_periods, [], 'not counted there either');
  const advance = invoice(at19(1000), { payments: [['2026-01-20', 595]] });
  assert.deepEqual(report(supplies, '2026-03', [advance]).notices.earlier_periods.map((x) => x.month), ['2026-01']);
  assert.deepEqual([of(supplies, '2026-01', advance), of(supplies, '2026-03', advance)], [{ 81: [500, 95] }, { 81: [500, 95] }]);
});

test('reports by invoice date: named only if VAT really falls in another month', () => {
  const dates = { invoice_date: '2027-01-05', service_from: '2026-12-01', service_to: '2026-12-31' };
  const named = (company, extra, items = at19(1000)) => taxedElsewhere(company, invoice(items, { ...dates, ...extra }), (date) => date.startsWith('2027-01'));
  assert.equal(named(supplies), true);
  assert.equal(named(supplies, { service_to: '2027-01-02' }), false, 'the end of the period decides');
  assert.equal(named(supplies, { payments: [['2027-02-01', 1166.2, 23.8]], service_to: '2027-01-02' }), false, 'a cash discount goes by payment');
  const ahead = { service_from: '2027-01-15', service_to: '2027-02-14' };
  assert.equal(named(supplies, { ...ahead, payments: [['2027-01-20', 1190]] }), false, 'paid in full before the supply');
  assert.equal(named(supplies, { ...ahead, payments: [['2027-01-20', 595]] }), true, 'the rest falls in February');
  assert.equal(named(supplies, { currency: 'USD' }), false, 'not counted anywhere');
  assert.equal(named(supplies, { tax_mode: 'small_business' }, at0(1000)), false);
  assert.equal(named(supplies, { tax_mode: 'intra_eu', client_vat_number: 'FR12345678901' }, at0(1000)), false, 'goods go by invoice');
  assert.equal(named(receipts, { payments: [['2027-02-01', 1190]] }), false);
  assert.equal(named(receipts, { tax_mode: 'reverse_charge', client_vat_number: 'FR12345678901' }, at0(1000)), true, 'EU services go by supply under both methods');
  assert.equal(named({ ...receipts, vat_on_receipts_from: '2027-01-01' }), true, 'the method on the day of the supply counts');
});

test('method of a period', () => {
  const year = ['2026-01-01', '2026-12-31'];
  assert.equal(vatMethod(supplies, ...year), 'supplies');
  assert.equal(vatMethod(receipts, ...year), 'receipts');
  assert.equal(vatMethod({ ...receipts, vat_on_receipts_until: '2025-12-31' }, ...year), 'supplies');
  assert.equal(vatMethod({ ...receipts, vat_on_receipts_from: '2026-07-01' }, ...year), 'changed');
});

test('whole euros: the tax is calculated from the base without cents, also for negative amounts', () => {
  // 100.60 + 100.60 = 201.20, base 201, tax 38.19 (on the invoices 19.11 each)
  const r = report(supplies, '2026-03', [invoice(at19(100.6)), invoice(at19(100.6))]);
  assert.deepEqual(figures(r), { 81: [201, 38.19] });
  assert.equal(r.rows[0].net, 201.2);
  assert.deepEqual(of(supplies, '2026-03', invoice(at19(100.6), { invoice_type: 'credit' })), { 81: [-100, -19] });
});

test('several rates with a discount; other rates carry their exact tax', () => {
  // 10 % off: 900 at 19 %, 450 at 7 %, 90 at 16 % = 14.40
  const doc = invoice([...at19(1000), { unit_price: 500, tax_rate: 7 }, { unit_price: 100, tax_rate: 16 }], { discount: 10 });
  const r = report(supplies, '2026-03', [doc]);
  assert.deepEqual(figures(r), { 81: [900, 171], 86: [450, 31.5], 35: [90, 14.4] });
  assert.equal(r.rows[2].tax_code, '36');
  assert.equal(r.totals.output_tax, 216.9);
});

test('on supplies: money received before the supply counts when it arrives, the rest with the supply', () => {
  const doc = invoice(at19(1000), { service_from: '2026-05-20', service_to: '2026-05-20', payments: [['2026-03-20', 595], ['2026-06-01', 595]] });
  assert.deepEqual(of(supplies, '2026-03', doc), { 81: [500, 95] });
  assert.deepEqual(of(supplies, '2026-05', doc), { 81: [500, 95] });
  assert.deepEqual(of(supplies, '2026-06', doc), {});
});

test('on receipts: only the day of payment counts; part payments add up to the invoice', () => {
  const doc = invoice(at19(1000), { payments: [['2026-04-02', 396.67], ['2026-05-02', 396.67], ['2026-06-02', 396.66]] });
  assert.deepEqual(of(receipts, '2026-03', doc), {});
  const [april, may, june] = ['2026-04', '2026-05', '2026-06'].map((p) => report(receipts, p, [doc]).entries[0]);
  assert.equal(Math.round((april.net + may.net + june.net) * 100), 100000);
  assert.equal(Math.round((april.tax + may.tax + june.tax) * 100), 19000);
  assert.deepEqual(of(receipts, '2026-Q2', doc), { 81: [1000, 190] });
});

test('change of the method: every supply is taxed exactly once', () => {
  const docs = [
    invoice(at19(1000), { invoice_date: '2026-06-20', payments: [['2026-07-10', 1190]] }),
    invoice(at19(500), { invoice_date: '2026-07-05', payments: [['2026-08-10', 595]] }),
  ];
  const months = (company) => ['2026-06', '2026-07', '2026-08'].map((p) => (of(company, p, ...docs)[81] || [0])[0]);
  assert.deepEqual(months({ ...receipts, vat_on_receipts_from: '2026-07-01' }), [1000, 0, 500]);
  assert.deepEqual(months({ ...receipts, vat_on_receipts_until: '2026-06-30' }), [0, 1500, 0]);
  assert.equal(report({ ...receipts, vat_on_receipts_from: '2026-08-01' }, '2026-Q3', docs).method, 'changed');
});

test('deposit: with the payment; what was never paid follows with the final invoice', () => {
  const deposit = (payments, final) => invoice(at19(400), { is_deposit: true, invoice_date: '2026-01-10', payments, final });
  const final = { invoice_date: '2026-03-31', service_from: '2026-03-15', service_to: '2026-03-15' };
  const closing = invoice([...at19(1000), { quantity: -1, unit_price: 400, tax_rate: 19, deposit_invoice_id: 1 }], final);
  for (const company of [supplies, receipts]) {
    assert.deepEqual(of(company, '2026-01', deposit([], null)), {}, 'an unpaid deposit is not taxed');
    assert.deepEqual(of(company, '2026-02', deposit([['2026-02-01', 476]], final)), { 81: [400, 76] });
  }
  assert.deepEqual(of(supplies, '2026-03', deposit([['2026-02-01', 476]], final), closing), { 81: [600, 114] });
  assert.deepEqual(of(supplies, '2026-03', deposit([], final), closing), { 81: [1000, 190] });
});

test('deposit credited in part: with the final invoice, what was not paid out of the credit note counts too', () => {
  const final = { invoice_date: '2026-03-31', service_from: '2026-03-15', service_to: '2026-03-15' };
  // 1,000 net, deposit 200, credited 100: the final invoice deducts the rest of 100
  const deposit = (payments, applied = final) => invoice(at19(200), { is_deposit: true, invoice_date: '2026-01-10', payments, final: applied });
  const credit = (payments, applied = final) => invoice(at19(100), { invoice_type: 'credit', invoice_date: '2026-01-20', payments, credit_for: { invoice_date: '2026-01-10', is_deposit: true, final: applied } });
  const closing = invoice([...at19(1000), { quantity: -1, unit_price: 100, tax_rate: 19, deposit_invoice_id: 1 }], final);
  // Offset: the client only paid the remaining 119 of the deposit
  const offset = [deposit([['2026-02-01', 119]]), credit([]), closing];
  assert.deepEqual(['2026-01', '2026-02', '2026-03', '2026-04'].map((m) => of(supplies, m, ...offset)), [{}, { 81: [100, 19] }, { 81: [900, 171] }, {}]);
  // Paid in full and the credit note paid out, before or after the supply
  const before = [deposit([['2026-01-15', 238]]), credit([['2026-02-02', 119]]), closing];
  assert.deepEqual(['2026-01', '2026-02', '2026-03'].map((m) => of(supplies, m, ...before)), [{ 81: [200, 38] }, { 81: [-100, -19] }, { 81: [900, 171] }]);
  const after = [deposit([['2026-01-15', 238]]), credit([['2026-04-02', 119]]), closing];
  assert.deepEqual(['2026-01', '2026-03', '2026-04'].map((m) => of(supplies, m, ...after)), [{ 81: [200, 38] }, { 81: [800, 152] }, {}]);
  // On receipts only the money counts; without a final invoice too
  assert.deepEqual(['2026-02', '2026-03'].map((m) => of(receipts, m, ...offset)), [{ 81: [100, 19] }, {}]);
  assert.deepEqual(['2026-02', '2026-03'].map((m) => of(supplies, m, deposit([['2026-02-01', 119]], null), credit([], null))), [{ 81: [100, 19] }, {}]);
});

test('credit note for an unpaid invoice: with its date on supplies, with the payout on receipts; for a deposit always with the payout', () => {
  const credit = (extra) => invoice(at19(1000), { invoice_type: 'credit', invoice_date: '2026-04-15', service_from: '2026-02-10', service_to: '2026-02-10', credit_for: open(1000, { invoice_date: '2026-02-12' }), ...extra });
  const paidOut = [['2026-05-03', 1190]];
  assert.deepEqual(of(supplies, '2026-04', credit()), { 81: [-1000, -190] });
  assert.deepEqual(of(supplies, '2026-02', credit()), {});
  assert.deepEqual(of(supplies, '2026-05', credit({ payments: paidOut })), {});
  assert.deepEqual(of(receipts, '2026-04', credit()), {});
  assert.deepEqual(report(receipts, '2026-04', [credit()]).notices.credits_not_paid_out.length, 1);
  assert.deepEqual(of(receipts, '2026-05', credit({ payments: paidOut })), { 81: [-1000, -190] });
  const deposit = { credit_for: { invoice_date: '2026-02-12', is_deposit: true }, service_from: null, service_to: null };
  assert.deepEqual(of(supplies, '2026-04', credit(deposit)), {});
  assert.deepEqual(of(supplies, '2026-05', credit({ ...deposit, payments: paidOut })), { 81: [-1000, -190] });
});

/** Turnover at 19 % that a credit note takes back per month, and whether it is named as waiting. */
const reduced = (company, credit, ...months) => months.map((m) => (of(company, m, credit)[81] || [0, 0]));
const waits = (credit) => report(supplies, credit.invoice_date.slice(0, 7), [credit]).notices.credits_not_paid_out.length === 1;
const creditFor = (original, net, payments = [], extra = {}) => invoice(at19(net), { invoice_type: 'credit', invoice_date: '2026-06-11', service_from: '2026-04-14', credit_for: original, payments, ...extra });
const paidInApril = (net, gross, extra = {}) => open(net, { invoice_date: '2026-04-14', payments: [['2026-04-28', gross]], ...extra });

test('credit note for a paid invoice: counts when the money is paid back, not before (UStAE 17.1 (2) sentence 3)', () => {
  const paid = paidInApril(250, 297.5);
  const credit = creditFor(paid, 250, [['2026-07-16', 297.5]]);
  assert.deepEqual(reduced(supplies, credit, '2026-04', '2026-06', '2026-07'), [[0, 0], [0, 0], [-250, -47.5]]);
  assert.equal(waits(credit), false);
  const notYet = creditFor(paid, 250);
  assert.deepEqual([reduced(supplies, notYet, '2026-06', '2026-Q3'), waits(notYet)], [[[0, 0], [0, 0]], true]);
  // Paid back in two parts: 119.00 = 100 + 19, then 178.50 = 150 + 28.50
  const parts = creditFor(paid, 250, [['2026-07-16', 119], ['2026-08-03', 178.5]]);
  assert.deepEqual(reduced(supplies, parts, '2026-07', '2026-08'), [[-100, -19], [-150, -28.5]]);
  // Recorded before the credit note was written: with the credit note
  assert.deepEqual(reduced(supplies, creditFor(paid, 250, [['2026-05-20', 297.5]]), '2026-05', '2026-06'), [[0, 0], [-250, -47.5]]);
  assert.deepEqual(reduced(receipts, credit, '2026-06', '2026-07'), [[0, 0], [-250, -47.5]]);
});

test('credit note for a partly paid invoice: the unpaid part counts with it, the rest with the refund', () => {
  const half = () => paidInApril(1000, 595);
  const all = creditFor(half(), 1000, [['2026-07-16', 595]]);
  assert.deepEqual(reduced(supplies, all, '2026-06', '2026-07'), [[-500, -95], [-500, -95]]);
  assert.equal(waits(creditFor(half(), 1000)), true);
  // A credit note of 200 fits into the 500 that are still open: no refund needed
  const part = creditFor(half(), 200);
  assert.deepEqual([reduced(supplies, part, '2026-06'), waits(part)], [[[-200, -38]], false]);
  // 700 credited: 500 were open, 200 wait
  assert.deepEqual(reduced(supplies, creditFor(half(), 700, [['2026-07-16', 238]]), '2026-06', '2026-07'), [[-500, -95], [-200, -38]]);
});

test('credit note, then the client pays all the same: the money is taxed until it is paid back', () => {
  const late = open(1000, { invoice_date: '2026-04-14', payments: [['2026-07-01', 1190]] });
  assert.deepEqual(reduced(supplies, creditFor(late, 1000), '2026-06', '2026-07'), [[-1000, -190], [1000, 190]]);
  assert.deepEqual(reduced(supplies, creditFor(late, 1000, [['2026-08-05', 1190]]), '2026-06', '2026-07', '2026-08'), [[-1000, -190], [1000, 190], [-1000, -190]]);
  // Offset: both documents settled on the same day, nothing moves
  assert.deepEqual(reduced(supplies, creditFor(late, 1000, [['2026-07-01', 1190]]), '2026-06', '2026-07'), [[-1000, -190], [0, 0]]);
  // Only what was left after the credit note is paid
  const rest = open(1000, { invoice_date: '2026-04-14', payments: [['2026-07-01', 952]] });
  assert.deepEqual(reduced(supplies, creditFor(rest, 200), '2026-06', '2026-07'), [[-200, -38], [0, 0]]);
});

test('credit note and cash discount, dunning fee, legacy invoice, second credit note', () => {
  // 2 % discount taken: 1,166.20 paid for 1,190, the credit note is about 980 + 186.20
  const discounted = paidInApril(1000, 1166.2);
  discounted.payments[0].cash_discount = 23.8;
  assert.deepEqual(reduced(supplies, creditFor(discounted, 980, [['2026-07-16', 1166.2]]), '2026-06', '2026-07'), [[0, 0], [-980, -186.2]]);
  // 119 paid, only the fee of 5 is open: nothing of the supply is unpaid
  const fee = paidInApril(100, 119, { total: 124, fees: 5 });
  const withFee = invoice([...at19(100), { unit_price: 5, tax_rate: 0, discount_exempt: true }], { invoice_type: 'credit', invoice_date: '2026-06-11', credit_for: fee, payments: [['2026-07-16', 119]] });
  assert.deepEqual(reduced(supplies, withFee, '2026-06', '2026-07'), [[0, 0], [-100, -19]]);
  // Paid in the other program, whose total is 4 cents lower
  const legacy = open(1000, { invoice_date: '2025-12-10', is_legacy: true, total: 1189.96, legacy_paid: 595 });
  assert.deepEqual(reduced(supplies, creditFor(legacy, 1000, [['2026-07-16', 595]], { service_from: null }), '2026-06', '2026-07'), [[-499, -94.81], [-500, -95]]);
  // Two credit notes share the unpaid half: the earlier one comes first
  const first = { id: 1, invoice_date: '2026-05-02', total: 476, currency: 'EUR', exchange_rate: 1, payments: [] };
  assert.deepEqual(reduced(supplies, creditFor(paidInApril(1000, 595, { credits: [first] }), 300, [['2026-07-16', 238]]), '2026-06', '2026-07'), [[-100, -19], [-200, -38]]);
});

test('credit note with several rates: the parts add up to the document', () => {
  const items = [...at19(33.33), { unit_price: 10.06, tax_rate: 7 }];
  const original = { ...open(0), ...invoice(items, { payments: [['2026-04-28', 20]] }), invoice_date: '2026-04-14' };
  const credit = invoice(items, { invoice_type: 'credit', invoice_date: '2026-06-11', credit_for: original, payments: [['2026-07-16', 7.77], ['2026-08-16', 12.23]] });
  const all = ['2026-06', '2026-07', '2026-08'].flatMap((m) => report(supplies, m, [credit]).entries);
  const total = (rate, key) => Math.round(all.filter((e) => e.rate === rate).reduce((s, e) => s + e[key], 0) * 100);
  assert.equal(all.length, 6);
  assert.deepEqual([total(19, 'net'), total(19, 'tax'), total(7, 'net'), total(7, 'tax')], [-3333, -633, -1006, -70]);
});

test('credit note before the supply: an advance payment counts when it is paid back', () => {
  const original = open(1000, { invoice_date: '2026-04-14', service_from: '2026-09-10', payments: [['2026-04-28', 595]] });
  const credit = creditFor(original, 1000, [['2026-07-16', 595]], { service_from: '2026-09-10' });
  assert.deepEqual(reduced(supplies, credit, '2026-06', '2026-07', '2026-09'), [[0, 0], [-500, -95], [-500, -95]]);
});

test('credit note: EU service, exchange rate, unknown invoice, change of the method', () => {
  const eu = { tax_mode: 'reverse_charge', client_vat_number: 'ATU12345678' };
  const service = { ...open(0), ...invoice(at0(500), eu), invoice_date: '2026-04-14', payments: [{ payment_date: '2026-04-28', amount: 500 }] };
  const credit = invoice(at0(500), { ...eu, invoice_type: 'credit', invoice_date: '2026-06-11', service_from: '2026-04-14', credit_for: service, payments: [['2026-07-16', 500]] });
  for (const company of [supplies, receipts]) assert.deepEqual([of(company, '2026-06', credit), of(company, '2026-07', credit)], [{}, { 21: [-500, null] }]);
  const usd = { currency: 'USD', exchange_rate: 0.5 };
  assert.deepEqual(reduced(supplies, creditFor(paidInApril(1000, 595, usd), 1000, [['2026-07-16', 595]], usd), '2026-06', '2026-07'), [[-250, -47.5], [-250, -47.5]]);
  const unknown = creditFor(null, 100);
  assert.deepEqual([reduced(supplies, unknown, '2026-06'), waits(unknown)], [[[-100, -19]], false]);
  // Supplied on receipts, credited after the change: money counts, as for the invoice
  const changed = { ...receipts, vat_on_receipts_until: '2026-05-31' };
  assert.deepEqual(reduced(changed, creditFor(paidInApril(1000, 595), 1000, [['2026-07-16', 595]]), '2026-06', '2026-07'), [[0, 0], [-500, -95]]);
});

test('credit note: named as moved only when money moves it, per month and after summing up', () => {
  const months = (company, credit) => movedTo(company, credit, (d) => d.slice(0, 7));
  const refunded = creditFor(paidInApril(250, 297.5), 250, [['2026-07-16', 297.5]]);
  assert.deepEqual([months(supplies, refunded), months(receipts, refunded)], [['2026-07'], []]);
  // Nothing paid, the supply is still to come: it moves, but not because of a refund
  const ahead = creditFor(open(100, { invoice_date: '2026-04-14' }), 100, [], { service_from: '2026-09-10' });
  assert.deepEqual([months(supplies, ahead), waitingCredit(supplies, ahead)], [[], 0]);
  // Paid by mistake after the credit note and paid back in the same month, then in another one
  const mistake = (back) => creditFor(open(100, { invoice_date: '2026-04-14', payments: [['2026-08-01', 119]] }), 100, [[back, 119]]);
  assert.deepEqual([months(supplies, mistake('2026-08-20')), months(supplies, mistake('2026-09-02'))], [[], ['2026-08', '2026-09']]);
  // EU services go by supply under both methods, so their refund is missing on receipts too
  const eu = { tax_mode: 'reverse_charge', client_vat_number: 'ATU12345678' };
  const service = { ...open(0), ...invoice(at0(500), eu), invoice_date: '2026-04-14', payments: [{ payment_date: '2026-04-28', amount: 200 }] };
  const credit = invoice(at0(500), { ...eu, invoice_type: 'credit', invoice_date: '2026-06-11', service_from: '2026-04-14', credit_for: service });
  const june = report(receipts, '2026-06', [credit]);
  assert.deepEqual([figures(june), june.notices.credits_not_paid_out, waitingCredit(receipts, credit)], [{ 21: [-300, null] }, [credit.number], 200]);
});

test('deposit without VAT: money back for it is not declared either, until a final invoice declares the supply', () => {
  const small = { currency: 'EUR', small_business: true };
  const deposit = invoice(at0(300), { is_deposit: true, invoice_date: '2026-02-12', payments: [['2026-02-20', 300]] });
  const credit = (final) => invoice(at0(300), { invoice_type: 'credit', invoice_date: '2026-04-15', payments: [['2026-05-03', 300]], credit_for: { invoice_date: '2026-02-12', is_deposit: true, final } });
  for (const company of [small, { ...small, vat_on_receipts: true }]) {
    assert.deepEqual(['2026-Q1', '2026-Q2'].map((q) => of(company, q, deposit, credit(null))), [{}, {}]);
    assert.deepEqual(of(company, '2026-06', credit({ invoice_date: '2026-06-10' })), { 48: [-300, null] });
  }
});

test('cash discount: reduces the VAT with the payment; on receipts only the money counts', () => {
  // 2 % of 1190 = 23.80 = 20.00 + 3.80
  const doc = invoice(at19(1000), { payments: [['2026-04-05', 1166.2, 23.8]] });
  assert.deepEqual(of(supplies, '2026-03', doc), { 81: [1000, 190] });
  assert.deepEqual(of(supplies, '2026-04', doc), { 81: [-20, -3.8] });
  assert.deepEqual(of(receipts, '2026-04', doc), { 81: [980, 186.2] });
  const early = invoice(at19(1000), { service_from: '2026-05-10', payments: [['2026-04-05', 1166.2, 23.8]] });
  assert.deepEqual(of(supplies, '2026-04', early), { 81: [980, 186.2] });
  assert.deepEqual(of(supplies, '2026-05', early), {}, 'the rest and the discount cancel each other out');
});

test('without VAT: every case has its own code', () => {
  const code = (extra) => Object.keys(of(supplies, '2026-03', invoice(at0(800), extra)));
  assert.deepEqual(code({ tax_mode: 'reverse_charge', client_country: 'Deutschland' }), ['60']);
  assert.deepEqual(code({ tax_mode: 'reverse_charge', client_vat_number: 'ATU12345678' }), ['21']);
  assert.deepEqual(code({ tax_mode: 'reverse_charge', client_country: 'Schweiz' }), ['45']);
  assert.deepEqual(code({ tax_mode: 'intra_eu', client_vat_number: 'FR12345678901' }), ['41']);
  assert.deepEqual(code({ tax_mode: 'export', client_country: 'US' }), ['43']);
  assert.deepEqual(code({ tax_mode: 'small_business' }), ['48']);
  assert.equal(report(supplies, '2026-03', [invoice(at0(800), { tax_mode: 'reverse_charge', client_country: 'Österreich' })]).skipped[0].reason, 'vat_id');
});

test('0 % on an ordinary invoice is named, not guessed; dunning fees are no part of the return', () => {
  const r = report(supplies, '2026-03', [invoice(at0(800))]);
  assert.deepEqual([r.rows, r.notices.unclear_zero.net, r.notices.unclear_zero.numbers.length], [[], 800, 1]);
  const items = [...at19(1000), { unit_price: 5, tax_rate: 0, discount_exempt: true }];
  const fee = report(supplies, '2026-03', [invoice(items)]);
  assert.deepEqual([figures(fee), fee.notices.unclear_zero.numbers], [{ 81: [1000, 190] }, []]);
  assert.deepEqual(of(receipts, '2026-04', invoice(items, { payments: [['2026-04-01', 1195]] })), { 81: [1000, 190] });
});

test('EU supplies: goods by invoice, at the latest a month after the supply; services with the supply; never by payment', () => {
  const goods = (invoice_date) => invoice(at0(800), { tax_mode: 'intra_eu', client_vat_number: 'FR12345678901', service_from: '2026-01-20', invoice_date, payments: [['2026-01-05', 800]] });
  for (const company of [supplies, receipts]) {
    assert.deepEqual(of(company, '2026-02', goods('2026-02-03')), { 41: [800, null] });
    assert.deepEqual(of(company, '2026-02', goods('2026-04-03')), { 41: [800, null] }, 'end of the following month');
    assert.deepEqual(of(company, '2026-01', goods('2026-01-02')), { 41: [800, null] }, 'advance payments are not entered');
    const service = invoice(at0(500), { tax_mode: 'reverse_charge', client_vat_number: 'ATU12345678', service_from: '2026-01-20', invoice_date: '2026-02-02', payments: [['2026-03-05', 500]] });
    assert.deepEqual(of(company, '2026-01', service), { 21: [500, null] });
    assert.deepEqual(of(company, '2026-03', service), {});
  }
  const exported = invoice(at0(500), { tax_mode: 'export', service_from: '2026-04-20', payments: [['2026-03-05', 200], ['2026-05-05', 300]] });
  assert.deepEqual(['2026-03', '2026-04', '2026-05'].map((p) => of(receipts, p, exported)), [{}, { 43: [200, null] }, { 43: [300, null] }]);
});

test('input tax: document date, paid or not; VAT to the tax office and small businesses have none', () => {
  const r = report(supplies, '2026-03', [invoice(at19(1000))], [cost(119, 19, { payment_open: true }), cost(-23.8, -3.8), cost(500, 0, { category: 'Umsatzsteuer ans Finanzamt' })]);
  assert.deepEqual(figures(r), { 81: [1000, 190], 66: [null, 15.2] });
  assert.equal(r.totals.payable, 174.8);
  const small = report({ ...supplies, small_business: true }, '2026-03', [invoice(at0(300))], [cost(119, 19)]);
  assert.deepEqual([figures(small), small.notices.small_business], [{ 48: [300, null] }, true]);
});

test('VAT owed as the recipient: owed and deducted at once; a small business only owes it', () => {
  const expenses = [
    cost(100, 0, { vat_case: 'eu_service', vat_case_rate: 19 }),
    cost(200, 0, { vat_case: 'reverse_charge', vat_case_rate: 19 }),
    cost(300, 0, { vat_case: 'eu_goods', vat_case_rate: 19 }),
    cost(100, 0, { vat_case: 'eu_goods', vat_case_rate: 7 }),
    cost(50, 50, { vat_case: 'import_vat' }),
  ];
  const r = report(supplies, '2026-03', [], expenses);
  assert.deepEqual(figures(r), { 89: [300, 57], 93: [100, 7], 46: [100, 19], 84: [200, 38], 61: [null, 64], 62: [null, 50], 67: [null, 57] });
  assert.deepEqual([r.totals.output_tax, r.totals.input_tax, r.totals.payable], [121, 171, -50]);
  const small = report({ ...supplies, small_business: true }, '2026-03', [], expenses);
  assert.deepEqual([small.totals.output_tax, small.totals.input_tax], [121, 0]);
});

test('what cannot be counted is named: currency without a rate, payments without an invoice, unmarked e-invoices', () => {
  const r = report(supplies, '2026-03', [invoice(at19(100), { currency: 'USD' })], [cost(119, 19, { currency: 'CHF' }), cost(100, 0, { einvoice_lines: [{ tax_category: 'AE' }] }), cost(100, 0, { einvoice_lines: [], einvoice_taxes: [{ category: 'K' }] })], [{ id: 1, amount: 250 }]);
  assert.deepEqual(r.rows, []);
  assert.deepEqual(r.skipped.map((s) => [s.type, s.reason]), [['invoice', 'currency'], ['expense', 'currency']]);
  assert.deepEqual([r.notices.open_payments, r.notices.reverse_charge_unmarked], [{ count: 1, total: 250 }, 2]);
  assert.deepEqual(of(supplies, '2026-03', invoice(at19(100), { currency: 'USD', exchange_rate: 0.9 })), { 81: [90, 17.1] });
});

test('VAT case of an expense: checked, with its rate; the tax must be 0 when the company owes it', () => {
  assert.deepEqual(readVatCase({}), { vat_case: '', vat_case_rate: null });
  assert.deepEqual(readVatCase({ vat_case: 'eu_service' }), { vat_case: 'eu_service', vat_case_rate: 19 });
  assert.deepEqual(readVatCase({ vat_case: 'import_vat', tax_amount: 50, vat_case_rate: 7 }), { vat_case: 'import_vat', vat_case_rate: null });
  assert.deepEqual(readVatCase({ vat_case: '' }, { vat_case: 'eu_goods', vat_case_rate: 7 }), { vat_case: '', vat_case_rate: null });
  assert.throws(() => readVatCase({ vat_case: 'x' }), { status: 400 });
  assert.throws(() => readVatCase({ vat_case: 'eu_goods', vat_case_rate: 16 }), { status: 400 });
  assert.throws(() => readVatCase({ tax_amount: 19 }, { vat_case: 'eu_goods', vat_case_rate: 19 }), { status: 400 });
});

test('DATEV: without a key and named for review, import VAT is left out', () => {
  const { accounts } = accountsOf({});
  const own = expenseBookings(cost(100, 0, { vat_case: 'eu_service' }), accounts, 'EUR');
  assert.deepEqual([own.bookings[0].key, own.bookings[0].gross, own.review], ['', -100, 'recipient_owes']);
  assert.deepEqual(expenseBookings(cost(0, 0, { vat_case: 'eu_service' }), accounts, 'EUR'), { bookings: [] });
  assert.deepEqual(expenseBookings(cost(50, 50, { vat_case: 'import_vat' }), accounts, 'EUR'), { reason: 'import_vat' });
});

test('a document without a code is named in the period where it is missing', () => {
  const eu = invoice(at0(800), { tax_mode: 'reverse_charge', client_country: 'AT', client_vat_number: '' });
  assert.deepEqual(report(receipts, '2026-03', [eu]).skipped.map((s) => s.reason), ['vat_id'], 'unpaid, but declared with the supply');
  const deposit = invoice(at19(1000), { currency: 'USD', is_deposit: true, invoice_date: '2026-02-20', payments: [['2026-03-20', 1190]] });
  assert.deepEqual(report(supplies, '2026-03', [deposit]).skipped.map((s) => s.reason), ['currency'], 'a deposit counts with its payment');
  assert.deepEqual(report(supplies, '2026-02', [deposit]).skipped, []);
});

test('cash discount and dunning fee on receipts: the fee is no part of the consideration', () => {
  // 1000 + 190 VAT + fee 40 = 1230; 2 % of 1190 = 23.80 (20 + 3.80), paid 1206.20 = 980 + 186.20 + 40
  const doc = invoice([...at19(1000), { unit_price: 40, tax_rate: 0, discount_exempt: true }], { payments: [['2026-04-02', 1206.2, 23.8]] });
  const [entry] = report(receipts, '2026-04', [doc]).entries;
  assert.deepEqual([entry.code, entry.net, entry.tax], ['81', 980, 186.2]);
});

test('a dunning fee added later leaves the periods before it unchanged and is paid last', () => {
  const fee = { unit_price: 40, tax_rate: 0, discount_exempt: true };
  const before = invoice(at19(1000), { payments: [['2026-04-02', 595]] });
  const after = invoice([...at19(1000), fee], { payments: [['2026-04-02', 595], ['2026-06-02', 300], ['2026-07-02', 335]] });
  assert.deepEqual(of(receipts, '2026-04', before), { 81: [500, 95] });
  assert.deepEqual(of(receipts, '2026-04', after), { 81: [500, 95] });
  assert.deepEqual(report(receipts, '2026-Q3', [after]).rows.map((r) => r.net), [247.9]);
  assert.deepEqual(of(receipts, '2026-07', invoice([...at19(1000), fee], { payments: [['2026-07-02', 1230]] })), { 81: [1000, 190] });
});

test('the interface offers exactly the years with a form', () => {
  const view = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views', 'reports.js'), 'utf8');
  assert.equal(/VAT_RETURN_YEARS = \[([^\]]+)\]/.exec(view)?.[1], Object.keys(FORMS).join(', '));
});
