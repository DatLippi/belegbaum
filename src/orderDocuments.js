'use strict';

/**
 * Order confirmations (from an accepted quote) and delivery notes (from an accepted quote or an invoice).
 *
 * Both are copies of their source with a number of their own. They never touch the stock: that falls with the invoice.
 * A delivery note carries no prices at all, neither in the database nor in the API, so nobody can read them from it.
 * Only drafts can be changed or deleted; an issued document can only be cancelled.
 */

const db = require('./db');
const archive = require('./archive');
const { httpError } = require('./errorHandler');
const { clientWithoutSecrets } = require('./redact');
const { assertPeriodOpen, businessToday, isDiscountExempt, isIsoDate, log, nextNumber, withBilledPrices } = require('./utils');

/** @typedef {'order_confirmation' | 'delivery_note'} Kind */

/** Name in the log and the hash chain. */
const LABEL = { order_confirmation: 'Auftragsbestätigung', delivery_note: 'Lieferschein' };
const PRICE_FIELDS = ['currency', 'tax_mode', 'discount', 'is_amount_discount', 'subtotal', 'discount_total', 'tax_total', 'total', 'terms', 'footer'];
const ITEM_PRICE_FIELDS = ['unit_price', 'tax_rate', 'discount', 'line_total'];
const MAX_TEXT = 5000;
const MAX_QUANTITY = 1e9;

/** Quantities have four decimals in the database. */
const roundQuantity = (n) => Math.round(Number(n) * 1e4) / 1e4;

/** A delivery note without the price columns, which are empty anyway. */
function withoutPrices(doc) {
  if (doc.kind !== 'delivery_note') return doc;
  for (const f of PRICE_FIELDS) delete doc[f];
  for (const it of doc.items || []) for (const f of ITEM_PRICE_FIELDS) delete it[f];
  return doc;
}

/** @param {Kind} kind */
async function getOrderDocument(companyId, kind, id, q = db) {
  const doc = await q.get('SELECT * FROM order_documents WHERE id=? AND company_id=? AND kind=?', id, companyId, kind);
  if (!doc) return null;
  doc.items = await q.all('SELECT * FROM order_document_items WHERE document_id=? ORDER BY sort_order, id', doc.id);
  doc.client = clientWithoutSecrets(await q.get('SELECT * FROM clients WHERE id=? AND company_id=?', doc.client_id, companyId)) || null;
  return withoutPrices(doc);
}

/**
 * Documents of one order: those of the quote and of the invoice it became, whichever of the two is given.
 * @param {number} companyId
 * @param {{ quoteId?: number | null, invoiceId?: number | null }} source
 * @param {Kind[]} kinds
 * @param {any} [q]
 */
async function listForSource(companyId, { quoteId = null, invoiceId = null }, kinds, q = db) {
  if (!kinds.length) return [];
  return q.all(
    `SELECT d.id, d.kind, d.number, d.document_date, d.status FROM order_documents d
      WHERE d.company_id=? AND d.kind = ANY(?) AND (
        d.quote_id = ? OR d.invoice_id = ?
        OR d.quote_id IN (SELECT id FROM quotes WHERE company_id=? AND converted_invoice_id=?)
        OR d.invoice_id IN (SELECT converted_invoice_id FROM quotes WHERE company_id=? AND id=?))
      ORDER BY d.kind DESC, d.document_date, d.id`,
    companyId, kinds, quoteId, invoiceId, companyId, invoiceId, companyId, quoteId
  );
}

/**
 * Lock the source and its counterpart, always the quote first: two delivery notes for the same order made at once would
 * otherwise both take the full quantity.
 */
async function lockSource(t, companyId, { quoteId, invoiceId }) {
  const lockQuote = (id) => t.get('SELECT * FROM quotes WHERE id=? AND company_id=? FOR UPDATE', id, companyId);
  const lockInvoice = (id) => t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', id, companyId);
  if (quoteId) {
    const quote = await lockQuote(quoteId);
    if (!quote) throw httpError(404, 'Quote not found');
    const invoice = quote.converted_invoice_id ? await lockInvoice(quote.converted_invoice_id) : null;
    return { quote, invoice };
  }
  const origin = await t.get('SELECT id FROM quotes WHERE converted_invoice_id=? AND company_id=? ORDER BY id LIMIT 1', invoiceId, companyId);
  const quote = origin ? await lockQuote(origin.id) : null;
  const invoice = await lockInvoice(invoiceId);
  if (!invoice) throw httpError(404, 'Invoice not found');
  return { quote, invoice };
}

