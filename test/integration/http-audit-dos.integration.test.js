'use strict';

/**
 * E2E: stability – a missing attachment file does not end the process,
 * the company selection at the portal login does not reset the lock for failed attempts, deep archive check without
 * PDF bytes in memory.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let owner;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  db = testDb.db;
  await seedUser({ email: 'dos-owner@test.de', companyName: 'DoS GmbH' });
  owner = app.client();
  await owner.login('dos-owner@test.de');
});

test.after(async () => {
  if (app) await app.close();
});

test('attachment without a file on disk: 404, the server keeps running', opts, async () => {
  const clientId = (await owner.post('/api/clients', { name: 'Anhang-Kunde' })).data.data.id;
  const form = new FormData();
  form.append('file', new Blob(['%PDF-1.4 test']), 'beleg.pdf');
  form.append('entity', 'client');
  form.append('entity_id', String(clientId));
  const up = await owner.request('POST', '/api/attachments', { form });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const row = await db.get('SELECT filename FROM attachments WHERE id=?', up.data.data.id);
  fs.unlinkSync(path.join(process.env.BELEGBAUM_UPLOAD_DIR, row.filename));

  const dl = await owner.request('GET', `/api/attachments/${up.data.data.id}/download`, { raw: true });
  assert.equal(dl.status, 404);
  assert.equal((await owner.get('/api/health')).status, 200, 'the process is alive');
  assert.equal((await owner.del(`/api/attachments/${up.data.data.id}`)).status, 200, 'deleting works despite the missing file');
});

test('portal sign-in: choosing a company does not reset the lock for failed attempts', opts, async () => {
  const other = app.client();
  await seedUser({ email: 'dos-other@test.de', companyName: 'Zweite GmbH' });
  await other.login('dos-other@test.de');
  for (const c of [owner, other]) {
    const id = (await c.post('/api/clients', { name: 'Mehrfachkunde', email: 'mehrfach@kunde.de' })).data.data.id;
    assert.equal((await c.post(`/api/clients/${id}/portal`, { password: 'Portal!2026x' })).status, 200);
  }
  const portal = app.client();
  const login = (password) => portal.post('/api/portal/login', { email: 'mehrfach@kunde.de', password });
  for (let i = 0; i < 4; i++) assert.equal((await login('falsch')).status, 401);
  const choose = await login('Portal!2026x');
  assert.equal(choose.status, 200);
  assert.equal(choose.data.choose.length, 2);
  assert.equal((await login('falsch')).status, 401, '5th failed attempt');
  assert.equal((await login('Portal!2026x')).status, 429, 'locked – the choice had not reset it');
});

test('deep check of the archive: ok without PDF bytes in memory', opts, async () => {
  const clientId = (await owner.post('/api/clients', { name: 'Archiv-Kunde' })).data.data.id;
  await owner.post('/api/invoices', { client_id: clientId, status: 'sent', items: [{ description: 'X', quantity: 1, unit_price: 10, tax_rate: 0 }] });
  const res = await owner.get('/api/audit/verify?deep=1');
  assert.equal(res.status, 200);
  assert.equal(res.data.data.ok, true, JSON.stringify(res.data));
  assert.equal(res.data.data.archive.count, 1);
});
