'use strict';

const db = require('./db');
const { calculateTotals, isDepositDeduction, round } = require('./utils');
const { withoutFees } = require('./cashDiscount');
const { INVOICE_NO_RATE, atRate } = require('./companyCurrency');

/** Invoices per query: keeps memory flat for companies with many documents. */
const BATCH = 2000;

/**
 * Adds the net amount and the tax of one stored invoice to `groups` (tax rate → { net, tax }).
 *
 * The amounts per tax rate come from `calculateTotals()`, like on the invoice itself. Input are the stored results
 * (`line_total` = rounded item net, `discount_total` = document discount in money), not quantity × price: the stored
 * unit price has two decimals, so recalculating the items could deviate from the issued document.
 * The tax is rounded per rate, as the PDF and the e-invoice show it. Invoices up to version 0.13.1 rounded `tax_total` once over all
 * rates, so with several rates it can differ from the sum of the rates by a cent.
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

/** Key of the dunning fees in `documentGroups()`, next to the tax rates: they are damages, not a consideration. */
const FEE = -1;

/**
 * true for a dunning fee as `addFee()` stores it. A discount taken back by a credit note is exempt from the document
 * discount too, but negative.
 */
const isDunningFee = (it) => it.discount_exempt === true && !isDepositDeduction(it) && !Number(it.tax_rate) && Number(it.line_total) > 0;
/** The same rule as an SQL condition on `invoice_items ii`. */
const DUNNING_FEE_ITEM = '(ii.discount_exempt AND ii.deposit_invoice_id IS NULL AND COALESCE(ii.tax_rate, 0)=0 AND ii.line_total > 0)';

/**
 * Net amount and tax per rate of the whole document. Dunning fees stand apart under `FEE`. `fees` and `owed` (the rest of the stored
 * total) are in the currency of the document.
 */
function documentGroups(invoice, items) {
  const groups = new Map();
  addInvoice(groups, invoice, items);
  const factor = (invoice.invoice_type === 'credit' ? -1 : 1) * Number(invoice.exchange_rate);
  const fees = round(items.filter(isDunningFee).reduce((s, it) => s + Number(it.line_total), 0));
  if (fees) {
    groups.get(0).net -= fees * factor;
    groups.set(FEE, { net: fees * factor, tax: 0 });
  }
  return { groups, factor, fees, owed: round(Number(invoice.total) - fees) };
}

/**
 * Net amount and tax per rate of the whole document in the company currency, in whole cents. In another currency they add up to its
 * converted total, like the payments on it (`splitPaid()`). A document in the company currency keeps its own amounts.
 */
function convertedGroups(invoice, items) {
  const doc = documentGroups(invoice, items);
  const parts = Math.abs(doc.factor) === 1 ? [] : splitPaid(doc, round(invoice.total));
  if (parts.length && parts.every((p) => p.rate !== null)) return new Map(parts.map((p) => [p.rate, { net: p.net, tax: p.tax }]));
  return new Map([...doc.groups].map(([rate, g]) => [rate, { net: round(g.net), tax: round(g.tax) }]));
}

/**
 * What `paid` (in the currency of the invoice) consists of: net and VAT per tax rate in the company currency, in the
 * proportions of the invoice. Also splits a cash discount (UStAE 10.3 (1)). The parts add up to the payment to the cent; the rounding goes to the largest net amount.
 * The whole document keeps its amounts: a converted total differs from their sum only by rounding, which must not scale rates that nearly cancel out.
 */
function splitAmount(groups, factor, paid) {
  const total = atRate(paid, factor);
  const sum = [...groups.values()].reduce((s, g) => s + g.net + g.tax, 0);
  if (Math.abs(sum) < 0.005) return [{ rate: null, net: total, tax: 0 }];
  const share = Math.abs(total - sum) < 0.0075 ? 1 : total / sum;
  // Halves away from zero, so that a credit note has the same parts as its invoice
  const part = (n) => Math.sign(n) * round(Math.abs(n * share)) + 0;
  const parts = [...groups].map(([rate, g]) => ({ rate: Number(rate), net: part(g.net), tax: part(g.tax) }));
  const rest = round(total - parts.reduce((s, p) => s + p.net + p.tax, 0));
  const largest = parts.reduce((a, b) => (Math.abs(b.net) > Math.abs(a.net) ? b : a));
  largest.net = round(largest.net + rest);
  return parts;
}

/**
 * What all payments up to a day (`paid`) consist of. They cover the supplies first and a dunning fee last: a fee that is added later must
 * not change the figures of a period that has been filed. `discount` is the cash discount taken until then, which the supplies no
 * longer cost. Compared in the currency of the document and with its stored total, because that is what the client pays.
 * @param {ReturnType<typeof documentGroups>} doc
 */
function splitPaid({ groups, factor, fees, owed }, paid, discount = 0) {
  const supplies = new Map([...groups].filter(([rate]) => rate !== FEE));
  const cost = round(owed - discount);
  if (!fees || cost <= 0 || round(paid - cost - fees) > 0) return splitAmount(groups, factor, paid);
  if (paid <= cost) return splitAmount(supplies, factor, paid);
  return [...splitAmount(supplies, factor, cost), { rate: FEE, net: round(atRate(paid, factor) - atRate(cost, factor)), tax: 0 }];
}

