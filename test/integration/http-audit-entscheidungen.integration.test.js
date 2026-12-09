'use strict';

/**
 * E2E: Sicherheitsentscheidungen – ausgestellte Rechnungen nicht löschbar (GoBD), Abmelden widerruft die
 * Sitzung serverseitig (Verwaltung und Portal), Registrierung mit Mail-Bestätigung ohne Konto-Enumeration.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const PORTAL_PW = 'Portal-Kennwort-2026';
const item = { description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 };

let app;
let owner;
let client;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'chef@entscheid.de', companyName: 'Entscheid GmbH' });
  owner = app.client();
  await owner.login('chef@entscheid.de');
  client = (await owner.post('/api/clients', { name: 'Kunde', email: 'kunde@entscheid.de' })).data.data;
});

test.after(async () => {
  delete process.env.BELEGBAUM_REGISTRATION_VERIFY;
  if (app) await app.close();
});

/** Zweiter Client mit denselben Cookies (alte Sitzung nach dem Abmelden wiederverwenden). */
function cloneClient(c) {
  const copy = app.client();
  for (const [k, v] of c.cookies) copy.cookies.set(k, v);
  return copy;
}

test('Ausgestellte Rechnung: Löschen 409 (einzeln und Sammelaktion), Entwurf löschbar', opts, async () => {
  const sent = (await owner.post('/api/invoices', { client_id: client.id, items: [item] })).data.data;
  assert.equal((await owner.post(`/api/invoices/${sent.id}/status`, { status: 'sent' })).status, 200);
  assert.equal((await owner.del(`/api/invoices/${sent.id}`)).status, 409);
  const bulk = await owner.post('/api/invoices/bulk', { action: 'delete', ids: [sent.id] });
  assert.equal(bulk.data.data.failed, 1);
  assert.match(bulk.data.data.items[0].error, /stornieren/);
  assert.equal((await owner.get(`/api/invoices/${sent.id}`)).status, 200, 'Rechnung existiert weiter');

  const draft = (await owner.post('/api/invoices', { client_id: client.id, items: [item] })).data.data;
  assert.equal((await owner.del(`/api/invoices/${draft.id}`)).status, 200);
});

test('Abmelden widerruft die Sitzung serverseitig (Verwaltung)', opts, async () => {
  const c = app.client();
  await c.login('chef@entscheid.de');
  const stolen = cloneClient(c);
  assert.equal((await stolen.get('/api/auth/me')).status, 200);
  assert.equal((await c.post('/api/auth/logout')).status, 200);
  assert.equal((await stolen.get('/api/auth/me')).status, 401, 'alter Cookie nach Abmelden ungültig');
  assert.equal((await owner.get('/api/auth/me')).status, 200, 'andere Sitzungen bleiben aktiv');
});

test('Abmelden widerruft die Sitzung serverseitig (Portal)', opts, async () => {
  assert.equal((await owner.post(`/api/clients/${client.id}/portal`, { enabled: true, password: PORTAL_PW })).status, 200);
  const p = app.client();
  assert.equal((await p.post('/api/portal/login', { email: 'kunde@entscheid.de', password: PORTAL_PW })).status, 200);
  const stolen = cloneClient(p);
  assert.equal((await stolen.get('/api/portal/me')).status, 200);
  assert.equal((await p.post('/api/portal/logout')).status, 200);
  assert.equal((await stolen.get('/api/portal/me')).status, 401);
});

