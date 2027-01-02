'use strict';

/**
 * E2E: client mails follow the company language (companies.locale) like the PDF. An English company sends
 * invoice, dunning letter and reminder in English (text, amounts, dates, default interest, dunning fee item);
 * a German company stays German. The test watches `mailer.sendMail` before the routes take it over.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

require('../helpers/testDb'); // sets PGDATABASE to the test database before src/mailer loads src/db.js
const mailer = require('../../src/mailer');

/** @type {{ subject: string, text: string, companyId: number }[]} */
const sent = [];
const originalSendMail = mailer.sendMail;
mailer.sendMail = async (company, msg) => {
  sent.push({ subject: msg.subject, text: msg.text, companyId: company.id });
  return originalSendMail(company, msg);
};

const { startApp, seedUser } = require('../helpers/httpApp');
const { smtpServer } = require('../helpers/smtpServer');
const { addDays } = require('../../src/utils');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
/** Mail server of the companies: without one nothing counts as sent. */
let smtp;
let db;
let en;
let de;
let companyEn;
let companyDe;

const lastMail = () => sent[sent.length - 1];

/** Create a client and an open invoice (1,234.50 net, due 2026-01-15). */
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
  smtp = await smtpServer();
  app = await startApp({ BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1' });
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  companyEn = (await seedUser({ email: 'en@test.de', companyName: 'English Ltd' })).company;
  companyDe = (await seedUser({ email: 'de@test.de', companyName: 'Deutsche GmbH' })).company;
  en = app.client();
  await en.login('en@test.de');
  de = app.client();
  await de.login('de@test.de');
  for (const c of [en, de]) assert.equal((await c.put('/api/email/settings', { smtp_host: '127.0.0.1', smtp_port: smtp.port })).status, 200);
  assert.equal((await en.put('/api/settings/company', { locale: 'en' })).status, 200);
});

test.after(async () => {
  if (smtp) smtp.server.close();
  mailer.sendMail = originalSendMail;
  if (app) await app.close();
});

test('invoice mail of an English company: English text, amount and date as in the English PDF', opts, async () => {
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

test('invoice mail of a German company stays German', opts, async () => {
  const inv = await invoiceFor(de);
  assert.equal((await de.post(`/api/invoices/${inv.id}/email`, {})).status, 200);
  const mail = lastMail();
  assert.equal(mail.companyId, companyDe.id);
  assert.equal(mail.subject, `Rechnung ${inv.number} von Deutsche GmbH`);
  assert.match(mail.text, /über 1\.234,50 EUR \(fällig am 15\.01\.2026\)/);
});

test('reminder of an English company: English text, interest rate and line for the dunning fee', opts, async () => {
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

test('reminder before the due date of an English company is English', opts, async () => {
  const dunning = require('../../src/dunning');
  const inv = await invoiceFor(en);
  const company = await db.get('SELECT * FROM companies WHERE id=?', companyEn.id);
  const invoice = await db.get('SELECT * FROM invoices WHERE id=?', inv.id);
  await dunning.sendPreDueReminder(company, invoice);
  const mail = lastMail();
  assert.equal(mail.subject, `Reminder: invoice ${inv.number} is due on 01/15/2026`);
  assert.match(mail.text, /this is a friendly reminder/);
});

test('the template view shows the default templates in the language of the company', opts, async () => {
  const enDefaults = (await en.get('/api/email/templates')).data.defaults;
  const deDefaults = (await de.get('/api/email/templates')).data.defaults;
  assert.equal(enDefaults.find((t) => t.kind === 'invoice').subject, 'Invoice {{invoice.number}} from {{company.name}}');
  assert.equal(deDefaults.find((t) => t.kind === 'invoice').subject, 'Rechnung {{invoice.number}} von {{company.name}}');
  assert.equal(enDefaults.length, deDefaults.length);
});

test('reminder of an English company without an interest rate: no interest rate in the text', opts, async () => {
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

test('reminder of a German company: German interest rate and date', opts, async () => {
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

test('the built-in texts name a dunning fee exactly when the reminder adds one', opts, async () => {
  const dunning = require('../../src/dunning');
  const cases = [
    [de, companyDe, / Es fällt eine Mahngebühr von 5,00 EUR an\./, /Mahngebühr/],
    [en, companyEn, / A dunning fee of 5\.00 EUR applies\./, /dunning fee/],
  ];
  for (const [client, owner, sentence, word] of cases) {
    const company = await db.get('SELECT * FROM companies WHERE id=?', owner.id);
    for (const level of [1, 2, 3]) {
      const remind = async (fee, change = {}) => {
        const inv = await invoiceFor(client);
        const invoice = await db.get('SELECT * FROM invoices WHERE id=?', inv.id);
        const res = await dunning.sendReminder({ ...company, ...change }, invoice, { level, fee });
        const { total } = await db.get('SELECT total FROM invoices WHERE id=?', inv.id);
        return { fee: res.fee, added: Math.round((total - invoice.total) * 100) / 100, text: lastMail().text };
      };
      const charged = await remind(5);
      assert.deepEqual([charged.fee, charged.added], [5, 5]);
      assert.match(charged.text, sentence);
      for (const free of [await remind(0), await remind(5, { lock_date: '2026-01-31' })]) {
        assert.deepEqual([free.fee, free.added], [0, 0]);
        assert.doesNotMatch(free.text, word);
        assert.doesNotMatch(free.text, /{{|\. {2}/);
      }
    }
  }
});

test('a template of the company stays as it is', opts, async () => {
  const dunning = require('../../src/dunning');
  await db.run("INSERT INTO email_templates (company_id, kind, name, subject, body, is_default) VALUES (?, 'reminder2', 'Eigene', 'Mahnung', 'Gebühr: {{reminder.fee}}', true)", companyDe.id);
  const inv = await invoiceFor(de);
  const company = await db.get('SELECT * FROM companies WHERE id=?', companyDe.id);
  const invoice = await db.get('SELECT * FROM invoices WHERE id=?', inv.id);
  await dunning.sendReminder(company, invoice, { level: 2, fee: 5 });
  assert.equal(lastMail().text, 'Gebühr: 5,00 EUR');
});
