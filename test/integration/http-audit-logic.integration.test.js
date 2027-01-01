'use strict';

/**
 * E2E: business rules – price lock (document discount, foreign currency),
 * value ranges, status change only via the status action, credit notes, quotes with deposits, idempotent dunning
 * letters, bank matching, billed times, portal (cancellation/pro forma), cancellations stay cancelled.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');
const { smtpServer } = require('../helpers/smtpServer');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
/** Mail server of the companies: without one nothing counts as sent. */
let smtp;
let db;
let owner;
let company;
let clientId;
const item = (over = {}) => ({ description: 'X', quantity: 1, unit_price: 100, tax_rate: 19, ...over });

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer();
  app = await startApp({ BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1' });
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'logik-owner@test.de', companyName: 'Logik GmbH' })).company;
  owner = app.client();
  await owner.login('logik-owner@test.de');
  assert.equal((await owner.put('/api/email/settings', { smtp_host: '127.0.0.1', smtp_port: smtp.port })).status, 200);
  clientId = (await owner.post('/api/clients', { name: 'Kunde', email: 'kunde@logik.de' })).data.data.id;
});

test.after(async () => {
  if (smtp) smtp.server.close();
  if (app) await app.close();
});

test('price lock: no document discount and no foreign currency for members', opts, async () => {
  await owner.put('/api/settings/company', { lock_prices: true });
  await seedUser({ email: 'logik-member@test.de', companyId: company.id, role: 'member' });
  const m = app.client();
  await m.login('logik-member@test.de');
  assert.equal((await m.post('/api/invoices', { client_id: clientId, discount: 50, items: [item()] })).status, 400);
  assert.equal((await m.post('/api/invoices', { client_id: clientId, currency: 'USD', items: [item()] })).status, 400);
  assert.equal((await m.post('/api/quotes', { client_id: clientId, discount: 10, items: [item()] })).status, 400);
  assert.equal((await m.post('/api/invoices', { client_id: clientId, items: [item()] })).status, 201);
  assert.equal((await owner.post('/api/invoices', { client_id: clientId, discount: 50, currency: 'USD', items: [item()] })).status, 201, 'the owner may');
  await owner.put('/api/settings/company', { lock_prices: false });
});

test('value ranges and status: discount/tax 0–100, exchange rate > 0, status only through the status action', opts, async () => {
  for (const body of [
    { items: [item({ discount: 150 })] },
    { items: [item({ tax_rate: -5 })] },
    { items: [item({ quantity: 'viel' })] },
    { discount: 120, items: [item()] },
    { exchange_rate: 0, items: [item()] },
    { status: 'paid', items: [item()] },
  ]) {
    assert.equal((await owner.post('/api/invoices', { client_id: clientId, ...body })).status, 400, JSON.stringify(body));
  }
  const inv = (await owner.post('/api/invoices', { client_id: clientId, items: [item()] })).data.data;
  assert.equal((await owner.put(`/api/invoices/${inv.id}`, { status: 'paid', items: [item()] })).status, 400);
  assert.equal((await owner.put(`/api/invoices/${inv.id}`, { status: 'draft', items: [item()] })).status, 200, 'status unchanged');
  const q = (await owner.post('/api/quotes', { client_id: clientId, items: [item()] })).data.data;
  assert.equal((await owner.put(`/api/quotes/${q.id}`, { status: 'approved', items: [item()] })).status, 400);
});

test('credit note only for an issued invoice and only once', opts, async () => {
  const draft = (await owner.post('/api/invoices', { client_id: clientId, items: [item()] })).data.data;
  assert.equal((await owner.post(`/api/invoices/${draft.id}/credit`, {})).status, 400);
  const sent = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items: [item()] })).data.data;
  const credit = await owner.post(`/api/invoices/${sent.id}/credit`, {});
  assert.equal(credit.status, 201);
  assert.equal((await owner.post(`/api/invoices/${sent.id}/credit`, {})).status, 409, 'second credit note');
  assert.equal((await owner.post(`/api/invoices/${credit.data.data.id}/credit`, {})).status, 400, 'credit note for a credit note');
});

