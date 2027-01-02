'use strict';

/** Card with the warning before the turnover limits (public/js/views/turnover.js): which hints appear together. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public/js/views/turnover.js')).href);
const year = (y, total, crossed = null) => ({ year: y, limit: 100000, total, unassigned: 0, skipped: 0, crossed });
const state = (notes, extra = {}) => ({ previous: year(2026, 40000), current: year(2027, 90000), start_known: false, switched_this_year: false, notes, ...extra });
const count = (text, part) => text.split(part).length - 1;
const ASKS = 'selbstständig gemacht?';

test('no card without a note; a link to the settings only for those who may change them', async () => {
  const { turnoverCard } = await load();
  assert.equal(String(turnoverCard(null, true)), '');
  assert.equal(String(turnoverCard(state([]), true)), '');
  assert.match(String(turnoverCard(state(['near']), true)), /#\/settings\?tab=company/);
  assert.doesNotMatch(String(turnoverCard(state(['near']), false)), /#\/settings/);
});

test('asks once for the start of the business, always with 25,000, and not after a switch', async () => {
  const { turnoverCard } = await load();
  const crossed = { date: '2027-10-01', number: 'ZA-1', invoice_id: 1 };
  for (const notes of [['near', 'next_year'], ['near'], ['next_year_near'], ['previous_over']]) {
    assert.equal(count(String(turnoverCard(state(notes), true)), ASKS), 1, notes.join());
  }
  const over = String(turnoverCard(state(['crossed'], { current: year(2027, 110000, crossed) }), true));
  assert.match(over, /erst 2027 selbstständig gemacht\? Dann galten die 25\.000\s(€|EUR)/);
  assert.equal(count(String(turnoverCard(state(['near', 'next_year'], { start_known: true }), true)), ASKS), 0);
  const switched = String(turnoverCard(state(['previous_over'], { switched_this_year: true }), true));
  assert.equal(count(switched, ASKS), 0);
  assert.match(switched, /wechseln durftest/);
});
