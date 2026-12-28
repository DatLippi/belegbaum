'use strict';

/**
 * E2E: lock prices (companies.lock_prices) – product items only at the price for the client, without an item discount;
 * owners/administrators may deviate; applies to invoices, quotes and templates.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let owner;
let member;
let clientId;
let product;

const line = (extra = {}) => ({ product_id: product.id, description: 'Beratung', quantity: 1, tax_rate: 19, ...extra });

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  const { company } = await seedUser({ email: 'pl-owner@test.de', companyName: 'Preis GmbH' });
  await seedUser({ email: 'pl-member@test.de', companyId: company.id, role: 'member' });
  owner = app.client();
  await owner.login('pl-owner@test.de');
  member = app.client();
  await member.login('pl-member@test.de');
  const group = (await owner.post('/api/client-groups', { name: 'Stammkunden', discount: 10 })).data.data;
  clientId = (await owner.post('/api/clients', { name: 'Kunde', group_id: group.id })).data.data.id;
  product = (await owner.post('/api/products', { name: 'Beratung', price: 100, tax_rate: 19 })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('without the lock: free prices for everybody (previous behaviour)', opts, async () => {
  const res = await member.post('/api/invoices', { client_id: clientId, items: [line({ unit_price: 50 })] });
  assert.equal(res.status, 201);
  assert.equal(Number(res.data.data.items[0].unit_price), 50);
});

test('switching on only with the administration right', opts, async () => {
  assert.equal((await member.put('/api/settings/company', { lock_prices: true })).status, 403);
  assert.equal((await owner.put('/api/settings/company', { lock_prices: true })).status, 200);
  assert.equal((await owner.get('/api/settings/company')).data.data.lock_prices, true);
});

test('with the lock: a member only at the price for the client, without a line discount; free lines are free', opts, async () => {
  const bad = await member.post('/api/invoices', { client_id: clientId, items: [line({ unit_price: 50 })] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Preise sind gesperrt: „Beratung“ kostet für diesen Kunden 90\.00/);

  const ok = await member.post('/api/invoices', { client_id: clientId, items: [line({ unit_price: 90 })] });
  assert.equal(ok.status, 201);
  const filled = await member.post('/api/invoices', { client_id: clientId, items: [line()] });
  assert.equal(Number(filled.data.data.items[0].unit_price), 90, 'a missing price is filled in');

  assert.match((await member.post('/api/invoices', { client_id: clientId, items: [line({ unit_price: 90, discount: 5 })] })).data.error, /kein Positionsrabatt/);
  const free = await member.post('/api/invoices', { client_id: clientId, items: [{ description: 'Sonderleistung', quantity: 1, unit_price: 1234, tax_rate: 19 }] });
  assert.equal(free.status, 201, 'free line without a product');

  // Change without client_id in the body: client of the existing document
  assert.equal((await member.put(`/api/invoices/${ok.data.data.id}`, { items: [line({ unit_price: 10 })] })).status, 400);
});

test('with the lock: also applies to quotes and templates; the owner may deviate', opts, async () => {
  assert.equal((await member.post('/api/quotes', { client_id: clientId, items: [line({ unit_price: 50 })] })).status, 400);
  assert.equal((await member.post('/api/recurring', { client_id: clientId, items: [line({ unit_price: 50 })] })).status, 400);
  assert.equal((await member.post('/api/recurring-quotes', { client_id: clientId, items: [line({ unit_price: 50 })] })).status, 400);
  assert.equal((await member.post('/api/quotes', { client_id: clientId, items: [line({ unit_price: 90 })] })).status, 201);

  const own = await owner.post('/api/invoices', { client_id: clientId, items: [line({ unit_price: 50, discount: 10 })] });
  assert.equal(own.status, 201, 'the owner may deviate');
});

test('with the lock: a change of client without line items checks the stored prices for the new client', opts, async () => {
  // Template at the group price (90) of the regular client; the new client pays the list price (100)
  const rec = await member.post('/api/recurring', { client_id: clientId, items: [line({ unit_price: 90 })] });
  assert.equal(rec.status, 201);
  const plain = (await owner.post('/api/clients', { name: 'Listenpreis-Kunde' })).data.data.id;
  const moved = await member.put(`/api/recurring/${rec.data.data.id}`, { client_id: plain });
  assert.equal(moved.status, 400);
  assert.match(moved.data.error, /kostet für diesen Kunden 100\.00/);
  assert.equal((await owner.put(`/api/recurring/${rec.data.data.id}`, { client_id: plain })).status, 200, 'the owner may');
});
