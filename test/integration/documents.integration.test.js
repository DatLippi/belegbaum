'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const { db, init, reset, seedCompany } = require('../helpers/testDb');
const docs = require('../../src/documents');

test.before(async () => {
  if (enabled) await init();
});

// Close the pool, otherwise the process waits 30 s for the idle timeout of the connections.
test.after(async () => {
  if (enabled) await db.pool.end();
});

async function fresh() {
  await reset();
  return seedCompany();
}

test('createInvoice: calculates totals, remaining amount and line items', { skip: !enabled }, async () => {
  const { company, client } = await fresh();
  const inv = await docs.createInvoice(company, {
    client_id: client.id,
    items: [{ description: 'Leistung', quantity: 2, unit_price: 100, tax_rate: 19 }],
  });
  assert.equal(inv.subtotal, 200);
  assert.equal(inv.tax_total, 38);
  assert.equal(inv.total, 238);
  assert.equal(inv.balance, 238);
  assert.equal(inv.amount_paid, 0);
  assert.equal(inv.items.length, 1);
  assert.equal(inv.items[0].line_total, 200);
  assert.ok(inv.number);
});

test('updateInvoice: recalculates the totals', { skip: !enabled }, async () => {
  const { company, client } = await fresh();
  const inv = await docs.createInvoice(company, { client_id: client.id, items: [{ description: 'A', quantity: 2, unit_price: 100, tax_rate: 19 }] });
  const upd = await docs.updateInvoice(company, inv.id, {
    client_id: client.id,
    items: [{ description: 'A', quantity: 1, unit_price: 100, tax_rate: 19 }],
    discount: 0,
    is_amount_discount: false,
    invoice_date: inv.invoice_date,
  });
  assert.equal(upd.total, 119);
  assert.equal(upd.balance, 119);
  assert.equal(upd.items.length, 1);
});

test('recalcInvoicePayment: status partial and paid', { skip: !enabled }, async () => {
  const { company, client } = await fresh();
  const inv = await docs.createInvoice(company, { client_id: client.id, items: [{ description: 'A', quantity: 1, unit_price: 100, tax_rate: 19 }] });
  await db.run(
    'INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount) VALUES (?,?,?,?,?,?)',
    company.id, client.id, inv.id, 'ZA-1', '2026-01-01', 50
  );
  await docs.recalcInvoicePayment(inv.id);
  let after = await docs.getInvoice(company.id, inv.id);
  assert.equal(after.amount_paid, 50);
  assert.equal(after.status, 'partial');
  assert.equal(after.balance, 69);

  await db.run('UPDATE payments SET amount=119 WHERE invoice_id=?', inv.id);
  await docs.recalcInvoicePayment(inv.id);
  after = await docs.getInvoice(company.id, inv.id);
  assert.equal(after.status, 'paid');
  assert.equal(after.balance, 0);
});

test('quote → invoice: the conversion sets the quote to converted', { skip: !enabled }, async () => {
  const { company, client } = await fresh();
  const quote = await docs.createQuote(company, {
    client_id: client.id,
    items: [{ description: 'Beratung', quantity: 3, unit_price: 100, tax_rate: 19 }],
  });
  assert.equal(quote.total, 357);
  const inv = await docs.convertQuoteToInvoice(company, quote.id);
  assert.equal(inv.total, 357);
  const reloadedQuote = await docs.getQuote(company.id, quote.id);
  assert.equal(reloadedQuote.status, 'converted');
  assert.equal(reloadedQuote.converted_invoice_id, inv.id);
});

test('inventory: an invoice uses stock, a credit note gives it back', { skip: !enabled }, async () => {
  const { company, client } = await fresh();
  const p = await db.run(
    'INSERT INTO products (company_id, name, price, tax_rate, track_stock, stock_quantity) VALUES (?,?,?,?,?,?)',
    company.id, 'Artikel', 50, 19, true, 10
  );
  await docs.createInvoice(company, {
    client_id: client.id,
    items: [{ product_id: p.lastInsertRowid, description: 'Artikel', quantity: 3, unit_price: 50, tax_rate: 19 }],
  });
  let stock = await db.get('SELECT stock_quantity FROM products WHERE id=?', p.lastInsertRowid);
  assert.equal(Number(stock.stock_quantity), 7);

  await docs.createInvoice(company, {
    client_id: client.id,
    invoice_type: 'credit',
    items: [{ product_id: p.lastInsertRowid, description: 'Retoure', quantity: 3, unit_price: 50, tax_rate: 19 }],
  });
  stock = await db.get('SELECT stock_quantity FROM products WHERE id=?', p.lastInsertRowid);
  assert.equal(Number(stock.stock_quantity), 10);
});

test('period lock: createInvoice throws status 423', { skip: !enabled }, async () => {
  const { company, client } = await fresh();
  await db.run("UPDATE companies SET lock_date='2000-01-01' WHERE id=?", company.id);
  company.lock_date = '2000-01-01';
  await assert.rejects(
    () => docs.createInvoice(company, { client_id: client.id, invoice_date: '1999-12-31', items: [] }),
    (/** @type {any} */ e) => e.status === 423
  );
});
