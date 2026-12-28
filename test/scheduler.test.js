'use strict';

// The scheduler is loaded with dummies: no database, no mails.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const src = (m) => path.join(__dirname, '..', 'src', m + '.js');
const stub = (m, exp) => {
  require.cache[src(m)] = /** @type {any} */ ({ id: src(m), filename: src(m), loaded: true, exports: exp });
};

const companies = [{ id: 1, dunning_enabled: true }, { id: 2, dunning_enabled: true }];
const ran = [];
/** @type {any} */
const stillerLogger = { error() {} };
/** @type {(v?: any) => void} */
let release = () => {};
const leer = { runDue: async () => ({ created_count: 0 }) };
stub('db', { all: async (sql, id) => (/WHERE id=/.test(sql) ? companies.filter((c) => c.id === id) : companies) });
stub('recurring', leer);
stub('recurringQuotes', leer);
stub('recurringExpenses', leer);
stub('dunning', {
  run: async (company, budget) => {
    ran.push({ id: company.id, budget });
    // Company 1 hangs on a slow mail server until the test releases it
    if (company.id === 1) await new Promise((r) => (release = r));
    return { count: 0 };
  },
  runBeforeDue: async () => ({ count: 0 }),
});
stub('einvoiceInbox', { checkDue: async () => ({}) });
stub('maintenance', { active: () => false });
stub('monitoring', { captureError() {}, recordSchedulerRun() {} });
stub('sync', { purgeTombstones: async () => 0 });
stub('push', { notifyOverdue: async () => 0, purgeSent: async () => 0 });

const scheduler = require('../src/scheduler');

test('manueller Lauf einer Firma blockiert den Gesamtlauf der übrigen Firmen nicht', async () => {
  const manuell = scheduler.runAllJobs({ companyId: 1, logger: stillerLogger });
  await new Promise((r) => setImmediate(r));
  assert.equal(scheduler.isRunning(), true);
  // A second manual run of the same company is rejected
  assert.equal((await scheduler.runAllJobs({ companyId: 1 })).skipped, true);
  // The complete run works and skips only the hanging company
  const gesamt = await scheduler.runAllJobs({ logger: stillerLogger });
  assert.equal(gesamt.skipped, undefined);
  assert.equal(gesamt.companies, 1);
  assert.deepEqual(ran.map((r) => r.id), [1, 2]);
  // The dunning run gets a budget
  assert.ok(ran[1].budget.maxPerRun > 0 && Number.isFinite(ran[1].budget.deadlineMs));
  release();
  await manuell;
  assert.equal(scheduler.isRunning(), false);
});
