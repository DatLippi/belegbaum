'use strict';

/** Question before saving the small business exemption without a start date (public/js/smallBusiness.js) */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public/js/smallBusiness.js')).href);
const state = (on, from) => ({ small_business: on, small_business_from: from });

test('asks when the exemption newly applies to the past', async () => {
  const { startsApplyingToPast } = await load();
  assert.equal(startsApplyingToPast(state(false, null), state(true, '')), true, 'switched on without a date');
  assert.equal(startsApplyingToPast(state(false, '2026-01-01'), state(true, '')), true, 'switched on, old date cleared');
  assert.equal(startsApplyingToPast(state(true, '2026-01-01'), state(true, '')), true, 'date cleared later');
});

test('does not ask when nothing changes for the past', async () => {
  const { startsApplyingToPast } = await load();
  assert.equal(startsApplyingToPast(state(true, null), state(true, '')), false, 'already without a date');
  assert.equal(startsApplyingToPast(state(false, null), state(true, '2026-01-01')), false, 'switched on with a date');
  assert.equal(startsApplyingToPast(state(true, '2026-01-01'), state(true, '2026-07-01')), false, 'date changed');
  assert.equal(startsApplyingToPast(state(true, null), state(true, '2026-01-01')), false, 'date added');
  assert.equal(startsApplyingToPast(state(true, '2026-01-01'), state(false, '')), false, 'switched off has its own question');
});
