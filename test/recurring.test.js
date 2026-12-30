'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const recurring = require('../src/recurring');
const recurringExpenses = require('../src/recurringExpenses');
const { anchorDay, anchorAfterUpdate, followsLastRun } = require('../src/recurrence');

test('computeNextRun: all frequencies', () => {
  assert.equal(recurring.computeNextRun('2026-01-15', 'daily'), '2026-01-16');
  assert.equal(recurring.computeNextRun('2026-01-15', 'weekly'), '2026-01-22');
  assert.equal(recurring.computeNextRun('2026-01-15', 'monthly'), '2026-02-15');
  assert.equal(recurring.computeNextRun('2026-01-15', 'quarterly'), '2026-04-15');
  assert.equal(recurring.computeNextRun('2026-01-15', 'yearly'), '2027-01-15');
});

test('computeNextRun: interval > 1 and unknown frequency (fallback monthly)', () => {
  assert.equal(recurring.computeNextRun('2026-01-15', 'monthly', 3), '2026-04-15');
  assert.equal(recurring.computeNextRun('2026-01-15', 'weekly', 2), '2026-01-29');
  assert.equal(recurring.computeNextRun('2026-01-15', 'unknown'), '2026-02-15');
});

test('computeNextRun: a missing day becomes the last day of the month and comes back afterwards', () => {
  const days = (start, frequency, count, runs) => {
    const list = [start];
    const template = { next_run_date: start, frequency, anchor_day: null };
    for (let i = 0; i < runs; i++) {
      template.anchor_day = anchorDay(template);
      template.next_run_date = recurring.computeNextRun(template.next_run_date, frequency, count, template.anchor_day);
      list.push(template.next_run_date);
    }
    return list;
  };
  assert.deepEqual(days('2026-12-31', 'monthly', 1, 4), ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  assert.deepEqual(days('2026-11-30', 'quarterly', 1, 2), ['2026-11-30', '2027-02-28', '2027-05-30']);
  assert.deepEqual(days('2028-02-29', 'yearly', 1, 4), ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']);
  assert.deepEqual(days('2026-12-31', 'weekly', 1, 1), ['2026-12-31', '2027-01-07']);
  assert.equal(anchorDay({ next_run_date: '2026-12-31', frequency: 'weekly', anchor_day: 5 }), null);
});

test('a moved date sets a new day of the month, an unchanged one keeps it', () => {
  const template = { next_run_date: '2027-02-28', anchor_day: 31 };
  assert.equal(anchorAfterUpdate(template, undefined), 31);
  assert.equal(anchorAfterUpdate(template, '2027-02-28'), 31, 'the form sends the date back unchanged');
  assert.equal(anchorAfterUpdate(template, '2027-02-15'), null);
});

test('followsLastRun: directly after the last run or moved by the user', () => {
  const t = (last, next, anchor = null) => followsLastRun({ last_run_date: last, next_run_date: next, frequency: 'monthly', interval_count: 1, anchor_day: anchor });
  assert.equal(t('2027-02-28', '2027-03-31', 31), true);
  assert.equal(t('2026-10-31', '2026-12-01'), true, 'date from a version without anchor_day');
  assert.equal(t('2026-10-15', '2026-11-20'), false, 'moved');
  assert.equal(t(null, '2026-11-20'), false);
});

test('FREQUENCIES: not empty (map frequency → label)', () => {
  const keys = Object.keys(recurring.FREQUENCIES || {});
  assert.ok(keys.length > 0);
  assert.ok(keys.includes('monthly'));
});

test('recurringExpenses.computeNextRun: same semantics', () => {
  assert.equal(recurringExpenses.computeNextRun('2026-01-15', 'monthly'), '2026-02-15');
  assert.equal(recurringExpenses.computeNextRun('2026-01-15', 'yearly', 2), '2028-01-15');
});
