'use strict';

/**
 * E2E: Rechnungsablauf über die HTTP-API – Anlegen, PDF, Versand, Teil-/Vollzahlung,
 * Gutschrift, Sammelaktion, öffentlicher Link, Periodensperre und GoBD-Prüfung.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let c;
let client;
const item = (price = 100, qty = 2) => ({ description: 'Beratung', quantity: qty, unit_price: price, tax_rate: 19 });

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'buchhaltung@test.de', companyName: 'Rechnungs GmbH' });
  c = app.client();
  await c.login('buchhaltung@test.de');
  client = (await c.post('/api/clients', { name: 'Kunde AG', email: 'kunde@test.de' })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('Rechnung: anlegen → PDF → versenden → Teilzahlung → bezahlt → Gutschrift', opts, async () => {
  const created = await c.post('/api/invoices', { client_id: client.id, items: [item()] });
  assert.equal(created.status, 201);
  const inv = created.data.data;
  assert.equal(inv.subtotal, 200);
  assert.equal(inv.tax_total, 38);
  assert.equal(inv.total, 238);
  assert.equal(inv.status, 'draft');
  assert.ok(inv.number);

  const pdf = await c.get(`/api/invoices/${inv.id}/pdf`, { raw: true });
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-type'), /application\/pdf/);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');

  assert.equal((await c.post(`/api/invoices/${inv.id}/status`, { status: 'sent' })).status, 200);
  assert.equal((await c.post(`/api/invoices/${inv.id}/status`, { status: 'unsinn' })).status, 400);

  assert.equal((await c.post('/api/payments', { client_id: client.id, invoice_id: inv.id, amount: 38 })).status, 201);
  let now = (await c.get(`/api/invoices/${inv.id}`)).data.data;
  assert.equal(now.status, 'partial');
  assert.equal(now.amount_paid, 38);
  assert.equal(now.balance, 200);
  assert.equal((await c.post('/api/payments', { client_id: client.id, invoice_id: inv.id, amount: 0 })).status, 400);

  assert.equal((await c.post('/api/payments', { client_id: client.id, invoice_id: inv.id, amount: 200 })).status, 201);
  now = (await c.get(`/api/invoices/${inv.id}`)).data.data;
  assert.equal(now.status, 'paid');
  assert.equal(now.balance, 0);
  assert.equal(now.payments.length, 2);

  // Zahlung löschen öffnet die Rechnung wieder
  const last = now.payments.find((p) => p.amount === 200);
  assert.equal((await c.del(`/api/payments/${last.id}`)).status, 200);
  assert.equal((await c.get(`/api/invoices/${inv.id}`)).data.data.status, 'partial');

  const credit = await c.post(`/api/invoices/${inv.id}/credit`);
  assert.equal(credit.status, 201);
  assert.equal(credit.data.data.invoice_type, 'credit');
  assert.equal(credit.data.data.credit_for_invoice_id, inv.id);
  assert.equal(credit.data.data.total, 238);
});

test('Zahlung ohne Rechnung wird auf offene Rechnungen verteilt', opts, async () => {
  const k = (await c.post('/api/clients', { name: 'Verteil KG' })).data.data;
  const i1 = (await c.post('/api/invoices', { client_id: k.id, invoice_date: '2026-01-01', items: [item(100, 1)] })).data.data;
  const i2 = (await c.post('/api/invoices', { client_id: k.id, invoice_date: '2026-02-01', items: [item(100, 1)] })).data.data;
  await c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [i1.id, i2.id] });
  const res = await c.post('/api/payments', { client_id: k.id, amount: 150 });
  assert.equal(res.status, 201);
  assert.equal(res.data.data.applied.length, 2);
  assert.equal((await c.get(`/api/invoices/${i1.id}`)).data.data.status, 'paid', 'älteste zuerst');
  assert.equal((await c.get(`/api/invoices/${i2.id}`)).data.data.amount_paid, 31);
});

test('Sammelaktion: Status für mehrere Rechnungen, leere Auswahl abgewiesen', opts, async () => {
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push((await c.post('/api/invoices', { client_id: client.id, items: [item(10, 1)] })).data.data.id);
  const res = await c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [...ids, 999999] });
  assert.equal(res.status, 200);
  assert.equal(res.data.data.succeeded, 3);
  assert.equal(res.data.data.failed, 1);
  for (const id of ids) assert.equal((await c.get(`/api/invoices/${id}`)).data.data.status, 'sent');
  assert.equal((await c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [] })).status, 400);
  assert.equal((await c.post('/api/invoices/bulk', { action: 'löschen', ids })).status, 400);
});

test('Sammelaktion „als bezahlt markieren“: bucht offenen Betrag, überspringt Entwürfe/Gutschriften', opts, async () => {
  const k = (await c.post('/api/clients', { name: 'Zahler GmbH' })).data.data;
  const open = (await c.post('/api/invoices', { client_id: k.id, items: [item(100, 1)] })).data.data;
  const partial = (await c.post('/api/invoices', { client_id: k.id, items: [item(100, 1)] })).data.data;
  const draft = (await c.post('/api/invoices', { client_id: k.id, items: [item(100, 1)] })).data.data;
  await c.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [open.id, partial.id] });
  await c.post('/api/payments', { client_id: k.id, invoice_id: partial.id, amount: 19 });
  const credit = (await c.post(`/api/invoices/${open.id}/credit`)).data.data;
  await c.post(`/api/invoices/${credit.id}/status`, { status: 'sent' });

  const res = await c.post('/api/invoices/bulk', {
    action: 'mark_paid',
    method: 'cash',
    payment_date: '2026-03-15',
    ids: [open.id, partial.id, draft.id, credit.id],
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.data.succeeded, 2);
  assert.equal(res.data.data.failed, 2);
  const errs = Object.fromEntries(res.data.data.items.filter((i) => i.error).map((i) => [i.id, i]));
  assert.match(errs[draft.id].error, /Entwürfe/);
  assert.equal(errs[draft.id].number, draft.number);
  assert.match(errs[credit.id].error, /Gutschriften/);

  const o = (await c.get(`/api/invoices/${open.id}`)).data.data;
  assert.equal(o.status, 'paid');
  assert.equal(o.balance, 0);
  assert.equal(o.payments.length, 1);
  assert.equal(o.payments[0].amount, 119);
  assert.equal(o.payments[0].method, 'cash');
  assert.equal(String(o.payments[0].payment_date).slice(0, 10), '2026-03-15');
  const p = (await c.get(`/api/invoices/${partial.id}`)).data.data;
  assert.equal(p.status, 'paid');
  assert.deepEqual(p.payments.map((x) => x.amount).sort((a, b) => a - b), [19, 100], 'nur der Restbetrag wird gebucht');
  assert.equal((await c.get(`/api/invoices/${draft.id}`)).data.data.amount_paid, 0);

  // Zweiter Lauf: nichts mehr offen, keine Doppelbuchung
  const again = await c.post('/api/invoices/bulk', { action: 'mark_paid', ids: [open.id] });
  assert.equal(again.data.data.failed, 1);
  assert.match(again.data.data.items[0].error, /Kein offener Betrag/);
  assert.equal((await c.get(`/api/invoices/${open.id}`)).data.data.payments.length, 1);

  assert.equal((await c.post('/api/invoices/bulk', { action: 'mark_paid', payment_date: '2026-02-31', ids: [open.id] })).status, 400);
});

test('Sammelaktion Angebote: Status, Umwandeln (einmalig), Löschen', opts, async () => {
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push((await c.post('/api/quotes', { client_id: client.id, items: [item(50, 1)] })).data.data.id);
  const [q1, q2, q3] = ids;

  const st = await c.post('/api/quotes/bulk', { action: 'status', status: 'sent', ids: [...ids, 999999] });
  assert.equal(st.status, 200);
  assert.equal(st.data.data.succeeded, 3);
  assert.equal(st.data.data.failed, 1);
  for (const id of ids) assert.equal((await c.get(`/api/quotes/${id}`)).data.data.status, 'sent');

  const conv = await c.post('/api/quotes/bulk', { action: 'convert', ids: [q1, q2] });
  assert.equal(conv.data.data.succeeded, 2);
  for (const it of conv.data.data.items) {
    const inv = (await c.get(`/api/invoices/${it.invoice_id}`)).data.data;
    assert.equal(inv.number, it.invoice_number);
    assert.equal(inv.status, 'draft');
    assert.equal(inv.total, 59.5);
  }
  assert.equal((await c.get(`/api/quotes/${q1}`)).data.data.status, 'converted');
  const twice = await c.post('/api/quotes/bulk', { action: 'convert', ids: [q1] });
  assert.equal(twice.data.data.failed, 1, 'kein zweites Umwandeln');
  const back = await c.post('/api/quotes/bulk', { action: 'status', status: 'draft', ids: [q1] });
  assert.equal(back.data.data.failed, 1, 'umgewandelte Angebote behalten ihren Status');

  const del = await c.post('/api/quotes/bulk', { action: 'delete', ids: [q3] });
  assert.equal(del.data.data.succeeded, 1);
  assert.equal((await c.get(`/api/quotes/${q3}`)).status, 404);

  assert.equal((await c.post('/api/quotes/bulk', { action: 'status', status: 'sent', ids: [] })).status, 400);
  assert.equal((await c.post('/api/quotes/bulk', { action: 'status', status: 'converted', ids })).status, 400);
  assert.equal((await c.post('/api/quotes/bulk', { action: 'email', ids })).status, 400);
});

test('Sammelaktionen sind mandantengetrennt', opts, async () => {
  const inv = (await c.post('/api/invoices', { client_id: client.id, items: [item()] })).data.data;
  await c.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });
  const quote = (await c.post('/api/quotes', { client_id: client.id, items: [item()] })).data.data;

  await seedUser({ email: 'fremd-bulk@test.de', companyName: 'Fremd GmbH' });
  const other = app.client();
  await other.login('fremd-bulk@test.de');
  const r1 = await other.post('/api/invoices/bulk', { action: 'mark_paid', ids: [inv.id] });
  assert.equal(r1.data.data.failed, 1);
  const r2 = await other.post('/api/quotes/bulk', { action: 'delete', ids: [quote.id] });
  assert.equal(r2.data.data.failed, 1);
  assert.equal((await c.get(`/api/invoices/${inv.id}`)).data.data.amount_paid, 0);
  assert.equal((await c.get(`/api/quotes/${quote.id}`)).status, 200);
});

test('Öffentlicher Link: ohne Login lesbar, markiert als angesehen', opts, async () => {
  const inv = (await c.post('/api/invoices', { client_id: client.id, items: [item()] })).data.data;
  await c.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });
  assert.ok(inv.public_token);

  const anon = app.client();
  const pub = await anon.get(`/api/public/invoice/${inv.public_token}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.data.data.invoice.number, inv.number);
  assert.equal(pub.data.data.client.name, 'Kunde AG');
  const pdf = await anon.get(`/api/public/invoice/${inv.public_token}/pdf`, { raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');
  assert.equal((await c.get(`/api/invoices/${inv.id}`)).data.data.status, 'viewed');
  // Wiederholte Abrufe kommen aus dem Cache, eine Zahlung erzeugt das PDF sofort neu
  const again = await anon.get(`/api/public/invoice/${inv.public_token}/pdf`, { raw: true });
  assert.ok(again.data.equals(pdf.data), 'identisches PDF aus dem Cache');
  await new Promise((r) => setTimeout(r, 1100)); // PDFKit schreibt das Erstellungsdatum sekundengenau
  assert.equal((await c.post('/api/payments', { client_id: client.id, invoice_id: inv.id, amount: 10 })).status, 201);
  const paid = await anon.get(`/api/public/invoice/${inv.public_token}/pdf`, { raw: true });
  assert.equal(paid.status, 200);
  assert.ok(!paid.data.equals(pdf.data), 'nach der Zahlung neu erzeugt');
  assert.equal((await anon.get('/api/public/invoice/gibt-es-nicht')).status, 404);
  assert.equal((await anon.get(`/api/invoices/${inv.id}`)).status, 401, 'interne API bleibt geschützt');
});

test('Periodensperre (GoBD): Buchungen im gesperrten Zeitraum ⇒ 423', opts, async () => {
  const old = (await c.post('/api/invoices', { client_id: client.id, invoice_date: '2020-06-30', items: [item()] })).data.data;
  assert.equal((await c.put('/api/settings/company', { lock_date: '2020-12-31', lock_note: 'Jahresabschluss 2020' })).status, 200);
  try {
    assert.equal((await c.post('/api/invoices', { client_id: client.id, invoice_date: '2020-12-31', items: [item()] })).status, 423);
    assert.equal((await c.put(`/api/invoices/${old.id}`, { client_id: client.id, invoice_date: '2020-06-30', items: [item(1, 1)] })).status, 423);
    assert.equal((await c.del(`/api/invoices/${old.id}`)).status, 423);
    assert.equal((await c.post(`/api/invoices/${old.id}/status`, { status: 'cancelled' })).status, 423);
    assert.equal((await c.post('/api/payments', { client_id: client.id, invoice_id: old.id, amount: 1, payment_date: '2020-07-01' })).status, 423);
    assert.equal((await c.post('/api/invoices/bulk', { action: 'mark_paid', payment_date: '2020-07-01', ids: [old.id] })).status, 423);
    assert.equal((await c.post('/api/expenses', { amount: 10, expense_date: '2020-01-15' })).status, 423);
    assert.equal((await c.post('/api/quotes', { client_id: client.id, quote_date: '2020-01-15', items: [item()] })).status, 423);
    // Nach der Sperre bleibt alles möglich
    assert.equal((await c.post('/api/invoices', { client_id: client.id, invoice_date: '2021-01-01', items: [item()] })).status, 201);
    assert.equal((await c.post('/api/expenses', { amount: 10, expense_date: '2021-01-01' })).status, 201);
    assert.equal((await c.get(`/api/invoices/${old.id}`)).data.data.total, 238, 'gesperrter Beleg unverändert');
  } finally {
    await c.put('/api/settings/company', { lock_date: '', lock_note: '', lock_reason: 'Testende' });
  }
});

test('GoBD: Löschen wird archiviert, Hash-Kette und Archiv bleiben gültig', opts, async () => {
  const inv = (await c.post('/api/invoices', { client_id: client.id, items: [item()] })).data.data;
  assert.equal((await c.del(`/api/invoices/${inv.id}`)).status, 200);
  assert.equal((await c.get(`/api/invoices/${inv.id}`)).status, 404);

  const versions = await c.get(`/api/audit/archive/invoice/${inv.id}`);
  assert.equal(versions.status, 200);
  assert.ok(JSON.stringify(versions.data).includes(inv.number), 'gelöschte Rechnung bleibt im Archiv');

  const verify = await c.get('/api/audit/verify?deep=1');
  assert.equal(verify.status, 200);
  assert.equal(verify.data.data.ok, true, JSON.stringify(verify.data.data));
  assert.ok(verify.data.data.chain.count > 10);
  assert.ok(verify.data.data.archive.count > 5);
});

test('XRechnung: Pflichtangaben prüfen, Gutschrift als CreditNote 381, fremde Firma 404', opts, async () => {
  // Ohne Fälligkeit/Zahlungsbedingungen ungültig (BR-CO-25)
  const noDue = (await c.post('/api/invoices', { client_id: client.id, items: [item()] })).data.data;
  const noDueCheck = (await c.get(`/api/invoices/${noDue.id}/xrechnung/check`)).data.data;
  assert.ok(noDueCheck.issues.some((i) => i.level === 'error' && i.field === 'invoice.due_date'));

  const inv = (await c.post('/api/invoices', { client_id: client.id, due_date: '2026-12-31', items: [item()] })).data.data;
  // Ohne Telefon, Anschrift und Steuerkennung ist die XRechnung ungültig
  let check = (await c.get(`/api/invoices/${inv.id}/xrechnung/check`)).data.data;
  assert.equal(check.valid, false);
  const errors = check.issues.filter((i) => i.level === 'error').map((i) => i.field);
  for (const f of ['company.phone', 'company.address', 'company.vat_number', 'client.address']) assert.ok(errors.includes(f), f);
  // Das XML kommt trotzdem, die Kopfzeile meldet es als ungültig
  const invalidXml = await c.get(`/api/invoices/${inv.id}/xrechnung`);
  assert.equal(invalidXml.status, 200);
  assert.equal(invalidXml.headers.get('x-einvoice-valid'), 'false');

  assert.equal((await c.put('/api/settings/company', {
    email: 'rechnung@test.de', phone: '+49 30 123456', postal_code: '10115', city: 'Berlin',
    tax_number: '30/123/45678', bank_details: 'Testbank · IBAN DE89 3704 0044 0532 0130 00 · BIC COBADEFFXXX',
  })).status, 200);
  assert.equal((await c.put(`/api/clients/${client.id}`, {
    name: 'Kunde AG', email: 'kunde@test.de', postal_code: '20095', city: 'Hamburg', buyer_reference: '04011000-12345-34',
  })).status, 200);
  check = (await c.get(`/api/invoices/${inv.id}/xrechnung/check`)).data.data;
  assert.deepEqual(check, { valid: true, issues: [] });

  const xmlRes = await c.get(`/api/invoices/${inv.id}/xrechnung`);
  assert.equal(xmlRes.headers.get('x-einvoice-valid'), 'true');
  const xml = xmlRes.data;
  assert.match(xml, /<cbc:BuyerReference>04011000-12345-34<\/cbc:BuyerReference>/);
  assert.match(xml, /<cbc:CompanyID>30\/123\/45678<\/cbc:CompanyID><cac:TaxScheme><cbc:ID>FC</);
  assert.match(xml, /<cbc:ID>DE89370400440532013000<\/cbc:ID>/);

  // Gutschrift: UBL-CreditNote mit Verweis auf die Ursprungsrechnung (vorher als Rechnung 380 exportiert)
  await c.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });
  const credit = (await c.post(`/api/invoices/${inv.id}/credit`, {})).data.data;
  const creditXml = (await c.get(`/api/invoices/${credit.id}/xrechnung`)).data;
  assert.match(creditXml, /<CreditNote xmlns=/);
  assert.match(creditXml, /<cbc:CreditNoteTypeCode>381<\/cbc:CreditNoteTypeCode>/);
  assert.match(creditXml, new RegExp(`<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>${inv.number}</cbc:ID><cbc:IssueDate>`));

  // Mandantentrennung
  await seedUser({ email: 'fremd-xr@test.de', companyName: 'Fremd GmbH' });
  const other = app.client();
  await other.login('fremd-xr@test.de');
  assert.equal((await other.get(`/api/invoices/${inv.id}/xrechnung/check`)).status, 404);
  assert.equal((await other.get(`/api/invoices/${inv.id}/xrechnung`)).status, 404);
});

/** Eingebettete Datei (factur-x.xml) aus einem PDF lesen – pdfkit komprimiert den Stream mit zlib. */
function embeddedXml(buf) {
  const s = buf.toString('latin1');
  const m = /\/Type \/EmbeddedFile[\s\S]*?stream\r?\n/.exec(s);
  if (!m) return null;
  const start = m.index + m[0].length;
  return require('zlib').inflateSync(buf.subarray(start, s.indexOf('endstream', start))).toString('utf8');
}

