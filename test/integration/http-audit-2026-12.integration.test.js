'use strict';

/**
 * E2E: findings on rights and statuses from the security audit 2026-12-09 – payments in the invoice detail only with
 * the
 * payment right, fixed reports only with the read right of their source modules, portal access not via API token, no
 * way
 * back to draft for issued invoices and accepted quotes, new public link on a change of client.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let clientId;
const items = [{ description: 'X', quantity: 1, unit_price: 10, tax_rate: 19 }];

const tokenClient = async (scopes) => {
  const res = await owner.post('/api/api-tokens', { password: 'geheim123', name: 'Test', scopes });
  const c = app.client();
  c.headers.Authorization = `Bearer ${res.data.data.token}`;
  return c;
};

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'a26-owner@test.de', companyName: 'Audit GmbH' });
  owner = app.client();
  await owner.login('a26-owner@test.de');
  clientId = (await owner.post('/api/clients', { name: 'Kunde A', email: 'a@kunde.test' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('Rechnungsdetail: Zahlungen nur mit Leserecht auf Zahlungen', opts, async () => {
  const inv = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items })).data.data;
  assert.equal((await owner.post('/api/payments', { client_id: clientId, invoice_id: inv.id, amount: 5 })).status, 201);
  assert.equal((await owner.get(`/api/invoices/${inv.id}`)).data.data.payments.length, 1);
  const t = await tokenClient({ invoices: 'read' });
  const r = await t.get(`/api/invoices/${inv.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.data.payments, undefined);
});

test('Feste Berichte brauchen das Leserecht der Quellmodule', opts, async () => {
  const nurBerichte = await tokenClient({ reports: 'read' });
  for (const p of ['profit-loss', 'aged-receivables', 'tax-summary', 'sales-by-client', 'expenses-by-category']) {
    assert.equal((await nurBerichte.get(`/api/reports/${p}`)).status, 403, p);
  }
  const mitQuellen = await tokenClient({ reports: 'read', invoices: 'read', clients: 'read' });
  assert.equal((await mitQuellen.get('/api/reports/aged-receivables')).status, 200);
});

test('Portalzugang (Einladung, neue Anmeldeadresse) nicht per API-Token', opts, async () => {
  const c = (await owner.post('/api/clients', { name: 'Portal-Kunde', email: 'p@kunde.test' })).data.data;
  const t = await tokenClient({ clients: 'write', admin: 'write' });
  assert.equal((await t.post(`/api/clients/${c.id}/portal-invite`, {})).status, 403);
  assert.equal((await owner.post(`/api/clients/${c.id}/portal-invite`, {})).status, 200);
  assert.equal((await t.put(`/api/clients/${c.id}`, { email: 'dieb@example.org' })).status, 403);
  assert.equal((await owner.get(`/api/clients/${c.id}`)).data.data.email, 'p@kunde.test');
});

test('Ausgestellte Rechnung: kein Rückweg auf Entwurf (einzeln und Sammelaktion)', opts, async () => {
  const inv = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items })).data.data;
  assert.equal((await owner.post(`/api/invoices/${inv.id}/status`, { status: 'draft' })).status, 409);
  const bulk = await owner.post('/api/invoices/bulk', { action: 'status', status: 'draft', ids: [inv.id] });
  assert.equal(bulk.data.data ? bulk.data.data.failed : bulk.data.failed, 1);
  assert.equal((await owner.del(`/api/invoices/${inv.id}`)).status, 409);
  // draft → draft stays allowed
  const draft = (await owner.post('/api/invoices', { client_id: clientId, items })).data.data;
  assert.equal((await owner.post(`/api/invoices/${draft.id}/status`, { status: 'draft' })).status, 200);
});

test('Angenommenes Angebot bleibt angenommen (einzeln und Sammelaktion)', opts, async () => {
  const q = (await owner.post('/api/quotes', { client_id: clientId, status: 'sent', items })).data.data;
  assert.equal((await owner.post(`/api/quotes/${q.id}/status`, { status: 'approved' })).status, 200);
  assert.equal((await owner.post(`/api/quotes/${q.id}/status`, { status: 'draft' })).status, 409);
  const bulk = await owner.post('/api/quotes/bulk', { action: 'status', status: 'sent', ids: [q.id] });
  assert.equal(bulk.data.data ? bulk.data.data.failed : bulk.data.failed, 1);
  assert.equal((await owner.get(`/api/quotes/${q.id}`)).data.data.status, 'approved');
});

test('Kundenwechsel erneuert den öffentlichen Link von Rechnung und Angebot', opts, async () => {
  const other = (await owner.post('/api/clients', { name: 'Kunde B' })).data.data.id;
  for (const kind of ['invoices', 'quotes']) {
    const doc = (await owner.post(`/api/${kind}`, { client_id: clientId, status: 'sent', items })).data.data;
    const before = doc.public_token;
    assert.ok(before, kind);
    const after = (await owner.put(`/api/${kind}/${doc.id}`, { client_id: other, items })).data.data.public_token;
    assert.ok(after && after !== before, kind);
    const singular = kind === 'invoices' ? 'invoice' : 'quote';
    assert.equal((await app.client().get(`/api/public/${singular}/${before}`)).status, 404, `${kind}: alter Link tot`);
  }
});