const itemKey = (it) => `${it.product_id || ''}\n${it.description}`;

/**
 * What is still to be delivered: the items of the source less the delivery notes that are not cancelled, drafts included.
 * The item is recognised by product and description, because the invoice copies both from the quote. If the description was
 * changed after the delivery, the product alone decides. Discounts entered as an item are no goods.
 */
async function openItems(t, companyId, items, { quote, invoice }) {
  // The items of a legacy invoice are only its amounts per tax rate (ADR-0018)
  const deliverable = invoice && invoice.is_legacy ? [] : items.filter((it) => !isDiscountExempt(it) && Number(it.quantity) > 0 && !(Number(it.unit_price) < 0));
  if (!deliverable.length) throw httpError(400, 'The document has no line items that can be delivered.');
  const rows = await t.all(
    `SELECT i.product_id, i.description, SUM(i.quantity) AS quantity
       FROM order_document_items i JOIN order_documents d ON d.id = i.document_id
      WHERE d.company_id=? AND d.kind='delivery_note' AND d.status <> 'cancelled' AND (d.quote_id = ? OR d.invoice_id = ?)
      GROUP BY i.product_id, i.description`,
    companyId, quote ? quote.id : null, invoice ? invoice.id : null
  );
  const known = new Set(items.map(itemKey));
  /** Delivered quantities by item, and by product where the source no longer has the description. */
  const delivered = new Map();
  for (const r of rows) {
    const key = known.has(itemKey(r)) || !r.product_id ? itemKey(r) : r.product_id;
    delivered.set(key, roundQuantity((delivered.get(key) || 0) + Number(r.quantity)));
  }
  const rest = deliverable.map((it) => ({ product_id: it.product_id, description: it.description, quantity: Number(it.quantity) }));
  for (const keyOf of [itemKey, (it) => it.product_id]) {
    for (const it of rest) {
      const done = Math.min(delivered.get(keyOf(it)) || 0, it.quantity);
      if (!done) continue;
      delivered.set(keyOf(it), roundQuantity(delivered.get(keyOf(it)) - done));
      it.quantity = roundQuantity(it.quantity - done);
    }
  }
  const open = rest.filter((it) => it.quantity > 0);
  if (!open.length) throw httpError(409, 'All items are already on delivery notes. Cancel or delete one of them if something is still to be delivered.');
  return open;
}

/** Archive and log a change in the same transaction: a document never exists without its evidence. */
async function record(t, company, doc, userId, action, message) {
  await archive.archiveDocument(company, doc.kind, doc, userId, t);
  await log(company.id, userId, doc.kind, doc.id, action, message, t);
}

/**
 * Create a draft from a quote (`quote_id`) or, for delivery notes, from an invoice (`invoice_id`).
 * @param {any} company
 * @param {Kind} kind
 * @param {{ quote_id?: any, invoice_id?: any }} body
 * @param {number} userId
 */
