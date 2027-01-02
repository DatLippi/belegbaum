'use strict';

/** E2E: 1,000 × 0.125 is 125.00 on every document made from it, also where an earlier version stored the price as 0.13. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser, inviteMember } = require('../helpers/httpApp');
const { pdfText } = require('../helpers/pdfText');

const opts = { skip: process.env.BELEGBAUM_TEST_DB !== '1' };
const SCREWS = { description: 'Schrauben', quantity: 1000, unit_price: 0.125, tax_rate: 19 };
let app;
let db;
let c;
let client;

test.before(async () => {
  if (opts.skip) return;
  app = await startApp();
  db = require('../../src/db');
  await seedUser({ email: 'preis@test.de', companyName: 'Schrauben GmbH' });
  c = app.client();
  await c.login('preis@test.de');
  client = await ok(c.post('/api/clients', { name: 'Kunde Muster', email: 'kunde@example.org', address1: 'Weg 1', postal_code: '10115', city: 'Berlin', country: 'DE' }));
});
test.after(() => app && app.close());

async function ok(request) {
  const r = await request;
  assert.ok(r.status < 300, JSON.stringify(r.data));
  return r.data.data;
}
const figures = (d) => [d.items[0].unit_price, d.items[0].line_total, d.subtotal, d.total];
const RIGHT = [0.125, 125, 125, 148.75];
const quoteOf = (items = [SCREWS]) => ok(c.post('/api/quotes', { client_id: client.id, items }));
const invoiceOf = (extra = {}) => ok(c.post('/api/invoices', { client_id: client.id, status: 'sent', items: [SCREWS], ...extra }));
/** As version 0.18.0 stored it. */
const age = (table, fk, id) => db.run(`UPDATE ${table} SET unit_price=0.13 WHERE ${fk}=?`, id);

test('quote, order confirmation, invoice, credit note and e-invoice name the same price and amount', opts, async () => {
  const quote = await quoteOf();
  assert.deepEqual(figures(quote), RIGHT);
  await ok(c.post(`/api/quotes/${quote.id}/status`, { status: 'approved' }));
  assert.deepEqual(figures(await ok(c.post('/api/order-confirmations', { quote_id: quote.id }))), RIGHT);
  const inv = await ok(c.post(`/api/quotes/${quote.id}/convert`, {}));
  assert.deepEqual(figures(inv), RIGHT);
  await ok(c.post(`/api/invoices/${inv.id}/status`, { status: 'sent' }));
  assert.deepEqual(figures(await ok(c.post(`/api/invoices/${inv.id}/credit`, {}))), RIGHT);
  const company = await db.get('SELECT * FROM companies WHERE id=?', inv.company_id);
  const stored = await require('../../src/documents').getInvoiceForEinvoice(company.id, inv.id);
  const ubl = require('../../src/exports').xrechnung(stored, company, stored.client, stored.items);
  assert.match(ubl, /<cbc:PriceAmount currencyID="EUR">0\.125</);
  assert.match(ubl, /<cbc:LineExtensionAmount currencyID="EUR">125\.00</);
  const cii = require('../../src/zugferd').facturxXml(stored, company, stored.client, stored.items);
  assert.match(cii, /<ram:ChargeAmount>0\.125</);
  assert.match(cii, /<ram:LineTotalAmount>125\.00</);
  assert.doesNotMatch(ubl + cii, /Rabatt/);
  const pdf = pdfText(await require('../../src/pdfService').generateInvoicePdf(stored, company));
  assert.match(pdf, /0,125/);
});

test('an older invoice: the credit note and a corrected note keep the billed amount', opts, async () => {
  const inv = await invoiceOf();
  await age('invoice_items', 'invoice_id', inv.id);
  const stored = await ok(c.get(`/api/invoices/${inv.id}`));
  assert.deepEqual(figures(stored), [0.13, 125, 125, 148.75], 'the issued invoice itself is not touched');
  assert.deepEqual(figures(await ok(c.post(`/api/invoices/${inv.id}/credit`, {}))), RIGHT);
  const other = await invoiceOf();
  await age('invoice_items', 'invoice_id', other.id);
  const items = (await ok(c.get(`/api/invoices/${other.id}`))).items;
  assert.deepEqual(figures(await ok(c.put(`/api/invoices/${other.id}`, { client_id: client.id, items, notes: 'Danke' }))), RIGHT);
  const raised = await ok(c.put(`/api/invoices/${other.id}`, { client_id: client.id, items: [{ ...items[0], unit_price: 0.14 }] }));
  assert.equal(raised.subtotal, 140, 'a new price counts');
});

