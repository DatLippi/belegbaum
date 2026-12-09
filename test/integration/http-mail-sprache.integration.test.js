'use strict';

/**
 * E2E: Kunden-Mails folgen der Firmensprache (companies.locale) wie das PDF. Eine englische Firma verschickt
 * Rechnung, Mahnung und Erinnerung auf Englisch (Text, Beträge, Daten, Verzugszinsen, Mahngebühr-Position);
 * eine deutsche Firma bleibt Deutsch. Der Test beobachtet `mailer.sendMail`, bevor die Routen es übernehmen.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

require('../helpers/testDb'); // setzt PGDATABASE auf die Testdatenbank, bevor src/mailer src/db.js lädt
const mailer = require('../../src/mailer');

/** @type {{ subject: string, text: string, companyId: number }[]} */
const sent = [];
const originalSendMail = mailer.sendMail;
mailer.sendMail = async (company, msg) => {
  sent.push({ subject: msg.subject, text: msg.text, companyId: company.id });
  return originalSendMail(company, msg);
};

const { startApp, seedUser } = require('../helpers/httpApp');
const { addDays } = require('../../src/utils');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let en;
let de;
let companyEn;
let companyDe;

const lastMail = () => sent[sent.length - 1];

/** Kunde und offene Rechnung (1.234,50 netto, fällig 2026-01-15) anlegen. */
async function invoiceFor(client) {
  const cl = (await client.post('/api/clients', { name: 'Acme Ltd', email: 'billing@acme.example' })).data.data;
  const inv = (await client.post('/api/invoices', {
    client_id: cl.id,
    invoice_date: '2026-01-01',
    due_date: '2026-01-15',
    items: [{ description: 'Consulting', quantity: 1, unit_price: 1234.5, tax_rate: 0 }],
  })).data.data;
  return inv;
}

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  companyEn = (await seedUser({ email: 'en@test.de', companyName: 'English Ltd' })).company;
  companyDe = (await seedUser({ email: 'de@test.de', companyName: 'Deutsche GmbH' })).company;
  en = app.client();
  await en.login('en@test.de');
  de = app.client();
  await de.login('de@test.de');
  assert.equal((await en.put('/api/settings/company', { locale: 'en' })).status, 200);
});

test.after(async () => {
  mailer.sendMail = originalSendMail;
  if (app) await app.close();
});

test('Rechnungsmail einer englischen Firma: englischer Text, Betrag und Datum wie im englischen PDF', opts, async () => {
  const inv = await invoiceFor(en);
  const res = await en.post(`/api/invoices/${inv.id}/email`, {});
  assert.equal(res.status, 200);
  const mail = lastMail();
  assert.equal(mail.companyId, companyEn.id);
  assert.equal(mail.subject, `Invoice ${inv.number} from English Ltd`);
  assert.match(mail.text, /^Hello Acme Ltd,/);
  assert.match(mail.text, /for 1,234\.50 EUR \(due on 01\/15\/2026\)/);
  assert.match(mail.text, /Kind regards\nEnglish Ltd$/);
  assert.doesNotMatch(mail.text, /Guten Tag|Mit freundlichen|fällig/);
});

test('Rechnungsmail einer deutschen Firma bleibt Deutsch', opts, async () => {
  const inv = await invoiceFor(de);
  assert.equal((await de.post(`/api/invoices/${inv.id}/email`, {})).status, 200);
  const mail = lastMail();
  assert.equal(mail.companyId, companyDe.id);
  assert.equal(mail.subject, `Rechnung ${inv.number} von Deutsche GmbH`);
  assert.match(mail.text, /über 1\.234,50 EUR \(fällig am 15\.01\.2026\)/);
});

