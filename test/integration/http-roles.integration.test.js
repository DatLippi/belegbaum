'use strict';

/**
 * E2E: Rollen (viewer/member/admin) und Mandantentrennung über die HTTP-API.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, inviteMember } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a; // Owner Firma A
let b; // Owner Firma B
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

test('viewer: darf lesen, aber nichts ändern', opts, async () => {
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
  assert.equal((await a.get(`/api/clients/${clientA.id}`)).data.data.name, 'Kunde von A', 'nichts wurde geändert');
});

test('member: arbeitet mit Belegen, verwaltet aber kein Team', opts, async () => {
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
  // Der Eigentümer ist geschützt
  const owner = users.find((u) => u.role === 'owner');
  assert.equal((await admin.del(`/api/companies/users/${owner.id}`)).status, 400);
});

test('Mandantentrennung: Firma B sieht und ändert nichts von Firma A', opts, async () => {
  assert.equal((await b.get(`/api/invoices/${invoiceA.id}`)).status, 404);
  assert.equal((await b.get(`/api/invoices/${invoiceA.id}/pdf`)).status, 404);
  assert.equal((await b.get(`/api/clients/${clientA.id}`)).status, 404);
  assert.equal((await b.put(`/api/clients/${clientA.id}`, { name: 'Übernommen' })).status, 404);
  assert.equal((await b.del(`/api/invoices/${invoiceA.id}`)).status, 404);
  assert.equal((await b.post(`/api/invoices/${invoiceA.id}/status`, { status: 'cancelled' })).status, 404);
  assert.equal((await b.post('/api/payments', { client_id: clientA.id, invoice_id: invoiceA.id, amount: 5 })).status < 300, false, 'keine Zahlung auf fremde Rechnung');

  const listB = (await b.get('/api/invoices')).data.data;
  assert.equal(listB.length, 0);
  const search = (await b.get('/api/search?q=Kunde')).data;
  assert.ok(!JSON.stringify(search).includes('Kunde von A'), 'Suche liefert keine fremden Treffer');

  // Fremde Firma per Header oder Wechsel erzwingen – ohne Mitgliedschaft wirkungslos
  const forced = await b.get(`/api/invoices/${invoiceA.id}`, { headers: { 'X-Company-Id': String(companyA.id) } });
  assert.equal(forced.status, 404);
  assert.equal((await b.get('/api/auth/me', { headers: { 'X-Company-Id': String(companyA.id) } })).data.company.id, companyB.id);
  assert.equal((await b.post(`/api/companies/${companyA.id}/switch`)).status, 403);

  // Firma A ist unverändert
  const inv = (await a.get(`/api/invoices/${invoiceA.id}`)).data.data;
  assert.equal(inv.amount_paid, 0);
  assert.equal((await a.get(`/api/clients/${clientA.id}`)).data.data.name, 'Kunde von A');
});

test('Mandantentrennung: Verweise auf fremde Datensätze werden abgewiesen', opts, async () => {
  const productA = (await a.post('/api/products', { name: 'Ware von A', price: 10 })).data.data;
  const projectA = (await a.post('/api/projects', { name: 'Projekt von A', client_id: clientA.id })).data.data;
  const vendorA = (await a.post('/api/vendors', { name: 'Lieferant von A' })).data.data;
  const clientB = (await b.post('/api/clients', { name: 'Kunde von B' })).data.data;
  const invoiceB = (await b.post('/api/invoices', { client_id: clientB.id, status: 'sent', items: [{ description: 'x', quantity: 1, unit_price: 50, tax_rate: 19 }] })).data.data;
  const paymentB = (await b.post('/api/payments', { client_id: clientB.id, invoice_id: invoiceB.id, amount: 5 })).data.data;
  const item = { description: 'x', quantity: 1, unit_price: 10, tax_rate: 19 };

  const attempts = [
    // fremder Kunde in eigenen Belegen (würde sonst Kundendaten von A offenlegen)
    ['POST', '/api/invoices', { client_id: clientA.id, items: [item] }],
    ['PUT', `/api/invoices/${invoiceB.id}`, { client_id: clientA.id, items: [item] }],
    ['POST', '/api/quotes', { client_id: clientA.id, items: [item] }],
    ['POST', '/api/recurring', { client_id: clientA.id, items: [item] }],
    ['POST', '/api/expenses', { amount: 10, client_id: clientA.id }],
    ['POST', '/api/projects', { name: 'x', client_id: clientA.id }],
    // fremdes Produkt (würde den Lagerbestand von A verändern)
    ['POST', '/api/invoices', { client_id: clientB.id, items: [{ ...item, product_id: productA.id }] }],
    ['POST', `/api/clients/${clientB.id}/prices`, { product_id: productA.id, price: 1 }],
    // fremde Rechnung / Projekt / Lieferant
    ['POST', '/api/payments', { client_id: clientB.id, invoice_id: invoiceA.id, amount: 5 }],
    ['PUT', `/api/payments/${paymentB.payment_id}`, { invoice_id: invoiceA.id }],
    ['POST', '/api/tasks', { project_id: projectA.id, description: 'x' }],
    ['POST', '/api/time', { project_id: projectA.id, minutes: 30 }],
    ['POST', '/api/vendors/purchase-orders', { vendor_id: vendorA.id, items: [item] }],
    // ungültige IDs
    ['POST', '/api/invoices', { client_id: 'abc', items: [item] }],
  ];
  for (const [method, url, body] of attempts) {
    const res = await b.request(method, url, { body });
    assert.equal(res.status, 400, `${method} ${url} ${JSON.stringify(body)} → ${res.status} ${JSON.stringify(res.data)}`);
    assert.match(res.data.error, /nicht gefunden/);
  }

  // A ist unverändert: keine Zahlung, kein Bestandsabgang
  assert.equal((await a.get(`/api/invoices/${invoiceA.id}`)).data.data.amount_paid, 0);
  assert.equal((await a.get(`/api/invoices/${invoiceA.id}`)).data.data.payments.length, 0);
  // Eigene Verweise funktionieren weiterhin
  assert.equal((await b.post('/api/invoices', { client_id: clientB.id, items: [item] })).status, 201);
  assert.equal((await a.post('/api/time', { project_id: projectA.id, minutes: 30 })).status, 201);
});

test('Mandantentrennung: Altdaten mit fremden Verweisen legen nichts offen', opts, async () => {
  // Simuliert einen vor dem Fix angelegten Beleg von B, der auf den Kunden von A zeigt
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
  assert.equal(leaked.client, null, 'Kundendaten von A werden nicht ausgeliefert');
  // Eine Neuberechnung ignoriert die fremde Zahlung
  const paid = await a.post('/api/payments', { client_id: clientA.id, invoice_id: invoiceA.id, amount: 1 });
  assert.equal(paid.status, 201);
  const detail = (await a.get(`/api/invoices/${invoiceA.id}`)).data.data;
  assert.equal(detail.amount_paid, 1);
  assert.ok(!detail.payments.some((p) => p.number === 'ALT-1'), 'fremde Zahlung wird nicht angezeigt');
});
