'use strict';

/**
 * Stock of products: an invoice takes its items out, a credit note puts them back, both already as a draft. Pro forma invoices, quotes and
 * delivery notes move nothing.
 *
 * `stock_bookings` holds per document and product what it has really moved. Deleting a draft and cancelling give back exactly that, whatever
 * has happened to the product or its tracking since then. Every function runs in the transaction of the caller, who holds the row lock on the
 * document (or has just created it), so nothing is given back twice.
 *
 * Up to version 0.15.0 nothing was given back. What is still missing since then are the bookings of cancelled documents and those without a
 * document (deleted drafts), see migration 0068. They are settled as soon as somebody enters the stock (`settleOld()`).
 */

const round3 = (n) => Math.round((n + Number.EPSILON) * 1000) / 1000;

/** What the items of a document of this type change in the stock, by product. */
function changes(type, items) {
  const sign = { invoice: -1, credit: 1 }[type || 'invoice'] || 0;
  const sums = new Map();
  if (!sign) return sums;
  for (const it of items || []) {
    if (it.product_id) sums.set(Number(it.product_id), (sums.get(Number(it.product_id)) || 0) + sign * (Number(it.quantity) || 0));
  }
  return sums;
}

/** Change stock and booking of the document from `before` to `after`; products without a tracked stock stay as they are. */
async function move(t, companyId, invoiceId, before, after) {
  // Always in the same order, so that two documents with the same products do not wait for each other
  const products = [...new Set([...before.keys(), ...after.keys()])].sort((a, b) => a - b);
  for (const id of products) {
    const quantity = round3(round3(after.get(id) || 0) - round3(before.get(id) || 0));
    if (!quantity) continue;
    const r = await t.run('UPDATE products SET stock_quantity = stock_quantity + ? WHERE id=? AND company_id=? AND track_stock', quantity, id, companyId);
    if (!r.changes) continue;
    await t.run(
      `INSERT INTO stock_bookings (invoice_id, product_id, company_id, quantity) VALUES (?,?,?,?)
       ON CONFLICT (invoice_id, product_id) DO UPDATE SET quantity = stock_bookings.quantity + EXCLUDED.quantity`,
      invoiceId, id, companyId, quantity
    );
  }
}

/**
 * Book the items of a document; with `oldItems` only the difference to them. So a product whose stock has been tracked only since the
 * document was written is not taken out by correcting a note.
 */
const bookItems = (t, doc, items, oldItems = []) => move(t, doc.company_id, doc.id, changes(doc.invoice_type, oldItems), changes(doc.invoice_type, items));

/** Give back what the document has moved (draft deleted, document cancelled). */
async function giveBack(t, doc) {
  const rows = await t.all('DELETE FROM stock_bookings WHERE invoice_id=? AND company_id=? RETURNING product_id, quantity', doc.id, doc.company_id);
  for (const r of rows.sort((a, b) => a.product_id - b.product_id)) {
    await t.run('UPDATE products SET stock_quantity = stock_quantity - ? WHERE id=? AND company_id=?', r.quantity, r.product_id, doc.company_id);
  }
}

/** A cancelled document counts again. If it still has bookings from before version 0.16.0, its goods never came back: only the difference is moved. */
async function bookAgain(t, doc) {
  const rows = await t.all('SELECT product_id, quantity FROM stock_bookings WHERE invoice_id=? AND company_id=?', doc.id, doc.company_id);
  const items = await t.all('SELECT product_id, quantity FROM invoice_items WHERE invoice_id=?', doc.id);
  await move(t, doc.company_id, doc.id, new Map(rows.map((r) => [Number(r.product_id), Number(r.quantity)])), changes(doc.invoice_type, items));
}

/** The stock of the product has been counted or corrected: what earlier versions did not give back is contained in it. */
const settleOld = (t, companyId, productId) => t.run(
  `DELETE FROM stock_bookings b WHERE b.product_id=? AND b.company_id=? AND (b.invoice_id IS NULL
     OR EXISTS (SELECT 1 FROM invoices i WHERE i.id=b.invoice_id AND i.status='cancelled'))`,
  productId, companyId
);

module.exports = { bookItems, giveBack, bookAgain, settleOld };