/** Sums per tax rate as rows, ascending by rate, rounded to cents. */
const toRows = (groups) =>
  [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([tax_rate, g]) => ({ tax_rate, net: round(g.net), tax: round(g.tax) }));

/**
 * VAT per tax rate in the company currency for invoices dated `from` to `to`.
 * Only issued invoices (no drafts, cancelled or pro forma invoices); credit notes reduce the VAT. Invoices taken over from
 * another program were reported there, and without an exchange rate nobody knows the amount (`src/companyCurrency.js`); a cash discount on them counts (`cashDiscounts()`).
 */
async function vatByRate(companyId, from, to, batch = BATCH) {
  const groups = new Map();
  let lastId = 0;
  for (;;) {
    // Invoice and items in one statement: an edit saved in between must not mix old and new amounts
    const rows = await db.all(
      `SELECT i.id, i.invoice_type, i.exchange_rate, i.discount_total, i.total,
              ii.id AS item_id, ii.tax_rate, ii.line_total, ii.deposit_invoice_id, ii.discount_exempt
       FROM (SELECT i.id, i.invoice_type, i.exchange_rate, i.discount_total, i.total FROM invoices i
             WHERE i.company_id=? AND i.id > ? AND i.status NOT IN ('cancelled','draft')
               AND COALESCE(i.invoice_type,'invoice') <> 'proforma' AND NOT i.is_legacy AND NOT ${INVOICE_NO_RATE} AND i.invoice_date BETWEEN ? AND ?
             ORDER BY i.id LIMIT ?) i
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
    for (const { invoice, items } of invoices.values()) {
      for (const [key, g] of convertedGroups(invoice, items)) {
        const rate = key === FEE ? 0 : key;
        const sum = groups.get(rate) || { net: 0, tax: 0 };
        groups.set(rate, { net: sum.net + g.net, tax: sum.tax + g.tax });
      }
    }
    if (invoices.size < batch) break;
  }
  return toRows(groups);
}

/**
 * Cash discounts taken with the payments dated `from` to `to`, each with its net amount and VAT per tax rate in the company
 * currency (`rate_missing`: the exchange rate is missing, so they cannot be added up). They reduce the VAT in the period of the payment (§ 17 (1) UStG), also when the invoice is from an earlier one.
 */
async function cashDiscounts(companyId, from, to) {
  const rows = await db.all(
    `SELECT p.id, p.number, p.payment_date, p.cash_discount, i.id AS invoice_id, i.number AS invoice_number, i.invoice_type,
            i.exchange_rate, i.discount_total, i.tax_mode, i.currency, ${INVOICE_NO_RATE} AS rate_missing,
            c.name AS client_name, c.vat_number AS client_vat_number, c.country AS client_country,
            (SELECT json_agg(json_build_object('line_total', ii.line_total, 'tax_rate', ii.tax_rate,
                      'deposit_invoice_id', ii.deposit_invoice_id, 'discount_exempt', ii.discount_exempt) ORDER BY ii.sort_order, ii.id)
             FROM invoice_items ii WHERE ii.invoice_id=i.id) AS items
     FROM payments p
     JOIN invoices i ON i.id=p.invoice_id AND i.company_id=p.company_id
     JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
     WHERE p.company_id=? AND p.cash_discount > 0 AND p.payment_date BETWEEN ? AND ? AND i.status NOT IN ('cancelled','draft')
     ORDER BY p.payment_date, p.id`,
    companyId,
    from,
    to
  );
  return rows.map((r) => {
    const groups = new Map();
    addInvoice(groups, r, withoutFees(r.items || []));
    return { ...r, parts: splitAmount(groups, Number(r.exchange_rate), r.cash_discount) };
  });
}

/**
 * Invoices from another program (ADR-0018) dated `from` to `to`: missing in every report that goes by invoice date, because
 * the other program has them.
 */
async function legacyInvoices(companyId, from, to) {
  const rows = await db.all(
    "SELECT number FROM invoices WHERE company_id=? AND is_legacy AND status <> 'cancelled' AND invoice_date BETWEEN ? AND ? ORDER BY invoice_date, id",
    companyId, from, to
  );
  return { count: rows.length, numbers: rows.slice(0, 10).map((r) => r.number) };
}

/** VAT per tax rate less the cash discounts of the period; `cash_discount` is the part already deducted from `rows`. */
async function vatSummary(companyId, from, to) {
  const groups = new Map((await vatByRate(companyId, from, to)).map((r) => [Number(r.tax_rate), { net: r.net, tax: r.tax }]));
  const sum = { net: 0, tax: 0 };
  for (const p of (await cashDiscounts(companyId, from, to)).filter((d) => !d.rate_missing).flatMap((d) => d.parts)) {
    const rate = p.rate || 0;
    const g = groups.get(rate) || { net: 0, tax: 0 };
    groups.set(rate, { net: g.net - p.net, tax: g.tax - p.tax });
    sum.net = round(sum.net + p.net);
    sum.tax = round(sum.tax + p.tax);
  }
  return { rows: toRows(groups), cash_discount: sum };
}

module.exports = { FEE, DUNNING_FEE_ITEM, addInvoice, convertedGroups, documentGroups, isDunningFee, splitAmount, splitPaid, toRows, vatByRate, cashDiscounts, legacyInvoices, vatSummary };
