'use strict';

/**
 * E2E: hardening – numbers of issued documents,
 * accepted quotes, public links to drafts, search with LIKE characters, booked bank transactions,
 * limit on bulk actions, activity log only with the archive right, document numbers with parallel creation, headers.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;
let company;
let clientId;
const items = [{ description: 'X', quantity: 1, unit_price: 10, tax_rate: 19 }];

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'rest-owner@test.de', companyName: 'Rest GmbH' })).company;
  owner = app.client();
  await owner.login('rest-owner@test.de');
  clientId = (await owner.post('/api/clients', { name: '100% Kunde_X' })).data.data.id;
  await owner.post('/api/clients', { name: 'Anderer Kunde' });
});

test.after(async () => {
  if (app) await app.close();
});

test('Nummern ausgestellter Belege und angenommene Angebote sind fest', opts, async () => {
  const inv = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items })).data.data;
  assert.equal((await owner.put(`/api/invoices/${inv.id}`, { number: 'NEU-1', items })).status, 400);
  const q = (await owner.post('/api/quotes', { client_id: clientId, status: 'sent', items })).data.data;
  assert.equal((await owner.post(`/api/quotes/${q.id}/status`, { status: 'approved' })).status, 200);
  assert.equal((await owner.put(`/api/quotes/${q.id}`, { items })).status, 400);
});

test('Öffentlicher Link zu Entwürfen: 404', opts, async () => {
  const draft = (await owner.post('/api/invoices', { client_id: clientId, items })).data.data;
  assert.equal((await app.client().get(`/api/public/invoice/${draft.public_token}`)).status, 404);
});

test('Suche nimmt %, _ wörtlich', opts, async () => {
  const hits = (await owner.get('/api/search?q=%25%25')).data.data.results;
  const clients = (hits.clients || []).map((c) => c.name);
  assert.ok(!clients.includes('Anderer Kunde'), JSON.stringify(clients));
  const exact = (await owner.get('/api/search?q=100%25')).data.data.results;
  assert.ok((exact.clients || []).some((c) => c.name === '100% Kunde_X'));
});

test('Gebuchte Bankumsätze lassen sich nicht ignorieren oder löschen', opts, async () => {
  const r = await db.run(
    `INSERT INTO bank_transactions (company_id, booking_date, amount, reference, counterparty, status) VALUES (?, CURRENT_DATE, 5, 'x', 'y', 'matched')`,
    company.id
  );
  assert.equal((await owner.post(`/api/banks/${r.lastInsertRowid}/ignore`, {})).status, 409);
  assert.equal((await owner.del(`/api/banks/${r.lastInsertRowid}`)).status, 409);
});

test('Sammelaktion höchstens 500, Aktivitätsprotokoll nur mit Archivrecht', opts, async () => {
  const ids = Array.from({ length: 501 }, (_, i) => i + 1);
  assert.equal((await owner.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids })).status, 400);
  const res = await owner.post('/api/api-tokens', { password: 'geheim123', name: 'nur Berichte', scopes: { reports: 'read' } });
  const t = app.client();
  t.headers.Authorization = `Bearer ${res.data.data.token}`;
  assert.equal((await t.get('/api/reports/activity')).status, 403);
  assert.equal((await owner.get('/api/reports/activity')).status, 200);
});

test('Belegnummern bei parallelem Anlegen eindeutig; API-Antworten nicht cachebar', opts, async () => {
  const created = await Promise.all(Array.from({ length: 8 }, () => owner.post('/api/invoices', { client_id: clientId, items })));
  const numbers = created.map((r) => r.data.data.number);
  assert.equal(new Set(numbers).size, numbers.length, JSON.stringify(numbers));
  const res = await owner.request('GET', '/api/clients', { raw: true });
  assert.equal(res.headers.get('cache-control'), 'no-store');
});
