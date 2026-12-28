'use strict';

/**
 * E2E: hardening – API tokens only with the password, sending invoices only to the
 * client address (otherwise administration), currency code, attachments on documents in a locked period, start
 * warnings.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, PASSWORD } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;
let company;
let clientId;
const items = [{ description: 'X', quantity: 1, unit_price: 10, tax_rate: 19 }];

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  company = (await seedUser({ email: 'haert-owner@test.de', companyName: 'Härtung GmbH' })).company;
  owner = app.client();
  await owner.login('haert-owner@test.de');
  clientId = (await owner.post('/api/clients', { name: 'Kunde', email: 'kunde@haert.de' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('API token only with confirmation by password', opts, async () => {
  assert.equal((await owner.post('/api/api-tokens', { name: 'ohne' })).status, 400);
  assert.equal((await owner.post('/api/api-tokens', { name: 'falsch', password: 'falsch123' })).status, 400);
  assert.equal((await owner.post('/api/api-tokens', { name: 'ok', password: PASSWORD })).status, 201);
});

test('sending an invoice: one recipient, another address only with the administration right', opts, async () => {
  const inv = (await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items })).data.data;
  await seedUser({ email: 'haert-member@test.de', companyId: company.id, role: 'member' });
  const m = app.client();
  await m.login('haert-member@test.de');
  assert.equal((await m.post(`/api/invoices/${inv.id}/email`, { to: 'fremd@example.org' })).status, 403);
  assert.equal((await m.post(`/api/invoices/${inv.id}/email`, { to: 'a@example.org,b@example.org' })).status, 400);
  assert.equal((await m.post(`/api/invoices/${inv.id}/email`, { subject: 'X\r\nBcc: a@b.de' })).status, 400);
  assert.equal((await m.post(`/api/invoices/${inv.id}/email`, {})).status, 200, 'to the client\'s address');
  assert.equal((await owner.post(`/api/invoices/${inv.id}/email`, { to: 'steuerberater@example.org' })).status, 200);
});

test('currency: only an ISO code, never unfiltered in the XRechnung XML', opts, async () => {
  assert.equal((await owner.post('/api/invoices', { client_id: clientId, currency: 'EU"R', items })).status, 400);
  const inv = (await owner.post('/api/invoices', { client_id: clientId, due_date: '2026-12-31', items })).data.data;
  await db.run(`UPDATE invoices SET currency='EUR"><x' WHERE id=?`, inv.id);
  const xml = (await owner.request('GET', `/api/invoices/${inv.id}/xrechnung`, { raw: true })).data;
  const text = Buffer.isBuffer(xml) ? xml.toString('utf8') : String(xml);
  assert.ok(!text.includes('"><x'), 'no injected markup');
});

test('attachments of documents in a locked period can be neither created nor deleted', opts, async () => {
  const inv = (await owner.post('/api/invoices', { client_id: clientId, invoice_date: '2025-02-01', status: 'sent', items })).data.data;
  const upload = () => {
    const form = new FormData();
    form.append('file', new Blob(['%PDF-1.4']), 'beleg.pdf');
    form.append('entity', 'invoice');
    form.append('entity_id', String(inv.id));
    return owner.request('POST', '/api/attachments', { form });
  };
  const att = await upload();
  assert.equal(att.status, 201);
  assert.ok(await db.get("SELECT 1 FROM activity_log WHERE action='attachment_added' AND entity_id=?", inv.id), 'logged');
  assert.equal((await owner.put('/api/settings/company', { lock_date: '2025-12-31' })).status, 200);
  assert.equal((await upload()).status, 423);
  assert.equal((await owner.del(`/api/attachments/${att.data.data.id}`)).status, 423);
});

test('start warning: without BELEGBAUM_ADMIN_EMAILS the first user is instance admin', opts, async () => {
  const { startupWarnings } = require('../../src/securityChecks');
  const saved = process.env.BELEGBAUM_ADMIN_EMAILS;
  delete process.env.BELEGBAUM_ADMIN_EMAILS;
  try {
    assert.ok((await startupWarnings()).some((w) => w.includes('BELEGBAUM_ADMIN_EMAILS is empty')));
  } finally {
    process.env.BELEGBAUM_ADMIN_EMAILS = saved;
  }
});

test('start warning: in production without PGPASSWORD (fallback password "belegbaum")', opts, async () => {
  const { startupWarnings } = require('../../src/securityChecks');
  const saved = { NODE_ENV: process.env.NODE_ENV, PGPASSWORD: process.env.PGPASSWORD };
  const has = async () => (await startupWarnings()).some((w) => w.startsWith('PGPASSWORD is not set'));
  try {
    assert.equal(await has(), false);
    process.env.NODE_ENV = 'production';
    delete process.env.PGPASSWORD;
    assert.equal(await has(), true);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