test('an older quote: saving, deposit and conversion keep the billed amount', opts, async () => {
  const quote = await quoteOf();
  await age('quote_items', 'quote_id', quote.id);
  const items = (await ok(c.get(`/api/quotes/${quote.id}`))).items;
  assert.deepEqual(figures(await ok(c.put(`/api/quotes/${quote.id}`, { client_id: client.id, items }))), RIGHT);
  await age('quote_items', 'quote_id', quote.id);
  assert.equal((await ok(c.post(`/api/quotes/${quote.id}/deposit`, { percent: 100 }))).subtotal, 125);
  const inv = await ok(c.post(`/api/quotes/${quote.id}/convert`, {}));
  assert.deepEqual(figures(inv), RIGHT);
});

test('product price, group price and recurring template keep their decimals', opts, async () => {
  const product = await ok(c.post('/api/products', { name: 'Schraube', price: 0.125, tax_rate: 19 }));
  assert.equal(product.price, 0.125);
  const inv = await ok(c.post('/api/invoices', { client_id: client.id, items: [{ product_id: product.id, quantity: 1000 }] }));
  assert.deepEqual(figures(inv), RIGHT);
  const group = await ok(c.post('/api/client-groups', { name: 'Handel', discount: 10 }));
  const dealer = await ok(c.post('/api/clients', { name: 'Händler Muster', group_id: group.id }));
  const price = async () => (await ok(c.get(`/api/products?client_id=${dealer.id}`))).find((p) => p.id === product.id).list_price;
  assert.equal(await price(), 0.1125);
  const plain = await ok(c.post('/api/products', { name: 'Anker', price: 4.7, tax_rate: 19 }));
  const listed = (await ok(c.get(`/api/products?client_id=${dealer.id}`))).find((p) => p.id === plain.id);
  assert.equal(listed.list_price, 4.23, 'a price in whole cents stays one');
  await ok(c.post(`/api/client-groups/${group.id}/prices`, { product_id: product.id, price: 0.1175 }));
  assert.equal(await price(), 0.1175);
  const template = await ok(c.post('/api/recurring', { client_id: client.id, frequency: 'monthly', items: [SCREWS] }));
  assert.equal(template.items[0].unit_price, 0.125);
});

test('an older draft: the rounded price counts if somebody types it in', opts, async () => {
  const inv = await invoiceOf({ status: 'draft' });
  await age('invoice_items', 'invoice_id', inv.id);
  const save = async (unit_price, extra) => (await ok(c.put(`/api/invoices/${inv.id}`, { client_id: client.id, items: [{ ...SCREWS, unit_price, ...extra }] }))).subtotal;
  assert.equal(await save(0.13, { price_as_given: true }), 130);
});

test('an amount that no price with six decimals gives is copied all the same', opts, async () => {
  const inv = await invoiceOf({ items: [{ ...SCREWS, quantity: 30000, unit_price: 0.33 }] });
  // 30,000 × 1/3 in version 0.18.0
  await db.run('UPDATE invoice_items SET line_total=10000 WHERE invoice_id=?', inv.id);
  await db.run('UPDATE invoices SET subtotal=10000, tax_total=1900, total=11900, balance=11900 WHERE id=?', inv.id);
  assert.equal((await ok(c.post(`/api/invoices/${inv.id}/credit`, {}))).total, 11900);
  const items = (await ok(c.get(`/api/invoices/${inv.id}`))).items;
  for (const price of [0.33, 0.333333]) {
    const saved = await ok(c.put(`/api/invoices/${inv.id}`, { client_id: client.id, items: [{ ...items[0], unit_price: price }], notes: 'Danke' }));
    assert.deepEqual([saved.items[0].unit_price, saved.total], [0.333333, 11900]);
  }
});

test('locked prices: an older draft can still be saved without the right to change prices', opts, async () => {
  const product = await ok(c.post('/api/products', { name: 'Dübel', price: 0.13, tax_rate: 19 }));
  const item = { ...SCREWS, product_id: product.id };
  const inv = await invoiceOf({ status: 'draft', items: [item] });
  await age('invoice_items', 'invoice_id', inv.id);
  await ok(c.put('/api/settings/company', { lock_prices: true }));
  const { member } = await inviteMember(app, c, { email: 'mitarbeit@test.de', role: 'member' });
  const save = (unit_price) => member.put(`/api/invoices/${inv.id}`, { client_id: client.id, items: [{ ...item, unit_price, price_as_given: true }], notes: 'Danke' });
  assert.equal((await save(0.12)).status, 400);
  assert.deepEqual(figures(await ok(save(0.125))), RIGHT);
  await ok(c.put('/api/settings/company', { lock_prices: false }));
});
