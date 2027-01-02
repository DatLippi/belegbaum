'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const db = require('../db');
const docs = require('../documents');
const { listForSource } = require('../orderDocuments');
const { log, deriveInvoiceStatus, assertPeriodOpen, nextNumber, openAmount, businessToday, isIsoDate, withBilledPrices } = require('../utils');
const { parsePagination, fetchPage } = require('../pagination');
const { generateInvoicePdf } = require('../pdfService');
const { BUILTIN, getTemplate, render, buildContext, sendMail, fmtMoney, fmtDate } = require('../mailer');
const { delivered } = require('../mailCauses');
const { xrechnung, xrechnungIssues } = require('../exports');
const { serviceDates } = require('../serviceDate');
const { schemeConflict } = require('../taxMode');
const { issuedDetails } = require('../invoiceDetails');
const { discountOffer } = require('../cashDiscount');
const archive = require('../archive');
const { assertOriginalHere, assertStatusAllowed } = require('../legacyInvoices');
const webhooks = require('../webhooks');
const { assertOwned, itemProducts } = require('../ownership');
const { enforceLockedPrices } = require('../pricing');
const { METHODS } = require('../payments');
const cashBook = require('../cashBook');
const stock = require('../stock');
const { httpError, itemError } = require('../errorHandler');
const { isForeign } = require('../companyCurrency');
const { assertCan } = require('../permissions');
const router = express.Router();
const { updatedSince, serverTimeField } = require('../sync');
const { expectedVersion, conflict } = require('../concurrency');

/**
 * Books a payment for the open amount. The invoice row is locked (FOR UPDATE),
 * so that parallel calls do not record the same amount twice.
 */
