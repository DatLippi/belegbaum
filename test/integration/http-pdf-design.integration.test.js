'use strict';

/**
 * E2E: PDF designs per company – setting, allow list, document PDF, preview, roles and GoBD archive.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let company;
let invoice;
let client;

/** Fetch the PDF response raw (buffer). */
const getPdf = (c, url) => c.request('GET', url, { raw: true });

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  company = (await seedUser({ email: 'design@test.de', companyName: 'Design GmbH' })).company;
  await seedUser({ email: 'design-viewer@test.de', companyId: company.id, role: 'viewer' });
  owner = app.client();
  await owner.login('design@test.de');
  client = (await owner.post('/api/clients', { name: 'Designkunde' })).data.data;
  invoice = (await owner.post('/api/invoices', {
    client_id: client.id,
    items: [{ description: 'Leistung', quantity: 2, unit_price: 100, tax_rate: 19 }],
  })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('Standard ist classic; Designliste ist abrufbar', opts, async () => {
  const res = await owner.get('/api/settings/company');
  assert.equal(res.data.data.pdf_design, 'classic');
  const list = await owner.get('/api/settings/pdf-designs');
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.data.map((d) => d.id), ['classic', 'modern', 'compact']);
});

test('Design setzen und lesen; ungültiger Wert wird mit 400 abgelehnt', opts, async () => {
  for (const design of ['modern', 'compact', 'classic']) {
    const put = await owner.put('/api/settings/company', { pdf_design: design });
    assert.equal(put.status, 200);
    assert.equal(put.data.data.pdf_design, design);
    assert.equal((await owner.get('/api/settings/company')).data.data.pdf_design, design);
  }
  await owner.put('/api/settings/company', { pdf_design: 'modern' });
  for (const bad of ['neon', '', 'MODERN', "classic'; DROP TABLE companies;--", 7, null]) {
    const res = await owner.put('/api/settings/company', { pdf_design: bad, name: 'Darf nicht gespeichert werden' });
    assert.equal(res.status, 400, `Wert ${JSON.stringify(bad)}`);
  }
  const after = (await owner.get('/api/settings/company')).data.data;
  assert.equal(after.pdf_design, 'modern', 'bleibt unverändert');
  assert.equal(after.name, 'Design GmbH', 'bei 400 wird nichts gespeichert');
});

test('Rechnungs-PDF mit jedem Design: 200 und application/pdf', opts, async () => {
  const sizes = {};
  for (const design of ['classic', 'modern', 'compact']) {
    assert.equal((await owner.put('/api/settings/company', { pdf_design: design })).status, 200);
    const res = await getPdf(owner, `/api/invoices/${invoice.id}/pdf`);
    assert.equal(res.status, 200, design);
    assert.match(res.headers.get('content-type'), /application\/pdf/);
    assert.equal(res.data.slice(0, 5).toString(), '%PDF-');
    sizes[design] = res.data.length;
  }
  assert.ok(new Set(Object.values(sizes)).size > 1, 'die Designs erzeugen unterschiedliche PDFs');
});

test('Vorschau: Design per Query, Standard = gespeichertes Design, ungültig = 400', opts, async () => {
  for (const design of ['classic', 'modern', 'compact']) {
    const res = await getPdf(owner, `/api/settings/pdf-preview?design=${design}`);
    assert.equal(res.status, 200, design);
    assert.match(res.headers.get('content-type'), /application\/pdf/);
    assert.equal(res.data.slice(0, 5).toString(), '%PDF-');
  }
  await owner.put('/api/settings/company', { pdf_design: 'compact' });
  const def = await getPdf(owner, '/api/settings/pdf-preview');
  assert.equal(def.status, 200);
  assert.equal(def.data.slice(0, 5).toString(), '%PDF-');
  const bad = await owner.get('/api/settings/pdf-preview?design=neon');
  assert.equal(bad.status, 400);
  assert.equal((await owner.get('/api/settings/pdf-preview?design=a&design=b')).status, 400);
  // The preview stores nothing
  assert.equal((await owner.get('/api/settings/company')).data.data.pdf_design, 'compact');
  const anon = app.client();
  assert.equal((await anon.get('/api/settings/pdf-preview?design=modern')).status, 401);
});

test('Viewer darf das Design nicht setzen (403), aber die Vorschau ansehen', opts, async () => {
  const v = app.client();
  await v.login('design-viewer@test.de');
  const before = (await owner.get('/api/settings/company')).data.data.pdf_design;
  const put = await v.put('/api/settings/company', { pdf_design: 'modern' });
  assert.equal(put.status, 403);
  assert.equal((await owner.get('/api/settings/company')).data.data.pdf_design, before);
  assert.equal((await getPdf(v, '/api/settings/pdf-preview?design=modern')).status, 200);
});

test('Archiv-Tiefenprüfung bleibt nach Designwechsel ok (archivierte PDFs werden nicht neu erzeugt)', opts, async () => {
  const db = require('../../src/db');
  await owner.put('/api/settings/company', { pdf_design: 'classic' });
  // A change to the document creates an archived version with a PDF in the current design
  const upd = await owner.put(`/api/invoices/${invoice.id}`, {
    client_id: client.id,
    notes: 'Archivtest',
    items: [{ description: 'Leistung', quantity: 2, unit_price: 100, tax_rate: 19 }],
  });
  assert.equal(upd.status, 200);
  const snapshot = async () => db.all(
    'SELECT id, pdf_hash, length(pdf) AS bytes FROM archive_documents WHERE company_id=? ORDER BY id',
    company.id
  );
  const archivedBefore = await snapshot();
  assert.ok(archivedBefore.length >= 1);
  assert.ok(archivedBefore.every((r) => r.bytes > 0 && r.pdf_hash), 'PDF ist archiviert');

  const first = await owner.get('/api/audit/verify?deep=1');
  assert.equal(first.status, 200);
  assert.equal(first.data.data.ok, true);

  for (const design of ['modern', 'compact']) {
    await owner.put('/api/settings/company', { pdf_design: design });
    const res = await owner.get('/api/audit/verify?deep=1');
    assert.equal(res.data.data.ok, true, `nach Wechsel auf ${design}`);
  }
  assert.deepEqual(await snapshot(), archivedBefore, 'bereits archivierte PDFs bleiben unverändert');

  // A new version in the new design is archived and checked correctly too
  await owner.put(`/api/invoices/${invoice.id}`, {
    client_id: client.id,
    notes: 'Archivtest 2',
    items: [{ description: 'Leistung', quantity: 2, unit_price: 100, tax_rate: 19 }],
  });
  assert.ok((await snapshot()).length > archivedBefore.length);
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('Gutschrift-PDF (Titel „Gutschrift“ ist im Unit-Test geprüft) wird mit jedem Design erzeugt', opts, async () => {
  await owner.post(`/api/invoices/${invoice.id}/status`, { status: 'sent' });
  const credit = await owner.post(`/api/invoices/${invoice.id}/credit`);
  assert.equal(credit.status, 201);
  for (const design of ['classic', 'modern', 'compact']) {
    await owner.put('/api/settings/company', { pdf_design: design });
    const res = await getPdf(owner, `/api/invoices/${credit.data.data.id}/pdf`);
    assert.equal(res.status, 200, design);
    assert.equal(res.data.slice(0, 5).toString(), '%PDF-');
  }
});
