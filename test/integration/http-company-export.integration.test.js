'use strict';

/**
 * E2E: everything of one company as a ZIP file. Another company with telling names shares the database; nothing of it may turn up.
 * Hostile names of clients and uploads must neither leave their folder nor become markup in the overview page.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { startApp, seedUser } = require('../helpers/httpApp');
const { readZip } = require('../helpers/zipReader');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const pdf = (text) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`);

const HOSTILE = '<img src=x onerror=alert(1)>"\'& GmbH';
/** Turns up in every text of the other company. */
const FOREIGN = 'Fremdgeheim';
const SECRETS = ['smtp-password-1', 'stripe-secret-1', 'mail-user-1', 'portal-hash-1', 'portal-totp-1', 'tracking-1', 'attempt-1', 'gateway-1', 'hook-1', 'inbox-1', 'old-snapshot-token', 'old-snapshot-hash'];

let app;
let db;
let owner;
let other;
let company;
let foreign;
let clientId;
let invoice;
let expenseId;
const received = { receipt: pdf('receipt of the company'), draft: pdf('waiting receipt'), html: Buffer.from('<script>alert(1)</script>') };

async function ok(request) {
  const res = await request;
  assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.data)}`);
  return res.data.data;
}
function upload(client, url, buffer, name, fields = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  form.append('file', new Blob([buffer]), name);
  return ok(client.request('POST', url, { form }));
}
async function download(client) {
  const { url } = await ok(client.post('/api/exports/company'));
  const res = await client.get(url, { raw: true });
  assert.equal(res.status, 200);
  return { res, url, files: readZip(res.data) };
}
const json = (files, name) => JSON.parse(files.get(name).toString());

/** Same records for both companies, so that a missing filter shows in every table. */
async function fill(client, id, mark) {
  const c = await ok(client.post('/api/clients', { name: `${mark} ${HOSTILE}`, email: 'kunde@example.org', address1: 'Weg 1', postal_code: '10115', city: 'Berlin', country: 'DE' }));
  const inv = await ok(client.post('/api/invoices', {
    client_id: c.id, status: 'sent', invoice_date: '2026-10-05', due_date: '2026-10-19', service_from: '2026-10-01', service_to: '2026-10-01',
    items: [{ description: `${mark} Leistung`, quantity: 1, unit_price: 100, tax_rate: 19 }],
  }));
  await ok(client.post('/api/payments', { client_id: c.id, invoice_id: inv.id, payment_date: '2026-10-06', amount: 50 }));
  const quote = await ok(client.post('/api/quotes', { client_id: c.id, quote_date: '2026-09-01', items: [{ description: `${mark} Angebot`, quantity: 1, unit_price: 5, tax_rate: 19 }] }));
  const exp = await ok(client.post('/api/expenses', { vendor: `${mark}/../../Laden`, amount: 11.9, tax_amount: 1.9, expense_date: '2026-10-05' }));
  await upload(client, `/api/expenses/${exp.id}/receipts`, mark === 'Eigen' ? received.receipt : pdf(mark), '../../beleg <b>.pdf');
  await upload(client, '/api/attachments', mark === 'Eigen' ? received.html : Buffer.from(mark), `..\\${mark}.html`, { entity: 'invoice', entity_id: inv.id });
  // What only strangers, other servers or earlier versions write
  await db.run("INSERT INTO einvoice_inboxes (company_id, host, username, password) VALUES (?,?,?,?)", id, `${mark}-inbox-1`, 'inbox-1', 'inbox-1');
  await db.run("INSERT INTO company_gateways (company_id, gateway, config, webhook_key) VALUES (?,?,?,?)", id, 'stripe', 'gateway-1', `gateway-1-${id}`);
  await db.run("INSERT INTO webhooks (company_id, url, event, secret) VALUES (?,?,?,?)", id, 'https://example.org/hook-1', 'invoice.created', 'hook-1');
  await db.run('INSERT INTO email_log (company_id, entity, entity_id, to_email, subject, status, tracking_token) VALUES (?,?,?,?,?,?,?)', id, 'invoice', inv.id, 'kunde@example.org', `${mark} Betreff`, 'sent', `tracking-1-${id}`);
  await db.run('INSERT INTO payment_attempts (company_id, client_id, invoice_id, gateway, method, token, amount, currency) VALUES (?,?,?,?,?,?,?,?)', id, c.id, inv.id, 'stripe', 'card', `attempt-1-${id}`, 5, 'EUR');
  await db.run("UPDATE clients SET portal_password_hash='portal-hash-1', portal_totp_secret='portal-totp-1' WHERE id=?", c.id);
  await db.run("UPDATE companies SET smtp_host='mail-user-1', smtp_user='mail-user-1', smtp_pass='smtp-password-1', stripe_secret='stripe-secret-1' WHERE id=?", id);
  const draft = await db.run("INSERT INTO expense_drafts (company_id, message_id, sender_name, sender_address, subject, received_at) VALUES (?,?,?,?,?,now())", id, `draft-${id}`, mark, 'post@example.org', HOSTILE);
  await db.run('INSERT INTO expense_draft_files (company_id, draft_id, filename, mime, size, sha256, content) VALUES (?,?,?,?,?,?,?)', id, draft.lastInsertRowid, 'CON.pdf', 'application/pdf', received.draft.length, sha(received.draft), received.draft);
  return { client: c, invoice: inv, quote, expense: exp };
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  ({ db } = require('../helpers/testDb'));
  await require('../helpers/testDb').reset();
  // The sequences start at 1 for both; a few IDs in between keep the companies apart
  ({ company: foreign } = await seedUser({ email: 'export-other@test.de', companyName: `${FOREIGN} GmbH`, name: FOREIGN }));
  ({ company } = await seedUser({ email: 'export@test.de', companyName: `Export ${HOSTILE}` }));
  for (const role of ['admin', 'accountant', 'member', 'viewer']) await seedUser({ email: `export-${role}@test.de`, companyId: company.id, role });
  [owner, other] = [app.client(), app.client()];
  await owner.login('export@test.de');
  await other.login('export-other@test.de');
  for (const c of [owner, other]) await ok(c.put('/api/settings/company', { email: 'firma@example.org', phone: '030 123456', address1: 'Weg 2', postal_code: '10115', city: 'Berlin', country: 'DE', vat_number: 'DE123456789' }));
  await fill(other, foreign.id, FOREIGN);
  const mine = await fill(owner, company.id, 'Eigen');
  clientId = mine.client.id;
  invoice = mine.invoice;
  expenseId = mine.expense.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('every table is either exported or left out for a reason, and no credential is among the columns', opts, async () => {
  const { TABLES, LEFT_OUT, COMPANY_OMIT } = require('../../src/companyExport');
  const { SECRET_FIELDS } = require('../../src/redact');
  const columns = await db.all('SELECT table_name, column_name FROM information_schema.columns WHERE table_schema=current_schema()');
  const tables = [...new Set(columns.map((c) => c.table_name))].sort();
  assert.deepEqual(tables, [...Object.keys(TABLES), ...Object.keys(LEFT_OUT)].sort());
  const omitted = { companies: [...SECRET_FIELDS, ...COMPANY_OMIT] };
  // Looks like a credential and is none: public key for the payment page, checksum of a receipt, switch of the second factor
  const harmless = ['companies.stripe_publishable', 'clients.portal_totp_enabled'];
  const suspicious = columns.filter(({ table_name: table, column_name: column }) =>
    (table === 'companies' || TABLES[table]) && /token|secret|pass|hash|_key|totp|smtp|config|credential/.test(column)
    && !(omitted[table] || TABLES[table].omit || []).includes(column) && !harmless.includes(`${table}.${column}`));
  assert.deepEqual(suspicious, []);
});

test('the file contains every document unchanged, all records, and checksums that fit', opts, async () => {
  const before = await db.get('SELECT COUNT(*) AS n FROM archive_documents');
  const { res, files } = await download(owner);
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="belegbaum-Export-/);
  assert.equal(res.headers.get('content-type'), 'application/zip');

  const sums = files.get('pruefsummen.sha256').toString().trim().split('\n').map((l) => l.split('  '));
  assert.deepEqual(sums.map(([, name]) => name).sort(), [...files.keys()].filter((n) => n !== 'pruefsummen.sha256').sort());
  for (const [sum, name] of sums) assert.equal(sha(files.get(name)), sum, name);

  const versions = json(files, 'protokoll/archiv.json');
  const stored = await db.all('SELECT id, pdf FROM archive_documents WHERE company_id=? ORDER BY id', company.id);
  assert.deepEqual(versions.map((v) => v.id), stored.map((v) => v.id));
  for (const [i, v] of versions.entries()) {
    if (stored[i].pdf) assert.ok(files.get(v.file).equals(stored[i].pdf), v.file);
    else assert.equal(v.file, null);
    if (v.pdf_hash) assert.equal(sha(files.get(v.file)), v.pdf_hash);
  }
  assert.ok([...files.values()].some((f) => f.equals(received.receipt)));
  assert.ok([...files.values()].some((f) => f.equals(received.html)));
  assert.ok(files.get('belege/noch-nicht-gebucht/' + [...files.keys()].find((n) => n.startsWith('belege/noch-nicht-gebucht/')).split('/')[2]).equals(received.draft));
  const xml = files.get(`rechnungen/2026/${invoice.number}_xrechnung.xml`).toString();
  assert.match(xml, /xrechnung_3\.0/);

  const chain = json(files, 'protokoll/hash-kette.json');
  assert.deepEqual(chain.map((c) => c.hash), (await db.all('SELECT hash FROM audit_chain WHERE company_id=? ORDER BY seq', company.id)).map((c) => c.hash));
  assert.equal(chain.at(-1).event_type, 'company.data_export');
  for (const [table, n] of Object.entries({ clients: 1, invoices: 1, invoice_items: 1, payments: 1, quotes: 1, quote_items: 1, expenses: 1, attachments: 1 })) assert.equal(json(files, `daten/${table}.json`).length, n, table);
  assert.match(files.get('listen/rechnungen.csv').toString(), new RegExp(invoice.number));
  // Only read: nothing new in the archive, and the chain still fits
  assert.deepEqual(await db.get('SELECT COUNT(*) AS n FROM archive_documents'), before);
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('nothing of the other company and no credential is in the file', opts, async () => {
  const { files } = await download(owner);
  const foreignIds = (await db.all('SELECT hash FROM audit_chain WHERE company_id=? UNION ALL SELECT hash FROM archive_documents WHERE company_id=?', foreign.id, foreign.id)).map((r) => r.hash);
  const tokens = (await db.all('SELECT public_token FROM invoices UNION ALL SELECT public_token FROM quotes')).map((r) => r.public_token).filter(Boolean);
  const mails = (await db.all('SELECT password_hash FROM users')).map((r) => r.password_hash);
  for (const [name, data] of files) {
    for (const text of [FOREIGN, 'export-other@test.de', ...foreignIds, ...SECRETS, ...tokens, ...mails]) {
      assert.ok(!name.includes(text) && !data.includes(text), `${name} contains ${text}`);
    }
  }
  // The other company gets its own, and there the name is found: the search above works
  const theirs = await download(other);
  assert.ok(theirs.files.get('index.html').includes(FOREIGN));
  assert.equal(json(theirs.files, 'daten/companies.json')[0].id, foreign.id);
});

test('the overview page lists every document, without scripts and with text that stays text', opts, async () => {
  const { files } = await download(owner);
  const page = files.get('index.html').toString();
  const doc = new JSDOM(page).window.document;
  assert.equal(doc.querySelectorAll('script, img, iframe, object, form, link').length, 0);
  assert.equal([...doc.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length, 0);
  assert.match(doc.querySelector('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'), /default-src 'none'/);
  assert.ok(doc.querySelector('h1').textContent.includes(HOSTILE));
  const row = [...doc.querySelectorAll('#invoices tbody tr')].find((r) => r.textContent.includes(invoice.number));
  assert.ok(row.textContent.includes(HOSTILE));
  const links = [...doc.querySelectorAll('a')].map((a) => a.getAttribute('href')).filter((h) => !h.startsWith('#'));
  assert.ok(links.length >= 4);
  for (const href of links) {
    assert.match(href, /\.(pdf|png|jpg|webp)$/);
    assert.ok(files.has(decodeURIComponent(href)), href);
  }
  // A page or an XML file from a stranger is named, but cannot be clicked
  assert.ok(row.textContent.includes('Eigen.html'));
});

test('names of files stay in their folder and work on every system', opts, async () => {
  const { files } = await download(owner);
  for (const name of files.keys()) {
    assert.doesNotMatch(name, /(^|\/)\.|\\|[<>:"|?*]|^\/|\.\.\//, name);
    assert.ok(name.split('/').every((part) => part && part.length < 200), name);
  }
  const { safeName, pathGiver } = require('../../src/companyExport');
  // Linux counts bytes, and these letters have two or three each
  const long = pathGiver()('belege/2026', ['2026-10-05', 'Ж'.repeat(90), '漢'.repeat(90)], 'pdf').split('/')[2];
  assert.ok(Buffer.byteLength(long) < 200, String(Buffer.byteLength(long)));
  assert.equal(safeName('../..\\C:\u202egnp.exe\n'), 'C_gnp.exe');
  const place = pathGiver();
  assert.deepEqual([place('a', ['CON'], 'pdf'), place('a', ['x'], 'pdf'), place('a', ['X'], 'pdf'), place('a', ['', '..'], '')], ['a/_CON.pdf', 'a/x.pdf', 'a/X-2.pdf', 'a/datei']);
});

test('credentials in archive versions of early installations are taken out, and the row says so', opts, async () => {
  const archive = require('../../src/archive');
  const content = { id: 999999, number: 'ALT-1', invoice_date: '2026-01-02', status: 'sent', public_token: 'old-snapshot-token', client: { id: clientId, portal_password_hash: 'old-snapshot-hash' } };
  // snapshot() removes them today, so the row is changed in the way an early version would have written it
  await archive.archiveOriginal(company, 'invoice', content, pdf('old'), null, undefined);
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents');
  const row = await db.get('SELECT id, content FROM archive_documents WHERE entity_id=999999');
  try {
    await db.run('UPDATE archive_documents SET content=? WHERE id=?', JSON.stringify(content), row.id);
    const { files } = await download(owner);
    for (const [name, data] of files) assert.ok(!data.includes('old-snapshot'), name);
    const version = json(files, 'protokoll/archiv.json').find((v) => v.id === row.id);
    assert.equal(version.credentials_removed, true);
    assert.equal(version.content.number, 'ALT-1');
    // The document is not among the records any more, so the page lists it as deleted
    assert.match(new JSDOM(files.get('index.html').toString()).window.document.querySelector('#deleted').textContent, /ALT-1/);
  } finally {
    await db.run('UPDATE archive_documents SET content=? WHERE id=?', JSON.stringify(row.content), row.id);
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents');
  }
});

test('only owners and administrators, and tokens with every right', opts, async () => {
  for (const [role, status] of Object.entries({ admin: 201, accountant: 403, member: 403, viewer: 403 })) {
    const c = app.client();
    await c.login(`export-${role}@test.de`);
    assert.equal((await c.post('/api/exports/company')).status, status, role);
  }
  const token = async (scopes) => {
    const c = app.client();
    c.headers.Authorization = `Bearer ${(await owner.post('/api/api-tokens', { name: 'export', scopes, password: 'geheim123' })).data.data.token}`;
    return c;
  };
  assert.equal((await (await token({ exports: 'write', admin: 'write' })).post('/api/exports/company')).status, 403);
  assert.ok((await download(await token('full'))).files.has('index.html'));
  assert.equal((await app.client().post('/api/exports/company')).status, 401);
});

test('a download works once, for the same person and company, and not for ever', opts, async (t) => {
  const { url } = await ok(owner.post('/api/exports/company'));
  assert.equal((await other.get(url)).status, 404);
  const admin = app.client();
  await admin.login('export-admin@test.de');
  assert.equal((await admin.get(url)).status, 404);
  assert.equal((await owner.request('HEAD', url)).status, 200);
  assert.equal((await owner.get(url, { raw: true })).status, 200);
  assert.equal((await owner.get(url)).status, 404);
  const late = await ok(owner.post('/api/exports/company'));
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3 * 60 * 1000 });
  assert.equal((await owner.get(late.url)).status, 404);
});

test('an upload that is missing on the server is named instead of ending the export', opts, async () => {
  const a = await upload(owner, '/api/attachments', pdf('soon gone'), 'weg.pdf', { entity: 'expense', entity_id: expenseId });
  fs.unlinkSync(path.join(process.env.BELEGBAUM_UPLOAD_DIR, a.filename));
  const { files } = await download(owner);
  const doc = new JSDOM(files.get('index.html').toString()).window.document;
  assert.match(doc.querySelector('#expenses').textContent, /weg\.pdf \(fehlte auf dem Server\)/);
});

test('a receipt taken off the expense is marked and not among the valid ones', opts, async () => {
  const wrong = await upload(owner, `/api/expenses/${expenseId}/receipts`, pdf('wrong one'), 'falsch.pdf');
  assert.equal((await owner.del(`/api/expenses/${expenseId}/receipts/${wrong.id}`)).status, 200);
  const { files } = await download(owner);
  const lines = [...new JSDOM(files.get('index.html').toString()).window.document.querySelectorAll('#expenses .files div')].map((d) => d.textContent);
  assert.match(lines.find((l) => l.includes('falsch')), /^von der Ausgabe entfernt/);
  assert.doesNotMatch(lines.find((l) => l.includes('beleg')), /entfernt/);
});

test('everyone named in a record is in team.json, former members without their address', opts, async () => {
  const { TABLES, USER_COLUMNS } = require('../../src/companyExport');
  const columns = await db.all("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema=current_schema() AND column_name ~ '(user_id|_by)$'");
  const known = columns.filter((c) => TABLES[c.table_name] || ['audit_chain', 'archive_documents'].includes(c.table_name)).map((c) => `${c.table_name}.${c.column_name}`);
  assert.deepEqual(known.sort(), Object.entries(USER_COLUMNS).map(([table, column]) => `${table}.${column}`).sort());

  const { user } = await seedUser({ email: 'export-gone@test.de', companyId: company.id, role: 'member', name: 'Frida Früher' });
  const project = await ok(owner.post('/api/projects', { name: 'Umbau', client_id: clientId }));
  await db.run('INSERT INTO time_entries (company_id, project_id, user_id, entry_date, minutes) VALUES (?,?,?,?,?)', company.id, project.id, user.id, '2026-10-07', 30);
  await db.run('DELETE FROM company_users WHERE user_id=?', user.id);
  const { files } = await download(owner);
  assert.deepEqual(json(files, 'daten/team.json').find((u) => u.id === user.id), { id: user.id, name: 'Frida Früher', email: null, role: null, permissions: null });
});

test('a restore in the meantime ends the export instead of mixing two states', opts, async () => {
  const { Writable } = require('node:stream');
  const maintenance = require('../../src/maintenance');
  const { writeCompanyExport } = require('../../src/companyExport');
  let pieces = 0;
  const out = new Writable({
    write(_chunk, _enc, cb) {
      // Over again before the next file is read: the export has to notice it all the same
      if (++pieces === 3) { maintenance.enter('restore'); maintenance.leave(); }
      cb();
    },
  });
  await assert.rejects(writeCompanyExport(out, company), /restore/);
});

test('the download does not keep others from their CSV files', opts, async () => {
  const { url } = await ok(owner.post('/api/exports/company'));
  const [zip, csv] = await Promise.all([owner.get(url, { raw: true }), owner.get('/api/exports/invoices.csv')]);
  assert.deepEqual([zip.status, csv.status], [200, 200]);
});

test('a date in the page is a date or nothing', () => {
  const { overviewPage } = require('../../src/companyExportPage');
  const upload = (createdAt) => ({ file: 'belege/x.pdf', link: true, missing: false, created_at: createdAt });
  const page = (createdAt) => [...overviewPage({
    company: { name: 'A' }, docs: { invoices: [], expenses: [], quotes: [], orders: [] }, files: new Map(), einvoices: new Map(), embedded: new Map(),
    versions: [], drafts: [], uploads: [upload(createdAt)], chain: null, missing: 0, locale: 'de', now: new Date(),
  })].join('');
  assert.match(page('2026-10-05T10:00:00Z'), /05\.10\.2026/);
  assert.doesNotMatch(page('<b>-<i>-9'), /<b>|<i>/);
});

test('the page follows the language of the user', opts, async () => {
  await db.run("UPDATE users SET locale='en' WHERE email='export@test.de'");
  const { files } = await download(owner);
  assert.match(files.get('index.html').toString(), /<html lang="en">[\s\S]*Expenses and receipts/);
  await db.run("UPDATE users SET locale='de' WHERE email='export@test.de'");
});
