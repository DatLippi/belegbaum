'use strict';

/**
 * E2E: Unterschrift vor Ort (POST /api/quotes/:id/accept-onsite) – Annahme über acceptQuote() mit Mitarbeiter als
 * Erfasser, Einmaligkeit, Ablauf/Umwandlung, Periodensperre, Rechte (Rolle, Token), Mandantentrennung, Eingabeprüfung.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const items = [{ description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 }];
/** Kleinstes gültiges PNG (1×1 Pixel). */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const sign = (name = 'Erika Muster') => ({ signer_name: name, signature_data: PNG });

let app;
let db;
let owner;
let ownerUser;
let company;
let viewer;
let other;
let clientId;

const newQuote = async (extra = {}) => (await owner.post('/api/quotes', { client_id: clientId, items, ...extra })).data.data;
/** @param {any} [body] */
const accept = (client, quote, body = sign()) => client.post(`/api/quotes/${quote.id}/accept-onsite`, body);

/** Token über die Sitzung anlegen und einen Client zurückgeben, der ihn als Bearer nutzt. */
async function tokenClient(scopes) {
  const res = await owner.post('/api/api-tokens', { password: PASSWORD, name: 'Vor Ort', scopes });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const c = app.client();
  c.headers.Authorization = `Bearer ${res.data.data.token}`;
  return c;
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  db = testDb.db;
  await testDb.reset();
  ({ user: ownerUser, company } = await seedUser({ email: 'onsite-owner@test.de', name: 'Olga Owner', companyName: 'Onsite GmbH' }));
  await seedUser({ email: 'onsite-viewer@test.de', companyId: company.id, role: 'viewer' });
  await seedUser({ email: 'onsite-other@test.de', companyName: 'Fremde GmbH' });
  owner = app.client();
  await owner.login('onsite-owner@test.de');
  viewer = app.client();
  await viewer.login('onsite-viewer@test.de');
  other = app.client();
  await other.login('onsite-other@test.de');
  clientId = (await owner.post('/api/clients', { name: 'Kunde vor Ort' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('Annahme vor Ort: Status angenommen, Unterschrift mit Erfasser, Protokoll, Archiv, Kette ok', opts, async () => {
  const quote = await newQuote();
  const versionsBefore = (await owner.get(`/api/audit/archive/quote/${quote.id}`)).data.data.length;

  const res = await accept(owner, quote);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.data.id, quote.id);
  assert.equal(res.data.data.status, 'approved');
  assert.equal((await owner.get(`/api/quotes/${quote.id}`)).data.data.status, 'approved');

  const sigs = await db.all("SELECT * FROM signatures WHERE entity='quote' AND entity_id=?", quote.id);
  assert.equal(sigs.length, 1);
  assert.equal(sigs[0].company_id, company.id);
  assert.equal(sigs[0].signer_name, 'Erika Muster');
  assert.equal(sigs[0].signature_data, PNG);
  assert.equal(sigs[0].source, 'onsite');
  assert.equal(sigs[0].recorded_by_user_id, ownerUser.id);

  const logRow = await db.get("SELECT * FROM activity_log WHERE entity='quote' AND entity_id=? AND action='signed_onsite'", quote.id);
  assert.ok(logRow, 'Protokolleintrag vorhanden');
  assert.equal(logRow.user_id, ownerUser.id, 'Mitarbeiter im Protokoll');
  assert.match(logRow.message, /vor Ort angenommen von Erika Muster \(erfasst von Olga Owner\)/);

  const versionsAfter = (await owner.get(`/api/audit/archive/quote/${quote.id}`)).data.data.length;
  assert.equal(versionsAfter, versionsBefore + 1, 'neue GoBD-Archivversion');

  const verify = (await owner.get('/api/audit/verify?deep=1')).data.data;
  assert.equal(verify.ok, true, JSON.stringify(verify));
});

test('Entwurf und versendetes Angebot sind annehmbar, Name wird getrimmt', opts, async () => {
  const sent = await newQuote();
  await owner.post(`/api/quotes/${sent.id}/status`, { status: 'sent' });
  assert.equal((await accept(owner, sent, sign('  Max Kunde  '))).status, 200);
  const sig = await db.get("SELECT signer_name FROM signatures WHERE entity='quote' AND entity_id=?", sent.id);
  assert.equal(sig.signer_name, 'Max Kunde');
});

test('Doppelte Annahme: zweiter Aufruf scheitert, keine zweite Unterschrift', opts, async () => {
  const quote = await newQuote();
  assert.equal((await accept(owner, quote)).status, 200);
  const again = await accept(owner, quote);
  assert.equal(again.status, 400);
  assert.match(again.data.error, /bereits angenommen/);
  const n = await db.get("SELECT COUNT(*)::int AS n FROM signatures WHERE entity='quote' AND entity_id=?", quote.id);
  assert.equal(n.n, 1);
});

test('Abgelaufenes, umgewandeltes und als abgelaufen markiertes Angebot lässt sich nicht annehmen', opts, async () => {
  const expired = await newQuote({ valid_until: '2020-01-01' });
  const r1 = await accept(owner, expired);
  assert.equal(r1.status, 400);
  assert.match(r1.data.error, /abgelaufen/);

  const converted = await newQuote();
  assert.equal((await owner.post(`/api/quotes/${converted.id}/convert`, {})).status, 200);
  const r2 = await accept(owner, converted);
  assert.equal(r2.status, 400);
  assert.match(r2.data.error, /umgewandelt/);

  const marked = await newQuote();
  await owner.post(`/api/quotes/${marked.id}/status`, { status: 'expired' });
  assert.equal((await accept(owner, marked)).status, 400);

  const n = await db.get(
    "SELECT COUNT(*)::int AS n FROM signatures WHERE entity='quote' AND entity_id IN (?,?,?)",
    expired.id,
    converted.id,
    marked.id
  );
  assert.equal(n.n, 0, 'keine Unterschrift gespeichert');
});

test('Periodensperre: Angebotsdatum im gesperrten Zeitraum → 423', opts, async () => {
  const quote = await newQuote();
  await db.run("UPDATE companies SET lock_date='2999-12-31' WHERE id=?", company.id);
  try {
    assert.equal((await accept(owner, quote)).status, 423);
  } finally {
    await db.run('UPDATE companies SET lock_date=NULL WHERE id=?', company.id);
  }
  assert.equal((await owner.get(`/api/quotes/${quote.id}`)).data.data.status, 'draft');
});

test('Fremde Firma und unbekannte ID: 404', opts, async () => {
  const quote = await newQuote();
  assert.equal((await accept(other, quote)).status, 404);
  assert.equal((await owner.post('/api/quotes/999999999/accept-onsite', sign())).status, 404);
  assert.equal((await owner.get(`/api/quotes/${quote.id}`)).data.data.status, 'draft');
});

test('Rechte: nur mit Schreibrecht auf Angebote (Rolle viewer, Token nur lesend → 403)', opts, async () => {
  const quote = await newQuote();
  assert.equal((await accept(viewer, quote)).status, 403, 'viewer');
  assert.equal((await accept(await tokenClient('read'), quote)).status, 403, 'Token „read“');
  assert.equal((await accept(await tokenClient({ quotes: 'read', invoices: 'write' }), quote)).status, 403, 'Token nur Lesen auf Angebote');
  assert.equal((await accept(app.client(), quote)).status, 401, 'ohne Anmeldung');
  assert.equal((await owner.get(`/api/quotes/${quote.id}`)).data.data.status, 'draft', 'nichts geändert');
});

test('Bearer-Token mit Schreibrecht auf Angebote darf, Erfasser ist der Token-Ersteller', opts, async () => {
  const quote = await newQuote();
  const res = await accept(await tokenClient({ quotes: 'write' }), quote);
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.data.status, 'approved');
  const sig = await db.get("SELECT recorded_by_user_id, source FROM signatures WHERE entity='quote' AND entity_id=?", quote.id);
  assert.equal(sig.recorded_by_user_id, ownerUser.id);
  assert.equal(sig.source, 'onsite');
});

test('Eingabe: Name und PNG-Unterschrift Pflicht, Größe begrenzt → 400, Angebot bleibt offen', opts, async () => {
  const quote = await newQuote();
  /** @type {Array<[any, RegExp]>} */
  const bad = [
    [{ signature_data: PNG }, /Name des Unterzeichners ist erforderlich/],
    [{ signer_name: '   ', signature_data: PNG }, /Name des Unterzeichners ist erforderlich/],
    [{ signer_name: 42, signature_data: PNG }, /Name des Unterzeichners ist erforderlich/],
    [{ signer_name: 'x'.repeat(201), signature_data: PNG }, /zu lang/],
    [{ signer_name: 'Erika' }, /Unterschrift ist erforderlich/],
    [{ signer_name: 'Erika', signature_data: '' }, /Unterschrift ist erforderlich/],
    [{ signer_name: 'Erika', signature_data: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' }, /PNG-Bild/],
    [{ signer_name: 'Erika', signature_data: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }, /PNG-Bild/],
    [{ signer_name: 'Erika', signature_data: 'kein-bild' }, /PNG-Bild/],
    [{ signer_name: 'Erika', signature_data: 'data:image/png;base64,' + Buffer.from('GIF89a-kein-png').toString('base64') }, /PNG-Bild/],
    [{ signer_name: 'Erika', signature_data: 'data:image/png;base64,iVBORw0KGgo' + 'A'.repeat(200001) }, /zu groß/],
  ];
  for (const [body, pattern] of bad) {
    const res = await accept(owner, quote, body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.match(res.data.error, pattern);
  }
  assert.equal((await owner.post(`/api/quotes/${quote.id}/accept-onsite`, {})).status, 400, 'leerer Body');
  assert.equal((await owner.get(`/api/quotes/${quote.id}`)).data.data.status, 'draft');
  const n = await db.get("SELECT COUNT(*)::int AS n FROM signatures WHERE entity='quote' AND entity_id=?", quote.id);
  assert.equal(n.n, 0);
  // Danach mit gültiger Eingabe weiterhin möglich (kein Zustand verbraucht)
  assert.equal((await accept(owner, quote)).status, 200);
});

test('Link und Portal laufen unverändert weiter (Quelle „online“, kein Erfasser)', opts, async () => {
  const quote = await newQuote();
  await owner.post(`/api/quotes/${quote.id}/status`, { status: 'sent' });
  const token = (await owner.get(`/api/quotes/${quote.id}`)).data.data.public_token;
  const res = await app.client().post(`/api/public/quote/${token}/approve`, { signer_name: 'Online Kunde', signature_data: PNG });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const sig = await db.get("SELECT source, recorded_by_user_id, signer_name FROM signatures WHERE entity='quote' AND entity_id=?", quote.id);
  assert.equal(sig.source, 'online');
  assert.equal(sig.recorded_by_user_id, null);
  assert.equal(sig.signer_name, 'Online Kunde');
  const logRow = await db.get("SELECT user_id FROM activity_log WHERE entity='quote' AND entity_id=? AND action='approved'", quote.id);
  assert.equal(logRow.user_id, null);
});