test('Registrierung mit Mail-Bestätigung: kein Login vor Bestätigung, gleiche Antwort für bekannte Adressen', opts, async () => {
  process.env.BELEGBAUM_REGISTRATION_VERIFY = '1';
  const mails = [];
  const orig = console.log;
  console.log = (line, ...rest) => {
    if (typeof line === 'string' && line.includes('Systemmail')) mails.push(JSON.parse(line));
    else orig(line, ...rest);
  };
  try {
    const c = app.client();
    const reg = await c.post('/api/auth/register', { email: 'Neu@Entscheid.de', password: 'Sehr-sicheres-Pw-77', name: 'Neu' });
    assert.equal(reg.status, 200);
    assert.equal(reg.data.verify_required, true);
    assert.equal(reg.data.user, undefined);
    assert.equal(c.cookies.size, 0, 'keine Sitzung vor Bestätigung');

    const known = await app.client().post('/api/auth/register', { email: 'chef@entscheid.de', password: 'Sehr-sicheres-Pw-77' });
    assert.equal(known.status, 200);
    assert.deepEqual(Object.keys(known.data).sort(), Object.keys(reg.data).sort(), 'gleiche Antwort → keine Enumeration');

    // Unbestätigt und falsch antworten gleich (keine Enumeration über den Login)
    const login = await app.client().post('/api/auth/login', { email: 'neu@entscheid.de', password: 'Sehr-sicheres-Pw-77' });
    const falsch = await app.client().post('/api/auth/login', { email: 'chef@entscheid.de', password: 'Sehr-sicheres-Pw-77' });
    assert.equal(login.status, 401);
    assert.deepEqual(login.data, falsch.data);

    const mail = mails.find((m) => m.to === 'neu@entscheid.de');
    assert.ok(mail, 'Bestätigungsmail');
    assert.ok(mails.some((m) => m.to === 'chef@entscheid.de' && /bereits/.test(m.subject)), 'Hinweis an bekannte Adresse');
    const token = /#\/verify\/([\w-]+)/.exec(mail.text)[1];

    const pw = 'Sehr-sicheres-Pw-77';
    assert.equal((await app.client().post('/api/auth/verify', { token: 'x'.repeat(40), password: pw })).status, 400);
    const ohne = await app.client().post('/api/auth/verify', { token });
    assert.equal(ohne.status, 400);
    assert.equal(ohne.data.password_required, true, 'Bestätigung nur mit Passwort');
    assert.equal((await app.client().post('/api/auth/verify', { token, password: 'Falsches-Passwort-99' })).status, 400);
    const v = app.client();
    assert.equal((await v.post('/api/auth/verify', { token, password: pw })).status, 200, 'falsches Passwort verbraucht den Link nicht');
    assert.equal((await v.get('/api/auth/me')).status, 200, 'nach Bestätigung angemeldet');
    assert.equal((await app.client().post('/api/auth/verify', { token, password: pw })).status, 400, 'Link nur einmal');
    await app.client().login('neu@entscheid.de', pw);

    // Vorab-Registrierung durch Dritte: Die echte Inhaberin registriert sich danach selbst; es gelten ihre Zugangsdaten,
    // der Link aus der fremden Registrierung ist entwertet und das fremde Passwort aktiviert nichts.
    mails.length = 0;
    await app.client().post('/api/auth/register', { email: 'opfer@entscheid.de', password: 'Angreifer-Pw-4711', company_name: 'Fremd GmbH' });
    const fremdToken = /#\/verify\/([\w-]+)/.exec(mails.find((m) => m.to === 'opfer@entscheid.de').text)[1];
    mails.length = 0;
    await app.client().post('/api/auth/register', { email: 'opfer@entscheid.de', password: 'Inhaberin-Pw-0815', company_name: 'Echt GmbH' });
    const eigenMail = mails.find((m) => m.to === 'opfer@entscheid.de');
    assert.ok(eigenMail && !/bereits/.test(eigenMail.subject), 'neuer Bestätigungslink statt „bereits registriert“');
    const eigenToken = /#\/verify\/([\w-]+)/.exec(eigenMail.text)[1];
    assert.equal((await app.client().post('/api/auth/verify', { token: fremdToken, password: 'Angreifer-Pw-4711' })).status, 400, 'alter Link entwertet');
    assert.equal((await app.client().post('/api/auth/verify', { token: eigenToken, password: 'Angreifer-Pw-4711' })).status, 400, 'fremdes Passwort aktiviert nichts');
    const opfer = app.client();
    assert.equal((await opfer.post('/api/auth/verify', { token: eigenToken, password: 'Inhaberin-Pw-0815' })).status, 200);
    assert.equal((await app.client().post('/api/auth/login', { email: 'opfer@entscheid.de', password: 'Angreifer-Pw-4711' })).status, 401);
    const firma = await opfer.get('/api/auth/me');
    assert.equal(firma.data.company.name, 'Echt GmbH');
  } finally {
    console.log = orig;
    delete process.env.BELEGBAUM_REGISTRATION_VERIFY;
  }
});
