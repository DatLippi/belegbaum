'use strict';

/**
 * E2E: the stock follows the life of an invoice. Deleting a draft (alone, in a bulk action, with the sample data) and cancelling give back
 * exactly what the document has taken, once, also when several requests arrive at the same moment.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, seedUser } = require('../helpers/httpApp');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };

let app;
let db;
let c;
let company;
let client;

test.before(async () => {
  if (!enabled) return;
  app = await startApp();
  db = require('../../src/db');
  ({ company } = await seedUser({ email: 'lager@test.de', companyName: 'Lager GmbH' }));
  c = app.client();
  await c.login('lager@test.de');
  client = (await c.post('/api/clients', { name: 'Kunde Muster' })).data.data;
});

test.after(async () => { if (app) await app.close(); });

const ok = (r, status = 200) => {
  assert.equal(r.status, status, JSON.stringify(r.data));
  return r.data.data;
};
const product = async (extra = {}) => ok(await c.post('/api/products', { name: 'Regal', price: 10, tax_rate: 19, track_stock: true, stock_quantity: 100, ...extra }), 201);
const stock = async (p) => Number((await db.get('SELECT stock_quantity FROM products WHERE id=?', p.id)).stock_quantity);
const line = (p, quantity) => ({ product_id: p.id, description: 'Regal', quantity, unit_price: 10, tax_rate: 19 });
const invoice = async (items, extra = {}) => ok(await c.post('/api/invoices', { client_id: client.id, items, ...extra }), 201);
const status = (inv, value) => c.post(`/api/invoices/${inv.id}/status`, { status: value });
const bookings = (inv) => db.all('SELECT product_id, quantity FROM stock_bookings WHERE invoice_id=? ORDER BY product_id', inv.id);

test('a deleted draft gives its items back, alone and in a bulk action', opts, async () => {
  const p = await product();
  const one = await invoice([line(p, 3), line(p, 1.5)]);
  const two = await invoice([line(p, 10)]);
  assert.equal(await stock(p), 85.5);
  ok(await c.del(`/api/invoices/${one.id}`));
  assert.equal(await stock(p), 90);
  assert.equal(ok(await c.post('/api/invoices/bulk', { action: 'delete', ids: [two.id] })).succeeded, 1);
  assert.equal(await stock(p), 100);
});

test('cancelling gives back once, reactivating takes out again', opts, async () => {
  const p = await product();
  const inv = await invoice([line(p, 4)], { status: 'sent' });
  ok(await status(inv, 'viewed'));
  assert.equal(await stock(p), 96, 'other status changes move nothing');
  ok(await status(inv, 'cancelled'));
  ok(await status(inv, 'cancelled'));
  assert.equal(await stock(p), 100);
  assert.deepEqual(await bookings(inv), []);

  ok(await c.put(`/api/invoices/${inv.id}`, { client_id: client.id, items: [line(p, 6)], invoice_date: inv.invoice_date }));
  assert.equal(await stock(p), 100, 'a cancelled invoice holds no stock, also after a change');
  ok(await status(inv, 'sent'));
  assert.equal(await stock(p), 94);
  assert.equal(ok(await c.post('/api/invoices/bulk', { action: 'status', status: 'cancelled', ids: [inv.id] })).succeeded, 1);
  assert.equal(await stock(p), 100);
});

test('credit notes take their items out again when deleted or cancelled, pro forma invoices move nothing', opts, async () => {
  const p = await product();
  const inv = await invoice([line(p, 5)], { status: 'sent' });
  const draft = ok(await c.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  assert.equal(await stock(p), 100);
  ok(await c.del(`/api/invoices/${draft.id}`));
  assert.equal(await stock(p), 95);
  const credit = ok(await c.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  ok(await status(credit, 'sent'));
  ok(await status(credit, 'cancelled'));
  assert.equal(await stock(p), 95);

  const proforma = await invoice([line(p, 50)], { invoice_type: 'proforma' });
  const other = await invoice([line(p, 50)], { invoice_type: 'proforma', status: 'sent' });
  ok(await c.del(`/api/invoices/${proforma.id}`));
  ok(await status(other, 'cancelled'));
  ok(await status(other, 'sent'));
  assert.equal(await stock(p), 95);
});

test('the invoice from a quote gives its items back', opts, async () => {
  const p = await product();
  const quote = ok(await c.post('/api/quotes', { client_id: client.id, items: [line(p, 7)] }), 201);
  assert.equal(await stock(p), 100);
  const inv = ok(await c.post(`/api/quotes/${quote.id}/convert`));
  assert.equal(await stock(p), 93);
  ok(await c.del(`/api/invoices/${inv.id}`));
  assert.equal(await stock(p), 100);
});

test('only what was taken comes back, whatever happened to the product since then', opts, async () => {
  const late = await product({ track_stock: false, stock_quantity: 0 });
  const inv = await invoice([line(late, 3)], { status: 'sent' });
  ok(await c.put(`/api/products/${late.id}`, { track_stock: true, stock_quantity: 50 }));
  const put = (quantity, notes) => c.put(`/api/invoices/${inv.id}`, { client_id: client.id, notes, items: [line(late, quantity)], invoice_date: inv.invoice_date });
  ok(await put(3, 'Nur die Notiz'));
  assert.equal(await stock(late), 50, 'correcting a note takes nothing out');
  ok(await put(5));
  assert.equal(await stock(late), 48);
  ok(await status(inv, 'cancelled'));
  assert.equal(await stock(late), 50);

  const off = await product();
  const sold = await invoice([line(off, 8)], { status: 'sent' });
  ok(await c.put(`/api/products/${off.id}`, { track_stock: false }));
  ok(await status(sold, 'cancelled'));
  assert.equal(await stock(off), 100);

  const gone = await product();
  const orphan = await invoice([line(gone, 1)]);
  ok(await c.del(`/api/products/${gone.id}`));
  ok(await c.del(`/api/invoices/${orphan.id}`));
});

test('simultaneous requests give back exactly once', opts, async () => {
  const a = await product();
  const b = await product();
  const sent = await invoice([line(a, 10), line(b, 1)], { status: 'sent' });
  for (const r of await Promise.all(Array.from({ length: 6 }, () => status(sent, 'cancelled')))) ok(r);
  assert.deepEqual([await stock(a), await stock(b)], [100, 100]);

  const draft = await invoice([line(a, 10)]);
  const deleted = await Promise.all(Array.from({ length: 6 }, () => c.del(`/api/invoices/${draft.id}`)));
  assert.equal(deleted.filter((r) => r.status === 200).length, 1);
  assert.equal(await stock(a), 100);

  // The products in both orders: nobody waits for the other forever
  const many = await Promise.all(Array.from({ length: 10 }, (_, i) => invoice(i % 2 ? [line(a, 1), line(b, 2)] : [line(b, 2), line(a, 1)])));
  assert.deepEqual([await stock(a), await stock(b)], [90, 80]);
  for (const r of await Promise.all(many.map((inv, i) => (i % 3 ? c.del(`/api/invoices/${inv.id}`) : status(inv, 'cancelled'))))) ok(r);
  assert.deepEqual([await stock(a), await stock(b)], [100, 100]);

  // Saving while somebody cancels: whoever comes first, a cancelled invoice stays cancelled and holds no stock
  for (let i = 0; i < 5; i++) {
    const inv = await invoice([line(a, 2)], { status: 'sent' });
    await Promise.all([
      c.put(`/api/invoices/${inv.id}`, { client_id: client.id, status: 'sent', items: [line(a, 3)], invoice_date: inv.invoice_date }),
      status(inv, 'cancelled'),
    ]);
    assert.equal((await db.get('SELECT status FROM invoices WHERE id=?', inv.id)).status, 'cancelled');
    assert.equal(await stock(a), 100);
  }
});

test('an invoice with a credit note is not cancelled as well, also at the same moment', opts, async () => {
  const p = await product();
  const inv = await invoice([line(p, 5)], { status: 'sent' });
  const credit = ok(await c.post(`/api/invoices/${inv.id}/credit`, {}), 201);
  const refused = await status(inv, 'cancelled');
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /korrigiert diese Rechnung schon/);
  assert.equal(await stock(p), 100);
  ok(await c.del(`/api/invoices/${credit.id}`));
  ok(await status(inv, 'cancelled'));
  assert.equal(await stock(p), 100);

  for (let i = 0; i < 5; i++) {
    const both = await invoice([line(p, 5)], { status: 'sent' });
    const answers = await Promise.all([c.post(`/api/invoices/${both.id}/credit`, {}), c.post(`/api/invoices/${both.id}/credit`, {}), status(both, 'cancelled')]);
    assert.equal(answers.filter((r) => r.status < 300).length, 1, JSON.stringify(answers.map((r) => r.status)));
    assert.equal(await stock(p), 100);
  }
});

test('a deletion that is refused leaves the stock alone', opts, async () => {
  const p = await product();
  const inv = await invoice([line(p, 2)], { status: 'sent' });
  assert.equal((await c.del(`/api/invoices/${inv.id}`)).status, 409);
  ok(await c.post('/api/payments', { client_id: client.id, invoice_id: inv.id, amount: 5 }), 201);
  assert.equal((await status(inv, 'cancelled')).status, 409);
  assert.equal(await stock(p), 98);
});

test('removing the sample data gives back the stock', opts, async () => {
  ok(await c.post('/api/onboard/demo-data', {}));
  const inv = await db.get("SELECT entity_id AS id FROM demo_records WHERE company_id=? AND entity='invoice' LIMIT 1", company.id);
  const draft = await db.get('SELECT * FROM invoices WHERE id=?', inv.id);
  assert.equal(draft.status, 'draft');
  const p = await product();
  ok(await c.put(`/api/invoices/${inv.id}`, { client_id: draft.client_id, items: [line(p, 9)], invoice_date: draft.invoice_date }));
  assert.equal(await stock(p), 91);
  ok(await c.del('/api/onboard/demo-data'));
  assert.equal(await stock(p), 100);
});

test('documents of an earlier version: nothing is changed by itself, a corrected stock settles them', opts, async () => {
  const review = require('../../src/updateReview');
  const find = async () => (await review.CHECKS.find((x) => x.id === 'stock_not_returned').find({ company, before: '' })).map((d) => [d.id, d.missing]);
  const p = await product();
  const q = await product();
  const inv = await invoice([line(p, 4), line(q, 4)], { status: 'sent' });
  const sold = await invoice([line(p, 1)], { status: 'sent' });
  const draft = await invoice([line(p, 2.5)]);
  // As version 0.15.0 left it: cancelled and deleted, the stock not given back
  await db.run("UPDATE invoices SET status='cancelled' WHERE id=?", inv.id);
  ok(await c.del(`/api/invoices/${draft.id}`));
  await db.run('UPDATE products SET stock_quantity = stock_quantity - 2.5 WHERE id=?', p.id);
  await db.exec('DROP TABLE stock_bookings');
  await require('../../src/migrations/0068_stock_bookings').up((sql) => db.exec(sql));
  assert.equal(await stock(p), 92.5);
  const named = async () => (await find()).filter(([id]) => [p.id, q.id].includes(id));
  assert.deepEqual(await named(), [[p.id, 6.5], [q.id, 4]]);

  // Not corrected: cancelling again changes nothing, reactivating takes nothing out twice
  ok(await status(inv, 'cancelled'));
  ok(await status(inv, 'sent'));
  assert.deepEqual([await stock(p), await stock(q)], [92.5, 96]);
  await db.run("UPDATE invoices SET status='cancelled' WHERE id=?", inv.id);

  // Saving the form with the same stock is no correction, a new figure is one
  ok(await c.put(`/api/products/${p.id}`, { price: 11, stock_quantity: 92.5 }));
  assert.equal((await named()).length, 2);
  ok(await c.put(`/api/products/${p.id}`, { stock_quantity: 99 }));
  ok(await c.post(`/api/products/${q.id}/stock`, { delta: 4 }));
  assert.deepEqual(await named(), []);
  ok(await status(inv, 'sent'));
  assert.deepEqual([await stock(p), await stock(q)], [95, 96]);
  ok(await status(inv, 'cancelled'));
  ok(await status(sold, 'cancelled'));
  assert.deepEqual([await stock(p), await stock(q)], [100, 100]);
});
