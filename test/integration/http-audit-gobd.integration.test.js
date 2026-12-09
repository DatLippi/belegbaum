'use strict';

/**
 * E2E: GoBD- und Geschäftsregeln – Periodensperre mit Nicht-ISO-Datum,
 * wiederkehrende Belege (Sperre, Archiv, keine Doppelung), Bestellung → Ausgabe, Rechnungsversand, Zahlungen
 * (Plausibilität, Archiv), Mahnungen und ungültige Unicode-Zeichen im Protokoll.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let a;
let company;
let clientA;
let clientB;
const items = [{ description: 'X', quantity: 1, unit_price: 100, tax_rate: 0 }];
const versions = async (id) => (await db.get("SELECT COUNT(*)::int AS n FROM archive_documents WHERE entity='invoice' AND entity_id=?", id)).n;
const invoice = async (body) => (await a.post('/api/invoices', { client_id: clientA, items, ...body })).data.data;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'gobd-a@test.de', companyName: 'GoBD GmbH' })).company;
  a = app.client();
  await a.login('gobd-a@test.de');
  clientA = (await a.post('/api/clients', { name: 'Kunde A', email: 'a@kunde.de' })).data.data.id;
  clientB = (await a.post('/api/clients', { name: 'Kunde B' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('Periodensperre: Datum in anderer Schreibweise wird abgelehnt statt durchgelassen', opts, async () => {
  const inv = await invoice({ invoice_date: '2024-03-01', status: 'sent' });
  assert.equal((await a.put('/api/settings/company', { lock_date: '2024-12-31' })).status, 200);
  for (const payment_date of ['20240105', 'Jan 5 2024', '2024-02-30']) {
    const res = await a.post('/api/payments', { client_id: clientA, invoice_id: inv.id, amount: 10, payment_date });
    assert.equal(res.status, 400, payment_date);
  }
  assert.equal((await a.post('/api/payments', { client_id: clientA, invoice_id: inv.id, amount: 10, payment_date: '2024-01-05' })).status, 423);
  assert.equal((await a.post('/api/expenses', { amount: 5, expense_date: '20240105' })).status, 400);
});

test('Wiederkehrende Ausgaben: gesperrte Periode erzeugt nichts, Vorlage bleibt stehen', opts, async () => {
  const r = (await a.post('/api/recurring-expenses', { vendor: 'Miete', amount: 500, frequency: 'monthly', next_run_date: '2024-06-01' })).data.data;
  const run = (await a.post('/api/recurring-expenses/run', {})).data.data;
  assert.equal(run.created_count, 0);
  assert.equal(run.errors.length, 1);
  assert.equal((await db.get("SELECT COUNT(*)::int AS n FROM expenses WHERE vendor='Miete'")).n, 0);
  assert.equal((await db.get('SELECT next_run_date FROM recurring_expenses WHERE id=?', r.id)).next_run_date, '2024-06-01');
});

test('Wiederkehrende Rechnungen: archiviert und bei parallelen Läufen nur einmal erzeugt', opts, async () => {
  const today = require('../../src/utils').businessToday();
  await a.post('/api/recurring', { client_id: clientA, frequency: 'monthly', next_run_date: today, items });
  const recurring = require('../../src/recurring');
  const results = await Promise.all([1, 2, 3].map(() => recurring.runDue(company)));
  const created = results.flatMap((r) => r.created);
  assert.equal(created.length, 1, JSON.stringify(results));
  assert.ok((await versions(created[0].invoice_id)) >= 1, 'Archivversion vorhanden');
});

test('Bestellung → Ausgabe: nur einmal, mit Protokoll, nicht in gesperrter Periode', opts, async () => {
  const vendor = (await a.post('/api/vendors', { name: 'Lieferant' })).data.data.id;
  const po = (await a.post('/api/vendors/purchase-orders', { vendor_id: vendor, items })).data.data;
  const first = await a.post(`/api/vendors/purchase-orders/${po.id}/expense`, {});
  assert.equal(first.status, 201);
  assert.equal((await a.post(`/api/vendors/purchase-orders/${po.id}/expense`, {})).status, 409);
  const logged = await db.get("SELECT 1 FROM activity_log WHERE entity='expense' AND entity_id=? AND action='created'", first.data.data.id);
  assert.ok(logged, 'Protokoll');
  const old = (await a.post('/api/vendors/purchase-orders', { vendor_id: vendor, items, po_date: '2024-05-01' })).data.data;
  assert.equal((await a.post(`/api/vendors/purchase-orders/${old.id}/expense`, {})).status, 423);
});

test('Rechnungsversand stellt Entwürfe nur in offener Periode aus und archiviert den neuen Stand', opts, async () => {
  const locked = await invoice({ invoice_date: '2025-06-01', status: 'draft' });
  assert.equal((await a.put('/api/settings/company', { lock_date: '2025-06-30' })).status, 200);
  assert.equal((await a.post(`/api/invoices/${locked.id}/email`, {})).status, 423);
  assert.equal((await db.get('SELECT status FROM invoices WHERE id=?', locked.id)).status, 'draft');

  const open = await invoice({ status: 'draft' });
  const before = await versions(open.id);
  assert.equal((await a.post(`/api/invoices/${open.id}/email`, {})).status, 200);
  assert.equal((await db.get('SELECT status FROM invoices WHERE id=?', open.id)).status, 'sent');
  assert.equal(await versions(open.id), before + 1, 'Version „versendet“');
});

test('Zahlungen: nur auf ausgestellte Rechnungen des Kunden, ohne Überzahlung; Änderungen geprüft und archiviert', opts, async () => {
  const draft = await invoice({ status: 'draft' });
  assert.equal((await a.post('/api/payments', { client_id: clientA, invoice_id: draft.id, amount: 10 })).status, 400, 'Entwurf');
  const sent = await invoice({ status: 'sent' });
  assert.equal((await a.post('/api/payments', { client_id: clientB, invoice_id: sent.id, amount: 10 })).status, 400, 'anderer Kunde');
  assert.equal((await a.post('/api/payments', { client_id: clientA, invoice_id: sent.id, amount: 150 })).status, 400, 'Überzahlung');

  const before = await versions(sent.id);
  const ok = await a.post('/api/payments', { client_id: clientA, invoice_id: sent.id, amount: 40 });
  assert.equal(ok.status, 201);
  assert.equal(await versions(sent.id), before + 1, 'Archiv nach Zahlung');
  const paymentId = ok.data.data.payment_id;
  assert.equal((await a.put(`/api/payments/${paymentId}`, { amount: -5 })).status, 400);
  assert.equal((await a.put(`/api/payments/${paymentId}`, { method: 'gold' })).status, 400);
  assert.equal((await a.put(`/api/payments/${paymentId}`, { amount: 101 })).status, 400, 'Überzahlung beim Ändern');
  assert.equal((await a.put(`/api/payments/${paymentId}`, { amount: 100 })).status, 200, 'eigene Zahlung zählt nicht doppelt');
  assert.ok(await db.get("SELECT 1 FROM activity_log WHERE entity='payment' AND entity_id=? AND action='updated'", paymentId));
});

test('Mahnung: nur für mahnbare Rechnungen; ohne Zustellung keine Gebühr', opts, async () => {
  const draft = await invoice({ status: 'draft', due_date: '2025-07-15', invoice_date: '2025-07-01' });
  assert.equal((await a.post(`/api/dunning/invoice/${draft.id}`, {})).status, 400);

  const ohneMail = (await a.post('/api/invoices', { client_id: clientB, items, status: 'sent', invoice_date: '2025-07-01', due_date: '2025-07-15' })).data.data;
  const res = await a.post(`/api/dunning/invoice/${ohneMail.id}`, {});
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.data.status, 'failed');
  assert.equal(res.data.data.fee, 0);
  assert.equal(Number((await db.get('SELECT total FROM invoices WHERE id=?', ohneMail.id)).total), 100, 'Betrag unverändert');
});

test('Einzelne Surrogate im Text: Änderung und Protokoll gelingen gemeinsam', opts, async () => {
  const res = await a.put(`/api/clients/${clientB}`, { name: 'Kaputt \ud800 GmbH' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.data.name, 'Kaputt � GmbH');
  const entry = await db.get("SELECT message FROM activity_log WHERE entity='client' AND entity_id=? ORDER BY id DESC LIMIT 1", clientB);
  assert.match(entry.message, /Kaputt � GmbH/);
});
