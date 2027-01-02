'use strict';

/**
 * Turnover limits of a small business (§ 19 UStG), calculated by hand. The examples marked UStAE are from the letter of the Federal Ministry of
 * Finance of 2025-03-18 (sections 19.1 and 19.7).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateTotals } = require('../src/utils');
const { buildTurnover } = require('../src/turnover');
const db = require('../src/db');

test.after(() => db.pool.end());

const company = { currency: 'EUR', small_business: true, business_start: '2020-05-01' };
let nextId = 1;

function doc(net, rate = 0, extra = {}) {
  const calc = calculateTotals([{ quantity: 1, unit_price: net, tax_rate: rate }], 0, false);
  return {
    invoice: { id: nextId++, number: 'RE', invoice_type: 'invoice', status: 'sent', exchange_rate: 1, currency: 'EUR', tax_mode: rate ? 'standard' : 'small_business', invoice_date: '2026-06-01', discount_total: 0, total: calc.total, ...extra },
    items: calc.items,
  };
}
const pay = (amount, date, of = doc(amount)) => ({ id: nextId, number: `ZA-${nextId++}`, date, amount, cash_discount: 0, invoice: null, items: [], ...of });
const watch = (payments, today = '2026-12-31', extra = {}, sales = new Set()) => buildTurnover({ ...company, ...extra }, today, payments, sales);

test('25,000 for next year: just below, exactly on and just above', () => {
  const notes = (amount) => watch([pay(amount, '2026-03-01')]).notes;
  assert.deepEqual(notes(19999.99), []);
  assert.deepEqual(notes(20000), ['next_year_near']);
  assert.deepEqual(notes(24999.99), ['next_year_near']);
  assert.deepEqual(notes(25000), ['next_year_near'], 'not exceeded yet');
  assert.deepEqual(notes(25000.01), ['next_year']);
});

test('100,000 in the current year: just below, exactly on and just above', () => {
  const notes = (amount) => watch([pay(amount, '2026-03-01')]).notes;
  assert.deepEqual(notes(79999.99), ['next_year']);
  assert.deepEqual(notes(80000), ['near', 'next_year']);
  assert.deepEqual(notes(99999.99), ['near', 'next_year']);
  assert.deepEqual(notes(100000), ['near', 'next_year'], 'not exceeded yet');
  assert.deepEqual(notes(100000.01), ['crossed']);
});

test('turn of the year: the turnover of 2026 decides about 2027', () => {
  const on = (amount, today, extra) => watch([pay(amount, '2026-12-31')], today, extra).notes;
  assert.deepEqual(on(25000, '2027-01-01'), []);
  assert.deepEqual(on(25000.01, '2026-12-31'), ['next_year']);
  assert.deepEqual(on(25000.01, '2027-01-01'), ['previous_over']);
  assert.deepEqual(on(100000, '2027-01-01'), ['previous_over']);
  assert.deepEqual(on(100000.01, '2027-01-01'), ['previous_crossed']);
  // Paid on 1 January for a supply in December: counts in the new year
  const late = watch([pay(25000, '2026-12-31'), pay(500, '2027-01-01')], '2027-01-01');
  assert.deepEqual([late.previous.total, late.current.total, late.notes], [25000, 500, []]);
  // 2026 was taxed as usual, so nothing ended with the payment above 100,000
  const switched = watch([pay(120000, '2026-05-01', doc(120000, 0, { tax_mode: 'standard' }))], '2027-01-01', { small_business_from: '2027-01-01' });
  assert.deepEqual([switched.notes, switched.switched_this_year], [['previous_over'], true]);
});

test('UStAE: 80,000 and then 40,000 exceed the limit with that payment', () => {
  const second = pay(40000, '2026-10-01');
  const r = watch([pay(80000, '2026-07-01'), second, pay(5000, '2026-11-01')]);
  assert.deepEqual([r.notes, r.current.total, r.current.crossed], [['crossed'], 125000, { date: '2026-10-01', number: second.number, invoice_id: second.invoice.id }]);
});

test('money paid back later does not undo an exceeded limit', () => {
  const credit = doc(30000, 0, { invoice_type: 'credit' });
  const r = watch([pay(110000, '2026-07-01'), pay(30000, '2026-08-01', credit)]);
  assert.deepEqual([r.notes, r.current.total], [['crossed'], 80000]);
});

test('year of the start: 25,000 applies at once, and nothing is projected to twelve months', () => {
  const on = (amount, today = '2026-12-31') => watch([pay(amount, '2026-11-15')], today, { business_start: '2026-11-01' });
  assert.deepEqual(on(19999.99).notes, []);
  assert.deepEqual(on(25000).notes, ['near']);
  assert.equal(on(25000).current.limit, 25000);
  assert.deepEqual(on(25000.01).notes, ['crossed']);
  assert.deepEqual(on(25000.01, '2027-01-01').notes, ['previous_crossed']);
  assert.equal(watch([pay(30000, '2026-11-15')], '2026-12-31', { business_start: null }).start_known, false);
});

test('an end entered for this year silences the notes about next year, not the limit of this year', () => {
  const ends = { small_business_until: '2026-12-31' };
  assert.deepEqual(watch([pay(30000, '2026-03-01')], '2026-06-01', ends).notes, []);
  assert.deepEqual(watch([pay(90000, '2026-03-01')], '2026-06-01', ends).notes, ['near']);
  assert.deepEqual(watch([pay(30000, '2026-03-01')], '2026-06-01', { small_business_until: '2027-12-31' }).notes, ['next_year']);
});

test('what counts: net, deposits and payments without an invoice; not VAT, dunning fees, assets and services abroad', () => {
  const total = (p, sales) => { const { current } = watch([p], '2026-12-31', {}, sales); return [current.total, current.unassigned]; };
  const regular = { small_business_from: '2027-01-01' };
  assert.equal(watch([pay(1190, '2026-03-01', doc(1000, 19))], '2026-12-31', regular).current.total, 1000, 'without VAT');
  assert.equal(watch([pay(595, '2026-03-01', doc(1000, 19))], '2026-12-31', regular).current.total, 500, 'part payment');
  assert.deepEqual(total(pay(300, '2026-03-01', { invoice: null, items: [] })), [300, 300]);
  assert.deepEqual(total(pay(300, '2026-03-01', doc(300, 0, { invoice_type: 'proforma' }))), [300, 300]);

  const fee = doc(100);
  fee.items = [...fee.items, { line_total: 5, tax_rate: 0, discount_exempt: true }];
  fee.invoice.total = 105;
  assert.deepEqual(total(pay(105, '2026-03-01', fee)), [100, 0]);

  const camera = doc(900);
  assert.deepEqual(total(pay(900, '2026-03-01', camera), new Set([camera.invoice.id])), [0, 0]);
  const refund = doc(300, 0, { invoice_type: 'credit', credit_for_invoice_id: 999, credited_deposit_applied_to: camera.invoice.id });
  assert.deepEqual(total(pay(300, '2026-03-01', refund), new Set([camera.invoice.id])), [0, 0], 'refunded deposit for the sale');

  const service = (client) => total(pay(400, '2026-03-01', doc(400, 0, { tax_mode: 'reverse_charge', ...client })));
  assert.deepEqual(service({ client_country: 'AT' }), [0, 0], 'taxable abroad');
  assert.deepEqual(service({ client_country: 'DE' }), [400, 0], 'taxable in Germany, the client owes the VAT');
  assert.deepEqual(total(pay(400, '2026-03-01', doc(400, 0, { tax_mode: 'export' }))), [400, 0]);
});

test('foreign currency at the rate of the invoice; without a rate the payment is named; future payments wait', () => {
  const usd = (rate) => pay(1000, '2026-03-01', doc(1000, 0, { currency: 'USD', exchange_rate: rate }));
  assert.equal(watch([usd(0.9)]).current.total, 900);
  const r = watch([usd(1), pay(50, '2026-06-02')], '2026-06-01');
  assert.deepEqual([r.current.total, r.current.skipped], [0, 1]);
});
