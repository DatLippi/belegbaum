'use strict';

/**
 * E2E: CSV import of further entities (clients, products, expenses, payments, projects,
 * tasks, vendors, time entries, quotes, invoices) including dry run, row errors, tenant separation,
 * period lock and GoBD archive.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let a; // owner of company A
let b; // owner of company B
let companyA;

const imp = (client, kind, csv, query = '') => client.post(`/api/import/${kind}${query}`, { csv });
const count = async (table, companyId = companyA.id) => (await db.get(`SELECT COUNT(*)::int AS n FROM ${table} WHERE company_id=?`, companyId)).n;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  db = require('../helpers/testDb').db;
  await require('../helpers/testDb').reset();
  companyA = (await seedUser({ email: 'a@test.de', companyName: 'Firma A' })).company;
  await seedUser({ email: 'b@test.de', companyName: 'Firma B' });
  await seedUser({ email: 'viewer@test.de', companyId: companyA.id, role: 'viewer' });
  a = app.client();
  await a.login('a@test.de');
  b = app.client();
  await b.login('b@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('templates: all kinds, BOM + header, unknown kind = 404', opts, async () => {
  for (const kind of ['clients', 'products', 'expenses', 'payments', 'projects', 'tasks', 'vendors', 'time_entries', 'quotes', 'invoices', 'legacy_invoices']) {
    const res = await a.get(`/api/import/templates/${kind}`, { raw: true }); // fetch().text() would remove the BOM
    assert.equal(res.status, 200, kind);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.deepEqual([...res.data.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${kind}: BOM`);
    assert.ok(res.data.toString('utf8').trim().split('\n').length >= 2, `${kind}: header and sample row`);
    if (kind === 'clients' || kind === 'products' || kind === 'vendors') {
      // The template itself must be importable (header rows match the aliases)
      const dry = await imp(a, kind, res.data.toString('utf8'), '?dry_run=1');
      assert.equal(dry.data.data.created, 1, `${kind}: ${JSON.stringify(dry.data.data)}`);
      assert.equal(dry.data.data.errors.length, 0);
    }
  }
  assert.equal((await a.get('/api/import/templates/unbekannt')).status, 404);
  assert.equal((await imp(a, 'unbekannt', 'a\n1')).status, 404);
});

test('clients: backwards compatible, duplicates, row errors, escapes and multi-line cells', opts, async () => {
  const csv = [
    'Name;E-Mail;Ort;USt-IdNr.',
    'Alpha GmbH;alpha@test.de;Berlin;DE123',
    '"Beta ""Bau"" AG";beta@test.de;"Ham-\nburg";',
    ';ohne@name.de;Köln;',
    'Alpha GmbH;alpha@test.de;Berlin;',
    'Gamma;;Bonn;',
  ].join('\n');
  const dry = await imp(a, 'clients', csv, '?dry_run=1');
  assert.equal(dry.status, 200);
  assert.equal(dry.data.data.dry_run, true);
  assert.equal(dry.data.data.created, 3);
  assert.equal(await count('clients'), 0, 'a dry run writes nothing');

  const res = await imp(a, 'clients', csv);
  assert.equal(res.status, 200);
  const d = res.data.data;
  assert.equal(d.created, 3);
  assert.equal(d.skipped, 2);
  assert.equal(d.dry_run, false);
  assert.deepEqual(d.errors.map((e) => e.row), [3], 'row 3 (without a name); the header does not count');
  assert.match(d.errors[0].message, /Name/);
  assert.deepEqual(d.warnings.map((w) => w.row), [4], 'duplicate in row 4');
  const beta = await db.get("SELECT * FROM clients WHERE company_id=? AND email='beta@test.de'", companyA.id);
  assert.equal(beta.name, 'Beta "Bau" AG');
  assert.equal(beta.city, 'Ham-\nburg');
  assert.equal((await db.get("SELECT vat_number FROM clients WHERE company_id=? AND name='Alpha GmbH'", companyA.id)).vat_number, 'DE123', 'the header "USt-IdNr." is recognised');

  // Import again: all duplicates or errors
  const again = (await imp(a, 'clients', csv)).data.data;
  assert.equal(again.created, 0);
  assert.equal(await count('clients'), 3);
});

test('products: tax rate 0 stays 0, empty = 19, duplicates are skipped', opts, async () => {
  const csv = 'Bezeichnung;Preis;Einheit;Steuersatz\nBuch;12,50;Stk.;0\nBeratung;95;Std.;\nBuch;1;Stk.;7\nKaputt;abc;Stk.;19';
  const res = await imp(a, 'products', csv);
  const d = res.data.data;
  assert.equal(d.created, 2);
  assert.equal(d.skipped, 2);
  assert.equal(d.errors.length, 1);
  assert.equal(d.errors[0].row, 4);
  assert.equal(d.warnings[0].row, 3);
  const rows = await db.all('SELECT name, price, tax_rate FROM products WHERE company_id=? ORDER BY id', companyA.id);
  assert.equal(Number(rows[0].tax_rate), 0);
  assert.equal(Number(rows[0].price), 12.5);
  assert.equal(Number(rows[1].tax_rate), 19);
});

test('expenses, projects, tasks: success, error rows and resolving the client by name', opts, async () => {
  const exp = await imp(a, 'expenses', [
    'Datum;Lieferant;Kategorie;Betrag;Steuerbetrag;Kunde;Abrechenbar',
    '15.01.2025;Büro GmbH;Bürobedarf;119,00;19,00;Alpha GmbH;ja',
    '2025-01-16;Bahn;Reisekosten;40;;;nein',
    '2025-01-17;Fehler;Sonstiges;;;;',
    '2025-13-45;Fehler;Sonstiges;5;;;',
    '2025-01-18;Unbekannt;Sonstiges;5;;Gibt es nicht;',
  ].join('\n'));
  assert.equal(exp.data.data.created, 2);
  assert.deepEqual(exp.data.data.errors.map((e) => e.row), [3, 4, 5]);
  assert.match(exp.data.data.errors[2].message, /Kunde „Gibt es nicht“ nicht gefunden/);
  const e1 = await db.get("SELECT * FROM expenses WHERE company_id=? AND vendor='Büro GmbH'", companyA.id);
  assert.equal(new Date(e1.expense_date).getFullYear(), 2025);
  assert.equal((await db.get("SELECT to_char(expense_date,'YYYY-MM-DD') AS d FROM expenses WHERE id=?", e1.id)).d, '2025-01-15');
  assert.equal(Number(e1.amount), 119);
  assert.ok(e1.billable);
  assert.ok(e1.client_id);

  const pr = await imp(a, 'projects', 'Name;Kunde;Budget;Stundensatz;Start;Status\nRelaunch;Alpha GmbH;5000;95;01.01.2025;active\nOhne Kunde;;;;;\nMist;Nope;;;;\nStatus;;;;;kaputt');
  assert.equal(pr.data.data.created, 2);
  assert.deepEqual(pr.data.data.errors.map((e) => e.row), [3, 4]);

  const tk = await imp(a, 'tasks', 'Projekt;Beschreibung;Abrechenbar;Stundensatz\nRelaunch;Konzept;ja;95\nRelaunch;Design;;\nGibt es nicht;X;;\nRelaunch;;;');
  assert.equal(tk.data.data.created, 2);
  assert.deepEqual(tk.data.data.errors.map((e) => e.row), [3, 4]);
  const tasks = await db.all('SELECT * FROM tasks WHERE company_id=? ORDER BY id', companyA.id);
  assert.equal(tasks.length, 2);
  assert.equal(tasks[1].billable, true, 'empty = billable');
  assert.ok(tasks.every((t) => t.project_id));
});

test('vendors and time entries: duplicates, formats of the duration, default hourly rate, tenant separation', opts, async () => {
  const ven = await imp(a, 'vendors', 'Name;E-Mail;IBAN\nBüro GmbH;rechnung@buero.de;de02 1203 0000 0000 2020 51\nbüro gmbh;;\n;x@y.de;');
  assert.equal(ven.data.data.created, 1);
  assert.deepEqual(ven.data.data.warnings.map((w) => w.row), [2], 'same name = duplicate');
  assert.deepEqual(ven.data.data.errors.map((e) => e.row), [3], 'name is missing');
  const vendor = await db.get("SELECT * FROM vendors WHERE company_id=? AND name='Büro GmbH'", companyA.id);
  assert.equal(vendor.iban, 'DE02120300000000202051');
  assert.equal(vendor.email, 'rechnung@buero.de');

  const time = await imp(a, 'time_entries', [
    'Datum;Projekt;Aufgabe;Dauer;Beschreibung;Abrechenbar;Stundensatz',
    '15.01.2025;Relaunch;Konzept;1,5;Workshop;ja;',
    '2025-01-16;Relaunch;Design;0:45;Entwurf;nein;',
    '2025-01-17;;;2;Intern;;80',
    '2025-01-18;Relaunch;Gibt es nicht;1;x;;',
    '2025-01-18;;Konzept;1;x;;',
    '2025-01-18;Relaunch;;0;x;;',
    '2025-01-18;Relaunch;;25;x;;',
    '15.01.2025;Relaunch;Konzept;1:30;Workshop;ja;',
  ].join('\n'));
  assert.equal(time.data.data.created, 3, JSON.stringify(time.data.data));
  assert.deepEqual(time.data.data.errors.map((e) => e.row), [4, 5, 6, 7]);
  assert.match(time.data.data.errors[0].message, /Aufgabe „Gibt es nicht“ im Projekt nicht gefunden/);
  assert.match(time.data.data.errors[3].message, /über 24 Stunden/);
  assert.deepEqual(time.data.data.warnings.map((w) => w.row), [8], 'same entry = duplicate');

  const userA = await db.get("SELECT id FROM users WHERE email='a@test.de'");
  const entries = await db.all(
    "SELECT minutes, hourly_rate, billable, user_id, project_id, task_id, to_char(entry_date,'YYYY-MM-DD') AS d FROM time_entries WHERE company_id=? ORDER BY entry_date",
    companyA.id
  );
  assert.deepEqual(entries.map((e) => [e.d, e.minutes, Number(e.hourly_rate), e.billable]), [
    ['2025-01-15', 90, 95, true],
    ['2025-01-16', 45, 95, false],
    ['2025-01-17', 120, 80, true],
  ], 'rate: task (95), otherwise project (95), otherwise as given');
  assert.ok(entries.every((e) => e.user_id === userA.id));
  assert.ok(entries[0].task_id && entries[0].project_id);
  assert.equal(entries[2].project_id, null);

  // Company B does not see A's projects; a viewer may not import
  const foreign = await imp(b, 'time_entries', 'Datum;Projekt;Dauer\n2025-01-15;Relaunch;1');
  assert.match(foreign.data.data.errors[0].message, /Projekt „Relaunch“ nicht gefunden/);
  const v = app.client();
  await v.login('viewer@test.de');
  assert.equal((await imp(v, 'time_entries', 'Dauer\n1')).status, 403);
  assert.equal((await imp(v, 'vendors', 'Name\nX')).status, 403);
});

test('invoices: draft with a new number, line items, note, archive + audit chain', opts, async () => {
  const csv = [
    'Rechnungsnummer;Kunde;Datum;Fällig;Leistung von;Leistung bis;Beschreibung;Menge;Einzelpreis;Steuersatz;Rabatt;Notiz',
    'ALT-1001;Alpha GmbH;15.01.2025;29.01.2025;02.01.2025;14.01.2025;Webentwicklung;10;100;19;;Aus Altsystem',
    'ALT-1001;;;;;;Hosting;1;50;0;;',
    'ALT-1002;Unbekannter Kunde;2025-02-01;;;;Leistung;1;10;19;;',
    'ALT-1003;Alpha GmbH;2025-02-01;;;;;1;10;19;;',
    ';Alpha GmbH;2025-02-01;;;;Ohne Nummer;1;10;19;;',
    'ALT-1004;Alpha GmbH;2025-02-02;;;;Leistung;1;200;19;;',
    'ALT-1005;Alpha GmbH;2025-02-02;;2025-02-02;2025-02-01;Leistung;1;200;19;;',
  ].join('\n');
  const dry = await imp(a, 'invoices', csv, '?dry_run=1');
  assert.equal(dry.data.data.created, 2);
  assert.equal(dry.data.data.errors.length, 4);
  assert.equal(await count('invoices'), 0, 'a dry run creates nothing');

  const auditBefore = (await a.get('/api/audit/stats')).data;
  const res = await imp(a, 'invoices', csv);
  const d = res.data.data;
  assert.equal(d.created, 2);
  assert.equal(d.skipped, 4);
  assert.deepEqual(d.errors.map((e) => e.row), [3, 4, 5, 7], 'row 7: the service period ends before it starts');
  assert.equal(d.documents.length, 2);
  assert.equal(d.documents[0].source, 'ALT-1001');
  assert.notEqual(d.documents[0].number, 'ALT-1001', 'new number from the number range');

  const inv = (await a.get(`/api/invoices/${d.documents[0].id}`)).data.data;
  assert.equal(inv.status, 'draft');
  assert.equal(inv.number, d.documents[0].number);
  assert.equal(inv.items.length, 2);
  assert.equal(inv.total, 1000 * 1.19 + 50);
  assert.match(inv.notes, /Aus Altsystem/);
  assert.match(inv.notes, /Import: ALT-1001/);
  assert.equal(String(inv.invoice_date).slice(0, 10), '2025-01-15');
  assert.deepEqual([inv.service_from, inv.service_to], ['2025-01-02', '2025-01-14']);
  const other = (await a.get(`/api/invoices/${d.documents[1].id}`)).data.data;
  assert.equal(other.service_from, null, 'nothing is invented when the column is empty');

  const archived = await db.get("SELECT COUNT(*)::int AS n FROM archive_documents WHERE company_id=? AND entity='invoice' AND entity_id=?", companyA.id, inv.id);
  assert.ok(archived.n >= 1, 'document archived');
  const auditAfter = (await a.get('/api/audit/stats')).data;
  assert.ok(JSON.stringify(auditAfter) !== JSON.stringify(auditBefore), 'the hash chain was continued');
  const verify = await a.get('/api/audit/verify?deep=1');
  assert.equal(verify.data.data.ok, true);
});

test('quotes: several rows = one quote, always a draft with a new number', opts, async () => {
  const csv = [
    'Angebotsnummer;Kunde;Datum;Gültig bis;Beschreibung;Menge;Einzelpreis;Steuersatz;Rabatt',
    'ANG-1;Alpha GmbH;2025-03-01;2025-03-31;Konzept;2;100;19;',
    'ANG-1;;;;Umsetzung;1;300;19;10',
    'ANG-2;"Beta ""Bau"" AG";2025-03-02;;Beratung;1;100;19;',
  ].join('\n');
  const res = await imp(a, 'quotes', csv);
  const d = res.data.data;
  assert.equal(d.created, 2, JSON.stringify(d));
  assert.equal(d.errors.length, 0);
  const q = (await a.get(`/api/quotes/${d.documents[0].id}`)).data.data;
  assert.equal(q.status, 'draft');
  assert.equal(q.items.length, 2);
  assert.notEqual(q.number, 'ANG-1');
  assert.match(q.notes, /Import: ANG-1/);
  assert.equal(q.subtotal, 200 + 270);
  const archived = await db.get("SELECT COUNT(*)::int AS n FROM archive_documents WHERE company_id=? AND entity='quote' AND entity_id=?", companyA.id, q.id);
  assert.ok(archived.n >= 1);
  assert.equal((await a.get('/api/audit/verify?deep=1')).data.data.ok, true);
});

test('payments: book to sent invoices, balance/status, error rows', opts, async () => {
  const invoices = (await a.get('/api/invoices')).data.data;
  const inv = invoices.find((i) => i.notes && i.notes.includes('ALT-1001'));
  const inv2 = invoices.find((i) => i.notes && i.notes.includes('ALT-1004'));
  assert.equal((await a.post(`/api/invoices/${inv.id}/status`, { status: 'sent' })).status, 200);
  const csv = [
    'Rechnungsnummer;Betrag;Datum;Methode;Referenz',
    `${inv.number};500,00;2025-02-01;Überweisung;Teil 1`,
    'GIBT-ES-NICHT;10;2025-02-01;;',
    `${inv.number};0;2025-02-01;;`,
    `${inv.number};5000;2025-02-02;;`,
    `${inv.number};100;2025-02-03;kryptisch;`,
    `${inv2.number};50;2025-02-03;;`,
  ].join('\n');
  const dry = await imp(a, 'payments', csv, '?dry_run=1');
  assert.equal(dry.data.data.created, 1);
  assert.equal(await count('payments'), 0);

  const res = await imp(a, 'payments', csv);
  const d = res.data.data;
  assert.equal(d.created, 1);
  assert.deepEqual(d.errors.map((e) => e.row), [2, 3, 4, 5, 6]);
  assert.match(d.errors[0].message, /nicht gefunden/);
  assert.match(d.errors[3].message, /Zahlungsart/);
  assert.match(d.errors[4].message, /Entwurf/, 'a payment to a draft is rejected');
  let after = (await a.get(`/api/invoices/${inv.id}`)).data.data;
  assert.equal(after.amount_paid, 500);
  assert.equal(after.status, 'partial');
  assert.equal(after.balance, round2(after.total - 500));

  // Remaining payment -> paid
  const rest = round2(after.total - 500);
  const res2 = await imp(a, 'payments', `Rechnungsnummer;Betrag;Datum\n${inv.number};${String(rest).replace('.', ',')};2025-02-10`);
  assert.equal(res2.data.data.created, 1, JSON.stringify(res2.data.data));
  after = (await a.get(`/api/invoices/${inv.id}`)).data.data;
  assert.equal(after.status, 'paid');
  assert.equal(await count('payments'), 2);
});

function round2(n) {
  return Math.round(n * 100) / 100;
}

test('period lock: row error (423 message) instead of an abort', opts, async () => {
  await db.run("UPDATE companies SET lock_date='2024-12-31' WHERE id=?", companyA.id);
  try {
    const before = await count('expenses');
    const res = await imp(a, 'expenses', 'Datum;Betrag\n2024-06-01;10\n2025-06-01;20');
    assert.equal(res.status, 200);
    assert.equal(res.data.data.created, 1);
    assert.equal(res.data.data.errors.length, 1);
    assert.equal(res.data.data.errors[0].row, 1);
    assert.match(res.data.data.errors[0].message, /gesperrt/);
    assert.equal(await count('expenses'), before + 1);

    const inv = await imp(a, 'invoices', 'Rechnungsnummer;Kunde;Datum;Beschreibung;Einzelpreis\nX-1;Alpha GmbH;2024-06-01;Leistung;10');
    assert.equal(inv.data.data.created, 0);
    assert.match(inv.data.data.errors[0].message, /gesperrt/);
  } finally {
    await db.run('UPDATE companies SET lock_date=NULL WHERE id=?', companyA.id);
  }
});

test('tenant separation: client, invoice and project of another company are not resolved', opts, async () => {
  const invA = (await a.get('/api/invoices')).data.data[0];
  const beforeInv = await count('invoices', (await db.get("SELECT id FROM companies WHERE name='Firma B'")).id);

  const inv = await imp(b, 'invoices', 'Rechnungsnummer;Kunde;Beschreibung;Einzelpreis\nB-1;Alpha GmbH;Leistung;10');
  assert.equal(inv.data.data.created, 0);
  assert.match(inv.data.data.errors[0].message, /Kunde „Alpha GmbH“ nicht gefunden/);

  const exp = await imp(b, 'expenses', 'Betrag;Kunde\n10;Alpha GmbH');
  assert.equal(exp.data.data.created, 0);

  const pr = await imp(b, 'projects', 'Name;Kunde\nX;Alpha GmbH');
  assert.equal(pr.data.data.created, 0);

  const tk = await imp(b, 'tasks', 'Projekt;Beschreibung\nRelaunch;Fremd');
  assert.equal(tk.data.data.created, 0);
  assert.match(tk.data.data.errors[0].message, /Projekt „Relaunch“ nicht gefunden/);

  const pay = await imp(b, 'payments', `Rechnungsnummer;Betrag\n${invA.number};10`);
  assert.equal(pay.data.data.created, 0);
  assert.match(pay.data.data.errors[0].message, /nicht gefunden/);

  assert.equal(await count('invoices', (await db.get("SELECT id FROM companies WHERE name='Firma B'")).id), beforeInv);
  assert.equal((await a.get(`/api/invoices/${invA.id}`)).data.data.amount_paid, invA.amount_paid, 'the invoice of the other company is unchanged');
});

test('permission, limit and dry run through the body', opts, async () => {
  const v = app.client();
  await v.login('viewer@test.de');
  assert.equal((await imp(v, 'clients', 'Name\nNein')).status, 403);
  assert.equal((await imp(v, 'invoices', 'Rechnungsnummer\nX')).status, 403);
  assert.equal((await v.get('/api/import/templates/clients')).status, 200);

  const rows = ['Name'];
  for (let i = 0; i < 5001; i++) rows.push(`Kunde ${i}`);
  const tooMany = await imp(a, 'clients', rows.join('\n'));
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.data.error, /5000/);

  const before = await count('clients');
  const dry = await a.post('/api/import/clients', { csv: 'Name\nNur Test', dry_run: true });
  assert.equal(dry.data.data.dry_run, true);
  assert.equal(dry.data.data.created, 1);
  assert.equal(await count('clients'), before);

  // empty input is not an error
  assert.equal((await imp(a, 'clients', '')).data.data.created, 0);
});

test('column assignment: suggestion, own assignment, dry run and import', opts, async () => {
  const csv = 'Liste der Kontakte\nKd-Nr;Wer;Wohnt in\n7;Assigned GmbH;Mainz';
  const described = await a.post('/api/import/clients/columns', { csv, header_row: 1 });
  assert.equal(described.status, 200, JSON.stringify(described.data));
  assert.deepEqual(described.data.data.columns.map((c) => c.name), ['Kd-Nr', 'Wer', 'Wohnt in']);
  assert.deepEqual(described.data.data.mapping, {}, 'nothing guessed');

  const input = { csv, header_row: 1, mapping: { name: 1, city: 2, email: null } };
  const before = await count('clients');
  const dry = await a.post('/api/import/clients?dry_run=1', input);
  assert.equal(dry.data.data.created, 1);
  assert.equal(await count('clients'), before, 'a dry run writes nothing');
  assert.equal((await a.post('/api/import/clients', input)).data.data.created, 1);
  const row = await db.get("SELECT city, email FROM clients WHERE company_id=? AND name='Assigned GmbH'", companyA.id);
  assert.deepEqual([row.city, row.email], ['Mainz', '']);

  const missing = await a.post('/api/import/clients', { csv, header_row: 1, mapping: { city: 2 } });
  assert.equal(missing.status, 400);
  assert.equal(missing.data.error, 'Bitte ordne „Name“ eine Spalte zu.');
  assert.equal((await a.post('/api/import/clients', { csv, mapping: { name: 99 } })).status, 400);
  const titled = await a.post('/api/import/clients?dry_run=1', { csv: 'Kunden 2026;\nName;Ort\nTitled GmbH;Bonn', header_row: 1 });
  assert.equal(titled.data.data.created, 1, 'a header row also works without an assignment');
  assert.equal((await a.post('/api/import/unbekannt/columns', { csv })).status, 404);
});

test('column assignment: needs the same right as the import', opts, async () => {
  const viewer = app.client();
  await viewer.login('viewer@test.de');
  assert.equal((await viewer.post('/api/import/clients/columns', { csv: 'Name\nX' })).status, 403);
  assert.equal((await viewer.post('/api/banks/import/columns', { csv: 'Datum;Betrag\n05.01.2026;1' })).status, 403);
});

test('bank statement: dry run stores nothing, unreadable rows are reported and not stored', opts, async () => {
  const csv = 'Girokonto;DE02120300000000202051\nTag;Summe;Wer\n05.01.2026;119,00;Alpha\nmorgen;5;Beta\n06.01.2026;-20,00;Gamma';
  assert.equal((await a.post('/api/banks/import', { csv })).status, 400, 'date and amount are not recognised');
  const input = { csv, header_row: 1, mapping: { booking_date: 0, amount: 1, counterparty: 2 } };
  const before = await count('bank_transactions');
  const dry = await a.post('/api/banks/import?dry_run=1', input);
  assert.equal(dry.status, 200);
  assert.deepEqual([dry.data.data.created, dry.data.data.imported, dry.data.data.total_in, dry.data.data.total_out], [2, 0, 119, 20]);
  assert.equal(dry.data.data.errors[0].message, 'Buchungsdatum „morgen“ ist kein gültiges Datum (erlaubt: JJJJ-MM-TT oder TT.MM.JJJJ)');
  assert.equal(await count('bank_transactions'), before);
  const res = await a.post('/api/banks/import', input);
  assert.equal(res.status, 201);
  assert.equal(res.data.data.imported, 2);
  assert.equal(await count('bank_transactions'), before + 2);
  assert.equal((await b.get('/api/banks')).data.data.length, 0, 'other companies see nothing');
});