test('ZUGFeRD: PDF/A-3 mit factur-x.xml bei Download, Portal und öffentlichem Link; sonst normales PDF', opts, async () => {
  const kunde = (await c.post('/api/clients', { name: 'ZUGFeRD Kunde GmbH', email: 'zf@kunde.de', postal_code: '20095', city: 'Hamburg', vat_number: 'DE987654321' })).data.data;
  const inv = (await c.post('/api/invoices', { client_id: kunde.id, due_date: '2026-12-31', terms: 'Zahlbar bis zum Fälligkeitsdatum.', items: [item()] })).data.data;
  // Firma ohne Telefon: für die XRechnung unvollständig, für ZUGFeRD (EN 16931) nicht
  assert.equal((await c.put('/api/settings/company', {
    email: 'rechnung@test.de', phone: '', postal_code: '10115', city: 'Berlin', vat_number: 'DE123456789',
    bank_details: 'IBAN DE89 3704 0044 0532 0130 00', zugferd: false,
  })).status, 200);
  assert.ok((await c.get(`/api/invoices/${inv.id}/xrechnung/check`)).data.data.issues.some((i) => i.field === 'company.phone'));
  assert.deepEqual((await c.get(`/api/invoices/${inv.id}/xrechnung/check?format=zugferd`)).data.data, { valid: true, issues: [] });

  // Ausgeschaltet (Standard): bisheriges PDF
  let pdf = (await c.get(`/api/invoices/${inv.id}/pdf`, { raw: true })).data;
  assert.equal(embeddedXml(pdf), null);
  assert.equal(pdf.subarray(0, 8).toString(), '%PDF-1.3');

  assert.equal((await c.put('/api/settings/company', { zugferd: true })).status, 200);
  assert.equal((await c.get('/api/settings/company')).data.data.zugferd, true);
  pdf = (await c.get(`/api/invoices/${inv.id}/pdf`, { raw: true })).data;
  assert.equal(pdf.subarray(0, 8).toString(), '%PDF-1.7');
  assert.ok(pdf.toString('latin1').includes('/AFRelationship /Alternative'));
  let xml = embeddedXml(pdf);
  assert.match(xml, /<rsm:CrossIndustryInvoice /);
  assert.match(xml, new RegExp(`<ram:ID>${inv.number}</ram:ID>`));
  assert.match(xml, /<ram:TypeCode>380<\/ram:TypeCode>/);

  // Gutschrift: 381 mit Verweis auf die Ursprungsrechnung (nur zu ausgestellten Rechnungen)
  await c.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });
  const credit = (await c.post(`/api/invoices/${inv.id}/credit`, {})).data.data;
  xml = embeddedXml((await c.get(`/api/invoices/${credit.id}/pdf`, { raw: true })).data);
  assert.match(xml, /<ram:TypeCode>381<\/ram:TypeCode>/);
  assert.match(xml, new RegExp(`<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${inv.number}</ram:IssuerAssignedID>`));
  assert.equal((await c.get(`/api/invoices/${credit.id}`)).data.data.credit_for, undefined, 'Verweis landet nicht im Datensatz');

  // GoBD-Archiv: Die neue Version enthält das PDF so, wie es an Kunden geht – mit eingebetteter E-Rechnung
  assert.equal((await c.post(`/api/invoices/${credit.id}/status`, { status: 'sent' })).status, 200);
  const versions = (await c.get(`/api/audit/archive/invoice/${credit.id}`)).data.data;
  const archived = (await c.get(`/api/audit/archive/invoice/${credit.id}/${versions[0].version}/pdf`, { raw: true })).data;
  assert.match(embeddedXml(archived), new RegExp(`<ram:IssuerAssignedID>${inv.number}</ram:IssuerAssignedID>`));
  const verify = (await c.get('/api/audit/verify?deep=1')).data.data;
  assert.equal(verify.ok, true, JSON.stringify(verify));

  // Gutschrift ohne Zahlungsbedingungen (Rechnung hatte nur eine Fälligkeit): im CII ungültig → normales PDF + Hinweis
  const nurFaellig = (await c.post('/api/invoices', { client_id: kunde.id, due_date: '2026-12-31', items: [item()] })).data.data;
  await c.post(`/api/invoices/${nurFaellig.id}/status`, { status: 'sent' });
  const credit2 = (await c.post(`/api/invoices/${nurFaellig.id}/credit`, {})).data.data;
  assert.deepEqual((await c.get(`/api/invoices/${credit2.id}/xrechnung/check?format=zugferd`)).data.data.issues.map((i) => i.field), ['invoice.terms']);
  assert.equal(embeddedXml((await c.get(`/api/invoices/${credit2.id}/pdf`, { raw: true })).data), null);

  // Proforma bleibt ein normales PDF
  const proforma = (await c.post('/api/invoices', { client_id: kunde.id, invoice_type: 'proforma', due_date: '2026-12-31', items: [item()] })).data.data;
  assert.equal(proforma.invoice_type, 'proforma');
  assert.equal(embeddedXml((await c.get(`/api/invoices/${proforma.id}/pdf`, { raw: true })).data), null);

  // Öffentlicher Link und Kundenportal liefern dasselbe ZUGFeRD-PDF
  await c.post(`/api/invoices/${inv.id}/status`, { status: 'sent' });
  const anon = app.client();
  assert.match(embeddedXml((await anon.get(`/api/public/invoice/${inv.public_token}/pdf`, { raw: true })).data), /<rsm:CrossIndustryInvoice /);
  assert.equal((await c.post(`/api/clients/${kunde.id}/portal`, { enabled: true, password: 'portal-geheim-1' })).status, 200);
  const portal = app.client();
  assert.equal((await portal.post('/api/portal/login', { email: 'zf@kunde.de', password: 'portal-geheim-1' })).status, 200);
  assert.match(embeddedXml((await portal.get(`/api/portal/invoices/${inv.id}/pdf`, { raw: true })).data), new RegExp(`<ram:ID>${inv.number}</ram:ID>`));

  // Fehlen Pflichtangaben, kommt das normale PDF; die Prüfung nennt den Grund
  const ohneOrt = (await c.post('/api/clients', { name: 'Ohne Ort', email: 'oo@kunde.de' })).data.data;
  const inv2 = (await c.post('/api/invoices', { client_id: ohneOrt.id, due_date: '2026-12-31', items: [item()] })).data.data;
  assert.equal(embeddedXml((await c.get(`/api/invoices/${inv2.id}/pdf`, { raw: true })).data), null);
  const check = (await c.get(`/api/invoices/${inv2.id}/xrechnung/check?format=zugferd`)).data.data;
  assert.equal(check.valid, false);
  assert.deepEqual(check.issues.filter((i) => i.level === 'error').map((i) => i.field), ['client.address']);

  assert.equal((await c.put('/api/settings/company', { zugferd: false })).status, 200);
});