test('quote with a deposit: total not below it, client/currency fixed', opts, async () => {
  const q = (await owner.post('/api/quotes', { client_id: clientId, status: 'sent', items: [item({ unit_price: 1000, tax_rate: 0 })] })).data.data;
  assert.equal((await owner.post(`/api/quotes/${q.id}/deposit`, { percent: 50 })).status, 201);
  assert.equal((await owner.put(`/api/quotes/${q.id}`, { items: [item({ unit_price: 100, tax_rate: 0 })] })).status, 400, 'below the deposit');
  const other = (await owner.post('/api/clients', { name: 'Anderer' })).data.data.id;
  assert.equal((await owner.put(`/api/quotes/${q.id}`, { client_id: other, items: [item({ unit_price: 1000, tax_rate: 0 })] })).status, 400);
  assert.equal((await owner.put(`/api/quotes/${q.id}`, { items: [item({ unit_price: 900, tax_rate: 0 })] })).status, 200);
});

test('reminder: only once per level, also with parallel calls', opts, async () => {
  const inv = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', invoice_date: '2026-01-01', due_date: '2026-01-15', items: [item()] })).data.data;
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => owner.post(`/api/dunning/invoice/${inv.id}`, {})));
  assert.ok(results.every((r) => [200, 400].includes(r.status)), JSON.stringify(results.map((r) => r.status)));
  const perLevel = await db.all(
    "SELECT level, COUNT(*)::int AS n FROM invoice_reminders WHERE invoice_id=? AND status NOT IN ('failed','duplicate') GROUP BY level",
    inv.id
  );
  assert.ok(perLevel.length >= 1);
  assert.ok(perLevel.every((r) => r.n === 1), `at most one reminder per level: ${JSON.stringify(perLevel)}`);
  const fees = await db.get('SELECT COUNT(*)::int AS n FROM invoice_items WHERE invoice_id=? AND description LIKE ?', inv.id, 'Mahngebühr%');
  assert.ok(fees.n <= perLevel.length, 'no double fee');
});

test('bank reconciliation: an empty reference/name matches nothing, outgoing amounts and overpayment cannot be assigned', opts, async () => {
  const inv = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items: [item({ unit_price: 50, tax_rate: 0 })] })).data.data;
  const add = (amount, reference = '', counterparty = '') =>
    db.run(
      `INSERT INTO bank_transactions (company_id, booking_date, amount, reference, counterparty, status) VALUES (?, CURRENT_DATE, ?, ?, ?, 'open')`,
      company.id,
      amount,
      reference,
      counterparty
    );
  const blank = (await add(50)).lastInsertRowid;
  const wildcard = (await add(50, '%', '_')).lastInsertRowid;
  const auto = (await owner.post('/api/banks/auto-match', {})).data.data;
  assert.ok(!auto.matched.some((m) => [blank, wildcard].includes(m.transaction_id)), JSON.stringify(auto));

  const outgoing = (await add(-50, 'Lastschrift')).lastInsertRowid;
  assert.equal((await owner.post(`/api/banks/${outgoing}/match`, { invoice_id: inv.id })).status, 400);
  const tooMuch = (await add(500, 'zu viel')).lastInsertRowid;
  assert.equal((await owner.post(`/api/banks/${tooMuch}/match`, { invoice_id: inv.id })).status, 400);
  assert.equal((await owner.post(`/api/banks/${blank}/match`, { invoice_id: inv.id })).status, 200);
});

test('billed times can no longer be changed', opts, async () => {
  const t = (await owner.post('/api/time', { minutes: 60, hourly_rate: 80, description: 'Beratung' })).data.data;
  assert.equal((await owner.post('/api/time/invoice', { entry_ids: [t.id], client_id: clientId })).status, 201);
  assert.equal((await owner.put(`/api/time/${t.id}`, { minutes: 1 })).status, 409);
  assert.equal((await owner.del(`/api/time/${t.id}`)).status, 409);
});

test('a cancelled invoice stays cancelled; the portal neither shows nor pays cancelled ones', opts, async () => {
  const inv = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items: [item()] })).data.data;
  assert.equal((await owner.post(`/api/invoices/${inv.id}/status`, { status: 'cancelled' })).status, 200);
  await require('../../src/documents').recalcInvoicePayment(inv.id);
  assert.equal((await db.get('SELECT status FROM invoices WHERE id=?', inv.id)).status, 'cancelled');

  await owner.post(`/api/clients/${clientId}/portal`, { password: 'Portal!2026x' });
  const portal = app.client();
  assert.equal((await portal.post('/api/portal/login', { email: 'kunde@logik.de', password: 'Portal!2026x' })).status, 200);
  assert.equal((await portal.get(`/api/portal/invoices/${inv.id}`)).status, 404);
  assert.equal((await portal.post(`/api/portal/invoices/${inv.id}/pay`, {})).status, 404);
});
