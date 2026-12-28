'use strict';

/**
 * E2E: an invoice reaches a real SMTP receiver over the mail server of the company. Guards the mail library
 * (nodemailer) against updates that change addresses, headers or attachments.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');
const { smtpServer } = require('../helpers/smtpServer');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let smtp;
let db;
let owner;
let company;

/** Client with the given address and a draft invoice for it. */
async function draftFor(email) {
  const client = (await owner.post('/api/clients', { name: 'Acme GmbH', email })).data.data;
  const res = await owner.post('/api/invoices', {
    client_id: client.id,
    items: [{ description: 'Consulting', quantity: 1, unit_price: 100, tax_rate: 19 }],
  });
  assert.equal(res.status, 201);
  return res.data.data;
}

test.before(async () => {
  if (!enabled) return;
  smtp = await smtpServer();
  app = await startApp({ BELEGBAUM_OUTBOUND_ALLOW: '127.0.0.1' });
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  company = (await seedUser({ email: 'owner@example.org', companyName: 'Müller, "Bau" GmbH' })).company;
  await db.run("UPDATE companies SET smtp_host='127.0.0.1', smtp_port=?, smtp_secure=false WHERE id=?", smtp.port, company.id);
  owner = app.client();
  await owner.login('owner@example.org');
});

test.after(async () => {
  if (smtp) smtp.server.close();
  if (app) await app.close();
});

test('an invoice arrives with sender, recipients, subject and PDF, and the draft counts as sent', opts, async () => {
  const inv = await draftFor('billing@example.org, Max Muster <max@example.org>');
  const res = await owner.post(`/api/invoices/${inv.id}/email`, {});
  assert.equal(res.status, 200);
  assert.equal(smtp.mails.length, 1);
  const mail = smtp.mails[0];
  assert.deepEqual(mail.to, ['billing@example.org', 'max@example.org']);
  // The special characters of the company name are encoded; exactly one sender address remains
  assert.match(mail.data, /^From: =\?UTF-8\?[QB]\?[^\r\n]+\?=\s+<owner@example\.org>\r$/m);
  assert.match(mail.data, /^Reply-To: owner@example\.org\r$/m);
  assert.match(mail.data, /^Subject: \S/m);
  assert.ok(mail.data.includes(`filename=${inv.number}.pdf`));
  const pdf = mail.data.split(/Content-Type: application\/pdf/i)[1].split('\r\n\r\n')[1].split('\r\n--')[0];
  assert.equal(Buffer.from(pdf, 'base64').subarray(0, 5).toString('latin1'), '%PDF-');
  assert.equal((await owner.get(`/api/invoices/${inv.id}`)).data.data.status, 'sent');
});

test('an unusable recipient is a failed mail: nothing is sent and the invoice stays a draft', opts, async () => {
  const before = smtp.mails.length;
  const inv = await draftFor('billing at example');
  await owner.post(`/api/invoices/${inv.id}/email`, {});
  assert.equal(smtp.mails.length, before);
  assert.equal((await owner.get(`/api/invoices/${inv.id}`)).data.data.status, 'draft');
  const entry = await db.get('SELECT status, error FROM email_log WHERE company_id=? AND entity_id=?', company.id, inv.id);
  assert.equal(entry.status, 'failed');
  assert.ok(entry.error);
});

test('subject and message are text: anything else is refused, and the mail module never treats it as a source', opts, async () => {
  const before = smtp.mails.length;
  const inv = await draftFor('billing@example.org');
  for (const body of [{ body: { path: __filename } }, { body: ['x'] }, { subject: { path: __filename } }]) {
    const res = await owner.post(`/api/invoices/${inv.id}/email`, body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(smtp.mails.length, before);
  assert.equal((await owner.get(`/api/invoices/${inv.id}`)).data.data.status, 'draft');

  const row = await db.get('SELECT * FROM companies WHERE id=?', company.id);
  await require('../../src/mailer').sendMail(row, { to: 'billing@example.org', subject: 'x', text: /** @type {any} */ ({ path: __filename }) });
  assert.equal(smtp.mails.length, before + 1);
  assert.match(smtp.mails[before].data, /\[object Object\]/);
});
