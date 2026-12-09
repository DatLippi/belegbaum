'use strict';

/**
 * E2E: Härtung – Admins untereinander, interne Belegspalten über öffentliche Links,
 * erneuerbarer Webhook-Schlüssel, kleine JSON-Körper vor der Anmeldung, Archiv ohne Zugangs-Token.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const item = { description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 };

let app;
let db;
let owner;
let company;
let adminA;
let adminB;

test.before(async () => {
  if (!enabled) return;
  app = await startApp({ BELEGBAUM_PUBLIC_URL: 'https://belegbaum.example.test' });
  db = require('../helpers/testDb').db;
  await require('../helpers/testDb').reset();
  ({ company } = await seedUser({ email: 'chef@rest6.de', companyName: 'Rest6 GmbH' }));
  adminA = (await seedUser({ email: 'admin-a@rest6.de', companyId: company.id, role: 'admin' })).user;
  adminB = (await seedUser({ email: 'admin-b@rest6.de', companyId: company.id, role: 'admin' })).user;
  await seedUser({ email: 'mitglied@rest6.de', companyId: company.id, role: 'member' });
  owner = app.client();
  await owner.login('chef@rest6.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('Admins ändern/entfernen keine anderen Admins – nur der Eigentümer', opts, async () => {
  const a = app.client();
  await a.login('admin-a@rest6.de');
  assert.equal((await a.put(`/api/companies/users/${adminB.id}`, { role: 'viewer' })).status, 403);
  assert.equal((await a.del(`/api/companies/users/${adminB.id}`)).status, 403);
  const member = await db.get("SELECT id FROM users WHERE email='mitglied@rest6.de'");
  assert.equal((await a.put(`/api/companies/users/${member.id}`, { role: 'viewer' })).status, 200, 'Nicht-Admins weiter änderbar');
  assert.equal((await owner.put(`/api/companies/users/${adminB.id}`, { role: 'member' })).status, 200, 'Eigentümer darf');
  assert.equal((await a.put(`/api/companies/users/${adminA.id}`, { role: 'admin' })).status, 200, 'sich selbst');
});

test('Öffentlicher Link und Portal liefern keine internen Belegspalten', opts, async () => {
  const client = (await owner.post('/api/clients', { name: 'Kunde', email: 'kunde@rest6.de' })).data.data;
  const inv = (await owner.post('/api/invoices', { client_id: client.id, items: [item] })).data.data;
  assert.equal((await owner.post(`/api/invoices/${inv.id}/status`, { status: 'sent' })).status, 200);
  const token = (await db.get('SELECT public_token FROM invoices WHERE id=?', inv.id)).public_token;
  const pub = await app.client().get(`/api/public/invoice/${token}`);
  assert.equal(pub.status, 200);
  for (const f of ['company_id', 'client_id', 'custom', 'public_token']) assert.ok(!(f in pub.data.data.invoice), f);
  assert.ok(!('product_id' in pub.data.data.items[0]));
  assert.ok(!('invoice_id' in pub.data.data.items[0]));
  assert.equal(pub.data.data.invoice.number, inv.number);

  // GoBD-Archiv: neue Versionen ohne public_token
  const rows = await db.all("SELECT content FROM archive_documents WHERE company_id=? AND entity='invoice' AND entity_id=?", company.id, inv.id);
  assert.ok(rows.length >= 1);
  for (const r of rows) {
    const content = typeof r.content === 'string' ? JSON.parse(r.content) : r.content;
    assert.ok(!('public_token' in content), 'kein Link-Token im WORM-Archiv');
  }
});

test('Webhook-Schlüssel erneuern: alte URL sofort ungültig', opts, async () => {
  const put = await owner.put('/api/gateways/stripe', { enabled: false, test_mode: true, config: { secret_key: 'sk_test_rest6', webhook_secret: 'whsec_rest6' } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const oldUrl = put.data.data.webhook_url;
  assert.ok(oldUrl);
  const rot = await owner.post('/api/gateways/stripe/rotate-webhook-key');
  assert.equal(rot.status, 200);
  assert.ok(rot.data.data.webhook_url && rot.data.data.webhook_url !== oldUrl);
  const oldPath = new URL(oldUrl).pathname;
  const res = await app.client().post(oldPath, { type: 'ping' });
  assert.notEqual(res.status, 200, 'alte Webhook-URL abgelehnt');
  assert.equal((await owner.post('/api/gateways/paypal/rotate-webhook-key')).status, 404, 'nicht eingerichtet');
  const viewer = await seedUser({ email: 'leser@rest6.de', companyId: company.id, role: 'viewer' });
  assert.ok(viewer);
  const v = app.client();
  await v.login('leser@rest6.de');
  assert.equal((await v.post('/api/gateways/stripe/rotate-webhook-key')).status, 403);
});

test('Anmeldung: großer JSON-Körper wird vor der Verarbeitung abgelehnt (413)', opts, async () => {
  const big = 'x'.repeat(100 * 1024);
  const res = await app.client().post('/api/auth/login', { email: 'a@b.de', password: big });
  assert.equal(res.status, 413);
  // angemeldete API nimmt weiter größere Körper an (z. B. Logos)
  const ok = await owner.post('/api/clients', { name: 'Groß', notes: 'y'.repeat(100 * 1024) });
  assert.notEqual(ok.status, 413);
});
