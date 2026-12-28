'use strict';

/**
 * E2E: client groups (CRUD, assignment, price resolution, tenant separation, roles).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let a;
let b;
let groupA;
let groupB;
let clientA;
let productA;
let productB;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  await require('../helpers/testDb').reset();
  const companyA = (await seedUser({ email: 'grp-a@test.de', companyName: 'Gruppen A' })).company;
  await seedUser({ email: 'grp-b@test.de', companyName: 'Gruppen B' });
  await seedUser({ email: 'grp-viewer@test.de', companyId: companyA.id, role: 'viewer' });
  a = app.client();
  await a.login('grp-a@test.de');
  b = app.client();
  await b.login('grp-b@test.de');
  groupB = (await b.post('/api/client-groups', { name: 'Fremdgruppe' })).data.data;
  productA = (await a.post('/api/products', { name: 'Beratung', price: 100, tax_rate: 19 })).data.data;
  productB = (await b.post('/api/products', { name: 'Fremdprodukt', price: 50 })).data.data;
});

test.after(async () => {
  if (app) await app.close();
});

test('groups: create, names unique, discount limited', opts, async () => {
  const res = await a.post('/api/client-groups', { name: 'Großkunden', discount: 10 });
  assert.equal(res.status, 201);
  groupA = res.data.data;
  assert.equal(groupA.discount, 10);
  assert.equal((await a.post('/api/client-groups', { name: 'Großkunden' })).status, 400, 'duplicate name');
  assert.equal((await a.post('/api/client-groups', { name: '' })).status, 400, 'name is mandatory');
  const capped = (await a.post('/api/client-groups', { name: 'Zu viel', discount: 250 })).data.data;
  assert.equal(capped.discount, 100);
  const list = await a.get('/api/client-groups');
  assert.equal(list.data.data.length, 2);
  assert.ok(list.data.data.every((g) => g.client_count === 0));
});

test('client: assign a group, group of another company rejected, filter', opts, async () => {
  assert.equal((await a.post('/api/clients', { name: 'Fremdes Ziel', group_id: groupB.id })).status, 400);
  clientA = (await a.post('/api/clients', { name: 'Kunde A', group_id: groupA.id })).data.data;
  assert.equal(clientA.group_id, groupA.id);
  const other = (await a.post('/api/clients', { name: 'Ohne Gruppe' })).data.data;
  assert.equal(other.group_id, null);
  assert.equal((await a.put(`/api/clients/${other.id}`, { group_id: groupB.id })).status, 400, 'PUT with a group of another company');

  const inGroup = await a.get(`/api/clients?group_id=${groupA.id}`);
  assert.deepEqual(inGroup.data.data.map((c) => c.name), ['Kunde A']);
  const none = await a.get('/api/clients?group_id=none');
  assert.deepEqual(none.data.data.map((c) => c.name), ['Ohne Gruppe']);
  assert.equal((await a.get('/api/client-groups')).data.data.find((g) => g.id === groupA.id).client_count, 1);

  // an empty string releases the assignment
  const cleared = await a.put(`/api/clients/${other.id}`, { group_id: '' });
  assert.equal(cleared.data.data.group_id, null);
});

test('price: list price less group discount, group price, client price (in this order)', opts, async () => {
  const price = async () => (await a.get(`/api/products?client_id=${clientA.id}`)).data.data.find((p) => p.id === productA.id);

  let p = await price();
  assert.equal(p.list_price, 90, '100 € − 10 % group discount');
  assert.equal(p.price_source, 'group');

  assert.equal((await a.post(`/api/client-groups/${groupA.id}/prices`, { product_id: productA.id, price: 80 })).status, 201);
  p = await price();
  assert.equal(p.list_price, 80, 'group price before the discount');
  assert.equal(p.price_source, 'group');

  assert.equal((await a.post(`/api/clients/${clientA.id}/prices`, { product_id: productA.id, price: 70 })).status, 201);
  p = await price();
  assert.equal(p.list_price, 70, 'the client price wins');
  assert.equal(p.price_source, 'client');
  assert.equal(p.client_price, true);

  // without client_id everything stays at the list price
  const plain = (await a.get('/api/products')).data.data.find((x) => x.id === productA.id);
  assert.equal(plain.list_price, undefined);
  assert.equal(Number(plain.price), 100);
});

test('group prices: manage, product/group of another company rejected', opts, async () => {
  const prices = await a.get(`/api/client-groups/${groupA.id}/prices`);
  assert.equal(prices.data.data.length, 1);
  assert.equal(prices.data.data[0].standard_price, 100);
  assert.equal((await a.post(`/api/client-groups/${groupA.id}/prices`, { product_id: productB.id, price: 1 })).status, 400, 'product of another company');
  assert.equal((await a.post(`/api/client-groups/${groupB.id}/prices`, { product_id: productA.id, price: 1 })).status, 404, 'group of another company');
  assert.equal((await a.get(`/api/client-groups/${groupB.id}/prices`)).status, 404);
  // upsert instead of a duplicate
  await a.post(`/api/client-groups/${groupA.id}/prices`, { product_id: productA.id, price: 85 });
  const again = await a.get(`/api/client-groups/${groupA.id}/prices`);
  assert.equal(again.data.data.length, 1);
  assert.equal(again.data.data[0].price, 85);
  assert.equal((await a.del(`/api/client-groups/${groupA.id}/prices/${again.data.data[0].id}`)).status, 200);
  assert.equal((await a.get(`/api/client-groups/${groupA.id}/prices`)).data.data.length, 0);
});

test('documents: a missing price of a product line = price for the client; given values stay', opts, async () => {
  const clientG = (await a.post('/api/clients', { name: 'Gruppenkunde', group_id: groupA.id })).data.data;

  const created = await a.post('/api/invoices', { client_id: clientG.id, items: [{ product_id: productA.id, quantity: 2 }] });
  assert.equal(created.status, 201);
  const [line] = created.data.data.items;
  assert.equal(Number(line.unit_price), 90, '100 € − 10 % group discount');
  assert.equal(Number(line.tax_rate), 19, 'tax rate of the product');
  assert.equal(line.description, 'Beratung');
  assert.equal(Number(created.data.data.total), 214.2);

  const explicit = await a.post('/api/invoices', {
    client_id: clientG.id,
    items: [
      { product_id: productA.id, quantity: 1, unit_price: 123, tax_rate: 7, description: 'Frei verhandelt' },
      { product_id: productA.id, quantity: 1, unit_price: 0, tax_rate: 0, description: 'Kulanz' },
    ],
  });
  assert.deepEqual(
    explicit.data.data.items.map((i) => [Number(i.unit_price), Number(i.tax_rate), i.description]),
    [[123, 7, 'Frei verhandelt'], [0, 0, 'Kulanz']],
    'entered values (also 0) are not overwritten'
  );

  // The client price (70 €) wins – in the quote and when changing an invoice without client_id in the body
  const quote = await a.post('/api/quotes', { client_id: clientA.id, items: [{ product_id: productA.id, quantity: 1 }] });
  assert.equal(Number(quote.data.data.items[0].unit_price), 70);
  const inv = (await a.post('/api/invoices', { client_id: clientA.id, items: [{ description: 'Platzhalter', quantity: 1, unit_price: 1 }] })).data.data;
  const updated = await a.put(`/api/invoices/${inv.id}`, { items: [{ product_id: productA.id, quantity: 1 }] });
  assert.equal(updated.status, 200);
  assert.equal(Number(updated.data.data.items[0].unit_price), 70);

  // a foreign product is still rejected
  assert.equal((await a.post('/api/invoices', { client_id: clientG.id, items: [{ product_id: productB.id, quantity: 1 }] })).status, 400);
});

test('tenant separation: a group of another company can be neither read nor changed', opts, async () => {
  assert.equal((await a.put(`/api/client-groups/${groupB.id}`, { name: 'Gekapert' })).status, 404);
  assert.equal((await a.del(`/api/client-groups/${groupB.id}`)).status, 404);
  assert.deepEqual((await b.get('/api/client-groups')).data.data.map((g) => g.name), ['Fremdgruppe']);
});

test('deleting: clients stay and only lose the assignment', opts, async () => {
  assert.equal((await a.del(`/api/client-groups/${groupA.id}`)).status, 200);
  const c = await a.get(`/api/clients/${clientA.id}`);
  assert.equal(c.status, 200);
  assert.equal(c.data.data.group_id, null);
});

test('viewer: may read groups but not change them', opts, async () => {
  const v = app.client();
  await v.login('grp-viewer@test.de');
  assert.equal((await v.get('/api/client-groups')).status, 200);
  assert.equal((await v.post('/api/client-groups', { name: 'Nein' })).status, 403);
});
