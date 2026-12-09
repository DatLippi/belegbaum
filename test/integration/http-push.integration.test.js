'use strict';

/**
 * E2E für Push (ADR-0012): Geräteverwaltung nur mit App-Sitzung, Empfänger nach Sitzung/Mitgliedschaft/Leserecht/Ereignis,
 * die Auslöser (Zahlung, Angebot angenommen, überfällig mit Entdoppelung), tote Tokens, Push aus.
 * Die Übertragung zu Google ist durch eine Attrappe ersetzt; es geht nichts ins Netz.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const CREDENTIALS = JSON.stringify({ project_id: 'belegbaum-test', client_email: 'push@belegbaum-test.iam.gserviceaccount.com', private_key: privateKey });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const items = [{ description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 }];
const ALL_EVENTS = ['einvoice_received', 'invoice_overdue', 'payment_received', 'quote_accepted'];
/** Gerätetoken: gültiges Format (20+ Zeichen), je Gerät eindeutig. */
const tokenFor = (name) => `${name}:`.padEnd(30, 'x');

let app;
let db;
let push;
let utils;
let company;
let owner; // Cookie-Sitzung des Eigentümers
let clientId;
/** Von der Attrappe empfangene Nachrichten: { token, message }. */
let sent = [];
/** Tokens, die FCM als abgemeldet (404) bzw. mit Serverfehler (500) beantwortet. */
const dead = new Set();
const broken = new Set();

function fakeTransport() {
  return async (req) => {
    if (req.url === 'https://oauth2.googleapis.com/token') return { status: 200, json: { access_token: 'ya29.fake', expires_in: 3600 } };
    const { message } = JSON.parse(req.body);
    if (dead.has(message.token)) return { status: 404, json: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } };
    if (broken.has(message.token)) return { status: 500, json: { error: { status: 'INTERNAL' } } };
    sent.push({ token: message.token, message });
    return { status: 200, json: { name: 'ok' } };
  };
}

