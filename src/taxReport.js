'use strict';

const db = require('./db');
const { calculateTotals, round } = require('./utils');

/** Invoices per query: keeps memory flat for companies with many documents. */
const BATCH = 2000;

/**
 * Adds the net amount and the tax of one stored invoice to `groups` (tax rate → { net, tax }).
 *
 * The amounts per tax rate come from `calculateTotals()`, like on the invoice itself. Input are the stored results
 * (`line_total` = rounded item net, `discount_total` = document discount in money), not quantity × price: the stored
 * unit price has two decimals, so recalculating the items could deviate from the issued document.
 * The tax is rounded per rate, as the PDF and the e-invoice show it. `tax_total` is rounded once over all rates, so with
 * several rates the sum of the rates can differ from it by a cent per invoice.
 * Credit notes are stored as positive values and count as negative; foreign currency × exchange rate of the document.
 */
function addInvoice(groups, invoice, items) {
  const lines = items.map((it) => ({
    quantity: 1,
    unit_price: it.line_total,
    tax_rate: it.tax_rate,
    deposit_invoice_id: it.deposit_invoice_id,
    discount_exempt: it.discount_exempt,
  }));
  const factor = (invoice.invoice_type === 'credit' ? -1 : 1) * Number(invoice.exchange_rate);
  for (const g of calculateTotals(lines, invoice.discount_total, true).tax_breakdown) {
    const sum = groups.get(g.rate) || { net: 0, tax: 0 };
    sum.net += g.net * factor;
    sum.tax += g.tax * factor;
    groups.set(g.rate, sum);
  }
}

/** Sums per tax rate as rows, ascending by rate, rounded to cents. */
const toRows = (groups) =>
  [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([tax_rate, g]) => ({ tax_rate, net: round(g.net), tax: round(g.tax) }));

/**
 * VAT per tax rate in the company currency for invoices dated `from` to `to`.
 * Only issued invoices (no drafts, cancelled or pro forma invoices); credit notes reduce the VAT.
 */
async function vatByRate(companyId, from, to, batch = BATCH) {
  const groups = new Map();
  let lastId = 0;
  for (;;) {
    // Invoice and items in one statement: an edit saved in between must not mix old and new amounts
    const rows = await db.all(
      `SELECT i.id, i.invoice_type, i.exchange_rate, i.discount_total,
              ii.id AS item_id, ii.tax_rate, ii.line_total, ii.deposit_invoice_id, ii.discount_exempt
       FROM (SELECT id, invoice_type, exchange_rate, discount_total FROM invoices
             WHERE company_id=? AND id > ? AND status NOT IN ('cancelled','draft')
               AND COALESCE(invoice_type,'invoice') <> 'proforma' AND invoice_date BETWEEN ? AND ?
             ORDER BY id LIMIT ?) i
       LEFT JOIN invoice_items ii ON ii.invoice_id=i.id`,
      companyId,
      lastId,
      from,
      to,
      batch
    );
    const invoices = new Map();
    for (const r of rows) {
      if (!invoices.has(r.id)) invoices.set(r.id, { invoice: r, items: [] });
      if (r.item_id) invoices.get(r.id).items.push(r);
      if (r.id > lastId) lastId = r.id;
    }
    for (const { invoice, items } of invoices.values()) addInvoice(groups, invoice, items);
    if (invoices.size < batch) break;
  }
  return toRows(groups);
}

module.exports = { addInvoice, toRows, vatByRate };
