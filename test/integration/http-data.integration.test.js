'use strict';

/**
 * E2E: Fachlogik und gespeicherte Daten – Formel-Injection in Exporten,
 * Angebotsannahme nur einmal und nur für offene Angebote, verschlüsselte Zugangsdaten, Archiv/Teamliste nach
 * Modulrecht, Periodensperre und Protokoll im Bankabgleich.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let company;
let db;

const item = { description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 };
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'daten@test.de', companyName: 'Daten GmbH' })).company;
  owner = app.client();
  await owner.login('daten@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('2.7: Exporte entschärfen Formeln, DATEV-Zeilen bleiben intakt', opts, async () => {
  const evil = (await owner.post('/api/clients', { name: '=HYPERLINK("https://boese.example";"Klick")', phone: '+49 30 1234-5' })).data.data;
  const inv = (await owner.post('/api/invoices', { client_id: evil.id, items: [item] })).data.data;
  await owner.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });

  const clients = (await owner.get('/api/exports/clients.csv')).data;
  assert.ok(clients.includes(`"'=HYPERLINK(""https://boese.example"";""Klick"")"`), 'Formel mit führendem Apostroph');
  assert.ok(clients.includes('+49 30 1234-5') && !clients.includes("'+49"), 'Telefonnummer unverändert');

  const datev = (await owner.get('/api/exports/datev.csv')).data;
  const line = datev.split('\r\n').find((l) => l.includes(inv.number) && !l.includes('USt.'));
  assert.ok(line, 'Buchungszeile vorhanden');
  assert.equal(line.split(';').length, 11, 'Semikolon im Namen zerlegt die Zeile nicht');
  assert.ok(line.includes("'=HYPERLINK("), 'Formel im Buchungstext entschärft');
});

test('2.8: Angebot nur einmal, nur offen und nicht abgelaufen annehmbar – mit Archiv-Snapshot', opts, async () => {
  const k = (await owner.post('/api/clients', { name: 'Angebotskunde', email: 'angebot@kunde.de' })).data.data;
  const quote = async (extra = {}) => {
    const q = (await owner.post('/api/quotes', { client_id: k.id, items: [item], ...extra })).data.data;
    return (await owner.get(`/api/quotes/${q.id}`)).data.data;
  };
  const anon = app.client();
  const approve = (q) => anon.post(`/api/public/quote/${q.public_token}/approve`, { signer_name: 'Erika' });
  const signatures = async (q) => (await db.get("SELECT COUNT(*) AS n FROM signatures WHERE entity='quote' AND entity_id=?", q.id)).n;

  const open = await quote({ valid_until: day(10) });
  await owner.post(`/api/quotes/${open.id}/status`, { status: 'sent' });
  assert.equal((await approve(open)).status, 200);
  assert.equal((await owner.get(`/api/quotes/${open.id}`)).data.data.status, 'approved');
  const again = await approve(open);
  assert.equal(again.status, 400, 'zweite Annahme');
  assert.match(again.data.error, /bereits angenommen/);
  assert.equal(await signatures(open), 1, 'nur eine Unterschrift');
  const archived = await db.get("SELECT status FROM archive_documents WHERE entity='quote' AND entity_id=? ORDER BY version DESC LIMIT 1", open.id);
  assert.equal(archived.status, 'approved', 'GoBD-Snapshot nach der Annahme');

  const expired = await quote({ valid_until: day(-1) });
  await owner.post(`/api/quotes/${expired.id}/status`, { status: 'sent' });
  const exp = await approve(expired);
  assert.equal(exp.status, 400);
  assert.match(exp.data.error, /abgelaufen/);

  const converted = await quote();
  assert.equal((await owner.post(`/api/quotes/${converted.id}/convert`)).status, 200);
  assert.equal((await approve(converted)).status, 400, 'umgewandelt');
  assert.equal((await owner.get(`/api/quotes/${converted.id}`)).data.data.status, 'converted', 'Status springt nicht zurück');
  assert.equal(await signatures(converted), 0);

  // Kundenportal: dieselben Regeln
  assert.equal((await owner.post(`/api/clients/${k.id}/portal`, { enabled: true, password: 'portal-pw-123' })).status, 200);
  const p = app.client();
  assert.equal((await p.post('/api/portal/login', { email: 'angebot@kunde.de', password: 'portal-pw-123' })).status, 200);
  const sig = { signer_name: 'Erika', signature_data: 'data:image/png;base64,AAAA' };
  assert.equal((await p.post(`/api/portal/quotes/${expired.id}/accept`, sig)).status, 400, 'abgelaufen');
  assert.equal((await p.post(`/api/portal/quotes/${open.id}/accept`, sig)).status, 400, 'bereits angenommen');
});

test('2.9: TOTP-Secret, SMTP-Passwort und Alt-Stripe liegen verschlüsselt; Altbestand bleibt lesbar', opts, async () => {
  const totp = require('../../src/totp');
  const { isSealed, openText } = require('../../src/secretBox');
  const codeAt = (secret, steps = 0) => totp.totp(secret, Date.now() + steps * 30000);
  const { user } = await seedUser({ email: 'tfa-krypto@test.de', companyName: 'Krypto GmbH' });
  const c = app.client();
  await c.login('tfa-krypto@test.de');
  const { secret } = (await c.post('/api/2fa/setup')).data.data;
  const stored = (await db.get('SELECT totp_secret FROM users WHERE id=?', user.id)).totp_secret;
  assert.ok(isSealed(stored), 'TOTP-Secret verschlüsselt gespeichert');
  assert.ok(!stored.includes(secret));
  assert.equal((await c.post('/api/2fa/enable', { password: 'geheim123', token: codeAt(secret, -1) })).status, 200);
  assert.equal((await app.client().post('/api/auth/login', { email: 'tfa-krypto@test.de', password: PASSWORD, totp: codeAt(secret, 0) })).status, 200);

  // Altbestand (Klartext aus der Zeit vor der Verschlüsselung) funktioniert weiter …
  await db.run('UPDATE users SET totp_secret=?, totp_last_step=NULL WHERE id=?', secret, user.id);
  assert.equal((await app.client().post('/api/auth/login', { email: 'tfa-krypto@test.de', password: PASSWORD, totp: codeAt(secret, 1) })).status, 200);
  await db.run(`UPDATE companies SET smtp_pass='smtp-alt', stripe_secret='sk_test_alt', stripe_webhook_secret='whsec_alt' WHERE id=?`, company.id);

  // … und wird beim Start verschlüsselt – nur mit ausdrücklich gesetztem BELEGBAUM_SECRET
  const { sealLegacySecrets } = require('../../src/securityChecks');
  assert.equal(await sealLegacySecrets({}), 0, 'ohne eigenes Secret keine Umschlüsselung mit dem Entwicklungs-Schlüssel');
  assert.ok((await sealLegacySecrets({ BELEGBAUM_SECRET: 'gesetzt' })) >= 4);
  const u = await db.get('SELECT totp_secret FROM users WHERE id=?', user.id);
  assert.equal(openText(u.totp_secret), secret);
  const row = await db.get('SELECT smtp_pass, stripe_secret, stripe_webhook_secret FROM companies WHERE id=?', company.id);
  for (const f of ['smtp_pass', 'stripe_secret', 'stripe_webhook_secret']) assert.ok(isSealed(row[f]), `${f} verschlüsselt`);
  assert.equal(openText(row.smtp_pass), 'smtp-alt');

  // Alt-Stripe wird vor der Test-/Live-Erkennung entschlüsselt
  const gateways = (await owner.get('/api/gateways')).data.data;
  const stripe = gateways.find((g) => g.gateway === 'stripe' || g.id === 'stripe');
  assert.ok(stripe, 'Stripe-Eintrag vorhanden');
  assert.ok(JSON.stringify(stripe).includes('"test_mode":true'), 'sk_test erkannt');
  assert.ok(!JSON.stringify(gateways).includes('sk_test_alt'), 'Secret wird nicht ausgeliefert');
});

test('3.11: Archivinhalte nur mit Leserecht auf die Belegart, Teamliste ohne E-Mails für Mitglieder', opts, async () => {
  const k = (await owner.post('/api/clients', { name: 'Archivkunde' })).data.data;
  const inv = (await owner.post('/api/invoices', { client_id: k.id, items: [item] })).data.data;
  const { user } = await seedUser({ email: 'pruefer@test.de', companyId: company.id, role: 'member' });
  assert.equal((await owner.put(`/api/companies/users/${user.id}`, { role: 'member', permissions: { invoices: 'none' } })).status, 200);
  const m = app.client();
  await m.login('pruefer@test.de');

  assert.equal((await owner.get(`/api/audit/archive/invoice/${inv.id}/1`)).status, 200, 'Owner sieht den Inhalt');
  assert.equal((await m.get(`/api/audit/archive/invoice/${inv.id}/1`)).status, 403);
  assert.equal((await m.get(`/api/audit/archive/invoice/${inv.id}/1/pdf`)).status, 403);
  assert.equal((await m.get(`/api/audit/archive/invoice/${inv.id}`)).status, 403);
  assert.equal((await m.get('/api/audit/archive?entity=invoice')).status, 403);
  const list = (await m.get('/api/audit/archive')).data.data;
  assert.ok(list.length > 0 && list.every((r) => r.entity !== 'invoice'), 'Liste ohne Rechnungen');
  const exp = (await m.get('/api/audit/export')).data;
  assert.ok(exp.archive.every((r) => r.entity !== 'invoice'));
  assert.deepEqual(exp.archive_omitted, ['invoice']);
  assert.equal((await m.get('/api/audit/verify')).status, 200, 'Protokoll/Kette bleiben lesbar');

  const team = (await m.get('/api/companies/users')).data.data;
  assert.ok(team.length >= 2);
  for (const u of team) {
    assert.equal(u.email, undefined, 'keine E-Mail für Mitglieder');
    assert.equal(u.permissions, undefined);
  }
  assert.ok((await owner.get('/api/companies/users')).data.data.every((u) => u.email), 'Owner sieht E-Mails');
});

test('3.13: Bankabgleich mit Periodensperre, Protokoll und ohne Doppelbuchung; Sperre-Änderung protokolliert', opts, async () => {
  const k = (await owner.post('/api/clients', { name: 'Zahler AG' })).data.data;
  const inv = (await owner.post('/api/invoices', { client_id: k.id, items: [item] })).data.data;
  await owner.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });
  const csv = `Buchungstag;Betrag;Name;Verwendungszweck\n05.01.2021;119,00;Zahler AG;${inv.number}\n${day(0)};119,00;Zahler AG;${inv.number}`;
  assert.equal((await owner.post('/api/banks/import', { csv })).status, 201);
  const txns = (await owner.get('/api/banks')).data.data;
  const old = txns.find((t) => String(t.booking_date).startsWith('2021'));
  const current = txns.find((t) => !String(t.booking_date).startsWith('2021'));

  assert.equal((await owner.put('/api/settings/company', { lock_date: '2021-12-31', lock_note: 'Jahresabschluss' })).status, 200);
  const lockLog = await db.get("SELECT message FROM activity_log WHERE company_id=? AND action='lock_date' ORDER BY id DESC LIMIT 1", company.id);
  assert.match(lockLog.message, /keine → 2021-12-31 \(Jahresabschluss\)/);

  assert.equal((await owner.post(`/api/banks/${old.id}/match`, { invoice_id: inv.id })).status, 423, 'gesperrte Periode');
  const auto = (await owner.post('/api/banks/auto-match')).data.data;
  assert.equal(auto.matched_count, 1, 'nur der Umsatz im offenen Zeitraum');
  assert.deepEqual(auto.skipped.map((s) => s.transaction_id), [old.id], 'gesperrter Umsatz übersprungen, Lauf bricht nicht ab');
  assert.equal((await owner.post(`/api/banks/${current.id}/match`, { invoice_id: inv.id })).status, 409, 'keine Doppelbuchung');

  const payments = (await owner.get(`/api/invoices/${inv.id}`)).data.data.payments;
  assert.equal(payments.length, 1);
  const payLog = await db.get("SELECT message FROM activity_log WHERE company_id=? AND entity='payment' AND entity_id=?", company.id, payments[0].id);
  assert.match(payLog.message, /per Bankabgleich auf Rechnung/);
  const snap = await db.get("SELECT status FROM archive_documents WHERE entity='invoice' AND entity_id=? ORDER BY version DESC LIMIT 1", inv.id);
  assert.equal(snap.status, 'paid', 'GoBD-Snapshot nach der Zahlung');

  assert.equal((await owner.put('/api/settings/company', { lock_date: '', lock_reason: 'Test: Sperre zurücknehmen' })).status, 200);
  const unlock = await db.get("SELECT message FROM activity_log WHERE company_id=? AND action='lock_date' ORDER BY id DESC LIMIT 1", company.id);
  assert.match(unlock.message, /2021-12-31 → keine/, 'auch das Zurücknehmen wird protokolliert');
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('Periodensperre nur vorwärts: Korrektur nur Eigentümer binnen 24 h mit Grund, danach festgeschrieben', opts, async () => {
  const { user } = await seedUser({ email: 'sperre-admin@test.de', companyId: company.id, role: 'admin' });
  assert.ok(user.id);
  const admin = app.client();
  await admin.login('sperre-admin@test.de');
  const put = (c, body) => c.put('/api/settings/company', body);

  assert.equal((await put(admin, { lock_date: '2022-12-31' })).status, 200, 'vorwärts darf auch der Administrator');
  assert.equal((await put(admin, { lock_date: '2022-06-30', lock_reason: 'x' })).status, 403, 'zurück nur der Eigentümer');
  const token = (await owner.post('/api/api-tokens', { password: 'geheim123',  name: 'Sperre' })).data.data.token;
  const api = app.client();
  api.headers.Authorization = `Bearer ${token}`;
  assert.equal((await put(api, { lock_date: '', lock_reason: 'x' })).status, 403, 'nicht per API-Token');
  const noReason = await put(owner, { lock_date: '2022-06-30' });
  assert.equal(noReason.status, 400);
  assert.match(noReason.data.error, /Grund/);
  assert.equal((await put(owner, { lock_date: '2022-06-30', lock_reason: 'Tippfehler' })).status, 200);
  const log = await db.get("SELECT message FROM activity_log WHERE company_id=? AND action='lock_date' ORDER BY id DESC LIMIT 1", company.id);
  assert.match(log.message, /2022-12-31 → 2022-06-30 – Korrektur binnen 24 h: Tippfehler/);

  // Nach Ablauf des Fensters (hier simuliert) ist die Sperre festgeschrieben – nur noch vorwärts
  await db.run("UPDATE companies SET lock_date_set_at = now() - interval '25 hours' WHERE id=?", company.id);
  const late = await put(owner, { lock_date: '', lock_reason: 'zu spät' });
  assert.equal(late.status, 423);
  assert.match(late.data.error, /festgeschrieben/);
  // Vorwärts geht weiter; eine Korrektur darf dann nicht hinter die festgeschriebene Sperre zurück
  assert.equal((await put(owner, { lock_date: '2023-12-31' })).status, 200);
  assert.equal((await put(owner, { lock_date: '2022-01-31', lock_reason: 'x' })).status, 423);
  assert.equal((await put(owner, { lock_date: '2022-06-30', lock_reason: 'doch nicht' })).status, 200, 'bis zur alten Grenze erlaubt');
  // Formular speichert unverändertes Datum ohne Grund (kein Fehler)
  assert.equal((await put(owner, { lock_date: '2022-06-30', name: 'Daten GmbH' })).status, 200);
  const row = await db.get('SELECT lock_date FROM companies WHERE id=?', company.id);
  assert.equal(String(row.lock_date).slice(0, 10), '2022-06-30');
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});