/** Anmeldung der App: Client mit Bearer-Header und das Refresh-Token. */
async function appLogin(email) {
  const res = await app.client().post('/api/auth/app/login', { email, password: PASSWORD, device_name: 'Testgerät' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const client = app.client();
  client.headers.Authorization = `Bearer ${res.data.access_token}`;
  return { client, refresh: res.data.refresh_token };
}

/** Gerät registrieren und das Ergebnis prüfen. */
async function register(session, name, extra = {}) {
  const res = await session.client.post('/api/devices', { fcm_token: tokenFor(name), ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.data;
}

const tokensSent = () => sent.map((s) => s.token).sort();
const reset = () => {
  sent = [];
  dead.clear();
  broken.clear();
};
/** Auf alle gestarteten Versände warten und die Tokens (sortiert) liefern. */
async function settled() {
  await push.idle();
  return tokensSent();
}

/** Rechnung für den Kunden anlegen. */
const newInvoice = async (extra = {}) => (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items, ...extra })).data.data;
const yesterday = () => utils.addDays(utils.businessToday(), -1);
const userId = (email) => `(SELECT id FROM users WHERE email='${email}')`;

let ownerApp; // App-Sitzung des Eigentümers
let accountant; // Mitglied mit Zahlungs-Leserecht
let noPayments; // Mitglied ohne Recht auf Zahlungen und Angebote
let stranger; // Eigentümer einer fremden Firma

test.before(async () => {
  if (!enabled) return;
  process.env.BELEGBAUM_FCM_CREDENTIALS = CREDENTIALS;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  db = testDb.db;
  push = require('../../src/push');
  utils = require('../../src/utils');
  push.reset();
  push.setTransport(fakeTransport());
  await testDb.reset();

  ({ company } = await seedUser({ email: 'push-owner@test.de', companyName: 'Push GmbH' }));
  await seedUser({ email: 'push-accountant@test.de', companyId: company.id, role: 'accountant' });
  await seedUser({ email: 'push-nopay@test.de', companyId: company.id, role: 'member' });
  await db.run(`UPDATE company_users SET permissions='{"payments":"none","quotes":"none"}'::jsonb WHERE company_id=? AND user_id=${userId('push-nopay@test.de')}`, company.id);
  await seedUser({ email: 'push-stranger@test.de', companyName: 'Fremde Push GmbH' });

  owner = app.client();
  await owner.login('push-owner@test.de');
  clientId = (await owner.post('/api/clients', { name: 'Kunde Push' })).data.data.id;

  ownerApp = await appLogin('push-owner@test.de');
  accountant = await appLogin('push-accountant@test.de');
  noPayments = await appLogin('push-nopay@test.de');
  stranger = await appLogin('push-stranger@test.de');
});

test.after(async () => {
  if (push) {
    push.setTransport(null);
    delete process.env.BELEGBAUM_FCM_CREDENTIALS;
    push.reset();
  }
  if (app) await app.close();
});

test.beforeEach(() => {
  if (enabled) reset();
});

test('Gerät registrieren: ohne Token in der Antwort, in der Liste der Sitzung, ungültige Angaben 400', opts, async () => {
  const device = await register(ownerApp, 'owner-phone');
  assert.equal(device.platform, 'android');
  assert.deepEqual([...device.events].sort(), ALL_EVENTS);
  assert.equal(JSON.stringify(device).includes('xxx'), false, 'Das Gerätetoken kommt nie zurück');

  const list = await ownerApp.client.get('/api/devices');
  assert.deepEqual(list.data.data.map((d) => d.id), [device.id]);
  assert.equal(JSON.stringify(list.data).includes('owner-phone'), false);

  for (const bad of [{ fcm_token: 'kurz' }, { fcm_token: `${'x'.repeat(30)} mit Leerzeichen` }, { fcm_token: 42 }, {}]) {
    assert.equal((await ownerApp.client.post('/api/devices', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await ownerApp.client.post('/api/devices', { fcm_token: tokenFor('x1'), events: ['gibt_es_nicht'] })).status, 400);
  assert.equal((await ownerApp.client.post('/api/devices', { fcm_token: tokenFor('x2'), events: 'payment_received' })).status, 400);
  assert.equal((await ownerApp.client.post('/api/devices', { fcm_token: tokenFor('x3'), locale: 'fr' })).status, 400);
  assert.equal((await ownerApp.client.post('/api/devices', { fcm_token: tokenFor('x4'), platform: 'windows' })).status, 400);
  assert.equal((await db.get(`SELECT COUNT(*)::int AS n FROM push_devices WHERE user_id=${userId('push-owner@test.de')}`)).n, 1, 'fehlerhafte Anfragen legen nichts an');
});

test('Nur mit App-Sitzung: Browser-Sitzung und API-Token werden abgewiesen', opts, async () => {
  assert.equal((await owner.post('/api/devices', { fcm_token: tokenFor('browser') })).status, 403);
  assert.equal((await owner.get('/api/devices')).status, 403);

  const created = await owner.post('/api/api-tokens', { password: PASSWORD, name: 'Push-Test', scopes: 'full' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const viaToken = app.client();
  viaToken.headers.Authorization = `Bearer ${created.data.data.token}`;
  assert.equal((await viaToken.post('/api/devices', { fcm_token: tokenFor('apitoken') })).status, 403);
  assert.equal((await app.client().post('/api/devices', { fcm_token: tokenFor('anon') })).status, 401);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE fcm_token IN (?,?,?)', tokenFor('browser'), tokenFor('apitoken'), tokenFor('anon'))).n, 0);
});

test('Neues Token der Sitzung ersetzt das alte; dasselbe Token bei einem anderen Konto wechselt den Besitzer', opts, async () => {
  const first = await register(accountant, 'acc-old');
  const second = await register(accountant, 'acc-new');
  assert.notEqual(first.id, second.id);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE fcm_token=?', tokenFor('acc-old'))).n, 0, 'altes Token der Sitzung entfällt');

  // Dasselbe Gerät, anderes Konto: Die Zeile gehört danach dem neuen Konto, der Vorgänger bekommt nichts mehr
  await register(noPayments, 'acc-new');
  const owners = await db.all('SELECT u.email FROM push_devices d JOIN users u ON u.id=d.user_id WHERE d.fcm_token=?', tokenFor('acc-new'));
  assert.deepEqual(owners.map((o) => o.email), ['push-nopay@test.de']);
  assert.deepEqual((await accountant.client.get('/api/devices')).data.data, []);

  // Ausgangslage für die folgenden Tests: Buchhalter besitzt „acc-new“, das Mitglied ohne Rechte „nopay-phone“
  await register(accountant, 'acc-new');
  await register(noPayments, 'nopay-phone');
});

test('Ereignisse und Sprache ändern, abmelden – nur das eigene Gerät der eigenen Sitzung', opts, async () => {
  const mine = (await ownerApp.client.get('/api/devices')).data.data[0];

  const changed = await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ['quote_accepted'], locale: 'en' });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.deepEqual(changed.data.data.events, ['quote_accepted']);
  assert.equal(changed.data.data.locale, 'en');
  assert.equal((await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ['kaputt'] })).status, 400);
  assert.deepEqual((await ownerApp.client.get('/api/devices')).data.data[0].events, ['quote_accepted'], 'ungültige Änderung wirkt nicht');

  // Fremde Sitzung: weder ändern noch löschen (404, nicht 403 – die ID verrät nichts)
  assert.equal((await accountant.client.put(`/api/devices/${mine.id}`, { events: [] })).status, 404);
  assert.equal((await stranger.client.del(`/api/devices/${mine.id}`)).status, 404);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE id=?', mine.id)).n, 1);

  await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ALL_EVENTS, locale: 'de' });
  const temp = await register(stranger, 'stranger-phone');
  assert.equal((await stranger.client.del(`/api/devices/${temp.id}`)).status, 200);
  assert.equal((await stranger.client.del(`/api/devices/${temp.id}`)).status, 404);
  await register(stranger, 'stranger-phone');
});

