'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_LEVELS, computeInterest, daysOverdue, daysUntil, businessToday } = require('../src/dunning');

test('computeInterest: Saldo × Satz × Tage / 365, kaufmännisch gerundet', () => {
  assert.equal(computeInterest(1000, 9, 365), 90);
  assert.equal(computeInterest(100, 5, 30), 0.41);
  assert.equal(computeInterest(1000, 5, 30), 4.11);
});

test('computeInterest: 0 bei Satz 0, keinen Tagen oder ohne offenen Saldo', () => {
  assert.equal(computeInterest(1000, 0, 30), 0);
  assert.equal(computeInterest(1000, 5, 0), 0);
  assert.equal(computeInterest(1000, 5, -3), 0);
  assert.equal(computeInterest(0, 5, 30), 0);
  assert.equal(computeInterest(-50, 5, 30), 0);
  assert.equal(computeInterest(1000, undefined, 30), 0);
});

test('DEFAULT_LEVELS: aufsteigende Stufen mit Tagen', () => {
  assert.ok(Array.isArray(DEFAULT_LEVELS) && DEFAULT_LEVELS.length >= 1);
  for (const l of DEFAULT_LEVELS) {
    assert.equal(typeof l.level, 'number');
    assert.ok(l.days_after_due > 0);
  }
});

test('daysOverdue: korrekte Tage über Fälligkeit', () => {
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

test('daysUntil: Tage bis Fälligkeit', () => {
  assert.equal(daysUntil(businessToday()), 0);
  assert.equal(daysUntil(null), 0);
});

test('businessToday: Kalenderdatum in Europe/Berlin, nicht UTC', () => {
  // 00:30 summer time (CEST) = 22:30 UTC on the day before
  assert.equal(businessToday(new Date('2026-07-14T22:30:00Z')), '2026-07-15');
  // 00:30 winter time (CET) = 23:30 UTC on the day before
  assert.equal(businessToday(new Date('2026-01-14T23:30:00Z')), '2026-01-15');
  assert.equal(businessToday(new Date('2026-07-15T12:00:00Z')), '2026-07-15');
});

test('daysUntil/daysOverdue: kein Tag zu viel zwischen 00:00 und 02:00 (MESZ)', () => {
  const now = new Date('2026-07-14T22:30:00Z'); // already 15 July in Berlin
  assert.equal(daysUntil('2026-07-18', now), 3);
  assert.equal(daysUntil('2026-07-15', now), 0);
  assert.equal(daysOverdue({ due_date: '2026-07-10' }, now), 5);
});

test('daysOverdue: bevorzugt die per SQL berechneten Tage', () => {
  assert.equal(daysOverdue({ due_date: '2000-01-01', days_overdue: 4 }), 4);
  assert.equal(daysOverdue({ due_date: '2000-01-01', days_overdue: 0 }), 0);
});

test('sendBudgeted: hält Höchstzahl, Frist und Abbruch nach Fehlern in Folge ein', async () => {
  const { sendBudgeted, MAX_FAILED_IN_ROW } = require('../src/dunning');
  const liste = Array.from({ length: 10 }, (_, i) => i);
  const ok = async () => ({ status: 'sent' });
  assert.equal((await sendBudgeted(liste, { maxPerRun: 4 }, ok)).length, 4);
  assert.equal((await sendBudgeted(liste, {}, ok)).length, 10);
  // Mail server out of order: it ends after MAX_FAILED_IN_ROW failures in a row
  const kaputt = async () => ({ status: 'failed' });
  assert.equal((await sendBudgeted(liste, {}, kaputt)).length, MAX_FAILED_IN_ROW);
  // A success resets the count
  let n = 0;
  const wechselnd = async () => ({ status: n++ % 2 ? 'sent' : 'failed' });
  assert.equal((await sendBudgeted(liste, {}, wechselnd)).length, 10);
  // Deadline: slow sending ends when it has passed, the rest waits
  const langsam = () => new Promise((r) => setTimeout(() => r({ status: 'sent' }), 30));
  const r = await sendBudgeted(liste, { deadlineMs: 50 }, langsam);
  assert.ok(r.length >= 1 && r.length < 10, `gesendet: ${r.length}`);
});
