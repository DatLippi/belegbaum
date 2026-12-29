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

test('the default is classic; the list of designs can be fetched', opts, async () => {
  const res = await owner.get('/api/settings/company');
  assert.equal(res.data.data.pdf_design, 'classic');
  const list = await owner.get('/api/settings/pdf-designs');
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.data.map((d) => d.id), ['classic', 'modern', 'compact']);
});

test('set and read the design; an invalid value is rejected with 400', opts, async () => {
  for (const design of ['modern', 'compact', 'classic']) {
    const put = await owner.put('/api/settings/company', { pdf_design: design });
    assert.equal(put.status, 200);
    assert.equal(put.data.data.pdf_design, design);
    assert.equal((await owner.get('/api/settings/company')).data.data.pdf_design, design);
  }
  await owner.put('/api/settings/company', { pdf_design: 'modern' });
  for (const bad of ['neon', '', 'MODERN', "classic'; DROP TABLE companies;--", 7, null]) {
    const res = await owner.put('/api/settings/company', { pdf_design: bad, name: 'Darf nicht gespeichert werden' });
    assert.equal(res.status, 400, `value ${JSON.stringify(bad)}`);
  }
  const after = (await owner.get('/api/settings/company')).data.data;
  assert.equal(after.pdf_design, 'modern', 'stays unchanged');
  assert.equal(after.name, 'Design GmbH', 'nothing is stored on 400');
});

test('invoice PDF with every design: 200 and application/pdf', opts, async () => {
  const sizes = {};
  for (const design of ['classic', 'modern', 'compact']) {
    assert.equal((await owner.put('/api/settings/company', { pdf_design: design })).status, 200);
    const res = await getPdf(owner, `/api/invoices/${invoice.id}/pdf`);
    assert.equal(res.status, 200, design);
    assert.match(res.headers.get('content-type'), /application\/pdf/);
    assert.equal(res.data.slice(0, 5).toString(), '%PDF-');
    sizes[design] = res.data.length;
  }
  assert.ok(new Set(Object.values(sizes)).size > 1, 'the designs create different PDFs');
});

test('preview: design by query, default = stored design, invalid = 400', opts, async () => {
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

test('the viewer may not set the design (403) but may see the preview', opts, async () => {
  const v = app.client();
  await v.login('design-viewer@test.de');
  const before = (await owner.get('/api/settings/company')).data.data.pdf_design;
  const put = await v.put('/api/settings/company', { pdf_design: 'modern' });
  assert.equal(put.status, 403);
  assert.equal((await owner.get('/api/settings/company')).data.data.pdf_design, before);
  assert.equal((await getPdf(v, '/api/settings/pdf-preview?design=modern')).status, 200);
});

test('the deep check of the archive stays ok after a change of design (archived PDFs are not generated anew)', opts, async () => {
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
  assert.ok(archivedBefore.every((r) => r.bytes > 0 && r.pdf_hash), 'the PDF is archived');

  const first = await owner.get('/api/audit/verify?deep=1');
  assert.equal(first.status, 200);
  assert.equal(first.data.data.ok, true);

  for (const design of ['modern', 'compact']) {
    await owner.put('/api/settings/company', { pdf_design: design });
    const res = await owner.get('/api/audit/verify?deep=1');
    assert.equal(res.data.data.ok, true, `after changing to ${design}`);
  }
  assert.deepEqual(await snapshot(), archivedBefore, 'PDFs already archived stay unchanged');

  // A new version in the new design is archived and checked correctly too
  await owner.put(`/api/invoices/${invoice.id}`, {
    client_id: client.id,
    notes: 'Archivtest 2',
    items: [{ description: 'Leistung', quantity: 2, unit_price: 100, tax_rate: 19 }],
  });
  assert.ok((await snapshot()).length > archivedBefore.length);
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('the credit note PDF (its title is checked in the unit test) is generated with every design', opts, async () => {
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

test('GiroCode: on by default, can be switched off, and disappears once the invoice is paid or credited', opts, async () => {
  const docs = require('../../src/documents');
  const { girocode } = require('../../src/girocode');
  const { toDocShape } = require('../../src/pdfService');
  const db = require('../../src/db');
  const code = async (id) => girocode(
    toDocShape(await docs.getInvoiceForEinvoice(company.id, id), 'invoice'),
    await db.get('SELECT * FROM companies WHERE id=?', company.id)
  );
  const create = async () => {
    const inv = (await owner.post('/api/invoices', { client_id: client.id, items: [{ description: 'Leistung', quantity: 1, unit_price: 100, tax_rate: 19 }] })).data.data;
    assert.equal((await owner.post(`/api/invoices/${inv.id}/status`, { status: 'sent' })).status, 200);
    return inv;
  };
  assert.equal((await owner.get('/api/settings/company')).data.data.girocode, true);
  const inv = await create();
  assert.equal(await code(inv.id), null, 'no bank details yet');
  assert.equal((await owner.put('/api/settings/company', { bank_details: 'IBAN DE89 3704 0044 0532 0130 00' })).status, 200);
  assert.equal((await code(inv.id)).amount, 119);
  const withCode = (await getPdf(owner, `/api/invoices/${inv.id}/pdf`)).data.length;

  assert.equal((await owner.put('/api/settings/company', { girocode: false })).data.data.girocode, false);
  assert.equal(await code(inv.id), null);
  assert.ok((await getPdf(owner, `/api/invoices/${inv.id}/pdf`)).data.length < withCode);
  assert.equal((await owner.put('/api/settings/company', { girocode: true })).data.data.girocode, true);

  const pay = (amount) => owner.post('/api/payments', { client_id: client.id, invoice_id: inv.id, amount, payment_date: String(inv.invoice_date).slice(0, 10) });
  assert.equal((await pay(19)).status, 201);
  assert.equal((await code(inv.id)).amount, 100, 'the rest');
  assert.equal((await pay(100)).status, 201);
  assert.equal(await code(inv.id), null, 'paid');

  const second = await create();
  assert.ok(await code(second.id));
  const { public_token: token } = await db.get('SELECT public_token FROM invoices WHERE id=?', second.id);
  const publicSize = async () => (await getPdf(app.client(), `/api/public/invoice/${token}/pdf`)).data.length;
  const before = await publicSize();
  const credit = (await owner.post(`/api/invoices/${second.id}/credit`)).data.data;
  assert.equal(await code(second.id), null, 'credited');
  assert.ok((await publicSize()) < before - 500, 'the public link does not serve the cached PDF with the code');
  assert.equal(await code(credit.id), null, 'credit note');
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});
