'use strict';

/**
 * E2E: rights check – module limits for clients, portal access, quote →
 * invoice, bulk "paid", exports, report builder, public quote link, manual job run and price lock.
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
let quoteId;
let invoiceId;

/** Bearer client with a restricted token (created via the owner session). */
async function tokenClient(scopes) {
  const res = await owner.post('/api/api-tokens', { password: 'geheim123',  name: `T ${JSON.stringify(scopes)}`, scopes });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const c = app.client();
  c.headers.Authorization = `Bearer ${res.data.data.token}`;
  return c;
}
const items = [{ description: 'X', quantity: 1, unit_price: 100, tax_rate: 19 }];

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'rechte-owner@test.de', companyName: 'Rechte GmbH' })).company;
  owner = app.client();
  await owner.login('rechte-owner@test.de');
  clientId = (await owner.post('/api/clients', { name: 'Kunde', email: 'kunde@test.de' })).data.data.id;
  invoiceId = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items })).data.data.id;
  quoteId = (await owner.post('/api/quotes', { client_id: clientId, status: 'sent', items })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('the client right alone shows no documents, balances or account statement', opts, async () => {
  const t = await tokenClient({ clients: 'read' });
  const detail = (await t.get(`/api/clients/${clientId}`)).data.data;
  for (const k of ['invoices', 'quotes', 'payments', 'open_balance', 'total_invoiced']) assert.equal(detail[k], undefined, k);
  const list = (await t.get('/api/clients')).data.data;
  assert.equal(list[0].open_balance, undefined);
  assert.equal((await t.get(`/api/clients/${clientId}/statement.pdf`)).status, 403);

  const full = (await owner.get(`/api/clients/${clientId}`)).data.data;
  assert.equal(full.invoices.length, 1);
  assert.equal(Number((await owner.get('/api/clients')).data.data[0].open_balance), 119);
});

test('portal access: password, invitation, 2FA reset and change of email not with the client right alone', opts, async () => {
  const t = await tokenClient({ clients: 'write' });
  assert.equal((await t.post(`/api/clients/${clientId}/portal`, { password: 'Portal!2026x' })).status, 403);
  assert.equal((await t.post(`/api/clients/${clientId}/portal-invite`, {})).status, 403);
  assert.equal((await t.post(`/api/clients/${clientId}/portal-2fa-reset`, {})).status, 403);
  // Switching off stays allowed
  assert.equal((await t.post(`/api/clients/${clientId}/portal`, { enabled: false })).status, 200);

  assert.equal((await owner.post(`/api/clients/${clientId}/portal`, { password: 'Portal!2026x' })).status, 200);
  const before = await db.get('SELECT portal_token_version FROM clients WHERE id=?', clientId);
  assert.equal((await t.put(`/api/clients/${clientId}`, { email: 'angreifer@test.de' })).status, 403, 'sign-in address with an active portal');
  assert.equal((await t.put(`/api/clients/${clientId}`, { phone: '123' })).status, 200, 'other fields still allowed');
  assert.equal((await owner.put(`/api/clients/${clientId}`, { email: 'neu@test.de' })).status, 200);
  const after = await db.get('SELECT portal_token_version, email FROM clients WHERE id=?', clientId);
  assert.equal(after.portal_token_version, before.portal_token_version + 1, 'portal sessions ended');
  await owner.put(`/api/clients/${clientId}`, { email: 'kunde@test.de' });
});

test('quote → invoice/deposit and bulk "paid" require the target module', opts, async () => {
  const q = await tokenClient({ quotes: 'write' });
  assert.equal((await q.post(`/api/quotes/${quoteId}/convert`, {})).status, 403);
  assert.equal((await q.post(`/api/quotes/${quoteId}/deposit`, { percent: 30 })).status, 403);
  assert.equal((await q.post('/api/quotes/bulk', { action: 'convert', ids: [quoteId] })).status, 403);
  assert.equal((await q.post('/api/quotes/bulk', { action: 'status', ids: [quoteId], status: 'sent' })).status, 200);

  const i = await tokenClient({ invoices: 'write' });
  assert.equal((await i.post('/api/invoices/bulk', { action: 'mark_paid', ids: [invoiceId] })).status, 403);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM payments WHERE invoice_id=?', invoiceId)).n, 0);
});

test('exports: read right per file also with another spelling; DATEV needs invoices and expenses', opts, async () => {
  const t = await tokenClient({ exports: 'read', invoices: 'read' });
  assert.equal((await t.request('GET', '/api/exports/invoices.csv', { raw: true })).status, 200);
  assert.equal((await t.request('GET', '/api/exports/CLIENTS.CSV', { raw: true })).status, 403);
  assert.equal((await t.request('GET', '/api/exports/clients.csv/', { raw: true })).status, 403);
  assert.equal((await t.request('GET', '/api/exports/datev.csv', { raw: true })).status, 403, 'expenses without the read right');
});

test('report builder: data source only with the read right for its module', opts, async () => {
  const t = await tokenClient({ reports: 'read', invoices: 'read' });
  const meta = (await t.get('/api/reports/builder/meta')).data.data;
  assert.deepEqual(Object.keys(meta.entities).sort(), ['invoice_items', 'invoices']);
  assert.equal((await t.post('/api/reports/builder/run', { definition: { entity: 'invoices' } })).status, 200);
  assert.equal((await t.post('/api/reports/builder/run', { definition: { entity: 'expenses' } })).status, 403);

  const saved = await owner.post('/api/reports/saved', { name: 'Ausgaben', definition: { entity: 'expenses' } });
  assert.equal(saved.status, 201);
  assert.equal((await t.post(`/api/reports/saved/${saved.data.data.id}/run`, {})).status, 403);
});

test('public quote link only with the write right for quotes', opts, async () => {
  const t = await tokenClient({ quotes: 'read' });
  assert.equal((await t.get(`/api/quotes/${quoteId}`)).data.data.public_token, undefined);
  assert.ok((await t.get('/api/quotes')).data.data.every((q) => q.public_token === undefined));
  assert.ok((await owner.get(`/api/quotes/${quoteId}`)).data.data.public_token);
});

test('a manual job run only for the own company, without error texts', opts, async () => {
  await seedUser({ email: 'rechte-andere@test.de', companyName: 'Andere GmbH' });
  const res = await owner.post('/api/settings/run-jobs', {});
  assert.equal(res.status, 200);
  assert.equal(res.data.data.companies, 1);
  assert.equal(typeof res.data.data.errors, 'number');
});

test('price lock: prices, discounts and group assignment only by the administration', opts, async () => {
  await owner.put('/api/settings/company', { lock_prices: true });
  const productId = (await owner.post('/api/products', { name: 'P', price: 50, tax_rate: 19 })).data.data.id;
  const groupId = (await owner.post('/api/client-groups', { name: 'VIP', discount: 10 })).data.data.id;
  await seedUser({ email: 'rechte-member@test.de', companyId: company.id, role: 'member' });
  const m = app.client();
  await m.login('rechte-member@test.de');

  assert.equal((await m.put(`/api/products/${productId}`, { price: 1 })).status, 403);
  assert.equal((await m.put(`/api/products/${productId}`, { name: 'P neu' })).status, 200);
  assert.equal((await m.put(`/api/client-groups/${groupId}`, { discount: 90 })).status, 403);
  assert.equal((await m.post(`/api/clients/${clientId}/prices`, { product_id: productId, price: 1 })).status, 403);
  assert.equal((await m.put(`/api/clients/${clientId}`, { group_id: groupId })).status, 403);
  assert.equal((await owner.put(`/api/clients/${clientId}`, { group_id: groupId })).status, 200);
  await owner.put('/api/settings/company', { lock_prices: false });
  assert.equal((await m.put(`/api/products/${productId}`, { price: 1 })).status, 200, 'module right without the lock');
});