test('Zahlung gebucht: Push nur an Geräte aktiver Sitzungen von Mitgliedern mit Leserecht auf Zahlungen', opts, async () => {
  const invoice = await newInvoice();

  const paid = await owner.post('/api/payments', { client_id: clientId, invoice_id: invoice.id, amount: 50 });
  assert.equal(paid.status, 201, JSON.stringify(paid.data));

  const tokens = await settled();
  assert.deepEqual(tokens, [tokenFor('acc-new'), tokenFor('owner-phone')].sort(), 'Eigentümer und Buchhalter; weder das Mitglied ohne Recht noch die fremde Firma');
  const message = sent.find((s) => s.token === tokenFor('acc-new')).message;
  assert.deepEqual(message.data, { event: 'payment_received', company_id: String(company.id), entity: 'invoice', id: String(invoice.id) });
  assert.equal(message.notification.title, 'Zahlung eingegangen');
  assert.doesNotMatch(JSON.stringify(message), /50|Kunde Push|Beratung|RE-/, 'weder Betrag noch Name noch Belegnummer');
});

test('Am Gerät ausgeschaltetes Ereignis: kein Push', opts, async () => {
  const mine = (await ownerApp.client.get('/api/devices')).data.data[0];
  await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ['quote_accepted'] });
  try {
    await owner.post('/api/payments', { client_id: clientId, invoice_id: (await newInvoice()).id, amount: 10 });
    assert.deepEqual(await settled(), [tokenFor('acc-new')], 'am Gerät des Eigentümers ist „Zahlung“ aus');
  } finally {
    await ownerApp.client.put(`/api/devices/${mine.id}`, { events: ALL_EVENTS });
  }
});

test('Beendete Sitzung (Abmelden) bekommt nichts mehr', opts, async () => {
  const out = await app.client().post('/api/auth/app/logout', { refresh_token: accountant.refresh });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  try {
    await owner.post('/api/payments', { client_id: clientId, invoice_id: (await newInvoice()).id, amount: 10 });
    assert.deepEqual(await settled(), [tokenFor('owner-phone')]);
  } finally {
    accountant = await appLogin('push-accountant@test.de');
    await register(accountant, 'acc-new');
  }
});

test('Entfernte Mitgliedschaft und entzogenes Recht wirken sofort, obwohl die Sitzung weiterlebt', opts, async () => {
  const who = userId('push-accountant@test.de');
  const row = await db.get(`SELECT role FROM company_users WHERE company_id=? AND user_id=${who}`, company.id);

  // Recht auf Zahlungen entziehen
  await db.run(`UPDATE company_users SET permissions='{"payments":"none"}'::jsonb WHERE company_id=? AND user_id=${who}`, company.id);
  await push.notify(company.id, 'payment_received', { entity: 'invoice', id: 1 });
  assert.deepEqual(tokensSent(), [tokenFor('owner-phone')], 'ohne Zahlungsrecht kein Push');
  await db.run(`UPDATE company_users SET permissions=NULL WHERE company_id=? AND user_id=${who}`, company.id);

  // Mitgliedschaft entfernen
  reset();
  await db.run(`DELETE FROM company_users WHERE company_id=? AND user_id=${who}`, company.id);
  try {
    await push.notify(company.id, 'payment_received', { entity: 'invoice', id: 1 });
    assert.deepEqual(tokensSent(), [tokenFor('owner-phone')], 'ohne Mitgliedschaft kein Push');
  } finally {
    await db.run(`INSERT INTO company_users (company_id, user_id, role) VALUES (?, ${who}, ?)`, company.id, row.role);
  }
});