async function createOrderDocument(company, kind, body, userId) {
  const ids = { quoteId: Number(body.quote_id) || null, invoiceId: Number(body.invoice_id) || null };
  if (!!ids.quoteId === !!ids.invoiceId) throw httpError(400, 'Please give exactly one: quote_id or invoice_id.');
  if (kind === 'order_confirmation' && !ids.quoteId) throw httpError(400, 'An order confirmation needs a quote (quote_id).');
  const today = businessToday();
  assertPeriodOpen(company, today);
  return db.tx(async (t) => {
    const { quote, invoice } = await lockSource(t, company.id, ids);
    const fromQuote = !!ids.quoteId;
    const source = fromQuote ? quote : invoice;
    if (fromQuote && source.status !== 'approved' && source.status !== 'converted') {
      throw httpError(409, 'Please mark the quote as accepted first.');
    }
    if (!fromQuote && (source.status === 'cancelled' || source.is_deposit || !['invoice', 'proforma'].includes(source.invoice_type || 'invoice'))) {
      throw httpError(409, 'A delivery note is only possible for an invoice or pro forma invoice that is not cancelled.');
    }
    const sourceItems = await t.all(
      `SELECT * FROM ${fromQuote ? 'quote_items WHERE quote_id' : 'invoice_items WHERE invoice_id'}=? ORDER BY sort_order, id`, source.id
    );
    const confirmation = kind === 'order_confirmation';
    if (confirmation) {
      const prior = await t.get(
        "SELECT number FROM order_documents WHERE company_id=? AND kind='order_confirmation' AND quote_id=? AND status <> 'cancelled' LIMIT 1", company.id, quote.id
      );
      if (prior) throw httpError(409, `Order confirmation ${prior.number} already exists for this quote.`);
    }
    const items = confirmation ? withBilledPrices(sourceItems) : await openItems(t, company.id, sourceItems, { quote, invoice });
    const priced = (field, fallback = null) => (confirmation ? source[field] ?? fallback : null);
    const info = await t.run(
      `INSERT INTO order_documents (company_id, kind, client_id, quote_id, invoice_id, source_kind, source_number, source_date,
        number, document_date, po_number, notes, terms, footer, currency, tax_mode, discount, is_amount_discount,
        subtotal, discount_total, tax_total, total)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      company.id, kind, source.client_id, quote ? quote.id : null, invoice ? invoice.id : null, fromQuote ? 'quote' : 'invoice',
      source.number, fromQuote ? source.quote_date : source.invoice_date,
      await nextNumber(company, kind, t), today, source.po_number || '',
      // Notes and terms may name prices, so a delivery note does not take them over
      priced('notes') || '', priced('terms') || '', priced('footer') || '',
      priced('currency', company.currency || 'EUR'), priced('tax_mode'), priced('discount'), priced('is_amount_discount'),
      priced('subtotal'), priced('discount_total'), priced('tax_total'), priced('total')
    );
    const id = info.lastInsertRowid;
    let order = 0;
    for (const it of items) {
      await t.run(
        `INSERT INTO order_document_items (document_id, product_id, description, quantity, unit_price, tax_rate, discount, line_total, sort_order)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        id, it.product_id || null, it.description, it.quantity,
        ...ITEM_PRICE_FIELDS.map((f) => (confirmation ? it[f] : null)), order++
      );
    }
    const doc = await getOrderDocument(company.id, kind, id, t);
    await record(t, company, doc, userId, 'created', `${LABEL[kind]} ${doc.number} zu ${fromQuote ? 'Angebot' : 'Rechnung'} ${doc.source_number} erstellt`);
    return doc;
  });
}

/**
 * Load under a row lock; 404 without it.
 * @param {any} t
 * @param {any} company
 * @param {Kind} kind
 * @param {any} id
 * @param {(row: any) => void} assertVersion
 */
async function lockDocument(t, company, kind, id, assertVersion) {
  const row = await t.get('SELECT * FROM order_documents WHERE id=? AND company_id=? AND kind=? FOR UPDATE', id, company.id, kind);
  if (!row) throw httpError(404, 'Document not found');
  assertVersion(row);
  return row;
}

const assertDraft = (row) => {
  if (row.status !== 'draft') throw httpError(409, 'Only drafts can be changed or deleted. Cancel the issued document and create a new one.');
};

/** Check the fields of a change; missing ones stay as they are. */
function readChanges(kind, body) {
  /** @type {Record<string, string | null>} */
  const changes = {};
  for (const f of ['document_date', 'delivery_date']) {
    if (body[f] === undefined) continue;
    const empty = body[f] === null || body[f] === '';
    if (empty ? f === 'document_date' : !isIsoDate(body[f])) throw httpError(400, 'Invalid date.');
    changes[f] = empty ? null : body[f];
  }
  for (const f of ['po_number', 'notes', ...(kind === 'delivery_note' ? ['delivery_address'] : ['terms', 'footer'])]) {
    if (body[f] === undefined) continue;
    if (typeof body[f] !== 'string' || body[f].length > MAX_TEXT) throw httpError(400, 'Invalid input values.');
    changes[f] = body[f].trim();
  }
  return changes;
}

/**
 * Change a draft: dates, texts and, on a delivery note, the quantities (`items: [{ id, quantity }]`). The items of an order
 * confirmation are those of the accepted quote and stay. A draft left over in a locked period can only be moved to a date in
 * an open one; otherwise it would block its order for good.
 * @param {any} company
 * @param {Kind} kind
 * @param {any} id
 * @param {any} body
 * @param {number} userId
 * @param {(row: any) => void} [assertVersion]
 */
