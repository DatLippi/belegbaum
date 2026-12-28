'use strict';

/**
 * E2E: rights per API token (scopes) – read only, custom selection, upper limit of the creator, team/company, older
 * data.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let admin;
let adminUserId;
let clientId;

/** Create a token via the session and return a client that uses it as a bearer. */
async function tokenClient(session, scopes) {
  const res = await session.post('/api/api-tokens', { password: 'geheim123',  name: 'Test', scopes });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const c = app.client();
  c.headers.Authorization = `Bearer ${res.data.data.token}`;
  return c;
}
const invoice = () => ({ client_id: clientId, items: [{ description: 'X', quantity: 1, unit_price: 10, tax_rate: 19 }] });

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  const { company } = await seedUser({ email: 'scope-owner@test.de', companyName: 'Scope GmbH' });
  adminUserId = (await seedUser({ email: 'scope-admin@test.de', companyId: company.id, role: 'admin' })).user.id;
  owner = app.client();
  await owner.login('scope-owner@test.de');
  admin = app.client();
  await admin.login('scope-admin@test.de');
  clientId = (await owner.post('/api/clients', { name: 'Kunde' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('Nur lesen: Lesen erlaubt, Schreiben und Verwaltung gesperrt', opts, async () => {
  const t = await tokenClient(owner, 'read');
  assert.equal((await t.get('/api/invoices')).status, 200);
  assert.equal((await t.get('/api/clients')).status, 200);
  assert.equal((await t.post('/api/invoices', invoice())).status, 403);
  assert.equal((await t.post('/api/clients', { name: 'Nein' })).status, 403);
  assert.equal((await t.get('/api/api-tokens')).status, 403, 'Verwaltung (admin) nicht lesbar');
  const me = (await t.get('/api/auth/me')).data;
  assert.equal(me.permissions.invoices, 'read');
  assert.equal(me.permissions.admin, 'none');
});

test('Eigene Auswahl: nur genannte Module, Rest gesperrt', opts, async () => {
  const t = await tokenClient(owner, { invoices: 'write', clients: 'read' });
  assert.equal((await t.post('/api/invoices', invoice())).status, 201);
  assert.equal((await t.get('/api/clients')).status, 200);
  assert.equal((await t.post('/api/clients', { name: 'Nein' })).status, 403);
  assert.equal((await t.get('/api/products')).status, 403, 'nicht genanntes Modul = kein Zugriff');
  assert.equal((await t.get('/api/expenses')).status, 403);
});

test('Obergrenze: Token kann nie mehr als sein Ersteller – auch nach Herabstufung', opts, async () => {
  const t = await tokenClient(admin, { admin: 'write', invoices: 'write' });
  assert.equal((await t.get('/api/api-tokens')).status, 200);
  assert.equal((await t.post('/api/invoices', invoice())).status, 201);
  assert.equal((await owner.put(`/api/companies/users/${adminUserId}`, { role: 'viewer' })).status, 200);
  assert.equal((await t.post('/api/invoices', invoice())).status, 403, 'viewer darf nicht schreiben – auch nicht per Token');
  assert.equal((await t.get('/api/invoices')).status, 200);
  assert.equal((await t.get('/api/api-tokens')).status, 403, 'keine Verwaltung mehr');
});

test('Team und Firmen: eingeschränkter Owner-Token verwaltet weder Team noch legt er Firmen an', opts, async () => {
  const t = await tokenClient(owner, { invoices: 'write' });
  assert.equal((await t.post('/api/companies/users', { email: 'neu@test.de', role: 'member' })).status, 403);
  const team = (await t.get('/api/companies/users')).data.data;
  assert.ok(team.every((u) => u.email === undefined), 'keine E-Mail-Adressen ohne Verwaltungsrecht');
  assert.equal((await t.post('/api/companies', { name: 'Neue Firma' })).status, 403);

  const full = await tokenClient(owner, undefined);
  assert.ok((await full.get('/api/companies/users')).data.data.every((u) => u.email), 'Token ohne Einschränkung wie bisher');
});

test('Anlegen: Rechte werden gespeichert und gelistet, ungültige abgelehnt, Altbestand unverändert', opts, async () => {
  assert.equal((await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'X', scopes: { nope: 'read' } })).status, 400);
  assert.equal((await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'X', scopes: { invoices: 'root' } })).status, 400);
  const list = (await owner.get('/api/api-tokens')).data;
  assert.ok(list.modules.some((m) => m.id === 'invoices'));
  const readTok = list.data.find((x) => x.scopes && x.scopes.invoices === 'read' && x.scopes.clients === 'read');
  assert.ok(readTok, 'Nur-Lesen-Token mit gespeicherten Rechten');
  assert.ok(list.data.some((x) => x.scopes === null), 'Token ohne Einschränkung: scopes null');
});
