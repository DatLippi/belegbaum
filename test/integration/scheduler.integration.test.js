'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const { db, init, reset, seedCompany } = require('../helpers/testDb');
const scheduler = require('../../src/scheduler');

const quiet = /** @type {any} */ ({ log() {}, error() {} });

test.before(async () => {
  if (enabled) await init();
});

// Close the pool, otherwise the process waits 30 s for the idle timeout of the connections.
test.after(async () => {
  if (enabled) await db.pool.end();
});

test('runAllJobs: ohne Firmen keine Fehler', { skip: !enabled }, async () => {
  await reset();
  const summary = await scheduler.runAllJobs({ logger: quiet });
  assert.equal(summary.companies, 0);
  assert.deepEqual(summary.errors, []);
});

test('runAllJobs: fällige wiederkehrende Ausgabe wird erzeugt', { skip: !enabled }, async () => {
  await reset();
  const { company } = await seedCompany();
  await db.run(
    `INSERT INTO recurring_expenses (company_id, vendor, category, amount, tax_amount, currency, frequency, interval_count, next_run_date, status)
     VALUES (?,?,?,?,?,?,?,?,?, 'active')`,
    company.id, 'Lieferant', 'Büro', 25, 4.75, 'EUR', 'monthly', 1, '2000-01-01'
  );
  const summary = await scheduler.runAllJobs({ logger: quiet });
  assert.equal(summary.recurring_expenses, 1);
  const row = await db.get('SELECT COUNT(*) AS n FROM expenses WHERE company_id=?', company.id);
  assert.equal(row.n, 1);
  const rec = await db.get('SELECT next_run_date FROM recurring_expenses WHERE company_id=?', company.id);
  assert.ok(rec.next_run_date > '2000-01-01', 'next_run_date nicht fortgeschrieben');
});

test('runAllJobs: fällige wiederkehrende Rechnung wird erzeugt', { skip: !enabled }, async () => {
  await reset();
  const { company, client } = await seedCompany();
  const rec = await db.run(
    `INSERT INTO recurring_invoices (company_id, client_id, frequency, interval_count, start_date, next_run_date, status)
     VALUES (?,?,?,?,?,?, 'active')`,
    company.id, client.id, 'monthly', 1, '2000-01-01', '2000-01-01'
  );
  await db.run(
    `INSERT INTO recurring_invoice_items (recurring_invoice_id, description, quantity, unit_price, tax_rate, sort_order)
     VALUES (?,?,?,?,?,?)`,
    rec.lastInsertRowid, 'Abo', 1, 99, 19, 0
  );
  const summary = await scheduler.runAllJobs({ logger: quiet });
  assert.equal(summary.recurring_invoices, 1);
  const inv = await db.get('SELECT COUNT(*) AS n FROM invoices WHERE company_id=?', company.id);
  assert.equal(inv.n, 1);
});

test('runAllJobs: überfällige Rechnung erzeugt Mahnung', { skip: !enabled }, async () => {
  await reset();
  const { company, client } = await seedCompany();
  await db.run(
    `INSERT INTO invoices (company_id, client_id, number, invoice_date, due_date, status, total, balance, public_token)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    company.id, client.id, 'RE-OLD', '2000-01-01', '2000-01-15', 'sent', 119, 119, 'tok-old'
  );
  // Opt-in: the scheduler does not dun unless it is switched on
  assert.equal((await scheduler.runAllJobs({ logger: quiet })).reminders, 0);
  await db.run('UPDATE companies SET dunning_enabled=true WHERE id=?', company.id);
  const summary = await scheduler.runAllJobs({ logger: quiet });
  assert.ok(summary.reminders >= 1, `erwartet >=1 Mahnung, war ${summary.reminders}`);
  const r = await db.get('SELECT COUNT(*) AS n FROM invoice_reminders WHERE company_id=?', company.id);
  assert.ok(r.n >= 1);
});
