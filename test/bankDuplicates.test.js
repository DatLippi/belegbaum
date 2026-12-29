'use strict';

/** Transactions that are already stored (src/bankDuplicates.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { findDuplicates } = require('../src/bankDuplicates');

const txn = (over = {}) => ({ booking_date: '2026-01-05', amount: 119, counterparty: 'Alpha GmbH', reference: 'RE-2026-0001', account: '', ...over });
const camt = (over = {}) => txn({ account: 'DE02120300000000202051', ...over });
const hits = (rows, stored) => [...findDuplicates(rows, stored)].sort();

test('the same file again: everything is known, spaces and case do not matter', () => {
  const rows = [txn(), txn({ amount: -5, reference: 'Fee' })];
  assert.deepEqual(hits(rows, rows), [0, 1]);
  assert.deepEqual(hits([txn({ reference: 're-2026-0001 ' })], [txn()]), [0]);
});

test('equal bookings in one file: each stored one accounts for one row', () => {
  const fee = txn({ amount: -5, counterparty: '', reference: 'Fee' });
  assert.deepEqual(hits([fee, fee], []), []);
  assert.deepEqual(hits([fee, fee], [fee]), [0], 'the second one is new');
  assert.deepEqual(hits([fee, fee], [fee, fee]), [0, 1]);
});

test('another day, amount or purpose is another booking', () => {
  assert.deepEqual(hits([txn({ booking_date: '2026-01-06' }), txn({ amount: 119.01 }), txn({ reference: 'RE-2026-0002' }), txn({ reference: 'RE-2026-0001 rest' })], [txn()]), []);
});

test('CSV and CAMT: one matching text is enough', () => {
  assert.deepEqual(hits([camt()], [txn({ counterparty: 'Bank', reference: 'SEPA credit RE-2026-0001' })]), [0]);
  assert.deepEqual(hits([txn({ reference: 'Credit' })], [camt()]), [0], 'same name');
  assert.deepEqual(hits([camt()], [txn({ counterparty: '', reference: '' })]), [0], 'no texts at all');
  assert.deepEqual(hits([camt()], [txn({ counterparty: 'Beta', reference: 'Rent' })]), []);
});

test('CSV and CAMT: the same payer with another invoice is another booking', () => {
  assert.deepEqual(hits([camt({ reference: 'RE-2' })], [txn({ reference: 'RE-1' })]), []);
  assert.deepEqual(hits([camt({ counterparty: '', reference: 'RE-10' })], [txn({ counterparty: '', reference: 'RE-1' })]), []);
});

test('report of the day and statement: other wording, same booking', () => {
  const raw = JSON.stringify({ bank_reference: 'REF-7' });
  assert.deepEqual(hits([camt({ raw })], [camt({ raw, counterparty: '', reference: 'Credit 55' })]), [0], 'reference of the bank');
  assert.deepEqual(hits([camt()], [camt({ counterparty: '' })]), [0], 'same purpose, the name came later');
  assert.deepEqual(hits([camt({ raw: 'x' })], [camt({ raw: 'x', counterparty: 'B', reference: 'C' })]), []);
});

test('the surest row gets the stored transaction', () => {
  const rows = [camt({ reference: 'RE-2026-0002' }), camt()];
  assert.deepEqual(hits(rows, [txn()]), [1]);
});

test('the same fee on two accounts stays twice', () => {
  assert.deepEqual(hits([camt({ account: 'DE89370400440532013000' })], [camt()]), []);
});