test('Mahnung einer englischen Firma: englischer Text, Zinssatz und Mahngebühr-Position', opts, async () => {
  const dunning = require('../../src/dunning');
  await db.run('UPDATE companies SET dunning_interest_rate=9.125 WHERE id=?', companyEn.id);
  const inv = await invoiceFor(en);
  assert.equal((await en.post(`/api/invoices/${inv.id}/status`, { status: 'sent' })).status, 200);
  const company = await db.get('SELECT * FROM companies WHERE id=?', companyEn.id);
  const invoice = await db.get('SELECT * FROM invoices WHERE id=?', inv.id);
  await dunning.sendReminder(company, invoice, { level: 3, fee: 5, days: 0 });
  const mail = lastMail();
  assert.equal(mail.subject, `Second dunning notice for invoice ${inv.number}`);
  assert.match(mail.text, /A dunning fee of 5\.00 EUR applies\./);
  assert.match(mail.text, /In addition, we charge default interest of [\d,]+\.\d\d EUR \(9\.13 % p\.a\. to date\)\./);
  const [y, m, d] = addDays(dunning.businessToday(), 10).split('-');
  assert.match(mail.text, new RegExp(`Please pay by ${m}/${d}/${y}\\.`));
  assert.doesNotMatch(mail.text, /Verzugszinsen|Mahngebühr|Guten Tag/);
  const items = await db.all('SELECT description FROM invoice_items WHERE invoice_id=? ORDER BY sort_order', inv.id);
  assert.match(items[items.length - 1].description, /^Dunning fee \(\d\d\/\d\d\/\d{4}\)$/);
});

test('Erinnerung vor Fälligkeit einer englischen Firma ist Englisch', opts, async () => {
  const dunning = require('../../src/dunning');
  const inv = await invoiceFor(en);
  const company = await db.get('SELECT * FROM companies WHERE id=?', companyEn.id);
  const invoice = await db.get('SELECT * FROM invoices WHERE id=?', inv.id);
  await dunning.sendPreDueReminder(company, invoice);
  const mail = lastMail();
  assert.equal(mail.subject, `Reminder: invoice ${inv.number} is due on 01/15/2026`);
  assert.match(mail.text, /this is a friendly reminder/);
});

test('Vorlagen-Ansicht zeigt die Standardvorlagen in der Firmensprache', opts, async () => {
  const enDefaults = (await en.get('/api/email/templates')).data.defaults;
  const deDefaults = (await de.get('/api/email/templates')).data.defaults;
  assert.equal(enDefaults.find((t) => t.kind === 'invoice').subject, 'Invoice {{invoice.number}} from {{company.name}}');
  assert.equal(deDefaults.find((t) => t.kind === 'invoice').subject, 'Rechnung {{invoice.number}} von {{company.name}}');
  assert.equal(enDefaults.length, deDefaults.length);
});

test('Mahnung einer englischen Firma ohne Zinssatz: kein Zinssatz im Text', opts, async () => {
  const dunning = require('../../src/dunning');
  await db.run('UPDATE companies SET dunning_interest_rate=0 WHERE id=?', companyEn.id);
  const inv = await invoiceFor(en);
  const company = await db.get('SELECT * FROM companies WHERE id=?', companyEn.id);
  const invoice = await db.get('SELECT * FROM invoices WHERE id=?', inv.id);
  await dunning.sendReminder(company, invoice, { level: 2, fee: 0, days: 0 });
  const mail = lastMail();
  assert.equal(mail.subject, `First dunning notice for invoice ${inv.number}`);
  assert.match(mail.text, /is still unpaid\. Please pay by/);
});

test('Mahnung einer deutschen Firma: deutscher Zinssatz und Datum', opts, async () => {
  const dunning = require('../../src/dunning');
  await db.run('UPDATE companies SET dunning_interest_rate=8.125 WHERE id=?', companyDe.id);
  const inv = await invoiceFor(de);
  const company = await db.get('SELECT * FROM companies WHERE id=?', companyDe.id);
  const invoice = await db.get('SELECT * FROM invoices WHERE id=?', inv.id);
  await dunning.sendReminder(company, invoice, { level: 2, fee: 0, days: 0 });
  const mail = lastMail();
  assert.equal(mail.subject, `1. Mahnung zu Rechnung ${inv.number}`);
  assert.match(mail.text, /Zusätzlich berechnen wir Verzugszinsen von [\d.]+,\d\d EUR \(8,13 % p\. a\. bis heute\)\./);
  const [y, m, d] = addDays(dunning.businessToday(), 10).split('-');
  assert.match(mail.text, new RegExp(`Zahlung bis zum ${d}\\.${m}\\.${y}\\.`));
});
