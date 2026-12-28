'use strict';

/**
 * E2E: text snippets (values, rights, tenant separation) and the choice among several mail templates of a kind.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

require('../helpers/testDb'); // sets PGDATABASE before src/mailer loads src/db.js
const mailer = require('../../src/mailer');

/** @type {{ subject: string, text: string }[]} */
const sent = [];
const originalSendMail = mailer.sendMail;
mailer.sendMail = async (company, msg) => {
  sent.push({ subject: msg.subject, text: msg.text });
  return originalSendMail(company, msg);
};

const pdfService = require('../../src/pdfService');
const originalPdf = pdfService.generateInvoicePdf;
let pdfFails = false;
pdfService.generateInvoicePdf = async (...args) => {
  if (pdfFails) throw new Error('no PDF');
  return originalPdf(...args);
};

const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let company;
const as = {};

async function draft(client = as.owner) {
  const cl = (await client.post('/api/clients', { name: 'Acme GmbH', email: 'billing@acme.example' })).data.data;
  return (await client.post('/api/invoices', { client_id: cl.id, items: [{ description: 'Consulting', quantity: 1, unit_price: 100, tax_rate: 19 }] })).data.data;
}
const template = async (values, client = as.owner) => (await client.post('/api/email/templates', values)).data.data;
const templates = async () => (await as.owner.get('/api/email/templates')).data.data;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../helpers/testDb').db;
  company = (await seedUser({ email: 'owner@test.de', companyName: 'Snippets A' })).company;
  await seedUser({ email: 'other@test.de', companyName: 'Snippets B' });
  await seedUser({ email: 'member@test.de', companyId: company.id, role: 'member' });
  await seedUser({ email: 'viewer@test.de', companyId: company.id, role: 'viewer' });
  const { user } = await seedUser({ email: 'projects@test.de', companyId: company.id, role: 'member' });
  await db.run('UPDATE company_users SET permissions=?::jsonb WHERE user_id=?', JSON.stringify({ invoices: 'none', quotes: 'none' }), user.id);
  for (const name of ['owner', 'other', 'member', 'viewer', 'projects']) {
    as[name] = app.client();
    await as[name].login(`${name}@test.de`);
  }
});

test.beforeEach(async () => {
  if (!enabled) return;
  sent.length = 0;
  await db.run('DELETE FROM email_templates');
  await db.run('DELETE FROM text_snippets');
});

test.after(async () => {
  mailer.sendMail = originalSendMail;
  pdfService.generateInvoicePdf = originalPdf;
  if (app) await app.close();
});

test('snippets: create, change, delete; values are checked', opts, async () => {
  const made = await as.owner.post('/api/text-snippets', { name: ' New clients ', body: 'Payable in advance.', field: 'terms' });
  assert.equal(made.status, 201);
  assert.equal(made.data.data.name, 'New clients');
  const id = made.data.data.id;
  const changed = await as.owner.put(`/api/text-snippets/${id}`, { body: 'Payable at once.' });
  assert.deepEqual([changed.data.data.name, changed.data.data.body, changed.data.data.field], ['New clients', 'Payable at once.', 'terms']);
  for (const wrong of [{ name: '', body: 'x' }, { name: 'x', body: ' ' }, { name: 'x', body: 'x', field: 'items' }, { name: 'x', body: { a: 1 } }, { name: 'x'.repeat(101), body: 'x' }, { name: 'x', body: 'x'.repeat(5001) }]) {
    assert.equal((await as.owner.post('/api/text-snippets', wrong)).status, 400, JSON.stringify(wrong).slice(0, 60));
  }
  assert.equal((await as.owner.del(`/api/text-snippets/${id}`)).status, 200);
  assert.equal((await as.owner.del(`/api/text-snippets/${id}`)).status, 404);
  // Every change is in the log, the refused ones are not
  const logged = await db.all("SELECT action FROM activity_log WHERE company_id=? AND entity='text_snippet' AND entity_id=? ORDER BY id", company.id, id);
  assert.deepEqual(logged.map((l) => l.action), ['created', 'updated', 'deleted']);
});

test('snippets: whoever sees documents reads them, only the administration changes them, other companies see nothing', opts, async () => {
  const { id } = (await as.owner.post('/api/text-snippets', { name: 'A', body: 'a' })).data.data;
  for (const who of ['member', 'viewer']) {
    assert.equal((await as[who].get('/api/text-snippets')).data.data.length, 1, who);
    assert.equal((await as[who].post('/api/text-snippets', { name: 'B', body: 'b' })).status, 403, who);
    assert.equal((await as[who].put(`/api/text-snippets/${id}`, { body: 'b' })).status, 403, who);
    assert.equal((await as[who].del(`/api/text-snippets/${id}`)).status, 403, who);
  }
  assert.equal((await as.projects.get('/api/text-snippets')).status, 403);
  assert.deepEqual((await as.other.get('/api/text-snippets')).data.data, []);
  assert.equal((await as.other.put(`/api/text-snippets/${id}`, { body: 'b' })).status, 404);
  assert.equal((await as.other.del(`/api/text-snippets/${id}`)).status, 404);
});

