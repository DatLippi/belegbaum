'use strict';

/** Suggestions for matching incoming payments to invoices (src/bankMatching.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { suggestMatches, nameWords, containsNumber } = require('../src/bankMatching');

let id = 0;
const invoice = (number, over = {}) => ({
  id: ++id, number, client_id: 1, client_name: 'Alpha GmbH', invoice_date: '2026-01-02', due_date: '2026-01-16', status: 'sent',
  invoice_type: 'invoice', total: 119, amount_paid: 0, cash_discount_taken: 0, ...over,
});
const txn = (over = {}) => ({ id: ++id, booking_date: '2026-01-10', amount: 119, counterparty: '', reference: '', ...over });
const one = (t, invoices, data = {}) => suggestMatches([t], { invoices, ...data })[0];

test('number and amount: sure, with both reasons', () => {
  const s = one(txn({ reference: 'Rechnung RE 2026/0001 danke' }), [invoice('RE-2026-0001'), invoice('RE-2026-0002')]);
  assert.equal(s.sure, true);
  assert.equal(s.suggestions[0].number, 'RE-2026-0001');
  assert.deepEqual(s.suggestions[0].reasons, ['number', 'amount']);
});

test('containsNumber: whole number, separators and line breaks', () => {
  const hit = containsNumber;
  for (const t of ['RE-2026-0001', 're20260001', 'Nr. RE 2026 0001.', 'RE-2026-00 01', 'RE-2026- 0001']) assert.ok(hit('RE-2026-0001', t), t);
  assert.equal(hit('RE-2026-1', 'RE-2026-10'), false);
  assert.equal(hit('RE-2026-1', 'SRE-2026-1'), false);
  assert.equal(hit('1001', '10.01.2026'), false);
  assert.equal(hit('1001', '21001'), false);
  assert.ok(hit('A(1)+', 'a(1)+'));
});

test('nameWords: legal form, umlauts and order do not matter', () => {
  assert.deepEqual(nameWords('Müller & Söhne GmbH & Co. KG'), ['mueller', 'soehne']);
  assert.deepEqual(nameWords('MUELLER, SOEHNE'), ['mueller', 'soehne']);
  assert.deepEqual(nameWords('Turnverein e.V.'), ['turnverein']);
  assert.deepEqual(nameWords('Co KG'), ['co', 'kg'], 'nothing but legal forms');
});

test('client and amount: sure only when one invoice fits', () => {
  const t = () => txn({ counterparty: 'ALPHA', reference: 'Danke' });
  assert.deepEqual([one(t(), [invoice('A-100')]).sure, one(t(), [invoice('A-100')]).suggestions[0].reasons], [true, ['amount', 'client']]);
  const two = one(t(), [invoice('A-200', { invoice_date: '2026-01-05' }), invoice('A-100')]);
  assert.deepEqual([two.sure, two.notes, two.suggestions.map((s) => s.number)], [false, ['several'], ['A-100', 'A-200']]);
});

test('client and amount: not sure for an invoice written after the payment', () => {
  assert.equal(one(txn({ counterparty: 'Alpha', booking_date: '2026-01-01' }), [invoice('A-100')]).sure, false);
});

test('one shared word or only the amount: a suggestion, but not sure', () => {
  const similar = one(txn({ counterparty: 'Alpha Bau' }), [invoice('A-100')]);
  assert.deepEqual([similar.sure, similar.suggestions[0].reasons], [false, ['amount', 'client_similar']]);
  const amount = one(txn({ counterparty: 'Beta' }), [invoice('A-100')]);
  assert.deepEqual([amount.sure, amount.suggestions[0].reasons], [false, ['amount']]);
  const part = one(txn({ reference: 'Rechnung 0001' }), [invoice('RE-2026-0001')]);
  assert.deepEqual([part.sure, part.suggestions[0].reasons], [false, ['amount', 'number_part']]);
});

test('payer known from earlier payments', () => {
  const payers = [{ counterparty: 'Erika Muster', client_id: 1 }];
  const s = one(txn({ counterparty: 'MUSTER, ERIKA' }), [invoice('A-100')], { payers });
  assert.deepEqual([s.sure, s.suggestions[0].reasons], [true, ['amount', 'known_payer']]);
  const both = one(txn({ counterparty: 'Erika Muster' }), [invoice('A-100')], { payers: [...payers, { counterparty: 'Erika Muster', client_id: 2 }] });
  assert.equal(both.sure, false, 'pays for two clients');
  const other = one(txn({ counterparty: 'Erika Muster' }), [invoice('A-100'), invoice('B-100', { client_id: 2, client_name: 'Beta' })], { payers });
  assert.deepEqual([other.sure, other.notes], [false, ['several']], 'another client owes the same amount');
  const service = one(txn({ counterparty: 'PayPal Europe S.a.r.l.' }), [invoice('A-100')], { payers: [{ counterparty: 'PayPal Europe S.a.r.l.', client_id: 1 }] });
  assert.deepEqual([service.sure, service.suggestions[0].reasons], [false, ['amount']]);
});

test('a named invoice beats the amount; several or closed numbers are never sure', () => {
  const invoices = [invoice('A-100', { total: 500 }), invoice('A-200')];
  const partial = one(txn({ counterparty: 'Alpha', reference: 'A-100' }), invoices);
  assert.deepEqual([partial.sure, partial.suggestions[0].reasons], [false, ['number', 'partial', 'client']]);
  assert.equal(one(txn({ reference: 'A-100 und A-200' }), invoices).sure, false);
  const closed = one(txn({ counterparty: 'Alpha', reference: 'A-099' }), invoices, { otherNumbers: ['A-099'] });
  assert.deepEqual([closed.sure, closed.notes, closed.other_number], [false, ['other_invoice'], 'A-099']);
  const unknown = one(txn({ counterparty: 'Alpha', reference: 'Rechnung A 0777' }), [invoices[1]]);
  assert.deepEqual([unknown.sure, unknown.notes], [false, ['unknown_invoice']]);
});

test('more than is open is no suggestion', () => {
  assert.equal(one(txn({ amount: 200, reference: 'A-100', counterparty: 'Alpha' }), [invoice('A-100')]), undefined);
});

test('cash discount: within the period only, with the amount to book', () => {
  const inv = invoice('A-100', { cash_discount_percent: 2, cash_discount_days: 14 });
  const t = (day) => txn({ amount: 116.62, reference: 'A-100', booking_date: day });
  const s = one(t('2026-01-16'), [inv], { discounts: true });
  assert.deepEqual([s.sure, s.suggestions[0].reasons, s.suggestions[0].cash_discount], [true, ['number', 'discount'], 2.38]);
  assert.deepEqual(one(t('2026-01-17'), [inv], { discounts: true }).suggestions[0].reasons, ['number', 'partial']);
  assert.equal(one(t('2026-01-16'), [inv]).sure, false, 'switched off');
});

test('two payments for one invoice: only the first is sure; a locked one takes nothing', () => {
  const invoices = [invoice('A-100')];
  const [first, second] = [txn({ reference: 'A-100' }), txn({ reference: 'A-100', booking_date: '2026-01-11' })];
  const twice = suggestMatches([second, first], { invoices });
  assert.deepEqual(twice.map((s) => [s.transaction_id, s.sure, s.notes]), [[first.id, true, []], [second.id, false, ['invoice_taken']]]);
  const locked = suggestMatches([first, second], { invoices, isLocked: (day) => day <= '2026-01-10' });
  assert.deepEqual(locked.map((s) => [s.locked, s.sure]), [[true, true], [false, true]]);
});

test('without texts nothing is sure; wildcards mean nothing', () => {
  assert.equal(one(txn(), [invoice('A-100')]).sure, false);
  assert.equal(one(txn({ reference: '%', counterparty: '_' }), [invoice('A-100')]).sure, false);
});

test('5000 payments and 5000 invoices take a moment, not minutes', () => {
  const invoices = Array.from({ length: 5000 }, (_, i) => invoice(`RE-2026-${String(i).padStart(4, '0')}`, { client_id: i, client_name: `Client ${i} GmbH`, total: 100 + i }));
  const txns = Array.from({ length: 5000 }, (_, i) => txn({ amount: 100 + i, counterparty: `Client ${i}`, reference: `Rechnung RE-2026-${String(i).padStart(4, '0')} ${'x '.repeat(100)}` }));
  const start = Date.now();
  assert.equal(suggestMatches(txns, { invoices }).filter((s) => s.sure).length, 5000);
  assert.ok(Date.now() - start < 10000, `${Date.now() - start} ms`);
});
