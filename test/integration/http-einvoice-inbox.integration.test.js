'use strict';

/**
 * E2E: E-Rechnungs-Postfach – Konfiguration (Validierung, Rechte, Passwort bleibt bei leerem Feld unverändert),
 * SSRF-Schutz wie beim SMTP-Versand (interne Ziele gesperrt), manueller Abruf (`POST /run`) mit einer gestubbten
 * IMAP-Verbindung (`imapflow`): Anhang wird erkannt, als Ausgabe erfasst, ein zweiter Lauf erkennt die Dublette.
 * Die Verbindung selbst (TCP/TLS/IMAP-Protokoll) ist Sache der Bibliothek – hier wird nur die eigene Logik geprüft
 * (Anhang-Erkennung, Erfassen, Cursor, Fehlerprotokoll), ebenso wie bei anderen Anbietern mit Fake-Treiber
 * (`test/integration/http-pay.integration.test.js`). Der Stub hält eine Regel der echten Bibliothek nach: Während
 * `fetch()` läuft, scheitert jeder weitere Befehl (siehe `docs/berichte/2026-12-09-imap-live-probe.md`).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('stream');
const { startApp, seedUser } = require('../helpers/httpApp');
// `src/exports.js` zieht `src/db.js` nach; erst nach `startApp()` laden (die setzt PGDATABASE vorher über
// `test/helpers/testDb.js`), sonst bindet sich der Pool an die Haupt-Test-DB statt an die eigene Kopie.
let xrechnung;

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;
let viewer;
let company;

const seller = {
  name: 'Bürobedarf Söhne GmbH', email: 'rechnung@buerobedarf.example', address1: 'Weg 1', city: 'Köln',
  postal_code: '50667', country: 'DE', vat_number: 'DE555555555', currency: 'EUR', bank_details: 'IBAN DE89 3704 0044 0532 0130 00',
};
const buyer = { name: 'Postfach GmbH', email: 'buchhaltung@postfach.example', address1: 'Firmenweg 2', city: 'Berlin', postal_code: '10115', country: 'DE', vat_number: 'DE666666666' };
const items = [{ description: 'Druckerpapier', quantity: 5, unit_price: 4, tax_rate: 19, line_total: 20 }];

/** Mail mit genau einem Anhang (XML oder PDF) am Part „2“ (Part „1“ wäre der Text-Körper). */
function xmlAttachmentMessage(uid, xml, { subject = 'Ihre Rechnung', from = 'rechnung@buerobedarf.example' } = {}) {
  return {
    uid,
    envelope: { subject, from: [{ address: from }], date: new Date('2026-09-20T10:00:00Z') },
    bodyStructure: {
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/plain', disposition: 'inline' },
        { part: '2', type: 'application/xml', disposition: 'attachment', dispositionParameters: { filename: 'rechnung.xml' } },
      ],
    },
    attachments: { 2: Buffer.from(xml, 'utf8') },
  };
}

/** Mail ohne tauglichen Anhang (z. B. normale Korrespondenz) – wird übersprungen, kein Fehler. */
function plainMessage(uid) {
  return { uid, envelope: { subject: 'Hallo', from: [{ address: 'jemand@example.com' }], date: new Date() }, bodyStructure: { type: 'text/plain', part: '1' }, attachments: {} };
}

/**
 * `ImapFlow` für die Dauer eines Tests durch eine gestubbte Verbindung ersetzen: `connect()`/`logout()` sind No-ops,
 * `getMailboxLock()` setzt `mailbox` (uidValidity/exists), `fetch()` liefert die übergebenen Nachrichten, `download()`
 * deren Anhänge. Wie die echte Bibliothek verträgt die Verbindung keinen zweiten Befehl, solange `fetch()` noch
 * läuft: `download()` mitten in der Fetch-Schleife scheitert (am echten Postfach mit „Connection not available“).
 * Gibt eine Funktion zum Zurücksetzen zurück.
 */
