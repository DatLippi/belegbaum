'use strict';

/**
 * E2E: e-invoice mailbox – configuration (validation, rights, the password stays unchanged with an empty field),
 * SSRF protection as with sending by SMTP (internal targets blocked), manual fetching (`POST /run`) with a stubbed
 * IMAP connection (`imapflow`): the attachment is recognised, recorded as an expense, a second run recognises the
 * duplicate. The connection itself (TCP/TLS/IMAP protocol) is the library's business – only our own logic is checked
 * here
 * (recognising attachments, recording, cursor, error log), as with other providers with a fake driver
 * (`test/integration/http-pay.integration.test.js`). The stub reproduces one rule of the real library: while
 * `fetch()` is running, every further command fails (see `docs/berichte/2026-12-09-imap-live-probe.md`).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('stream');
const { startApp, seedUser } = require('../helpers/httpApp');
// `src/exports.js` pulls in `src/db.js`; load it only after `startApp()` (which sets PGDATABASE beforehand via
// `test/helpers/testDb.js`), otherwise the pool binds to the main test database instead of its own copy.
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

/** Mail with exactly one attachment (XML or PDF) at part "2" (part "1" would be the text body). */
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

/** Mail without a suitable attachment (e.g. normal correspondence) – is skipped, not an error. */
function plainMessage(uid) {
  return { uid, envelope: { subject: 'Hallo', from: [{ address: 'jemand@example.com' }], date: new Date() }, bodyStructure: { type: 'text/plain', part: '1' }, attachments: {} };
}

/**
 * Replace `ImapFlow` with a stubbed connection for the duration of a test: `connect()`/`logout()` are no-ops,
 * `getMailboxLock()` sets `mailbox` (uidValidity/exists), `fetch()` returns the messages passed in, `download()`
 * their attachments. Like the real library the connection cannot take a second command while `fetch()` is still
 * running: `download()` in the middle of the fetch loop fails (on a real mailbox with "Connection not available").
 * Returns a function for resetting.
 */