async function updateOrderDocument(company, kind, id, body, userId, assertVersion = () => {}) {
  const changes = readChanges(kind, body);
  const quantities = body.items === undefined ? [] : body.items;
  if (!Array.isArray(quantities) || (quantities.length && kind !== 'delivery_note')) {
    throw httpError(400, 'Only the quantities of a delivery note can be changed.');
  }
  return db.tx(async (t) => {
    const row = await lockDocument(t, company, kind, id, assertVersion);
    assertDraft(row);
    assertPeriodOpen(company, changes.document_date || row.document_date);
    for (const it of quantities) {
      const quantity = it && typeof it === 'object' && it.quantity !== '' && it.quantity !== null ? Number(it.quantity) : NaN;
      if (!(quantity >= 0 && quantity <= MAX_QUANTITY)) throw httpError(400, 'The quantity must be a number of at least 0.');
      const done = await t.run('UPDATE order_document_items SET quantity=? WHERE id=? AND document_id=?', roundQuantity(quantity), Number(it.id) || 0, row.id);
      if (!done.changes) throw httpError(400, 'Invalid line item');
    }
    const next = { ...row, ...changes };
    // updated_at also when only quantities change: the conflict check must notice it
    await t.run(
      `UPDATE order_documents SET document_date=?, delivery_date=?, delivery_address=?, po_number=?, notes=?, terms=?, footer=?, updated_at=now()
        WHERE id=? AND company_id=?`,
      next.document_date, next.delivery_date, next.delivery_address, next.po_number, next.notes, next.terms, next.footer, row.id, company.id
    );
    const doc = await getOrderDocument(company.id, kind, row.id, t);
    await record(t, company, doc, userId, 'updated', `${LABEL[kind]} ${doc.number} aktualisiert`);
    return doc;
  });
}

/**
 * Issue a draft or cancel an issued document; there is no way back. Cancelling is an event of today, recorded in the archive
 * and the log under today's date, so it is possible for a document from a locked period too: these documents post nothing, and
 * no other document could correct them.
 * @param {any} company
 * @param {Kind} kind
 * @param {any} id
 * @param {any} status
 * @param {number} userId
 * @param {(row: any) => void} [assertVersion]
 */
async function setOrderDocumentStatus(company, kind, id, status, userId, assertVersion = () => {}) {
  if (!['issued', 'cancelled'].includes(status)) throw httpError(400, 'Invalid status');
  return db.tx(async (t) => {
    const row = await lockDocument(t, company, kind, id, assertVersion);
    assertPeriodOpen(company, status === 'cancelled' ? businessToday() : row.document_date);
    if (row.status !== (status === 'issued' ? 'draft' : 'issued')) {
      throw httpError(409, 'Only a draft can be issued and only an issued document can be cancelled.');
    }
    if (status === 'issued') {
      const filled = await t.get('SELECT 1 AS x FROM order_document_items WHERE document_id=? AND quantity <> 0 LIMIT 1', row.id);
      if (!filled) throw httpError(400, 'Please enter a quantity for at least one item.');
    }
    await t.run('UPDATE order_documents SET status=? WHERE id=? AND company_id=?', status, row.id, company.id);
    const doc = await getOrderDocument(company.id, kind, row.id, t);
    await record(t, company, doc, userId, status, `${LABEL[kind]} ${doc.number} ${status === 'issued' ? 'ausgestellt' : 'storniert'}`);
    return doc;
  });
}

/**
 * Delete a draft; the deletion stays in the archive.
 * @param {any} company
 * @param {Kind} kind
 * @param {any} id
 * @param {number} userId
 * @param {(row: any) => void} [assertVersion]
 */
async function deleteOrderDocument(company, kind, id, userId, assertVersion = () => {}) {
  return db.tx(async (t) => {
    const row = await lockDocument(t, company, kind, id, assertVersion);
    assertPeriodOpen(company, row.document_date);
    assertDraft(row);
    await archive.archiveDeletion(company, kind, await getOrderDocument(company.id, kind, row.id, t), userId, t);
    await t.run('DELETE FROM order_documents WHERE id=? AND company_id=?', row.id, company.id);
    await log(company.id, userId, kind, row.id, 'deleted', `${LABEL[kind]} ${row.number} gelöscht`, t);
  });
}

module.exports = {
  getOrderDocument, listForSource, createOrderDocument, updateOrderDocument, setOrderDocumentStatus, deleteOrderDocument, withoutPrices,
};
