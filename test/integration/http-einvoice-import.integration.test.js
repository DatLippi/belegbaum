'use strict';

/**
 * E2E: Empfangene E-Rechnungen als Ausgabe erfassen – Vorschau ohne Speichern, Erfassen mit neuem Lieferanten,
 * Dublette, Zuordnung per USt-IdNr., Original im GoBD-Archiv (bitgleich), Gutschrift, Periodensperre, Rechte und
 * Mandantentrennung, Löschen.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const FIXTURES = path.join(__dirname, '..', 'fixtures', 'einvoice');

let app;
let owner;
let company;
let db;

const seller = {
  name: 'Werkzeug Nord GmbH', email: 'rechnung@werkzeug-nord.example', phone: '+49 40 123', address1: 'Kai 3', city: 'Hamburg',
  postal_code: '20457', country: 'DE', vat_number: 'DE444444444', currency: 'EUR', bank_details: 'IBAN DE89 3704 0044 0532 0130 00',
};
const buyer = { name: 'Import Test GmbH', email: 'ap@import.example', city: 'Berlin', postal_code: '10115', country: 'DE' };
const items = [{ description: 'Akkuschrauber', quantity: 2, unit_price: 89.9, tax_rate: 19, line_total: 179.8 }];
const base = { number: 'WN-5001', invoice_date: '2026-09-12', due_date: '2026-09-26', currency: 'EUR', tax_mode: 'standard', terms: '14 Tage' };

function upload(client, url, buf, name, fields = {}) {
  const form = new FormData();
  form.append('file', new Blob([buf]), name);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return client.request('POST', url, { form });
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  ({ db } = require('../helpers/testDb'));
  await require('../helpers/testDb').reset();
  ({ company } = await seedUser({ email: 'einkauf@test.de', companyName: 'Import Test GmbH' }));
  owner = app.client();
  await owner.login('einkauf@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('E-Rechnung importieren: Vorschau, Erfassen, Dublette, Original im Archiv, Lieferant per USt-IdNr.', opts, async () => {
  const { xrechnung } = require('../../src/exports');
  const { buildInvoicePdf } = require('../../src/pdfService');
  const xml = Buffer.from(xrechnung(base, seller, buyer, items));

  // Vorschau speichert nichts
  const dry = await upload(owner, '/api/expenses/einvoice?dry_run=1', xml, 'wn-5001.xml');
  assert.equal(dry.status, 200);
  assert.equal(dry.data.data.invoice.number, 'WN-5001');
  assert.equal(dry.data.data.invoice.format, 'XRechnung (UBL)');
  assert.deepEqual(dry.data.data.vendor, { id: null, name: 'Werkzeug Nord GmbH', match: null });
  assert.equal(dry.data.data.expense.amount, 213.96);
  assert.equal(dry.data.data.expense.tax_amount, 34.16);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM expenses WHERE company_id=?', company.id)).n, 0);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM vendors WHERE company_id=?', company.id)).n, 0);

  // Erfassen: Lieferant wird angelegt, Ausgabe gebucht, Original archiviert
  const res = await upload(owner, '/api/expenses/einvoice', xml, 'wn-5001.xml', { category: 'Material' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const e = res.data.data.expense;
  assert.equal(res.data.data.vendor.created, true);
  assert.equal(e.vendor, 'Werkzeug Nord GmbH');
  assert.equal(e.category, 'Material');
  assert.equal(e.amount, 213.96);
  assert.equal(e.tax_amount, 34.16);
  assert.equal(String(e.expense_date).slice(0, 10), '2026-09-12');
  assert.equal(e.document_number, 'WN-5001');
  assert.match(e.notes, /E-Rechnung WN-5001, fällig am 26\.09\.2026/);
  assert.equal(e.einvoice.original.filename, 'wn-5001.xml');
  const vendor = await db.get('SELECT * FROM vendors WHERE id=?', e.vendor_id);
  assert.equal(vendor.company_id, company.id);
  assert.equal(vendor.vat_number, 'DE444444444');
  assert.equal(vendor.iban, 'DE89370400440532013000');
  assert.equal(vendor.city, 'Hamburg');

  // Original unverändert aus dem Archiv
  const original = await owner.get(`/api/expenses/${e.id}/einvoice`, { raw: true });
  assert.equal(original.status, 200);
  assert.match(original.headers.get('content-type'), /application\/xml/);
  assert.ok(original.data.equals(xml), 'bitgleich');
  const versions = (await owner.get(`/api/audit/archive/expense/${e.id}`)).data.data;
  assert.equal(versions.length, 1);
  assert.equal(versions[0].number, 'WN-5001');
  const archived = await owner.get(`/api/audit/archive/expense/${e.id}/1/pdf`, { raw: true });
  assert.match(archived.headers.get('content-type'), /application\/xml/);
  assert.ok(archived.data.equals(xml));

  // Dublette – auch als ZUGFeRD-PDF (andere Syntax, gleiche Rechnung)
  const again = await upload(owner, '/api/expenses/einvoice', xml, 'wn-5001.xml');
  assert.equal(again.status, 409);
  const pdf = (await buildInvoicePdf({ ...base, client: buyer, items }, { ...seller, zugferd: true })).buffer;
  const dupPdf = await upload(owner, '/api/expenses/einvoice?dry_run=1', pdf, 'wn-5001.pdf');
  assert.equal(dupPdf.data.data.duplicate.id, e.id);
  assert.deepEqual(dupPdf.data.data.vendor, { id: e.vendor_id, name: 'Werkzeug Nord GmbH', match: 'vat_number' });

  // Nächste Rechnung desselben Lieferanten als ZUGFeRD-PDF: Lieferant wird wiederverwendet
  const pdf2 = (await buildInvoicePdf({ ...base, number: 'WN-5002', client: buyer, items }, { ...seller, name: 'Werkzeug Nord GmbH & Co', zugferd: true })).buffer;
  const second = await upload(owner, '/api/expenses/einvoice', pdf2, 'wn-5002.pdf');
  assert.equal(second.status, 201);
  assert.equal(second.data.data.vendor.created, false);
  assert.equal(second.data.data.expense.vendor_id, e.vendor_id);
  assert.equal(second.data.data.expense.vendor, 'Werkzeug Nord GmbH', 'Name aus dem Lieferantenstamm');
  const pdfOriginal = await owner.get(`/api/expenses/${second.data.data.expense.id}/einvoice`, { raw: true });
  assert.match(pdfOriginal.headers.get('content-type'), /application\/pdf/);
  assert.ok(pdfOriginal.data.equals(pdf2));
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM vendors WHERE company_id=?', company.id)).n, 1);

  const verify = (await owner.get('/api/audit/verify?deep=1')).data.data;
  assert.equal(verify.ok, true, JSON.stringify(verify));
});

test('E-Rechnung importieren: Gutschrift negativ, fremder Erzeuger, Fehler, Periodensperre', opts, async () => {
  const { facturxXml } = require('../../src/zugferd');
  const credit = Buffer.from(facturxXml({ ...base, number: 'WN-G1', invoice_type: 'credit', credit_for: { number: 'WN-5001' } }, seller, buyer, items));
  const res = await upload(owner, '/api/expenses/einvoice', credit, 'gutschrift.xml');
  assert.equal(res.status, 201);
  assert.equal(res.data.data.expense.amount, -213.96);
  assert.equal(res.data.data.expense.tax_amount, -34.16);
  assert.match(res.data.data.expense.notes, /^Gutschrift WN-G1/);

  // PDFBox-ZUGFeRD eines anderen Erzeugers
  const fixture = await upload(owner, '/api/expenses/einvoice?dry_run=1', fs.readFileSync(path.join(FIXTURES, 'zugferd-pdfbox.pdf')), 'fremd.pdf');
  assert.equal(fixture.status, 200);
  assert.equal(fixture.data.data.invoice.number, 'RE-1001');
  assert.ok(fixture.data.data.invoice.warnings.some((w) => /Rechnungsempfänger/.test(w)), 'an eine andere Firma gerichtet');

  assert.equal((await upload(owner, '/api/expenses/einvoice', Buffer.from('<x/>'), 'x.xml')).status, 400);
  assert.equal((await owner.request('POST', '/api/expenses/einvoice', { form: new FormData() })).status, 400);
  const evil = Buffer.from('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><Invoice>&e;</Invoice>');
  const xxe = await upload(owner, '/api/expenses/einvoice', evil, 'xxe.xml');
  assert.equal(xxe.status, 400);
  assert.match(xxe.data.error, /DOCTYPE/);

  // Periodensperre gilt für das Rechnungsdatum
  assert.equal((await owner.put('/api/settings/company', { lock_date: '2026-09-30' })).status, 200);
  const locked = Buffer.from(facturxXml({ ...base, number: 'WN-5003' }, seller, buyer, items));
  assert.equal((await upload(owner, '/api/expenses/einvoice', locked, 'l.xml')).status, 423);
  assert.equal((await upload(owner, '/api/expenses/einvoice?dry_run=1', locked, 'l.xml')).status, 200, 'Vorschau bleibt möglich');
  await db.run('UPDATE companies SET lock_date=NULL, lock_date_set_at=NULL, lock_date_prev=NULL WHERE id=?', company.id);
});

test('E-Rechnung importieren: Rechte, Mandantentrennung, Löschen archiviert (Original bleibt)', opts, async () => {
  const { xrechnung } = require('../../src/exports');
  const xml = Buffer.from(xrechnung({ ...base, number: 'WN-7000' }, seller, buyer, items));

  await seedUser({ email: 'leser@test.de', companyId: company.id, role: 'viewer' });
  const viewer = app.client();
  await viewer.login('leser@test.de');
  assert.equal((await upload(viewer, '/api/expenses/einvoice', xml, 'v.xml')).status, 403);

  const created = (await upload(owner, '/api/expenses/einvoice', xml, 'wn-7000.xml')).data.data.expense;
  assert.equal((await viewer.get(`/api/expenses/${created.id}/einvoice`, { raw: true })).status, 200, 'Lesen darf der Betrachter');

  await seedUser({ email: 'fremd-import@test.de', companyName: 'Fremd GmbH' });
  const other = app.client();
  await other.login('fremd-import@test.de');
  assert.equal((await other.get(`/api/expenses/${created.id}/einvoice`)).status, 404);
  assert.equal((await other.get(`/api/audit/archive/expense/${created.id}`)).status, 404);
  // Der Lieferant der fremden Firma wird nicht zugeordnet
  const foreign = await upload(other, '/api/expenses/einvoice?dry_run=1', xml, 'f.xml');
  assert.equal(foreign.data.data.vendor.id, null);
  assert.equal(foreign.data.data.duplicate, null);

  assert.equal((await owner.del(`/api/expenses/${created.id}`)).status, 200);
  assert.equal((await owner.get(`/api/expenses/${created.id}/einvoice`)).status, 404);
  const versions = (await owner.get(`/api/audit/archive/expense/${created.id}`)).data.data;
  assert.deepEqual(versions.map((v) => [v.version, v.status, !!v.pdf_hash]), [[2, 'deleted', false], [1, '', true]]);
  const kept = await owner.get(`/api/audit/archive/expense/${created.id}/1/pdf`, { raw: true });
  assert.ok(kept.data.equals(xml), 'Original bleibt nach dem Löschen im Archiv');
  assert.equal((await owner.get('/api/audit/verify?deep=1')).data.data.ok, true);
});