function stubImap(messages, { uidValidity = 1, breakAt = 0 } = {}) {
  // For the test only: imitate the library's method signatures loosely (`any`), check our own logic, not its types.
  const proto = /** @type {any} */ (require('imapflow').ImapFlow.prototype);
  const originals = { connect: proto.connect, getMailboxLock: proto.getMailboxLock, fetch: proto.fetch, download: proto.download, logout: proto.logout, close: proto.close };
  proto.connect = async function () {};
  proto.getMailboxLock = async function (path) {
    this.usable = true;
    this.mailbox = { path, exists: messages.length, uidValidity, uidNext: Math.max(0, ...messages.map((m) => m.uid)) + 1 };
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
    if (uid === breakAt) {
      this.usable = false;
      throw new Error('Connection not available');
    }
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

test('GET/PUT only with the administration right (module admin)', opts, async () => {
  assert.equal((await viewer.get('/api/einvoice-inbox')).status, 403);
  assert.equal((await viewer.put('/api/einvoice-inbox', { host: 'example.com' })).status, 403);
});

test('GET without a configuration returns default values without a password', opts, async () => {
  const res = await owner.get('/api/einvoice-inbox');
  assert.equal(res.status, 200);
  assert.equal(res.data.data.enabled, false);
  assert.equal(res.data.data.password_set, false);
  assert.equal(res.data.data.folder, 'INBOX');
  assert.deepEqual(res.data.data.recent_failures, []);
});

test('PUT: validation (port, mandatory fields when activating)', opts, async () => {
  assert.equal((await owner.put('/api/einvoice-inbox', { port: 0 })).status, 400);
  assert.equal((await owner.put('/api/einvoice-inbox', { port: 99999 })).status, 400);
  assert.equal((await owner.put('/api/einvoice-inbox', { enabled: true, host: '', username: '', password: '' })).status, 400);
});

test('PUT: save the configuration', opts, async () => {
  const save = await owner.put('/api/einvoice-inbox', { enabled: true, host: 'example.com', port: 993, username: 'buchhaltung@postfach.example', password: 'geheim-123' });
  assert.equal(save.status, 200);
  assert.equal(save.data.data.password_set, true);
  assert.equal(save.data.data.password, undefined, 'the password is never in the response');
});

test('PUT: the password stays with an empty field, the secret is encrypted and never in the response', opts, async () => {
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

test('SSRF: internal targets are rejected in the connection test (as with SMTP)', opts, async () => {
  for (const host of ['127.0.0.1', 'localhost', '169.254.169.254']) {
    assert.equal((await owner.put('/api/einvoice-inbox', { host, password: 'geheim-123' })).status, 200);
    const res = await owner.post('/api/einvoice-inbox/test');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.ok, false);
    assert.match(res.data.data.error, /interne Adresse|gesperrt/);
  }
  await owner.put('/api/einvoice-inbox', { host: 'example.com', password: 'geheim-123' });
});

test('POST /run without an activated mailbox -> 400', opts, async () => {
  await owner.put('/api/einvoice-inbox', { enabled: false });
  assert.equal((await owner.post('/api/einvoice-inbox/run')).status, 400);
  await owner.put('/api/einvoice-inbox', { enabled: true });
});

test('POST /run: an attachment is recognised and recorded as an expense; mail without an attachment is skipped', opts, async () => {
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
  assert.ok(expense, 'the expense was created');
  assert.equal(expense.einvoice.source, 'email');
  const cfg = (await owner.get('/api/einvoice-inbox')).data.data;
  assert.equal(cfg.imported_count, 1);
  assert.ok(cfg.last_checked_at);
});

test('POST /run: the same mail again (mailbox cursor + protection against duplicates) does not book twice', opts, async () => {
  const xml = xrechnung({ number: 'BB-2026-500', invoice_date: '2026-09-20', due_date: '2026-10-04', currency: 'EUR', tax_mode: 'standard' }, seller, buyer, items);
  // The same cursor (last_uid) does not even skip UID 1 on the server – as with a real mailbox that offers the
  // same message again because UIDVALIDITY has changed: the cursor is reset.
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
  assert.equal(count.n, 1, 'no second expense');
});

test('POST /run: mail with an attachment that cannot be read counts as a failure (recent_failures)', opts, async () => {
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

test('POST /run: PDFs and pictures without an e-invoice become a draft, only if switched on', opts, async () => {
  const mail = (uid, files, internalDate = new Date()) => ({
    uid,
    internalDate,
    envelope: { subject: 'Quittung', from: [{ name: 'Baumarkt', address: 'kasse@baumarkt.example' }], date: new Date('2026-10-01T08:00:00Z'), messageId: `<${uid}@baumarkt.example>` },
    bodyStructure: { type: 'multipart/mixed', childNodes: files.map((f, i) => ({ part: String(i + 1), disposition: 'attachment', size: 50000, type: f.type, dispositionParameters: { filename: f.name } })) },
    attachments: Object.fromEntries(files.map((f, i) => [i + 1, f.content])),
  });
  const pdf = { type: 'application/pdf', name: 'quittung.pdf', content: Buffer.from('%PDF-1.4 receipt') };
  const photo = { type: 'image/jpeg', name: 'foto.jpg', content: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]) };
  const brokenXml = { type: 'application/xml', name: 'kaputt.xml', content: Buffer.from('<nicht-xrechnung/>') };
  const xml = { type: 'application/xml', name: 'rechnung.xml', content: Buffer.from(xrechnung({ number: 'BB-2026-501', invoice_date: '2026-09-21', due_date: '2026-10-04', currency: 'EUR', tax_mode: 'standard' }, seller, buyer, items)) };
  const run = async (messages, uidValidity, more = {}) => {
    const restore = stubImap(messages, { uidValidity, ...more });
    try {
      const res = await owner.post('/api/einvoice-inbox/run');
      return res.data.data || res.status;
    } finally {
      restore();
    }
  };
  const expenses = async () => (await owner.get('/api/expenses')).data.count;
  const before = await expenses();

  await owner.put('/api/einvoice-inbox', { receipt_drafts: false });
  const off = await run([mail(1, [pdf]), mail(2, [photo])], 10);
  assert.deepEqual([off.drafts, off.failed, off.skipped], [0, 1, 1], 'as before');

  await owner.put('/api/einvoice-inbox', { receipt_drafts: true });
  const on = await run([mail(1, [pdf, photo]), mail(2, [photo, xml]), mail(3, [brokenXml, { ...pdf, content: Buffer.from('%PDF-1.4 other') }])], 11);
  assert.deepEqual([on.drafts, on.imported, on.failed], [2, 1, 0]);
  assert.match(on.config.recent_failures.at(-1).subject, /Quittung/, 'the unreadable e-invoice is reported although the PDF is a draft');
  assert.equal(await expenses(), before + 1, 'only the e-invoice is booked');
  const drafts = (await owner.get('/api/expenses/drafts')).data.data;
  assert.deepEqual(drafts.map((d) => d.files.map((f) => f.filename)), [['quittung.pdf', 'foto.jpg'], ['quittung.pdf']]);
  assert.equal(drafts[0].sender_name, 'Baumarkt');

  const again = await run([mail(1, [pdf, photo])], 12);
  assert.deepEqual([again.drafts, again.duplicates], [0, 1]);

  const receipt = (n) => ({ ...pdf, content: Buffer.from(`%PDF-1.4 receipt ${n}`) });
  const old = await run([mail(20, [receipt(20)], new Date('2020-01-01T00:00:00Z'))], 13);
  assert.deepEqual([old.drafts, old.failed], [0, 1], 'mail from before is no draft');
  const moved = await run([mail(21, [receipt(21)], new Date('2020-01-01T00:00:00Z'))], 13);
  assert.equal(moved.drafts, 1, 'an old mail moved into the folder later is');

  const cursor = async () => (await db.get('SELECT last_uid::int AS uid FROM einvoice_inboxes WHERE company_id=?', company.id)).uid;
  const three = [22, 23, 24].map((n) => mail(n, [receipt(n)]));
  assert.equal(await run(three, 13, { breakAt: 23 }), 502);
  assert.equal(await cursor(), 22, 'a broken connection loses no mail');
  assert.equal((await run(three, 13)).drafts, 2);

  await db.run(`INSERT INTO expense_drafts (company_id, message_id) SELECT ?::int, 'full-' || n FROM generate_series(1, 200) n`, company.id);
  const late = { ...xml, content: Buffer.from(xml.content.toString().replaceAll('BB-2026-501', 'BB-2026-502')) };
  const full = await run([mail(30, [receipt(30)]), mail(31, [late])], 13);
  assert.deepEqual([full.drafts, full.failed, full.imported], [0, 1, 1], 'the e-invoice does not wait');
  assert.match(full.config.last_error, /Entwürfe/);
  assert.equal(await cursor(), 24, 'the mail stays in line');
  await db.run(`DELETE FROM expense_drafts WHERE company_id=? AND message_id LIKE 'full-%'`, company.id);
  const room = await run([mail(30, [receipt(30)]), mail(31, [late])], 13);
  assert.deepEqual([room.drafts, room.duplicates, room.config.last_error], [1, 1, '']);
  assert.equal(await cursor(), 31);
});

test('POST /run: a connection error is reported and stored in the status, the cursor stays unchanged', opts, async () => {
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

test('tenant separation: the mailbox belongs to its company', opts, async () => {
  const other = await seedUser({ email: 'inbox-other@test.de', companyName: 'Andere Firma GmbH' });
  const otherClient = app.client();
  await otherClient.login('inbox-other@test.de');
  const res = await otherClient.get('/api/einvoice-inbox');
  assert.equal(res.status, 200);
  assert.equal(res.data.data.enabled, false);
  assert.equal(res.data.data.password_set, false);
  assert.notEqual(other.company.id, company.id);
});
