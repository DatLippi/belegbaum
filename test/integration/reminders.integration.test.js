'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const { db, init, reset, seedCompany } = require('../helpers/testDb');
const dunning = require('../../src/dunning');
const { addDays, businessToday } = require('../../src/utils');

test.before(async () => {
  if (enabled) await init();
});

// Close the pool, otherwise the process waits 30 s for the idle timeout of the connections.
test.after(async () => {
  if (enabled) await db.pool.end();
});

async function setup({ enabledBefore = true } = {}) {
  await reset();
  const { company, client } = await seedCompany();
  await db.run("UPDATE clients SET email='kunde@example.de' WHERE id=?", client.id);
  await db.run('UPDATE companies SET reminder_before_enabled=?, reminder_before_days=? WHERE id=?', enabledBefore, 3, company.id);
  const fresh = await db.get('SELECT * FROM companies WHERE id=?', company.id);
  const inv = await db.run(
    `INSERT INTO invoices (company_id, client_id, number, invoice_date, due_date, status, total, balance, public_token)
     VALUES (?,?,?,?,?, 'sent', 119, 119, ?)`,
    // Due date by business date (Europe/Berlin), not CURRENT_DATE (UTC): otherwise the test fails shortly after
    // midnight
    company.id, client.id, 'RE-DUE', '2000-01-01', addDays(businessToday(), 2), 'tok-due-' + company.id
  );
  return { company: fresh, client, invoiceId: inv.lastInsertRowid };
}

test('previewBeforeDue: findet demnächst fällige Rechnung', { skip: !enabled }, async () => {
  const { company } = await setup();
  const list = await dunning.previewBeforeDue(company);
  assert.equal(list.length, 1);
  assert.equal(list[0].days_until_due, 2);
});

test('previewBeforeDue: deaktiviert → leer', { skip: !enabled }, async () => {
  const { company } = await setup({ enabledBefore: false });
  assert.deepEqual(await dunning.previewBeforeDue(company), []);
});

test('runBeforeDue: versendet genau einmal (idempotent)', { skip: !enabled }, async () => {
  const { company, invoiceId } = await setup();
  const first = await dunning.runBeforeDue(company);
  assert.equal(first.count, 1);
  const second = await dunning.runBeforeDue(company);
  assert.equal(second.count, 0);
  const rows = await db.all('SELECT level, status FROM invoice_reminders WHERE invoice_id=?', invoiceId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].level, 0);
});

async function setupOverdue(rate) {
  await reset();
  const { company, client } = await seedCompany();
  await db.run("UPDATE clients SET email='kunde@example.de' WHERE id=?", client.id);
  await db.run('UPDATE companies SET dunning_interest_rate=? WHERE id=?', rate, company.id);
  const fresh = await db.get('SELECT * FROM companies WHERE id=?', company.id);
  const mk = (number, type) =>
    db.run(
      `INSERT INTO invoices (company_id, client_id, number, invoice_date, due_date, status, invoice_type, total, balance, public_token)
       VALUES (?,?,?, '2000-01-01', CURRENT_DATE - 60, 'sent', ?, 1000, 1000, ?)`,
      company.id, client.id, number, type, `tok-${number}-${company.id}`
    );
  const inv = await mk('RE-OVER', 'invoice');
  // addFee recalculates the totals from the items – without an item only the fee would be left
  await db.run(
    `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, tax_rate, discount, line_total, sort_order)
     VALUES (?, 'Leistung', 1, 1000, 0, 0, 1000, 0)`,
    inv.lastInsertRowid
  );
  const credit = await mk('GS-OVER', 'credit');
  return { company: fresh, invoiceId: inv.lastInsertRowid, creditId: credit.lastInsertRowid };
}

test('Mahnlauf: Verzugszinsen werden berechnet, gespeichert und nicht in die Rechnung gebucht', { skip: !enabled }, async () => {
  const { company, invoiceId } = await setupOverdue(9);
  const list = await dunning.preview(company);
  assert.equal(list.length, 1, 'Gutschrift wird nicht gemahnt');
  const expected = dunning.computeInterest(1000, 9, dunning.daysOverdue(list[0].invoice));
  assert.ok(expected > 0);
  assert.equal(list[0].interest, expected);

  const res = await dunning.run(company);
  assert.equal(res.count, 1);
  assert.equal(res.items[0].interest, expected);
  const row = await db.get('SELECT level, fee, interest FROM invoice_reminders WHERE invoice_id=?', invoiceId);
  assert.equal(row.interest, expected);
  // Only the dunning fee is booked, not the interest: balance = 1000 + fee of the level
  const inv = await db.get('SELECT total FROM invoices WHERE id=?', invoiceId);
  assert.equal(inv.total, 1000 + row.fee);
});

test('Mahnlauf: Satz 0 → keine Zinsen', { skip: !enabled }, async () => {
  const { company, invoiceId } = await setupOverdue(0);
  const list = await dunning.preview(company);
  assert.equal(list[0].interest, 0);
  await dunning.run(company);
  assert.equal((await db.get('SELECT interest FROM invoice_reminders WHERE invoice_id=?', invoiceId)).interest, 0);
});

test('daysUntil: Tage bis Fälligkeit', { skip: !enabled }, () => {
  assert.equal(dunning.daysUntil(dunning.businessToday()), 0);
  assert.equal(dunning.daysUntil(null), 0);
});
