'use strict';

// Settings and texts of the failure alerts, without a database. The faults themselves: test/integration/http-failure-alerts.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const alerts = require('../src/failureAlerts');
const { TEXTS, mail } = require('../src/failureAlertTexts');

test.after(() => require('../src/db').pool.end());

test('settings: on by default, disk limit between 50 and 99', () => {
  assert.equal(alerts.enabled({}), true);
  assert.equal(alerts.enabled({ BELEGBAUM_ALERTS: '' }), true);
  assert.equal(alerts.enabled({ BELEGBAUM_ALERTS: '0' }), false);
  assert.equal(alerts.enabled({ BELEGBAUM_ALERTS: 'OFF' }), false);
  const limit = (v) => alerts.diskLimit({ BELEGBAUM_ALERT_DISK_PERCENT: v });
  assert.deepEqual(['', '90', '0', '100', 'x', undefined].map(limit), [80, 90, 80, 80, 80, 80]);
});

test('disk: share as df shows it', () => {
  assert.equal(alerts.usedPercent({ blocks: 100, bfree: 30, bavail: 20 }), 78); // 70 used of 90 that are available to users
  assert.equal(alerts.usedPercent({ blocks: 0, bfree: 0, bavail: 0 }), null);
});

test('texts: both languages have the same keys, and every fault has a mail', () => {
  /** @returns {string[]} */
  const keys = (o, prefix = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [prefix + k]));
  assert.deepEqual(keys(TEXTS.en), keys(TEXTS.de));
  const now = Date.now();
  for (const locale of ['de', 'en']) {
    for (const key of Object.keys(TEXTS.de.what)) {
      const [kind, reason] = key.split('.');
      for (const type of /** @type {const} */ (['fault', 'more', 'reminder', 'clear'])) {
        const { subject, text } = mail(type, { kind, reason, detail: { percent: 90, companies: [3, 4] }, opened_at: now }, { locale, now });
        assert.doesNotMatch(subject + text, /undefined|null|NaN|\[object/, `${locale} ${key} ${type}`);
      }
    }
  }
});
