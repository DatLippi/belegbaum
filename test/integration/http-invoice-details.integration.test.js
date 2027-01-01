'use strict';

/** Issuing through the API: missing mandatory details are named in `missing_details`, nothing is refused. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const items = [{ description: 'Beratung', quantity: 1, unit_price: 100, tax_rate: 19 }];

let app;
let owner;
let clientId;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  await seedUser({ email: 'angaben@test.de', companyName: 'Angaben GmbH' });
  owner = app.client();
  await owner.login('angaben@test.de');
  clientId = (await owner.post('/api/clients', { name: 'Kunde AG', email: 'kunde@example.org' })).data.data.id;
});

test.after(async () => {
  if (app) await app.close();
});

test('created as issued, issued by status or by email: the answer names what is missing', opts, async () => {
  const body = { client_id: clientId, items, due_date: '2027-01-15' };
  const gaps = ['company.address', 'company.tax', 'client.address', 'invoice.service_date'];

  const direct = await owner.post('/api/invoices', { ...body, status: 'sent' });
  assert.equal(direct.status, 201);
  assert.deepEqual(direct.data.missing_details, gaps);

  const draft = await owner.post('/api/invoices', body);
  assert.equal(draft.data.missing_details, undefined, 'a draft may be incomplete');
  const issued = await owner.post(`/api/invoices/${draft.data.data.id}/status`, { status: 'sent' });
  assert.equal(issued.status, 200);
  assert.equal(issued.data.data.status, 'sent');
  assert.deepEqual(issued.data.missing_details, gaps);
  const other = (await owner.post('/api/invoices', body)).data.data.id;
  const bulk = await owner.post('/api/invoices/bulk', { action: 'status', status: 'sent', ids: [other] });
  assert.deepEqual(bulk.data.data.items[0].missing_details, gaps);
  const again = await owner.post(`/api/invoices/${draft.data.data.id}/status`, { status: 'viewed' });
  assert.equal(again.data.missing_details, undefined, 'only when it is issued');
});

test('complete details: an empty list', opts, async () => {
  assert.equal((await owner.put('/api/settings/company', { address1: 'Weg 1', postal_code: '10115', city: 'Berlin', tax_number: '30/123/45678' })).status, 200);
  assert.equal((await owner.put(`/api/clients/${clientId}`, { name: 'Kunde AG', address1: 'Weg 2', postal_code: '20095', city: 'Hamburg' })).status, 200);
  const res = await owner.post('/api/invoices', { client_id: clientId, items, due_date: '2027-01-15', service_from: '2026-12-20', status: 'sent' });
  assert.deepEqual(res.data.missing_details, []);
});