test('several templates of a kind: exactly one default, without one the built-in text applies', opts, async () => {
  const first = await template({ kind: 'invoice', name: 'First', subject: 'First {{invoice.number}}', body: 'one' });
  assert.equal(first.is_default, true, 'the first of a kind is used');
  const second = await template({ kind: 'invoice', name: 'Second', subject: 'Second {{invoice.number}}', body: 'two' });
  assert.equal(second.is_default, false);
  const inv = await draft();
  await as.owner.post(`/api/invoices/${inv.id}/email`, {});
  assert.equal(sent.pop().subject, `First ${inv.number}`);

  assert.equal((await as.owner.put(`/api/email/templates/${second.id}`, { is_default: true })).data.data.is_default, true);
  assert.deepEqual((await templates()).filter((t) => t.is_default).map((t) => t.id), [second.id]);
  await as.owner.post(`/api/invoices/${inv.id}/email`, {});
  assert.equal(sent.pop().subject, `Second ${inv.number}`);

  assert.equal((await as.owner.put(`/api/email/templates/${second.id}`, { body: 'two again' })).data.data.is_default, true, 'another change keeps the mark');
  const moved = (await as.owner.put(`/api/email/templates/${first.id}`, { kind: 'reminder1' })).data.data;
  assert.equal(moved.is_default, true, 'first of its new kind');

  await as.owner.del(`/api/email/templates/${second.id}`);
  await as.owner.post(`/api/invoices/${inv.id}/email`, {});
  assert.equal(sent.pop().subject, `Rechnung ${inv.number} von Snippets A`);
});

test('parallel changes leave one default', opts, async () => {
  const made = await Promise.all(['a', 'b', 'c', 'd'].map((name) => as.owner.post('/api/email/templates', { kind: 'invoice', name, subject: name, body: name, is_default: true })));
  assert.deepEqual(made.map((r) => r.status), [201, 201, 201, 201]);
  assert.equal((await templates()).filter((t) => t.is_default).length, 1);
});

test('mail preview: filled in, with the chosen template; sending takes over template and own text', opts, async () => {
  await template({ kind: 'invoice', name: 'First', subject: 'First', body: 'Hello {{client.name}}' });
  const second = await template({ kind: 'invoice', name: 'Second', subject: 'Second {{invoice.number}}', body: '{{invoice.total}}' });
  const reminder = await template({ kind: 'reminder1', name: 'R', subject: 'R', body: 'r' });
  const inv = await draft();
  const url = `/api/invoices/${inv.id}/email`;

  const preview = (await as.member.get(url)).data.data;
  assert.equal(preview.to, 'billing@acme.example');
  assert.equal(preview.body, 'Hello Acme GmbH');
  assert.deepEqual(preview.templates.map((t) => t.name), ['First', 'Second']);
  const chosen = (await as.owner.get(`${url}?template_id=${second.id}`)).data.data;
  assert.deepEqual([chosen.template_id, chosen.subject, chosen.body], [second.id, `Second ${inv.number}`, '119,00 EUR']);
  assert.equal((await as.owner.get(`${url}?template_id=builtin`)).data.data.template_id, 'builtin');
  assert.equal(sent.length, 0);
  assert.equal((await as.owner.get(`/api/invoices/${inv.id}`)).data.data.status, 'draft', 'a preview issues nothing');

  await as.owner.post(url, { template_id: second.id, body: 'My own text' });
  assert.deepEqual(sent.pop(), { subject: `Second ${inv.number}`, text: 'My own text' });

  const foreign = await template({ kind: 'invoice', name: 'X', subject: 'X', body: 'x' }, as.other);
  for (const id of [foreign.id, reminder.id, 'abc', '99999999999']) {
    assert.equal((await as.owner.get(`${url}?template_id=${id}`)).status, 404, String(id));
    assert.equal((await as.owner.post(url, { template_id: id })).status, 404, String(id));
  }
  assert.equal(sent.length, 0);
  assert.equal((await as.viewer.get(url)).status, 403);
  assert.equal((await as.other.get(url)).status, 404);
});

test('without its PDF an invoice mail does not go out and the draft stays a draft', opts, async () => {
  const inv = await draft();
  pdfFails = true;
  try {
    assert.equal((await as.owner.post(`/api/invoices/${inv.id}/email`, {})).status, 500);
  } finally {
    pdfFails = false;
  }
  assert.equal(sent.length, 0);
  assert.equal((await as.owner.get(`/api/invoices/${inv.id}`)).data.data.status, 'draft');
  assert.equal((await as.owner.post(`/api/invoices/${inv.id}/email`, {})).status, 200);
});

test('migration: the oldest template of each kind stays the one in use', opts, async () => {
  await db.run('DROP INDEX uq_email_templates_default');
  await db.run('ALTER TABLE email_templates DROP COLUMN is_default');
  for (const [kind, name] of [['invoice', 'old'], ['invoice', 'new'], ['reminder1', 'only']]) {
    await db.run('INSERT INTO email_templates (company_id, kind, name) VALUES (?,?,?)', company.id, kind, name);
  }
  await require('../../src/migrations/0051_text_snippets').up((sql) => db.pool.query(sql));
  assert.deepEqual((await templates()).filter((t) => t.is_default).map((t) => t.name).sort(), ['old', 'only']);
});