test('Angebot angenommen: Push an Mitglieder mit Leserecht auf Angebote', opts, async () => {
  const quote = (await owner.post('/api/quotes', { client_id: clientId, items })).data.data;
  const accepted = await owner.post(`/api/quotes/${quote.id}/accept-onsite`, { signer_name: 'Erika Muster', signature_data: PNG });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));

  assert.deepEqual(await settled(), [tokenFor('acc-new'), tokenFor('owner-phone')].sort(), 'das Mitglied ohne Angebotsrecht fehlt');
  assert.deepEqual(sent[0].message.data, { event: 'quote_accepted', company_id: String(company.id), entity: 'quote', id: String(quote.id) });
});

test('Überfällig: höchstens einmal je Rechnung, eine Rechnung mit Verweis, mehrere als Liste', opts, async () => {
  await db.run(`UPDATE invoices SET status='paid', balance=0 WHERE company_id=? AND due_date < ?::date`, company.id, utils.businessToday());
  await db.run('DELETE FROM push_sent WHERE company_id=?', company.id);

  const one = await newInvoice({ due_date: yesterday() });
  await newInvoice({ due_date: utils.addDays(utils.businessToday(), 5) }); // nicht fällig
  await newInvoice({ due_date: yesterday(), status: 'draft' }); // Entwurf zählt nicht

  assert.equal(await push.notifyOverdue(company), 1);
  assert.deepEqual(await settled(), [tokenFor('acc-new'), tokenFor('nopay-phone'), tokenFor('owner-phone')].sort(), 'Rechnungen darf auch das Mitglied ohne Zahlungs- und Angebotsrecht lesen');
  assert.deepEqual(sent[0].message.data, { event: 'invoice_overdue', company_id: String(company.id), entity: 'invoice', id: String(one.id) });

  reset();
  assert.equal(await push.notifyOverdue(company), 0, 'zweiter Lauf: nichts Neues');
  assert.deepEqual(await settled(), []);

  await newInvoice({ due_date: yesterday() });
  await newInvoice({ due_date: yesterday() });
  assert.equal(await push.notifyOverdue(company), 2);
  await push.idle();
  assert.deepEqual(sent[0].message.data, { event: 'invoice_overdue', company_id: String(company.id), entity: 'invoices' });
});

test('Überfällig: parallele Läufe melden dieselbe Rechnung nur einmal', opts, async () => {
  await db.run(`UPDATE invoices SET status='paid', balance=0 WHERE company_id=? AND due_date < ?::date`, company.id, utils.businessToday());
  const inv = await newInvoice({ due_date: yesterday() });
  const results = await Promise.all([push.notifyOverdue(company), push.notifyOverdue(company), push.notifyOverdue(company)]);
  assert.equal(results.reduce((a, b) => a + b, 0), 1, 'genau ein Lauf beansprucht die Rechnung');
  await push.idle();
  assert.equal(sent.filter((s) => s.token === tokenFor('owner-phone')).length, 1);
  assert.equal(Number(sent[0].message.data.id), inv.id);
});

test('Totes Token wird gelöscht, ein Serverfehler bei einem Gerät hindert die anderen nicht', opts, async () => {
  dead.add(tokenFor('acc-new'));
  const result = await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.deepEqual(result, { sent: 1, removed: 1, failed: 0 });
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE fcm_token=?', tokenFor('acc-new'))).n, 0);

  reset();
  broken.add(tokenFor('owner-phone'));
  await register(accountant, 'acc-again');
  const second = await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.deepEqual(second, { sent: 1, removed: 0, failed: 1 });
  assert.deepEqual(tokensSent(), [tokenFor('acc-again')]);
  assert.equal((await db.get('SELECT COUNT(*)::int AS n FROM push_devices WHERE fcm_token=?', tokenFor('owner-phone'))).n, 1, 'bei einem Serverfehler bleibt das Gerät registriert');
});