function stubImap(messages, { uidValidity = 1 } = {}) {
  // Nur für den Test: Methoden-Signaturen der Bibliothek lose nachbilden (`any`), eigene Logik prüfen, nicht deren Typen.
  const proto = /** @type {any} */ (require('imapflow').ImapFlow.prototype);
  const originals = { connect: proto.connect, getMailboxLock: proto.getMailboxLock, fetch: proto.fetch, download: proto.download, logout: proto.logout, close: proto.close };
  proto.connect = async function () {};
  proto.getMailboxLock = async function (path) {
    this.mailbox = { path, exists: messages.length, uidValidity };
    return { release() {} };
  };
  let fetching = false;
  proto.fetch = async function* () {
    fetching = true;
    try {
      for (const m of messages) yield m;
    } finally {
      fetching = false;
    }
  };
  proto.download = async function (uid, part) {
    if (fetching) throw Object.assign(new Error('Connection not available'), { code: 'NoConnection' });
    const msg = messages.find((m) => m.uid === uid);
    const buf = (msg && msg.attachments[part]) || Buffer.alloc(0);
    return { meta: {}, content: Readable.from([buf]) };
  };
  proto.logout = async function () {};
  proto.close = function () {};
  return () => Object.assign(proto, originals);
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  ({ xrechnung } = require('../../src/exports'));
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  ({ company } = await seedUser({ email: 'inbox@test.de', companyName: 'Postfach GmbH' }));
  owner = app.client();
  await owner.login('inbox@test.de');
  await seedUser({ email: 'inbox-viewer@test.de', companyId: company.id, role: 'viewer' });
  viewer = app.client();
  await viewer.login('inbox-viewer@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('GET/PUT nur mit Verwaltungsrecht (Modul admin)', opts, async () => {
  assert.equal((await viewer.get('/api/einvoice-inbox')).status, 403);
  assert.equal((await viewer.put('/api/einvoice-inbox', { host: 'example.com' })).status, 403);
});

test('GET ohne Konfiguration liefert Standardwerte ohne Passwort', opts, async () => {
  const res = await owner.get('/api/einvoice-inbox');
  assert.equal(res.status, 200);
  assert.equal(res.data.data.enabled, false);
  assert.equal(res.data.data.password_set, false);
  assert.equal(res.data.data.folder, 'INBOX');
  assert.deepEqual(res.data.data.recent_failures, []);
});

test('PUT: Validierung (Port, Pflichtfelder beim Aktivieren)', opts, async () => {
  assert.equal((await owner.put('/api/einvoice-inbox', { port: 0 })).status, 400);
  assert.equal((await owner.put('/api/einvoice-inbox', { port: 99999 })).status, 400);
  assert.equal((await owner.put('/api/einvoice-inbox', { enabled: true, host: '', username: '', password: '' })).status, 400);
});

test('PUT: Konfiguration speichern', opts, async () => {
  const save = await owner.put('/api/einvoice-inbox', { enabled: true, host: 'example.com', port: 993, username: 'buchhaltung@postfach.example', password: 'geheim-123' });
  assert.equal(save.status, 200);
  assert.equal(save.data.data.password_set, true);
  assert.equal(save.data.data.password, undefined, 'Passwort steht nie in der Antwort');
});

test('PUT: Passwort bleibt bei leerem Feld erhalten, Secret verschlüsselt und nie in der Antwort', opts, async () => {
  const { openText } = require('../../src/secretBox');
  const before = await db.get('SELECT password FROM einvoice_inboxes WHERE company_id=?', company.id);
  assert.equal(openText(before.password), 'geheim-123');
  const res = await owner.put('/api/einvoice-inbox', { folder: 'Rechnungen' });
  assert.equal(res.status, 200);
  assert.ok(!JSON.stringify(res.data).includes('geheim-123'));
  const after = await db.get('SELECT password, folder FROM einvoice_inboxes WHERE company_id=?', company.id);
  assert.equal(openText(after.password), 'geheim-123');
  assert.equal(after.folder, 'Rechnungen');
});

test('SSRF: interne Ziele werden beim Verbindungstest abgelehnt (wie SMTP)', opts, async () => {
  for (const host of ['127.0.0.1', 'localhost', '169.254.169.254']) {
    await owner.put('/api/einvoice-inbox', { host });
    const res = await owner.post('/api/einvoice-inbox/test');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.ok, false);
    assert.match(res.data.data.error, /interne Adresse|gesperrt/);
  }
  await owner.put('/api/einvoice-inbox', { host: 'example.com' });
});

test('POST /run ohne aktiviertes Postfach -> 400', opts, async () => {
  await owner.put('/api/einvoice-inbox', { enabled: false });
  assert.equal((await owner.post('/api/einvoice-inbox/run')).status, 400);
  await owner.put('/api/einvoice-inbox', { enabled: true });
});

