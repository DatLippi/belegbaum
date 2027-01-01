'use strict';

/**
 * E2E: an invoice that is issued at the same moment as somebody deletes its draft stays, and the archive holds no deletion for it. The
 * same applies to the sample invoices.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const opts = { skip: process.env.BELEGBAUM_TEST_DB !== '1' };
let app;
let db;
let http;
let company;

test.before(async () => {
  if (opts.skip) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  db = require('../../src/db');
  ({ company } = await seedUser({ email: 'owner@example.org' }));
  http = app.client();
  await http.login('owner@example.org');
});
test.after(async () => {
  if (app) await app.close();
});

/** Changes the invoice with `sql` in a transaction that is still open when `request` arrives at it. */
async function whileChanging(sql, id, request) {
  let pending;
  await db.tx(async (t) => {
    await t.run(sql, id);
    pending = request();
    for (let i = 0; i < 100; i++) {
      const waiting = await db.get("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
      if (waiting.n) return;
      await new Promise((done) => setTimeout(done, 20));
    }
    assert.fail('the request does not wait for the open transaction');
  });
  return pending;
}
const issueWhile = (id, remove) => whileChanging("UPDATE invoices SET status='sent' WHERE id=?", id, remove);

const stateOf = async (id) => ({
  invoice: (await db.get('SELECT status FROM invoices WHERE id=?', id))?.status,
  deletions: (await db.get("SELECT count(*)::int AS n FROM archive_documents WHERE company_id=? AND entity='invoice' AND entity_id=? AND content->>'status'='deleted'", company.id, id)).n,
});

test('a draft that is being issued is not deleted', opts, async () => {
  const client = (await http.post('/api/clients', { name: 'Kunde Muster' })).data.data;
  const items = [{ description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 }];
  const create = async () => (await http.post('/api/invoices', { client_id: client.id, items })).data.data;

  const raced = await create();
  assert.equal((await issueWhile(raced.id, () => http.del(`/api/invoices/${raced.id}`))).status, 409);
  assert.deepEqual(await stateOf(raced.id), { invoice: 'sent', deletions: 0 });

  const bulk = await create();
  const res = await issueWhile(bulk.id, () => http.post('/api/invoices/bulk', { action: 'delete', ids: [bulk.id] }));
  assert.equal(res.data.data.failed, 1);
  assert.deepEqual(await stateOf(bulk.id), { invoice: 'sent', deletions: 0 });

  const draft = await create();
  assert.equal((await http.del(`/api/invoices/${draft.id}`)).status, 200);
  assert.deepEqual(await stateOf(draft.id), { invoice: undefined, deletions: 1 });
});

test('a status change of an invoice that is being deleted answers 404, also in the bulk action', opts, async () => {
  const client = (await http.post('/api/clients', { name: 'Kunde Beispiel' })).data.data;
  const create = async () => (await http.post('/api/invoices', { client_id: client.id, items: [{ description: 'Beratung', quantity: 1, unit_price: 50, tax_rate: 19 }] })).data.data;
  const remove = 'DELETE FROM invoices WHERE id=?';

  const one = await create();
  assert.equal((await whileChanging(remove, one.id, () => http.post(`/api/invoices/${one.id}/status`, { status: 'sent' }))).status, 404);
  const two = await create();
  const bulk = await whileChanging(remove, two.id, () => http.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [two.id] }));
  assert.equal(bulk.data.data.failed, 1);
  assert.equal(bulk.data.data.items[0].error, 'Rechnung nicht gefunden');
});

test('a sample invoice that is being issued is kept', opts, async () => {
  assert.equal((await http.post('/api/onboard/demo-data')).status, 200);
  const { entity_id: id } = await db.get("SELECT entity_id FROM demo_records WHERE company_id=? AND entity='invoice' ORDER BY entity_id LIMIT 1", company.id);
  const res = await issueWhile(id, () => http.del('/api/onboard/demo-data'));
  assert.equal(res.status, 200);
  assert.ok(res.data.kept >= 1);
  assert.deepEqual(await stateOf(id), { invoice: 'sent', deletions: 0 });
});
