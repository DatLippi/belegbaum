'use strict';

/**
 * E2E: Mandantentrennung und Rechte –
 * Kunde löschen nimmt keine Belege mit, Rechnung aus Zeiten nur aus eigenen offenen Einträgen
 * (Mandanten, Rechte, Doppelabrechnung), keine owner-Rechte ohne Mitgliedschaft, Standardfirma.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let a;
let b;
let companyA;
let clientA;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  companyA = (await seedUser({ email: 'schwer-a@test.de', companyName: 'Schwer A' })).company;
  await seedUser({ email: 'schwer-b@test.de', companyName: 'Schwer B' });
  a = app.client();
  await a.login('schwer-a@test.de');
  b = app.client();
  await b.login('schwer-b@test.de');
  clientA = (await a.post('/api/clients', { name: 'Kunde A' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('Kunde mit Belegen lässt sich nicht löschen (409), Belege bleiben; ohne Belege weiterhin löschbar', opts, async () => {
  const inv = (await a.post('/api/invoices', { client_id: clientA, items: [{ description: 'X', quantity: 1, unit_price: 10, tax_rate: 19 }] })).data.data;
  const res = await a.del(`/api/clients/${clientA}`);
  assert.equal(res.status, 409);
  assert.match(res.data.error, /archivieren/);
  assert.equal((await a.get(`/api/invoices/${inv.id}`)).status, 200, 'Rechnung noch da');
  // Auch direkt in der Datenbank kaskadiert nichts mehr
  await assert.rejects(db.run('DELETE FROM clients WHERE id=?', clientA), /foreign key/);

  const leer = (await a.post('/api/clients', { name: 'Ohne Belege' })).data.data.id;
  assert.equal((await a.del(`/api/clients/${leer}`)).status, 200);
});

test('Rechnung aus Zeiten: fremde Einträge bleiben unberührt, nur eigene offene werden abgerechnet', opts, async () => {
  const fremd = (await a.post('/api/time', { minutes: 60, hourly_rate: 100, description: 'A-Zeit' })).data.data;
  const clientB = (await b.post('/api/clients', { name: 'Kunde B' })).data.data.id;
  const eigen = (await b.post('/api/time', { minutes: 30, hourly_rate: 80, description: 'B-Zeit' })).data.data;

  const res = await b.post('/api/time/invoice', { entry_ids: [fremd.id, eigen.id], client_id: clientB });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.data.items.length, 1, 'nur der eigene Eintrag');
  const rowA = await db.get('SELECT invoiced_invoice_id FROM time_entries WHERE id=?', fremd.id);
  assert.equal(rowA.invoiced_invoice_id, null, 'Eintrag der Firma A nicht als abgerechnet markiert');
  const rowB = await db.get('SELECT invoiced_invoice_id FROM time_entries WHERE id=?', eigen.id);
  assert.equal(rowB.invoiced_invoice_id, res.data.data.id);
});

test('Rechnung aus Zeiten: parallel nur einmal abgerechnet; ohne Rechnungs-Schreibrecht 403', opts, async () => {
  const t = (await a.post('/api/time', { minutes: 45, hourly_rate: 60, description: 'Parallel' })).data.data;
  const results = await Promise.all([1, 2, 3].map(() => a.post('/api/time/invoice', { entry_ids: [t.id], client_id: clientA })));
  const ok = results.filter((r) => r.status === 201);
  assert.equal(ok.length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.ok(results.every((r) => [201, 400, 409].includes(r.status)));
  const count = await db.get("SELECT COUNT(*)::int AS n FROM invoice_items WHERE description LIKE 'Parallel%'");
  assert.equal(count.n, 1, 'genau eine Rechnungsposition');

  const tok = await a.post('/api/api-tokens', { password: 'geheim123',  name: 'Nur Projekte', scopes: { projects: 'write' } });
  assert.equal(tok.status, 201, JSON.stringify(tok.data));
  const c = app.client();
  c.headers.Authorization = `Bearer ${tok.data.data.token}`;
  const t2 = (await c.post('/api/time', { minutes: 15, hourly_rate: 60 })).data.data;
  const denied = await c.post('/api/time/invoice', { entry_ids: [t2.id], client_id: clientA });
  assert.equal(denied.status, 403);
});

test('attachRole: ohne Mitgliedschaft keine owner-Rechte (nur Altdaten-Firmen ohne Mitglieder)', opts, async () => {
  const { attachRole } = require('../../src/auth');
  const { user } = await seedUser({ email: 'schwer-ex@test.de', companyId: companyA.id, role: 'viewer' });
  await db.run('DELETE FROM company_users WHERE user_id=?', user.id);
  const run = (company) =>
    new Promise((resolve) => {
      const res = { status: (s) => ({ json: (body) => resolve({ status: s, body }) }) };
      const req = { company, user };
      attachRole(req, res, () => resolve({ status: 'next', role: req.companyRole }));
    });
  const out = await run(companyA);
  assert.equal(out.status, 403, 'entferntes Mitglied bekommt keine Rolle');

  // Altdaten: Firma ganz ohne Mitglieder, Benutzer ist Eigentümer → weiterhin owner
  const legacy = await db.run('INSERT INTO companies (user_id, name, currency) VALUES (?,?,?)', user.id, 'Alt', 'EUR');
  const company = await db.get('SELECT * FROM companies WHERE id=?', legacy.lastInsertRowid);
  assert.deepEqual(await run(company), { status: 'next', role: 'owner' });
});

test('Standardfirma ist die älteste Mitgliedschaft, nicht die kleinste Firmen-ID', opts, async () => {
  const { user, company: own } = await seedUser({ email: 'schwer-opfer@test.de', companyName: 'Eigene' });
  // Firma A (kleinere ID) trägt das Konto nachträglich ein
  await db.run('INSERT INTO company_users (company_id, user_id, role) VALUES (?,?,?)', companyA.id, user.id, 'member');
  const c = app.client();
  await c.login('schwer-opfer@test.de');
  const me = (await c.get('/api/auth/me')).data;
  assert.ok(companyA.id < own.id);
  assert.equal(me.company.id, own.id, 'weiter in der eigenen Firma');
});