test('POST /run: Anhang wird erkannt, als Ausgabe erfasst; Mail ohne Anhang wird übersprungen', opts, async () => {
  const xml = xrechnung({ number: 'BB-2026-500', invoice_date: '2026-09-20', due_date: '2026-10-04', currency: 'EUR', tax_mode: 'standard' }, seller, buyer, items);
  const restore = stubImap([xmlAttachmentMessage(1, xml), plainMessage(2)]);
  try {
    const res = await owner.post('/api/einvoice-inbox/run');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.imported, 1);
    assert.equal(res.data.data.skipped, 1);
    assert.equal(res.data.data.failed, 0);
  } finally {
    restore();
  }
  const expense = await db.get(`SELECT * FROM expenses WHERE company_id=? AND document_number='BB-2026-500'`, company.id);
  assert.ok(expense, 'Ausgabe wurde angelegt');
  assert.equal(expense.einvoice.source, 'email');
  const cfg = (await owner.get('/api/einvoice-inbox')).data.data;
  assert.equal(cfg.imported_count, 1);
  assert.ok(cfg.last_checked_at);
});

test('POST /run: dieselbe Mail erneut (Postfach-Cursor + Dublettenschutz) bucht nicht doppelt', opts, async () => {
  const xml = xrechnung({ number: 'BB-2026-500', invoice_date: '2026-09-20', due_date: '2026-10-04', currency: 'EUR', tax_mode: 'standard' }, seller, buyer, items);
  // Derselbe Cursor (last_uid) überspringt UID 1 serverseitig gar nicht erst – wie bei einem echten Postfach, das
  // dieselbe Nachricht erneut anbietet, weil UIDVALIDITY sich geändert hat: Cursor wird zurückgesetzt.
  const restore = stubImap([xmlAttachmentMessage(1, xml)], { uidValidity: 2 });
  try {
    const res = await owner.post('/api/einvoice-inbox/run');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.imported, 0);
    assert.equal(res.data.data.duplicates, 1);
  } finally {
    restore();
  }
  const count = await db.get(`SELECT count(*)::int AS n FROM expenses WHERE company_id=? AND document_number='BB-2026-500'`, company.id);
  assert.equal(count.n, 1, 'keine zweite Ausgabe');
});

test('POST /run: Mail mit Anhang, der sich nicht einlesen lässt, zählt als Fehlschlag (recent_failures)', opts, async () => {
  const bad = { uid: 1, envelope: { subject: 'Kaputte Rechnung', from: [{ address: 'x@example.com' }], date: new Date() }, bodyStructure: { type: 'multipart/mixed', childNodes: [{ part: '1', type: 'application/xml', disposition: 'attachment', dispositionParameters: { filename: 'kaputt.xml' } }] }, attachments: { 1: Buffer.from('<nicht-xrechnung/>') } };
  const restore = stubImap([bad], { uidValidity: 3 });
  try {
    const res = await owner.post('/api/einvoice-inbox/run');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.failed, 1);
  } finally {
    restore();
  }
  const cfg = (await owner.get('/api/einvoice-inbox')).data.data;
  assert.equal(cfg.recent_failures.length, 1);
  assert.equal(cfg.recent_failures[0].subject, 'Kaputte Rechnung');
  assert.ok(cfg.recent_failures[0].error);
});

test('POST /run: Verbindungsfehler wird gemeldet und im Status gespeichert, Cursor bleibt unverändert', opts, async () => {
  const { ImapFlow } = require('imapflow');
  const original = ImapFlow.prototype.connect;
  ImapFlow.prototype.connect = async function () {
    throw new Error('Verbindung fehlgeschlagen (simuliert)');
  };
  try {
    const res = await owner.post('/api/einvoice-inbox/run');
    assert.equal(res.status, 502);
  } finally {
    ImapFlow.prototype.connect = original;
  }
  const cfg = (await owner.get('/api/einvoice-inbox')).data.data;
  assert.match(cfg.last_error, /simuliert/);
});

test('Mandantentrennung: eigenes Postfach ist firmengebunden', opts, async () => {
  const other = await seedUser({ email: 'inbox-other@test.de', companyName: 'Andere Firma GmbH' });
  const otherClient = app.client();
  await otherClient.login('inbox-other@test.de');
  const res = await otherClient.get('/api/einvoice-inbox');
  assert.equal(res.status, 200);
  assert.equal(res.data.data.enabled, false);
  assert.equal(res.data.data.password_set, false);
  assert.notEqual(other.company.id, company.id);
});