async function markInvoicePaid(company, userId, invoiceId, { date, method }) {
  return db.tx(async (t) => {
    const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', invoiceId, company.id);
    if (!inv) throw new Error('not found');
    if (inv.invoice_type === 'credit') throw new Error('Credit notes cannot be marked as paid');
    if (inv.status === 'draft' || inv.status === 'cancelled') {
      throw new Error('Drafts and cancelled invoices cannot be marked as paid');
    }
    const amount = openAmount(inv);
    if (amount <= 0) throw new Error('No open amount');
    const number = await nextNumber(company, 'payment', t);
    const info = await t.run(
      `INSERT INTO payments (company_id, client_id, invoice_id, number, payment_date, amount, method, transaction_reference, notes)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      company.id,
      inv.client_id,
      inv.id,
      number,
      date,
      amount,
      method,
      '',
      'Als bezahlt markiert (Sammelaktion)'
    );
    await docs.recalcInvoicePayment(inv.id, t);
    await cashBook.syncPayment(t, company.id, userId, info.lastInsertRowid);
    return { payment_id: info.lastInsertRowid, number, amount };
  });
}

const releasedMessage = (inv) => (dep) => `Anrechnung der Anzahlung ${dep.number} aufgehoben (Schlussrechnung ${inv.number} storniert/gelöscht)`;

/**
 * Money received or paid back stays, whatever happens to the document: a document with payments is not cancelled. An invoice is
 * corrected by a credit note. And an invoice with a credit note is corrected already: cancelling it as well would take its amount out of
 * the figures and bring its goods back twice. The caller holds the lock on the invoice, so neither can be booked in between.
 */
async function assertCancellable(t, inv, status) {
  if (status !== 'cancelled' || inv.status === 'cancelled') return;
  const credit = await t.get("SELECT number FROM invoices WHERE credit_for_invoice_id=? AND company_id=? AND status <> 'cancelled' LIMIT 1", inv.id, inv.company_id);
  if (credit) throw httpError(409, `Credit note ${credit.number} already corrects this invoice. Delete or cancel it before you cancel the invoice.`);
  if (!(await t.get('SELECT 1 AS found FROM payments WHERE invoice_id=? AND company_id=? LIMIT 1', inv.id, inv.company_id))) return;
  // A credit note does not release deposits, only cancelling does
  if (await t.get('SELECT 1 AS found FROM invoices WHERE deposit_applied_to=? AND company_id=? LIMIT 1', inv.id, inv.company_id)) {
    throw httpError(409, `Final invoice ${inv.number} has payments and cannot be cancelled, because the money has been received. If its deposits have to be released, delete these payments, cancel the invoice and record the money again with the same date.`);
  }
  throw httpError(409, (inv.invoice_type || 'invoice') === 'invoice'
    ? `Invoice ${inv.number} has payments and cannot be cancelled, because the money has been received. Write a credit note instead. If a payment was recorded by mistake, delete it first.`
    : `${inv.number} has payments and cannot be cancelled. If a payment was recorded by mistake, delete it first.`);
}

/**
 * Sets the status under the row lock; for a legacy invoice only what `assertStatusAllowed()` permits. Cancelling a final invoice
 * releases its deposits in the same transaction (returns: released IDs). Cancelling gives the stock back, reactivating takes it again.
 */
const setStatus = (company, id, status) => db.tx(async (t) => {
  const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', id, company.id);
  if (!inv) throw httpError(404, 'Invoice not found');
  await assertStatusAllowed(t, inv, status);
  await assertCancellable(t, inv, status);
  await docs.assertCreditChange(t, company.id, inv, status);
  await t.run(
    `UPDATE invoices SET status=?, sent_at=CASE WHEN ?='sent' THEN COALESCE(sent_at, now()) ELSE sent_at END, updated_at=now() WHERE id=? AND company_id=?`,
    status, status, id, company.id
  );
  const creditEnds = inv.invoice_type === 'credit' && docs.inForce(inv.status) && !docs.inForce(status);
  if (creditEnds || (inv.is_deposit && inv.status === 'cancelled')) await docs.assertDepositsFitQuote(t, company.id, inv);
  if (status === 'cancelled' && inv.status !== 'cancelled') await stock.giveBack(t, inv);
  if (status !== 'cancelled' && inv.status === 'cancelled') await stock.bookAgain(t, inv);
  return status === 'cancelled' && inv.status !== 'cancelled' ? docs.releaseDeposits(company.id, inv.id, t) : [];
});

/** Subject and message of an invoice mail from a template (default: the company's), with the placeholders filled in. */
async function invoiceMail(company, inv, templateId = null) {
  const tpl = await getTemplate(company.id, 'invoice', company.locale, templateId);
  const ctx = buildContext(company, inv.client || {}, {
    ...inv,
    total: fmtMoney(inv.total, inv.currency || company.currency, company.locale),
    balance: fmtMoney(inv.balance, inv.currency || company.currency, company.locale),
    due_date: fmtDate(inv.due_date, company.locale),
  });
  return { template_id: tpl.id || BUILTIN, subject: render(tpl.subject, ctx), body: render(tpl.body, ctx) };
}

/** Sends an invoice and marks drafts as sent. Reusable for sending single and multiple invoices. */
async function emailInvoice(company, inv, user, opts = {}) {
  assertOriginalHere(inv);
  const client = inv.client || {};
  const to = opts.to || client.email;
  if (!to) return { ok: false, status: 400, error: 'No email address is stored for this client.' };
  // Sending issues a draft → like every change only in an open period (GoBD)
  if (inv.status === 'draft') {
    assertPeriodOpen(company, inv.invoice_date);
    await docs.assertCreditChange(db, company.id, inv, 'sent');
  }
  const mailText = await invoiceMail(company, inv, opts.template_id);
  const subject = opts.subject || mailText.subject;
  const body = opts.body || mailText.body;
  let attachments = [];
  if (opts.attach_pdf !== false) {
    // Without its PDF the mail must not go out: an error here ends the sending, and a draft stays a draft
    await docs.attachCreditFor(company.id, inv);
    attachments = [{ filename: `${inv.number}.pdf`, content: await generateInvoicePdf(inv, company, { einvoice: true }) }];
  }
  const mail = await sendMail(company, { to, subject, text: body, attachments, entity: 'invoice', entityId: inv.id, kind: 'invoice' });
  const arrived = delivered(mail.status);
  // Only a mail that at least one address accepted issues the draft – conditionally, so that parallel
  // status changes are not overwritten; after that a new archive version (status "sent")
  let issued = false;
  if (inv.status === 'draft' && arrived) {
    const r = await db.run(
      `UPDATE invoices SET status='sent', sent_at=COALESCE(sent_at, now()) WHERE id=? AND company_id=? AND status='draft'`,
      inv.id,
      company.id
    );
    issued = r.changes > 0;
  }
  await log(company.id, user && user.id, 'invoice', inv.id, 'emailed', `Rechnung ${inv.number} an ${to} (${mail.status})`);
  if (issued) {
    await archive
      .archiveDocument(company, 'invoice', await docs.getInvoice(company.id, inv.id), user && user.id)
      .catch((e) => console.error('GoBD archiving:', e.message));
  }
  if (arrived) webhooks.dispatch(company.id, 'invoice.sent', { ...inv, to }).catch(() => {});
  return { ok: arrived, status: mail.status, error: mail.message, cause: mail.cause, rejected: mail.rejected, to };
}

router.get('/', async (req, res) => {
  const { q = '', status = '', client_id = '', from = '', to = '', sort = 'invoice_date', dir = 'desc' } = req.query;
  const allowedSort = ['invoice_date', 'due_date', 'number', 'total', 'balance', 'created_at', 'status'];
  const s = allowedSort.includes(sort) ? sort : 'invoice_date';
  const d = dir === 'asc' ? 'ASC' : 'DESC';
  const params = [req.company.id];
  let where = 'i.company_id = ?';
  if (status) {
    if (status === 'outstanding') where += ` AND i.status IN ('sent','viewed','partial','overdue')`;
    else if (status === 'unpaid') where += ` AND i.status NOT IN ('draft','paid','cancelled')`;
    else {
      where += ' AND i.status = ?';
      params.push(status);
    }
  } else {
    where += ` AND i.status != 'cancelled'`;
  }
  if (client_id) {
    where += ' AND i.client_id = ?';
    params.push(client_id);
  }
  if (from) {
    where += ' AND i.invoice_date >= ?';
    params.push(from);
  }
  if (to) {
    where += ' AND i.invoice_date <= ?';
    params.push(to);
  }
  if (q) {
    where += ' AND (i.number ILIKE ? OR i.po_number ILIKE ? OR c.name ILIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  const since = await updatedSince(req, 'i.updated_at');
  where += since.sql;
  params.push(...since.params);
  const pagination = parsePagination(req.query);
  const base = `SELECT i.*, c.name AS client_name FROM invoices i JOIN clients c ON c.id = i.client_id WHERE ${where} ORDER BY i.${s} ${d}, i.id DESC`;
  const count = `SELECT COUNT(*) AS n FROM invoices i JOIN clients c ON c.id = i.client_id WHERE ${where}`;
  const { rows, total, limit, offset } = await fetchPage(base, count, params, pagination);
  for (const r of rows) {
    r.effective_status = deriveInvoiceStatus(r);
    r.cash_discount = discountOffer(r);
  }
  res.json({ data: rows, total, limit, offset, ...serverTimeField(since) });
});

/**
 * Going back to "draft" works only as long as the invoice was never issued: drafts may be deleted and renumbered,
 * issued invoices may not (GoBD) – correct them by cancellation or credit note.
 */
function assertStatusChange(inv, status) {
  if (status === 'draft' && inv.status !== 'draft') {
    throw Object.assign(new Error('Issued invoices cannot be set back to draft – please cancel them instead (GoBD).'), { status: 409 });
  }
}

/**
 * Bulk actions ask no question: a draft that does not fit the small business setting is not issued this way.
 * A credit note is: it corrects an invoice as that was issued.
 */
function assertSchemeFits(company, inv) {
  if (inv.status !== 'draft' || inv.invoice_type === 'credit' || !schemeConflict(company, inv)) return;
  throw Object.assign(new Error('The tax mode does not fit the small business setting on the date of supply. Please open the draft and check it.'), { status: 409 });
}

/** Bulk actions: set status, mark as paid, send by email, delete. */
const ALLOWED_BULK_STATUS = ['draft', 'sent', 'viewed', 'cancelled', 'overdue'];
const BULK_ACTIONS = ['status', 'mark_paid', 'email', 'delete'];
router.post('/bulk', async (req, res) => {
  const b = req.body || {};
  const action = b.action;
  const status = b.status;
  const ids = Array.isArray(b.ids)
    ? [...new Set(b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  if (!ids.length) return res.status(400).json({ error: 'No documents selected' });
  if (ids.length > 500) return res.status(400).json({ error: 'At most 500 documents per bulk action' });
  if (!BULK_ACTIONS.includes(action)) return res.status(400).json({ error: 'Unknown action' });
  if (action === 'email') require('../offline').assertOnline();
  if (action === 'status' && !ALLOWED_BULK_STATUS.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const payment = { date: b.payment_date || businessToday(), method: METHODS.includes(b.method) ? b.method : 'bank_transfer' };
  if (action === 'mark_paid') {
    // "mark as paid" books payments → additionally the write right for payments
    assertCan(req, 'payments', 'write');
    if (!isIsoDate(payment.date)) return res.status(400).json({ error: 'Invalid payment date' });
    // As with POST /api/payments the payment date decides about the period lock (→ 423)
    assertPeriodOpen(req.company, payment.date);
  }

  const results = { action, requested: ids.length, succeeded: 0, failed: 0, items: [] };
  for (const id of ids) {
    let inv;
    let issued = {};
    try {
      inv = await docs.getInvoice(req.company.id, id);
      if (!inv) throw new Error('not found');
      if (action !== 'mark_paid') assertPeriodOpen(req.company, inv.invoice_date);
      if (action === 'status') {
        assertStatusChange(inv, status);
        if (['sent', 'viewed', 'overdue'].includes(status)) assertSchemeFits(req.company, inv);
        await docs.assertDepositStatusChange(req.company.id, inv, status);
        const released = await setStatus(req.company, id, status);
        await docs.recordDepositChange(req.company, req.user.id, released, releasedMessage(inv));
        if (inv.status === 'draft' && !['draft', 'cancelled'].includes(status)) issued = issuedDetails(inv, req.company);
        await archive
          .archiveDocument(req.company, 'invoice', await docs.getInvoice(req.company.id, id), req.user.id)
          .catch((e) => console.error('GoBD archiving:', e.message));
        await log(req.company.id, req.user.id, 'invoice', id, 'status', `Status ${inv.number} → ${status} (Sammelaktion)`);
      } else if (action === 'mark_paid') {
        const paid = await markInvoicePaid(req.company, req.user.id, id, payment);
        await archive
          .archiveDocument(req.company, 'invoice', await docs.getInvoice(req.company.id, id), req.user.id)
          .catch((e) => console.error('GoBD archiving:', e.message));
        await log(
          req.company.id,
          req.user.id,
          'invoice',
          id,
          'paid',
          `Rechnung ${inv.number} als bezahlt markiert: Zahlung ${paid.number} über ${paid.amount} ${inv.currency || req.company.currency} (Sammelaktion)`
        );
        webhooks.dispatch(req.company.id, 'invoice.paid', { invoice_id: id, number: inv.number, amount: paid.amount }).catch(() => {});
      } else if (action === 'email') {
        assertSchemeFits(req.company, inv);
        const r = await emailInvoice(req.company, inv, req.user, {});
        if (!r.ok) throw httpError(400, r.error);
        if (inv.status === 'draft') issued = issuedDetails(inv, req.company);
      } else {
        const done = await docs.deleteDraftInvoice(req.company, id, req.user.id, (d) => `Rechnung ${d.number} gelöscht (Sammelaktion)`);
        if (!done) throw new Error('not found');
        await docs.recordDepositChange(req.company, req.user.id, done.released, releasedMessage(inv));
      }
      results.succeeded += 1;
      results.items.push({ id, number: inv.number, ok: true, ...issued });
    } catch (e) {
      results.failed += 1;
      results.items.push({ id, number: inv && inv.number, error: itemError(e, { req }) });
    }
  }
  res.json({ data: results });
});

router.get('/:id', async (req, res) => {
  const inv = await docs.getInvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  inv.effective_status = deriveInvoiceStatus(inv);
  // Payments belong to the module "payments": include them only with its read right (as in the client detail)
  if (req.can('payments', 'read')) {
    inv.payments = await db.all('SELECT * FROM payments WHERE invoice_id=? AND company_id=? ORDER BY payment_date, id', inv.id, req.company.id);
  }
  inv.available_deposits = await docs.availableDeposits(req.company.id, inv);
  if (inv.is_deposit) {
    const credit = await docs.creditNoteFor(db, req.company.id, inv.id);
    inv.credit_note_number = credit && credit.number;
  }
  inv.order_documents = await listForSource(req.company.id, { invoiceId: inv.id }, req.can('quotes', 'read') ? ['order_confirmation', 'delivery_note'] : ['delivery_note']);
  res.json({ data: inv });
});

router.post('/', async (req, res) => {
  // Only POST /:id/credit sets the reference to an original invoice (otherwise an unchecked foreign reference)
  const { credit_for_invoice_id: _credit, ...b } = req.body || {};
  if (!b.client_id) return res.status(400).json({ error: 'Client is required' });
  // Create only as draft or sent; paid/cancelled result from payments or the status action
  if (b.status !== undefined && !['draft', 'sent'].includes(b.status)) return res.status(400).json({ error: 'Invalid status' });
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b });
  const inv = await docs.createInvoice(req.company, b);
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'created', `Rechnung ${inv.number} erstellt`);
  await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD archiving:', e.message));
  webhooks.dispatch(req.company.id, 'invoice.created', inv).catch(() => {});
  res.status(201).json({ data: inv, ...(inv.status === 'sent' ? issuedDetails(inv, req.company) : {}) });
});

router.put('/:id', async (req, res) => {
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b, table: 'invoices', id: req.params.id });
  // Status change only via POST /:id/status (deposits, log, archive)
  if (b.status !== undefined) {
    const cur = await db.get('SELECT status FROM invoices WHERE id=? AND company_id=?', req.params.id, req.company.id);
    if (cur && cur.status !== b.status) return res.status(400).json({ error: 'Please change the status via the status action.' });
  }
  let inv;
  const rateChanged = [];
  try {
    inv = await docs.updateInvoice(req.company, req.params.id, b, { expectedVersion: expectedVersion(req), userId: req.user.id, rateChanged });
  } catch (e) {
    // Outdated state (ADR-0011): 409 with the current document
    if (e && e.stale) throw conflict(await docs.getInvoice(req.company.id, req.params.id));
    throw e;
  }
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'updated', `Rechnung ${inv.number} aktualisiert`);
  await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD archiving:', e.message));
  await archiveRates(req, rateChanged);
  res.json({ data: inv });
});

/** New archive version of documents whose exchange rate has changed. */
async function archiveRates(req, ids) {
  for (const id of ids) {
    const doc = await docs.getInvoice(req.company.id, id);
    await archive.archiveDocument(req.company, 'invoice', doc, req.user.id).catch((e) => console.error('GoBD archiving:', e.message));
  }
}

/**
 * Exchange rate of an invoice in another currency, also after it was issued or paid: it is not on the document and only says what the
 * amounts are worth in the company currency. The credit note of an invoice gets the same rate (`setExchangeRate()`).
 */
router.put('/:id/exchange-rate', async (req, res) => {
  const given = Number((req.body || {}).exchange_rate);
  const rate = Number(given.toFixed(6));
  if (!(given < 1e8 && rate > 0)) return res.status(400).json({ error: 'The exchange rate must be greater than 0.' });
  if (rate === 1) return res.status(400).json({ error: 'An exchange rate of exactly 1 means that the rate is missing. If both currencies are worth the same, please enter 1.000001.' });
  const changed = await db.tx(async (t) => {
    const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', req.params.id, req.company.id);
    if (!inv) return null;
    const company = await t.get('SELECT * FROM companies WHERE id=? FOR SHARE', req.company.id);
    if (!isForeign(company.currency, inv.currency)) throw httpError(400, 'The invoice is in the currency of the company and needs no exchange rate.');
    // Its payments count, so only a cancelled invoice without any needs no rate
    if (inv.status === 'cancelled' && Number(inv.amount_paid) === Number(inv.legacy_paid)) throw httpError(409, 'The invoice is cancelled.');
    return docs.setExchangeRate(t, company, inv, rate, req.user.id);
  });
  if (!changed) return res.status(404).json({ error: 'Invoice not found' });
  await archiveRates(req, changed);
  res.json({ data: await docs.getInvoice(req.company.id, req.params.id) });
});

router.delete('/:id', async (req, res) => {
  // Only drafts; issued invoices are cancelled (GoBD: documents are kept)
  const done = await docs.deleteDraftInvoice(req.company, req.params.id, req.user.id, (inv) => `Rechnung ${inv.number} gelöscht`);
  if (!done) return res.status(404).json({ error: 'Invoice not found' });
  await docs.recordDepositChange(req.company, req.user.id, done.released, releasedMessage(done.inv));
  res.json({ ok: true });
});

router.post('/:id/status', async (req, res) => {
  const inv = await db.get('SELECT * FROM invoices WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  assertPeriodOpen(req.company, inv.invoice_date);
  const status = (req.body || {}).status;
  const allowed = ['draft', 'sent', 'viewed', 'cancelled', 'overdue'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  assertStatusChange(inv, status);
  await docs.assertDepositStatusChange(req.company.id, inv, status);
  const released = await setStatus(req.company, inv.id, status);
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'status', `Status ${inv.number} → ${status}`);
  await docs.recordDepositChange(req.company, req.user.id, released, releasedMessage(inv));
  const updated = await docs.getInvoice(req.company.id, inv.id);
  await archive.archiveDocument(req.company, 'invoice', updated, req.user.id).catch((e) => console.error('GoBD archiving:', e.message));
  res.json({ data: updated, ...(inv.status === 'draft' && !['draft', 'cancelled'].includes(status) ? issuedDetails(updated, req.company) : {}) });
});

/** The mail as it would be sent, for checking and editing first; `template_id` picks another template. */
router.get('/:id/email', async (req, res) => {
  assertCan(req, 'invoices', 'write');
  const inv = await docs.getInvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  assertOriginalHere(inv);
  const mail = await invoiceMail(req.company, inv, req.query.template_id ? String(req.query.template_id) : null);
  const own = await db.all(`SELECT id, name, subject FROM email_templates WHERE company_id=? AND kind='invoice' ORDER BY is_default DESC, id`, req.company.id);
  res.json({ data: { to: (inv.client && inv.client.email) || '', mail_server: !!req.company.smtp_host, ...mail, templates: own.map((t) => ({ id: t.id, name: t.name || t.subject })) } });
});

/** Send an invoice/credit note/pro forma by email (real SMTP sending if configured). */
router.post('/:id/email', async (req, res) => {
  require('../offline').assertOnline();
  const inv = await docs.getInvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  const b = req.body || {};
  // Exactly one recipient; one other than the client address only with the administration right (otherwise arbitrary
  // texts could be sent to arbitrary addresses via the company's SMTP server)
  if (b.to !== undefined && b.to !== '') {
    const to = String(b.to).trim();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to)) return res.status(400).json({ error: 'Invalid email address' });
    const own = String((inv.client && inv.client.email) || '').trim().toLowerCase();
    if (to.toLowerCase() !== own && !req.can('admin', 'write')) {
      return res.status(403).json({ error: 'Recipients other than the client address require administration rights.' });
    }
  }
  for (const field of ['subject', 'body']) {
    if (b[field] !== undefined && b[field] !== null && typeof b[field] !== 'string') return res.status(400).json({ error: 'Subject and message must be text.' });
  }
  if (b.subject && /[\r\n]/.test(b.subject)) return res.status(400).json({ error: 'Invalid subject' });
  const r = await emailInvoice(req.company, inv, req.user, b);
  if (typeof r.status === 'number') return res.status(r.status).json({ error: r.error });
  let message = r.error;
  if (r.status === 'sent') message = `Email sent to ${r.to}.`;
  if (r.status === 'partial') message = `Email sent, but the mail server rejected ${r.rejected.join(', ')}.`;
  res.json({ ok: r.ok, status: r.status, error: r.error, cause: r.cause, rejected: r.rejected, message, ...(inv.status === 'draft' && r.ok ? issuedDetails(inv, req.company) : {}) });
});

/** Load an invoice for the XRechnung; credit notes with a reference to the original invoice (BG-3). */
/**
 * Check the mandatory details for a valid e-invoice (errors/notes for the interface before the download).
 * The default is the XRechnung; `?format=zugferd` checks the details for the ZUGFeRD PDF (profile EN 16931).
 */
router.get('/:id/xrechnung/check', async (req, res) => {
  const inv = await docs.getInvoiceForEinvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  assertOriginalHere(inv);
  const profile = req.query.format === 'zugferd' ? 'en16931' : 'xrechnung';
  const issues = xrechnungIssues(inv, req.company, inv.client || {}, inv.items, { profile });
  res.json({ data: { valid: !issues.some((i) => i.level === 'error'), issues } });
});

/**
 * XRechnung/e-invoice as XML (UBL 2.1, XRechnung 3.0); credit notes as a UBL CreditNote.
 * The XML is delivered even if mandatory details are missing; `X-Einvoice-Valid: false` then shows that it is invalid
 * (`…/xrechnung/check` gives the details).
 */
router.get('/:id/xrechnung', async (req, res) => {
  const inv = await docs.getInvoiceForEinvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  assertOriginalHere(inv);
  const xml = xrechnung(inv, req.company, inv.client || {}, inv.items);
  const valid = !xrechnungIssues(inv, req.company, inv.client || {}, inv.items).some((i) => i.level === 'error');
  res.setHeader('X-Einvoice-Valid', String(valid));
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${inv.number}-xrechnung.xml`));
  res.send(xml);
});

