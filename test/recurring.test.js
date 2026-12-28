'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const recurring = require('../src/recurring');
const recurringExpenses = require('../src/recurringExpenses');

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

test('FREQUENCIES: not empty (map frequency → label)', () => {
  const keys = Object.keys(recurring.FREQUENCIES || {});
  assert.ok(keys.length > 0);
  assert.ok(keys.includes('monthly'));
});

test('recurringExpenses.computeNextRun: same semantics', () => {
  assert.equal(recurringExpenses.computeNextRun('2026-01-15', 'monthly'), '2026-02-15');
  assert.equal(recurringExpenses.computeNextRun('2026-01-15', 'yearly', 2), '2028-01-15');
});