test('Sitzung mit veralteter Token-Version oder abgelaufener Gültigkeit bekommt nichts', opts, async () => {
  const ownerRow = await db.get(`SELECT id FROM users WHERE email='push-owner@test.de'`);
  // Passwortwechsel o. Ä.: token_version des Benutzers steigt, die Sitzung gilt nicht mehr
  await db.run('UPDATE users SET token_version = token_version + 1 WHERE id=?', ownerRow.id);
  try {
    await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
    assert.ok(!tokensSent().includes(tokenFor('owner-phone')), 'veraltete Token-Version');
  } finally {
    await db.run('UPDATE users SET token_version = token_version - 1 WHERE id=?', ownerRow.id);
  }

  reset();
  const session = await db.get('SELECT app_session_id AS id FROM push_devices WHERE fcm_token=?', tokenFor('owner-phone'));
  await db.run(`UPDATE app_sessions SET expires_at = now() - interval '1 hour' WHERE id=?`, session.id);
  try {
    await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
    assert.ok(!tokensSent().includes(tokenFor('owner-phone')), 'abgelaufene Sitzung');
  } finally {
    await db.run(`UPDATE app_sessions SET expires_at = now() + interval '30 days' WHERE id=?`, session.id);
  }

  reset();
  await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.ok(tokensSent().includes(tokenFor('owner-phone')), 'danach wieder gültig');
});

test('Altdaten-Eigentümer (Firma ohne Mitgliedszeilen) bekommt Push, sobald die Firma Mitglieder hat nur noch mit eigener Zeile', opts, async () => {
  const { company: legacy } = await seedUser({ email: 'push-legacy@test.de', companyName: 'Altdaten GmbH' });
  const legacyApp = await appLogin('push-legacy@test.de');
  await register(legacyApp, 'legacy-phone');
  await db.run('DELETE FROM company_users WHERE company_id=?', legacy.id);

  await push.notify(legacy.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.deepEqual(tokensSent(), [tokenFor('legacy-phone')], 'ohne Mitgliedszeilen gilt der Eigentümer der Firma als owner');

  reset();
  await seedUser({ email: 'push-legacy-member@test.de', companyId: legacy.id, role: 'member' });
  await push.notify(legacy.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.deepEqual(tokensSent(), [], 'sobald es Mitglieder gibt, braucht auch der Eigentümer eine eigene Zeile');
});

test('Viele Fehler in einem Versand: Abbruch nach wenigen Versuchen, ein einziges Fehlerereignis', opts, async () => {
  const emails = [];
  for (let i = 0; i < 12; i += 1) {
    const email = `push-bulk-${i}@test.de`;
    await seedUser({ email, companyId: company.id, role: 'accountant' });
    await register(await appLogin(email), `bulk-${i}`);
    broken.add(tokenFor(`bulk-${i}`));
    emails.push(email);
  }
  const before = (await db.get('SELECT COUNT(*)::int AS n FROM error_events')).n;
  const result = await push.notify(company.id, 'quote_accepted', { entity: 'quote', id: 1 });
  assert.ok(result.failed >= 12, JSON.stringify(result));
  const after = (await db.get('SELECT COUNT(*)::int AS n FROM error_events')).n;
  assert.ok(after - before <= 1, 'höchstens ein Fehlerereignis je Versand');
  await db.run('DELETE FROM users WHERE email = ANY(?)', [emails]);
});

test('Ohne FCM-Zugang: Registrierung klappt, aber es wird nichts gesendet und nichts schlägt fehl', opts, async () => {
  delete process.env.BELEGBAUM_FCM_CREDENTIALS;
  push.reset();
  push.setTransport(fakeTransport());
  try {
    assert.equal(push.isEnabled(), false);
    await register(ownerApp, 'owner-phone');
    const paid = await owner.post('/api/payments', { client_id: clientId, invoice_id: (await newInvoice()).id, amount: 5 });
    assert.equal(paid.status, 201);
    assert.deepEqual(await settled(), []);
    assert.equal(await push.notifyOverdue(company), 0);
  } finally {
    process.env.BELEGBAUM_FCM_CREDENTIALS = CREDENTIALS;
    push.reset();
    push.setTransport(fakeTransport());
  }
});

test('Bereinigung: alte Einträge der Entdoppelung werden entfernt, junge bleiben', opts, async () => {
  // db.run hängt bei INSERT ein RETURNING id an; push_sent hat keine ID-Spalte
  await db.all(`INSERT INTO push_sent (company_id, event, entity_id, sent_at) VALUES (?, 'invoice_overdue', 900001, now() - interval '500 days') RETURNING entity_id`, company.id);
  await db.all(`INSERT INTO push_sent (company_id, event, entity_id, sent_at) VALUES (?, 'invoice_overdue', 900002, now() - interval '10 days') RETURNING entity_id`, company.id);
  assert.ok((await push.purgeSent()) >= 1);
  const left = await db.all('SELECT entity_id FROM push_sent WHERE entity_id IN (900001, 900002) ORDER BY entity_id');
  assert.deepEqual(left.map((r) => r.entity_id), [900002]);
});
