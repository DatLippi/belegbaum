'use strict';

/**
 * E2E: Beispieldaten (POST/DELETE /api/onboard/demo-data) – Rechte, Entwürfe, nur gemerkte Datensätze,
 * Periodensperre und GoBD-Kette (Befund aus dem Security-Audit 2026-12-09).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let company;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  company = (await seedUser({ email: 'owner@demo.test', companyName: 'Demo GmbH' })).company;
  await seedUser({ email: 'viewer@demo.test', companyId: company.id, role: 'viewer' });
  await seedUser({ email: 'member@demo.test', companyId: company.id, role: 'member' });
  owner = app.client();
  await owner.login('owner@demo.test');
});

test.after(async () => {
  if (app) await app.close();
});

test('Beispieldaten: Leser, Mitglieder und API-Tokens dürfen weder anlegen noch löschen', opts, async () => {
  for (const email of ['viewer@demo.test', 'member@demo.test']) {
    const c = app.client();
    await c.login(email);
    assert.equal((await c.get('/api/onboard/status')).data.demo_allowed, false, email);
    assert.equal((await c.post('/api/onboard/demo-data', {})).status, 403, `${email} POST`);
    assert.equal((await c.del('/api/onboard/demo-data')).status, 403, `${email} DELETE`);
  }
  const token = (await owner.post('/api/api-tokens', { password: PASSWORD, name: 'Demo' })).data.data.token;
  const api = app.client();
  api.headers['X-Api-Token'] = token;
  assert.equal((await api.post('/api/onboard/demo-data', {})).status, 403, 'API-Token POST');
  assert.equal((await api.del('/api/onboard/demo-data')).status, 403, 'API-Token DELETE');
  assert.equal((await owner.get('/api/clients')).data.total, 0, 'nichts angelegt');
});

test('Beispieldaten: Entwürfe anlegen, nur gemerkte Datensätze entfernen, Kette bleibt intakt', opts, async () => {
  // Echter Kunde mit dem Namen eines Beispielkunden samt ausgestellter Rechnung
  const real = (await owner.post('/api/clients', { name: 'Testfirma AG' })).data.data;
  const realInv = (
    await owner.post('/api/invoices', { client_id: real.id, status: 'sent', items: [{ description: 'Echt', quantity: 1, unit_price: 100, tax_rate: 19 }] })
  ).data.data;

  assert.equal((await owner.get('/api/onboard/status')).data.demo_allowed, true);
  assert.equal((await owner.post('/api/onboard/demo-data', {})).status, 200);
  assert.equal((await owner.post('/api/onboard/demo-data', {})).status, 200, 'idempotent');
  assert.equal((await owner.get('/api/onboard/status')).data.demo_data_loaded, true);
  const invoices = (await owner.get('/api/invoices')).data.data;
  const demo = invoices.filter((i) => i.id !== realInv.id);
  assert.equal(demo.length, 2, 'zwei Beispielrechnungen, kein zweiter Satz');
  assert.ok(demo.every((i) => i.status === 'draft'), 'Beispielrechnungen sind Entwürfe');
  assert.equal((await owner.get('/api/payments')).data.total, 0, 'keine Beispielzahlung');

  // Eine Beispielrechnung ausstellen: sie muss beim Entfernen bleiben
  const issued = demo[0];
  assert.equal((await owner.post(`/api/invoices/${issued.id}/status`, { status: 'sent' })).status, 200);

  const del = await owner.del('/api/onboard/demo-data');
  assert.equal(del.status, 200);
  assert.ok(del.data.kept >= 2, 'ausgestellte Rechnung und ihr Kunde bleiben');
  const after = (await owner.get('/api/invoices')).data.data.map((i) => i.id).sort();
  assert.deepEqual(after, [realInv.id, issued.id].sort());
  const clients = (await owner.get('/api/clients')).data.data.map((c) => c.id);
  assert.ok(clients.includes(real.id), 'gleichnamiger echter Kunde bleibt');
  assert.equal((await owner.get('/api/expenses')).data.count, 0, 'Beispielausgabe entfernt');

  const verify = await owner.get('/api/audit/verify?deep=1');
  assert.equal(verify.status, 200);
  assert.equal(verify.data.data.ok, true, JSON.stringify(verify.data));
});

test('Beispieldaten: gesperrte Periode verhindert das Anlegen (423)', opts, async () => {
  const other = (await seedUser({ email: 'lock@demo.test', companyName: 'Gesperrt GmbH' })).company;
  assert.ok(other.id);
  const c = app.client();
  await c.login('lock@demo.test');
  const { businessToday } = require('../../src/utils');
  assert.equal((await c.put('/api/settings/company', { lock_date: businessToday() })).status, 200);
  assert.equal((await c.post('/api/onboard/demo-data', {})).status, 423);
  assert.equal((await c.get('/api/clients')).data.total, 0);
});

test('Tutorial-Fortschritt: gezählt wird nur, was der Schritt wirklich verlangt', opts, async () => {
  const db = require('../../src/db');
  const { log } = require('../../src/utils');
  const own = (await seedUser({ email: 'schritte@demo.test', companyName: 'Schritte GmbH' })).company;
  const c = app.client();
  await c.login('schritte@demo.test');
  const facts = async () => (await c.get('/api/onboard/progress')).data.facts;

  // Beispieldaten haken nichts ab
  assert.equal((await c.post('/api/onboard/demo-data', {})).status, 200);
  const demo = await facts();
  for (const key of ['clients', 'products', 'invoices', 'expenses']) assert.equal(demo[key], 0, `${key}: Beispieldaten zählen nicht`);

  // Leer gespeicherte Belege (keine Beschreibung oder 0 €) zählen nicht als erledigt, auch nicht ausgestellt
  const client = (await c.post('/api/clients', { name: 'Eigener Kunde', email: 'kunde@example.org' })).data.data;
  for (const blank of [{ description: ' ', quantity: 1, unit_price: 50, tax_rate: 19 }, { description: 'Leistung', quantity: 1, unit_price: 0, tax_rate: 19 }]) {
    const b = (await c.post('/api/invoices', { client_id: client.id, items: [blank] })).data.data;
    assert.equal((await c.post(`/api/invoices/${b.id}/status`, { status: 'sent' })).status, 200);
    assert.equal((await c.post('/api/quotes', { client_id: client.id, items: [blank] })).status, 201);
  }
  const empty = await facts();
  for (const key of ['invoices', 'invoices_issued', 'quotes']) assert.equal(empty[key], 0, `${key}: leerer Beleg zählt nicht`);

  // Ausstellen ist kein Versand; ein fehlgeschlagener Versand auch nicht
  const items = [{ description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 }];
  const inv = (await c.post('/api/invoices', { client_id: client.id, items })).data.data;
  assert.equal((await c.post(`/api/invoices/${inv.id}/status`, { status: 'sent' })).status, 200);
  assert.equal((await facts()).invoices_issued, 1);
  assert.equal((await facts()).invoices_emailed, 0, 'ausgestellt, aber nicht gemailt');
  await log(own.id, null, 'invoice', inv.id, 'emailed', `Rechnung ${inv.number} an kunde@example.org (failed)`);
  assert.equal((await facts()).invoices_emailed, 0, 'Versand fehlgeschlagen');
  assert.equal((await c.post(`/api/invoices/${inv.id}/email`, { attach_pdf: false })).status, 200);
  assert.equal((await facts()).invoices_emailed, 0, 'ohne SMTP nur simuliert');
  await log(own.id, null, 'invoice', inv.id, 'emailed', `Rechnung ${inv.number} an kunde@example.org (sent)`);
  assert.equal((await facts()).invoices_emailed, 1, 'versendet');

  // Mahnlauf: nur zugestellte Mahnstufen, keine Zahlungserinnerung (Stufe 0)
  const reminder = (level, status) => db.run('INSERT INTO invoice_reminders (company_id, invoice_id, level, status) VALUES (?,?,?,?)', own.id, inv.id, level, status);
  await reminder(0, 'sent');
  await reminder(1, 'failed');
  await reminder(1, 'sending');
  assert.equal((await facts()).reminders, 0, 'Erinnerung, Fehlschlag und laufender Versand zählen nicht');
  await reminder(2, 'sent');
  assert.equal((await facts()).reminders, 1);

  // Angebot: Umwandeln allein ist keine Annahme; angenommen bleibt nach dem Umwandeln angenommen
  const quote = async () => (await c.post('/api/quotes', { client_id: client.id, items })).data.data;
  const direct = await quote();
  assert.ok((await c.post(`/api/quotes/${direct.id}/convert`, {})).status < 300);
  assert.equal((await facts()).quotes_accepted, 0, 'nur umgewandelt');
  const accepted = await quote();
  assert.equal((await c.post(`/api/quotes/${accepted.id}/status`, { status: 'approved' })).status, 200);
  assert.equal((await facts()).quotes_accepted, 1, 'angenommen');
  assert.ok((await c.post(`/api/quotes/${accepted.id}/convert`, {})).status < 300);
  assert.equal((await facts()).quotes_accepted, 1, 'angenommen und umgewandelt');
});

test('Tutorial-Fortschritt: Zahlen aus den Daten der Firma, null ohne Leserecht', opts, async () => {
  const p = await owner.get('/api/onboard/progress');
  assert.equal(p.status, 200);
  const f = p.data.facts;
  const db = require('../../src/db');
  const demoCount = async (entity) => (await db.get('SELECT COUNT(*)::int AS n FROM demo_records WHERE company_id=? AND entity=?', company.id, entity)).n;
  const clients = (await db.get("SELECT COUNT(*)::int AS n FROM clients WHERE company_id=? AND address1<>'' AND postal_code<>'' AND city<>''", company.id)).n - (await demoCount('client'));
  const invoices = (await owner.get('/api/invoices')).data.data;
  assert.equal(f.clients, clients, 'Kunden mit Anschrift, ohne Beispielkunden');
  assert.equal(f.invoices, invoices.filter((i) => i.invoice_type === 'invoice').length - (await demoCount('invoice')), 'Rechnungen ohne Beispielrechnungen');
  assert.equal(f.invoices_issued, invoices.filter((i) => i.invoice_type === 'invoice' && i.status !== 'draft').length, 'ausgestellt = nicht Entwurf');
  assert.equal(f.team_members, 3, 'Eigentümer, Leser, Mitglied');
  assert.equal(typeof f.lock_date, 'boolean');

  // Firmenprofil: erledigt nur mit Name, Straße, PLZ, Ort und USt-IdNr. oder Steuernummer
  const saved = (await owner.get('/api/settings/company')).data;
  const profile = { name: 'Profil GmbH', address1: 'Musterstraße 1', postal_code: '10115', city: 'Berlin', vat_number: 'DE123456789', tax_number: '' };
  await owner.put('/api/settings/company', profile);
  assert.equal((await owner.get('/api/onboard/progress')).data.facts.company_profile, true, 'vollständig');
  for (const field of ['address1', 'postal_code', 'city']) {
    await owner.put('/api/settings/company', { ...profile, [field]: '' });
    assert.equal((await owner.get('/api/onboard/progress')).data.facts.company_profile, false, `ohne ${field}`);
  }
  await owner.put('/api/settings/company', { ...profile, vat_number: '', tax_number: '30/123/45678' });
  assert.equal((await owner.get('/api/onboard/progress')).data.facts.company_profile, true, 'Steuernummer statt USt-IdNr.');
  await owner.put('/api/settings/company', { ...profile, vat_number: '', tax_number: '' });
  assert.equal((await owner.get('/api/onboard/progress')).data.facts.company_profile, false, 'ohne Steuerangabe');
  await owner.put('/api/settings/company', { name: saved.name, address1: saved.address1, postal_code: saved.postal_code, city: saved.city, vat_number: saved.vat_number, tax_number: saved.tax_number });

  // Logo: hinterlegt → erledigt, entfernt → offen
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  assert.equal((await owner.put('/api/settings/company', { logo: png })).status, 200);
  assert.equal((await owner.get('/api/onboard/progress')).data.facts.company_logo, true, 'mit Logo');
  await owner.put('/api/settings/company', { logo: '' });
  assert.equal((await owner.get('/api/onboard/progress')).data.facts.company_logo, false, 'ohne Logo');

  // Je Modul ein Token nur mit dessen Leserecht: genau die Schlüssel dieses Moduls zählen, mit denselben Zahlen wie für den Eigentümer
  // Erwartete Zuordnung fest im Test, nicht aus dem geprüften Modul gelesen
  const PROGRESS_COUNTS = Object.entries({
    clients: 'clients', products: 'products', invoices: 'invoices', invoices_issued: 'invoices', invoices_emailed: 'invoices',
    credit_notes: 'invoices', recurring_invoices: 'invoices', reminders: 'invoices', quotes: 'quotes', quotes_accepted: 'quotes',
    payments: 'payments', bank_transactions: 'payments', expenses: 'expenses', einvoices_received: 'expenses', vendors: 'expenses',
    projects: 'projects', time_entries: 'projects',
  });
  const full = (await owner.get('/api/onboard/progress')).data.facts;
  for (const key of PROGRESS_COUNTS.map(([k]) => k)) assert.equal(typeof full[key], 'number', `${key} für den Eigentümer gezählt`);
  for (const mod of [...new Set(PROGRESS_COUNTS.map(([, m]) => m))]) {
    const t = (await owner.post('/api/api-tokens', { password: PASSWORD, name: `Nur ${mod}`, scopes: { [mod]: 'read' } })).data.data.token;
    const cl = app.client();
    cl.headers['X-Api-Token'] = t;
    const got = (await cl.get('/api/onboard/progress')).data.facts;
    for (const [key, m] of PROGRESS_COUNTS) assert.equal(got[key], m === mod ? full[key] : null, `${key} mit Token nur für ${mod}`);
    assert.equal(got.team_members, full.team_members, `Team mit Token nur für ${mod}`);
  }

  // Neuer Kunde: zählt erst mit vollständiger Anschrift, dann sofort
  const address = { address1: 'Weg 1', postal_code: '10115', city: 'Berlin' };
  for (const field of Object.keys(address)) {
    assert.equal((await owner.post('/api/clients', { name: `Ohne ${field}`, ...address, [field]: ' ' })).status, 201);
    assert.equal((await owner.get('/api/onboard/progress')).data.facts.clients, clients, `ohne ${field}`);
  }
  await owner.post('/api/clients', { name: 'Fortschritt KG', ...address });
  assert.equal((await owner.get('/api/onboard/progress')).data.facts.clients, clients + 1);

  // Token nur mit Leserecht auf Rechnungen: alle anderen Module null, keine Zahl
  const token = (await owner.post('/api/api-tokens', { password: PASSWORD, name: 'Nur Rechnungen', scopes: { invoices: 'read' } })).data.data.token;
  const api = app.client();
  api.headers['X-Api-Token'] = token;
  const r = await api.get('/api/onboard/progress');
  assert.equal(r.status, 200);
  assert.equal(typeof r.data.facts.invoices, 'number');
  for (const key of ['clients', 'products', 'quotes', 'payments', 'bank_transactions', 'expenses', 'einvoices_received', 'vendors', 'projects', 'time_entries']) {
    assert.equal(r.data.facts[key], null, `${key} ohne Leserecht`);
  }
  assert.equal((await app.client().get('/api/onboard/progress')).status, 401, 'ohne Anmeldung');
});