/** Create a credit note for an invoice. */
router.post('/:id/credit', async (req, res) => {
  const inv = await docs.getInvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  // Credit note only for an issued invoice (no credit note/pro forma, no draft/cancellation) and only once
  if ((inv.invoice_type || 'invoice') !== 'invoice' || ['draft', 'cancelled'].includes(inv.status)) {
    return res.status(400).json({ error: 'A credit note is only possible for an issued invoice.' });
  }
  const prior = await db.get(
    "SELECT number FROM invoices WHERE company_id=? AND credit_for_invoice_id=? AND status <> 'cancelled' LIMIT 1",
    req.company.id,
    inv.id
  );
  if (prior) return res.status(409).json({ error: `Credit note ${prior.number} already exists for this invoice.` });
  await docs.assertDepositNotApplied(req.company.id, inv);
  // The credit note corrects the original supply
  const service = serviceDates(inv);
  const credit = await docs.createInvoice(req.company, {
    client_id: inv.client_id,
    invoice_type: 'credit',
    po_number: inv.number,
    invoice_date: businessToday(),
    service_from: service && service.from,
    service_to: service && service.to,
    status: 'draft',
    notes: (req.body && req.body.notes) || `Gutschrift zu Rechnung ${inv.number}`,
    terms: inv.terms,
    footer: inv.footer,
    currency: inv.currency,
    // The rate of the invoice: with another one, invoice and credit note would not cancel out in the company currency
    exchange_rate: inv.exchange_rate,
    // Also after a change of the scheme, the credit note corrects the invoice as it was issued
    tax_mode: inv.tax_mode,
    discount: inv.discount,
    is_amount_discount: inv.is_amount_discount,
    credit_for_invoice_id: inv.id,
    items: withBilledPrices(inv.items.map((it) => ({
      product_id: it.product_id,
      description: it.description,
      quantity: it.quantity,
      unit_price: it.unit_price,
      tax_rate: it.tax_rate,
      discount: it.discount,
      // Deduction lines of a final invoice are kept as such (discount base as in the original)
      deposit_invoice_id: it.deposit_invoice_id || null,
      discount_exempt: it.discount_exempt,
      line_total: it.line_total,
    }))).concat(docs.discountCreditLines(req.company, inv)),
  }, { keepDepositLines: true });
  await log(req.company.id, req.user.id, 'invoice', credit.id, 'created', `Gutschrift ${credit.number} zu ${inv.number}`);
  await archive.archiveDocument(req.company, 'invoice', credit, req.user.id).catch((e) => console.error('GoBD archiving:', e.message));
  res.status(201).json({ data: credit });
});

