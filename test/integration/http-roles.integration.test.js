'use strict';

/**
 * E2E: roles (viewer/member/admin) and tenant separation via the HTTP API.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, inviteMember } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a; // owner of company A
let b; // owner of company B
let companyA;
let companyB;
let invoiceA;
let clientA;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  companyA = (await seedUser({ email: 'a@test.de', companyName: 'Firma A' })).company;
  companyB = (await seedUser({ email: 'b@test.de', companyName: 'Firma B' })).company;
  await seedUser({ email: 'viewer@test.de', companyId: companyA.id, role: 'viewer' });
  await seedUser({ email: 'member@test.de', companyId: companyA.id, role: 'member' });
  await seedUser({ email: 'admin-a@test.de', companyId: companyA.id, role: 'admin' });
  a = app.client();
  await a.login('a@test.de');
  b = app.client();
  await b.login('b@test.de');
  clientA = (await a.post('/api/clients', { name: 'Kunde von A' })).data.data;
  invoiceA = (await a.post('/api/invoices', { client_id: clientA.id, status: 'sent', items: [{ description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 }] })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('viewer: may read but change nothing', opts, async () => {
  const v = app.client();
  await v.login('viewer@test.de');
  assert.equal((await v.get('/api/invoices')).status, 200);
  assert.equal((await v.get(`/api/invoices/${invoiceA.id}`)).status, 200);
  for (const [method, url, body] of [
    ['POST', '/api/clients', { name: 'Nein' }],
    ['PUT', `/api/clients/${clientA.id}`, { name: 'Nein' }],
    ['DELETE', `/api/invoices/${invoiceA.id}`],
    ['POST', `/api/invoices/${invoiceA.id}/status`, { status: 'sent' }],
    ['PUT', '/api/settings/company', { name: 'Nein' }],
  ]) {
    const res = await v.request(method, url, { body });
    assert.equal(res.status, 403, `${method} ${url}`);
  }
  assert.equal((await a.get(`/api/clients/${clientA.id}`)).data.data.name, 'Kunde von A', 'nothing was changed');
});

test('member: works with documents but does not manage the team', opts, async () => {
  const m = app.client();
  await m.login('member@test.de');
  assert.equal((await m.post('/api/clients', { name: 'Vom Mitglied' })).status, 201);
  assert.equal((await m.post('/api/companies/users', { email: 'neu@test.de', password: 'geheim123' })).status, 403);

  const admin = app.client();
  await admin.login('admin-a@test.de');
  const added = await inviteMember(app, admin, { email: 'neu@test.de', password: 'geheim123', role: 'member' });
  assert.equal(added.invite.status, 202);
  assert.equal(added.joined.status, 201);
  const users = (await a.get('/api/companies/users')).data.data;
  assert.ok(users.some((u) => u.email === 'neu@test.de' && u.role === 'member'));
  // The owner is protected
  const owner = users.find((u) => u.role === 'owner');
  assert.equal((await admin.del(`/api/companies/users/${owner.id}`)).status, 400);
});

test('tenant separation: company B neither sees nor changes anything of company A', opts, async () => {
  assert.equal((await b.get(`/api/invoices/${invoiceA.id}`)).status, 404);
  assert.equal((await b.get(`/api/invoices/${invoiceA.id}/pdf`)).status, 404);
  assert.equal((await b.get(`/api/clients/${clientA.id}`)).status, 404);
  assert.equal((await b.put(`/api/clients/${clientA.id}`, { name: 'Übernommen' })).status, 404);
  assert.equal((await b.del(`/api/invoices/${invoiceA.id}`)).status, 404);
  assert.equal((await b.post(`/api/invoices/${invoiceA.id}/status`, { status: 'cancelled' })).status, 404);
  assert.equal((await b.post('/api/payments', { client_id: clientA.id, invoice_id: invoiceA.id, amount: 5 })).status < 300, false, 'no payment to an invoice of another company');

  const listB = (await b.get('/api/invoices')).data.data;
  assert.equal(listB.length, 0);
  const search = (await b.get('/api/search?q=Kunde')).data;
  assert.ok(!JSON.stringify(search).includes('Kunde von A'), 'the search returns no matches of other companies');

  // Forcing a foreign company by header or switch – without effect if there is no membership
  const forced = await b.get(`/api/invoices/${invoiceA.id}`, { headers: { 'X-Company-Id': String(companyA.id) } });
  assert.equal(forced.status, 404);
  assert.equal((await b.get('/api/auth/me', { headers: { 'X-Company-Id': String(companyA.id) } })).data.company.id, companyB.id);
  assert.equal((await b.post(`/api/companies/${companyA.id}/switch`)).status, 403);

  // Company A is unchanged
  const inv = (await a.get(`/api/invoices/${invoiceA.id}`)).data.data;
  assert.equal(inv.amount_paid, 0);
  assert.equal((await a.get(`/api/clients/${clientA.id}`)).data.data.name, 'Kunde von A');
});

test('tenant separation: references to records of other companies are rejected', opts, async () => {
  const productA = (await a.post('/api/products', { name: 'Ware von A', price: 10 })).data.data;
  const projectA = (await a.post('/api/projects', { name: 'Projekt von A', client_id: clientA.id })).data.data;
  const vendorA = (await a.post('/api/vendors', { name: 'Lieferant von A' })).data.data;
  const clientB = (await b.post('/api/clients', { name: 'Kunde von B' })).data.data;
  const invoiceB = (await b.post('/api/invoices', { client_id: clientB.id, status: 'sent', items: [{ description: 'x', quantity: 1, unit_price: 50, tax_rate: 19 }] })).data.data;
  const paymentB = (await b.post('/api/payments', { client_id: clientB.id, invoice_id: invoiceB.id, amount: 5 })).data.data;
  const item = { description: 'x', quantity: 1, unit_price: 10, tax_rate: 19 };

  const attempts = [
    // a foreign client in one's own documents (would otherwise reveal client data of A)
    ['POST', '/api/invoices', { client_id: clientA.id, items: [item] }],
    ['PUT', `/api/invoices/${invoiceB.id}`, { client_id: clientA.id, items: [item] }],
    ['POST', '/api/quotes', { client_id: clientA.id, items: [item] }],
    ['POST', '/api/recurring', { client_id: clientA.id, items: [item] }],
    ['POST', '/api/expenses', { amount: 10, client_id: clientA.id }],
    ['POST', '/api/projects', { name: 'x', client_id: clientA.id }],
    // a foreign product (would change A's stock)
    ['POST', '/api/invoices', { client_id: clientB.id, items: [{ ...item, product_id: productA.id }] }],
    ['POST', `/api/clients/${clientB.id}/prices`, { product_id: productA.id, price: 1 }],
    // foreign invoice / project / vendor
    ['POST', '/api/payments', { client_id: clientB.id, invoice_id: invoiceA.id, amount: 5 }],
    ['PUT', `/api/payments/${paymentB.payment_id}`, { invoice_id: invoiceA.id }],
    ['POST', '/api/tasks', { project_id: projectA.id, description: 'x' }],
    ['POST', '/api/time', { project_id: projectA.id, minutes: 30 }],
    ['POST', '/api/vendors/purchase-orders', { vendor_id: vendorA.id, items: [item] }],
    // invalid IDs
    ['POST', '/api/invoices', { client_id: 'abc', items: [item] }],
  ];
  for (const [method, url, body] of attempts) {
    const res = await b.request(method, url, { body });
    assert.equal(res.status, 400, `${method} ${url} ${JSON.stringify(body)} → ${res.status} ${JSON.stringify(res.data)}`);
    assert.match(res.data.error, /nicht gefunden/);
  }

  // A is unchanged: no payment, no stock removal
  assert.equal((await a.get(`/api/invoices/${invoiceA.id}`)).data.data.amount_paid, 0);
  assert.equal((await a.get(`/api/invoices/${invoiceA.id}`)).data.data.payments.length, 0);
  // Own references still work
  assert.equal((await b.post('/api/invoices', { client_id: clientB.id, items: [item] })).status, 201);
  assert.equal((await a.post('/api/time', { project_id: projectA.id, minutes: 30 })).status, 201);
});

test('tenant separation: old data with references to other companies discloses nothing', opts, async () => {
  // Simulates a document of B created before the fix that points to A's client
  const { db } = require('../helpers/testDb');
  const clientB = (await b.post('/api/clients', { name: 'Zweiter Kunde von B' })).data.data;
  const invB = (await b.post('/api/invoices', { client_id: clientB.id, items: [{ description: 'x', quantity: 1, unit_price: 20, tax_rate: 0 }] })).data.data;
  await db.run('UPDATE invoices SET client_id=? WHERE id=?', clientA.id, invB.id);
  await db.run(
    `INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount, method) VALUES (?,?,?,?,CURRENT_DATE,?,?)`,
    companyB.id,
    clientA.id,
    invoiceA.id,
    'ALT-1',
    50,
    'bank_transfer'
  );

  const leaked = (await b.get(`/api/invoices/${invB.id}`)).data.data;
  assert.equal(leaked.client, null, 'client data of A is not delivered');
  // A recalculation ignores the foreign payment
  const paid = await a.post('/api/payments', { client_id: clientA.id, invoice_id: invoiceA.id, amount: 1 });
  assert.equal(paid.status, 201);
  const detail = (await a.get(`/api/invoices/${invoiceA.id}`)).data.data;
  assert.equal(detail.amount_paid, 1);
  assert.ok(!detail.payments.some((p) => p.number === 'ALT-1'), 'the payment of the other company is not shown');
});
