'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readServiceDates, serviceDates, readServicePeriod, recurringServiceDates } = require('../src/serviceDate');
const { computeNextRun } = require('../src/recurring');

test('readServiceDates: single day, period, empty and unchanged', () => {
  assert.deepEqual(readServiceDates({ service_from: '2026-03-01', service_to: '2026-03-15' }), { from: '2026-03-01', to: '2026-03-15' });
  assert.deepEqual(readServiceDates({ service_from: '2026-03-01', service_to: '' }), { from: '2026-03-01', to: '2026-03-01' });
  assert.deepEqual(readServiceDates({ service_to: '2026-03-01' }), { from: '2026-03-01', to: '2026-03-01' });
  assert.deepEqual(readServiceDates({}), { from: null, to: null });
  const existing = { service_from: '2026-03-01', service_to: '2026-03-15' };
  assert.deepEqual(readServiceDates({}, existing), { from: '2026-03-01', to: '2026-03-15' }, 'left out: kept');
  assert.deepEqual(readServiceDates({ service_from: '', service_to: '' }, existing), { from: null, to: null }, 'empty: removed');
  assert.deepEqual(readServiceDates({ service_to: '2026-03-31' }, existing), { from: '2026-03-01', to: '2026-03-31' }, 'the other end stays');
  assert.deepEqual(readServiceDates({ service_from: '2026-03-10' }, existing), { from: '2026-03-10', to: '2026-03-15' });
  assert.deepEqual(readServiceDates({ service_to: '' }, existing), { from: '2026-03-01', to: '2026-03-01' });
  const day = { service_from: '2026-03-01', service_to: '2026-03-01' };
  assert.deepEqual(readServiceDates({ service_from: '2026-04-02' }, day), { from: '2026-04-02', to: '2026-04-02' }, 'a single day moves');
  assert.deepEqual(readServiceDates({ service_from: '' }, day), { from: null, to: null });
});

test('readServiceDates: invalid input is a 400', () => {
  for (const bad of ['01.03.2026', '2026-02-30', 'x', 20260301]) {
    assert.throws(() => readServiceDates({ service_from: bad }), { status: 400 }, String(bad));
  }
  assert.throws(() => readServiceDates({ service_from: '2026-03-02', service_to: '2026-03-01' }), { status: 400, message: /must not end before/ });
});

test('serviceDates: only intra-Community invoices from before the field fall back to the invoice date', () => {
  const old = { invoice_date: '2026-09-01', service_from: null, service_to: null, service_date_legacy: true, tax_mode: 'intra_eu' };
  assert.deepEqual(serviceDates(old), { from: '2026-09-01', to: '2026-09-01', period: false });
  assert.equal(serviceDates({ ...old, tax_mode: 'standard' }), null);
  assert.equal(serviceDates({ ...old, service_date_legacy: false }), null);
  assert.deepEqual(serviceDates({ ...old, service_from: '2026-08-01', service_to: '2026-08-31' }), { from: '2026-08-01', to: '2026-08-31', period: true });
});

test('recurringServiceDates: in advance, in arrears, on the day, not stated', () => {
  const run = (rule, date, frequency, count = 1) => {
    const r = recurringServiceDates(rule, { date, next: computeNextRun(date, frequency, count), frequency, count });
    return [r.service_from, r.service_to];
  };
  assert.deepEqual(run('current', '2026-02-01', 'monthly'), ['2026-02-01', '2026-02-28']);
  assert.deepEqual(run('previous', '2026-03-01', 'monthly'), ['2026-02-01', '2026-02-28']);
  assert.deepEqual(run('previous', '2026-01-15', 'monthly'), ['2025-12-15', '2026-01-14']);
  assert.deepEqual(run('previous', '2026-03-31', 'monthly'), ['2026-02-28', '2026-03-30'], 'no 31 February');
  const overflow = recurringServiceDates('previous', { date: '2026-03-03', last: '2026-01-31', next: '2026-04-03', frequency: 'monthly', count: 1 });
  assert.deepEqual(overflow, { service_from: '2026-01-31', service_to: '2026-03-02' }, 'no days left out after the 31st');
  assert.deepEqual(run('current', '2026-10-01', 'quarterly'), ['2026-10-01', '2026-12-31']);
  assert.deepEqual(run('previous', '2026-01-01', 'quarterly'), ['2025-10-01', '2025-12-31']);
  assert.deepEqual(run('previous', '2028-02-29', 'yearly'), ['2027-02-28', '2028-02-28']);
  assert.deepEqual(run('previous', '2026-03-09', 'weekly', 2), ['2026-02-23', '2026-03-08']);
  assert.deepEqual(run('current', '2026-03-09', 'daily'), ['2026-03-09', '2026-03-09']);
  assert.deepEqual(run('date', '2026-03-09', 'monthly'), ['2026-03-09', '2026-03-09']);
  assert.deepEqual(run('', '2026-03-09', 'monthly'), [undefined, undefined]);
});

test('readServicePeriod: known rules, fallback when left out', () => {
  assert.equal(readServicePeriod('previous'), 'previous');
  assert.equal(readServicePeriod(undefined, 'date'), 'date');
  assert.equal(readServicePeriod('', 'date'), '');
  assert.throws(() => readServicePeriod('next'), { status: 400 });
});
