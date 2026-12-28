'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_LEVELS, computeInterest, daysOverdue, daysUntil, businessToday } = require('../src/dunning');

test('computeInterest: balance × rate × days / 365, rounded commercially', () => {
  assert.equal(computeInterest(1000, 9, 365), 90);
  assert.equal(computeInterest(100, 5, 30), 0.41);
  assert.equal(computeInterest(1000, 5, 30), 4.11);
});

test('computeInterest: 0 with rate 0, no days or no open balance', () => {
  assert.equal(computeInterest(1000, 0, 30), 0);
  assert.equal(computeInterest(1000, 5, 0), 0);
  assert.equal(computeInterest(1000, 5, -3), 0);
  assert.equal(computeInterest(0, 5, 30), 0);
  assert.equal(computeInterest(-50, 5, 30), 0);
  assert.equal(computeInterest(1000, undefined, 30), 0);
});

test('DEFAULT_LEVELS: ascending levels with days', () => {
  assert.ok(Array.isArray(DEFAULT_LEVELS) && DEFAULT_LEVELS.length >= 1);
  for (const l of DEFAULT_LEVELS) {
    assert.equal(typeof l.level, 'number');
    assert.ok(l.days_after_due > 0);
  }
});

test('daysOverdue: correct days past the due date', () => {
  const today = new Date(businessToday());
  const fmt = (d) => d.toISOString().slice(0, 10);
  const twoDaysAgo = new Date(today);
  twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
  const inFuture = new Date(today);
  inFuture.setDate(inFuture.getDate() + 3);

  assert.equal(daysOverdue({ due_date: fmt(twoDaysAgo) }), 2);
  assert.equal(daysOverdue({ due_date: fmt(inFuture) }), -3);
  assert.equal(daysOverdue({ due_date: null }), 0);
});

test('daysUntil: days until the due date', () => {
  assert.equal(daysUntil(businessToday()), 0);
  assert.equal(daysUntil(null), 0);
});

test('businessToday: calendar date in Europe/Berlin, not UTC', () => {
  // 00:30 summer time (CEST) = 22:30 UTC on the day before
  assert.equal(businessToday(new Date('2026-07-14T22:30:00Z')), '2026-07-15');
  // 00:30 winter time (CET) = 23:30 UTC on the day before
  assert.equal(businessToday(new Date('2026-01-14T23:30:00Z')), '2026-01-15');
  assert.equal(businessToday(new Date('2026-07-15T12:00:00Z')), '2026-07-15');
});

test('daysUntil/daysOverdue: not a day too many between 00:00 and 02:00 (CEST)', () => {
  const now = new Date('2026-07-14T22:30:00Z'); // already 15 July in Berlin
  assert.equal(daysUntil('2026-07-18', now), 3);
  assert.equal(daysUntil('2026-07-15', now), 0);
  assert.equal(daysOverdue({ due_date: '2026-07-10' }, now), 5);
});

test('daysOverdue: prefers the days calculated by SQL', () => {
  assert.equal(daysOverdue({ due_date: '2000-01-01', days_overdue: 4 }), 4);
  assert.equal(daysOverdue({ due_date: '2000-01-01', days_overdue: 0 }), 0);
});

test('sendBudgeted: keeps to the maximum number, the time limit and the stop after consecutive errors', async () => {
  const { sendBudgeted, MAX_FAILED_IN_ROW } = require('../src/dunning');
  const list = Array.from({ length: 10 }, (_, i) => i);
  const ok = async () => ({ status: 'sent' });
  assert.equal((await sendBudgeted(list, { maxPerRun: 4 }, ok)).length, 4);
  assert.equal((await sendBudgeted(list, {}, ok)).length, 10);
  // Mail server out of order: it ends after MAX_FAILED_IN_ROW failures in a row
  const broken = async () => ({ status: 'failed' });
  assert.equal((await sendBudgeted(list, {}, broken)).length, MAX_FAILED_IN_ROW);
  // A success resets the count
  let n = 0;
  const alternating = async () => ({ status: n++ % 2 ? 'sent' : 'failed' });
  assert.equal((await sendBudgeted(list, {}, alternating)).length, 10);
  // Deadline: slow sending ends when it has passed, the rest waits
  const slow = () => new Promise((r) => setTimeout(() => r({ status: 'sent' }), 30));
  const r = await sendBudgeted(list, { deadlineMs: 50 }, slow);
  assert.ok(r.length >= 1 && r.length < 10, `sent: ${r.length}`);
});