/**
 * Apply deposit invoices in a draft final invoice: body `{ deposit_ids: [..] }`.
 * One deduction line per deposit and tax rate (quantity −1, positive unit price).
 */
router.post('/:id/apply-deposits', async (req, res) => {
  const b = req.body || {};
  const inv = await docs.applyDeposits(req.company, req.params.id, b.deposit_ids);
  const ids = (inv.applied_deposits || []).map((d) => d.id).filter((id) => (b.deposit_ids || []).map(Number).includes(id));
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'updated', `Anzahlungen in Rechnung ${inv.number} angerechnet`);
  await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD archiving:', e.message));
  await docs.recordDepositChange(req.company, req.user.id, ids, (dep) => `Anzahlung ${dep.number} in Schlussrechnung ${inv.number} angerechnet`);
  inv.effective_status = deriveInvoiceStatus(inv);
  res.json({ data: inv });
});

router.get('/:id/pdf', async (req, res) => {
  const inv = await docs.getInvoiceForEinvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found' });
  // Errors go to the central error handler (monitoring, no internals in the response).
  // With ZUGFeRD switched on, a PDF/A-3 with an embedded e-invoice (if the mandatory details are complete).
  const buffer = await generateInvoicePdf(inv, req.company, { einvoice: true });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${inv.number}.pdf`));
  res.send(buffer);
});

module.exports = router;
