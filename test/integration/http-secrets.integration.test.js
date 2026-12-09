'use strict';

/**
 * E2E: Zugangsdaten verlassen den Server nie – SMTP-Passwort, Stripe-Secrets und
 * Portal-Passwort-Hashes fehlen in allen Antworten (Owner, viewer, API-Token, öffentlicher Link).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let company;

const SECRETS = ['smtp_pass', 'stripe_secret', 'stripe_webhook_secret', 'portal_password_hash'];
const LEAKS = ['smtp-geheim', 'sk_test_geheim', 'whsec_geheim'];

function assertClean(label, body) {
  const json = JSON.stringify(body);
  for (const s of LEAKS) assert.ok(!json.includes(s), `${label}: enthält ${s}`);
  for (const f of SECRETS) assert.ok(!new RegExp(`"${f}"`).test(json), `${label}: Feld ${f} vorhanden`);
  assert.ok(!/\$2[aby]\$/.test(json), `${label}: enthält bcrypt-Hash`);
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  company = (await seedUser({ email: 'chef@geheim.de', companyName: 'Geheim GmbH' })).company;
  await seedUser({ email: 'leser@geheim.de', companyId: company.id, role: 'viewer' });
  owner = app.client();
  await owner.login('chef@geheim.de');
  assert.equal((await owner.put('/api/email/settings', { smtp_host: 'smtp.test', smtp_pass: 'smtp-geheim' })).status, 200);
  const put = await owner.put('/api/settings/company', { stripe_secret: 'sk_test_geheim', stripe_webhook_secret: 'whsec_geheim' });
  assert.equal(put.status, 200);
  assertClean('PUT /api/settings/company', put.data);
  assert.equal(put.data.data.stripe_secret_set, true);
});

test.after(async () => {
  if (app) await app.close();
});

test('Firma: keine Secrets für Owner, viewer und API-Token', opts, async () => {
  const me = (await owner.get('/api/auth/me')).data;
  assertClean('/api/auth/me', me);
  assert.equal(me.company.smtp_pass_set, true);
  assert.equal(me.company.stripe_webhook_secret_set, true);
  assertClean('/api/settings/company', (await owner.get('/api/settings/company')).data);

  const viewer = app.client();
  await viewer.login('leser@geheim.de');
  assertClean('viewer /api/auth/me', (await viewer.get('/api/auth/me')).data);
  assertClean('viewer /api/settings/company', (await viewer.get('/api/settings/company')).data);

  const token = (await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'Geheimtest' })).data.data.token;
  const api = app.client();
  api.headers.Authorization = `Bearer ${token}`;
  assertClean('API-Token /api/auth/me', (await api.get('/api/auth/me')).data);
});

test('Leere Secret-Felder überschreiben gespeicherte Werte nicht', opts, async () => {
  assert.equal((await owner.put('/api/settings/company', { name: 'Geheim GmbH', stripe_secret: '', stripe_webhook_secret: '' })).status, 200);
  const { db } = require('../helpers/testDb');
  const row = await db.get('SELECT stripe_secret, stripe_webhook_secret, smtp_pass FROM companies WHERE id=?', company.id);
  // Gespeichert wird nur verschlüsselt
  const { openText, isSealed } = require('../../src/secretBox');
  for (const f of ['stripe_secret', 'stripe_webhook_secret', 'smtp_pass']) assert.ok(isSealed(row[f]), `${f} verschlüsselt`);
  assert.equal(openText(row.stripe_secret), 'sk_test_geheim');
  assert.equal(openText(row.stripe_webhook_secret), 'whsec_geheim');
  assert.equal(openText(row.smtp_pass), 'smtp-geheim');
});

test('Kunde und öffentlicher Beleglink: kein Portal-Passwort-Hash, keine Firmen-Secrets', opts, async () => {
  const k = (await owner.post('/api/clients', { name: 'Portal-Kunde', email: 'kunde@geheim.de' })).data.data;
  assert.equal((await owner.post(`/api/clients/${k.id}/portal`, { enabled: true, password: 'portal-pw' })).status, 200);
  const detail = (await owner.get(`/api/clients/${k.id}`)).data;
  assertClean('/api/clients/:id', detail);
  assert.equal(detail.data.portal_password_set, true);
  assertClean('/api/clients', (await owner.get('/api/clients')).data);

  const inv = (await owner.post('/api/invoices', { client_id: k.id, status: 'sent', items: [{ description: 'X', quantity: 1, unit_price: 10, tax_rate: 19 }] })).data.data;
  assertClean('/api/invoices/:id', (await owner.get(`/api/invoices/${inv.id}`)).data);

  const pub = await app.client().get(`/api/public/invoice/${inv.public_token}`);
  assert.equal(pub.status, 200);
  assertClean('öffentlicher Link', pub.data);
  assert.equal(pub.data.data.company.name, 'Geheim GmbH');
  assert.equal(pub.data.data.client.name, 'Portal-Kunde');
  assert.equal(pub.data.data.company.smtp_host, undefined, 'nur Whitelist-Felder');
});
