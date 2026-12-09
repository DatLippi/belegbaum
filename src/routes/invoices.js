'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const db = require('../db');
const docs = require('../documents');
const { log, deriveInvoiceStatus, assertPeriodOpen, nextNumber, round, businessToday } = require('../utils');
const { parsePagination, fetchPage } = require('../pagination');
const { generateInvoicePdf } = require('../pdfService');
const { getTemplate, render, buildContext, sendMail, fmtMoney, fmtDate } = require('../mailer');
const { xrechnung, xrechnungIssues } = require('../exports');
const archive = require('../archive');
const webhooks = require('../webhooks');
const { assertOwned, itemProducts } = require('../ownership');
const { enforceLockedPrices } = require('../pricing');
const { METHODS } = require('../payments');
const { itemError } = require('../errorHandler');
const { assertCan } = require('../permissions');
const router = express.Router();
const { updatedSince, serverTimeField } = require('../sync');
const { expectedVersion, conflict } = require('../concurrency');

/**
 * Bucht eine Zahlung über den offenen Betrag. Die Rechnungszeile wird gesperrt (FOR UPDATE),
 * damit parallele Aufrufe denselben Betrag nicht doppelt erfassen.
 */
async function markInvoicePaid(company, invoiceId, { date, method }) {
  return db.tx(async (t) => {
    const inv = await t.get('SELECT * FROM invoices WHERE id=? AND company_id=? FOR UPDATE', invoiceId, company.id);
    if (!inv) throw new Error('nicht gefunden');
    if (inv.invoice_type === 'credit') throw new Error('Gutschriften können nicht als bezahlt markiert werden');
    if (inv.status === 'draft' || inv.status === 'cancelled') {
      throw new Error('Entwürfe und stornierte Rechnungen können nicht als bezahlt markiert werden');
    }
    const amount = round(inv.total - inv.amount_paid);
    if (amount <= 0) throw new Error('Kein offener Betrag');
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
    return { payment_id: info.lastInsertRowid, number, amount };
  });
}

function isIsoDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

/**
 * Anzahlungsregeln vor Statuswechsel/Löschung prüfen. Wird eine Schlussrechnung storniert oder
 * gelöscht, werden ihre Anzahlungen wieder freigegeben (Rückgabe: freigegebene IDs).
 */
/** @param {{ status?: string, deleting?: boolean }} [opts] */
async function releaseDepositsFor(company, inv, opts = {}) {
  const { status, deleting = false } = opts;
  if (deleting) await docs.assertDepositNotApplied(company.id, inv);
  else await docs.assertDepositStatusChange(company.id, inv, status);
  if (deleting || (status === 'cancelled' && inv.status !== 'cancelled')) return docs.releaseDeposits(company.id, inv.id);
  return [];
}

const releasedMessage = (inv) => (dep) => `Anrechnung der Anzahlung ${dep.number} aufgehoben (Schlussrechnung ${inv.number} storniert/gelöscht)`;

/** Versendet eine Rechnung und markiert Entwürfe als versendet. Wiederverwendbar für Einzel- und Sammelversand. */
async function emailInvoice(company, inv, user, opts = {}) {
  const client = inv.client || {};
  const to = opts.to || client.email;
  if (!to) return { ok: false, status: 400, error: 'Für diesen Kunden ist keine E-Mail-Adresse hinterlegt.' };
  // Ein Entwurf wird mit dem Versand ausgestellt → wie jede Änderung nur in offener Periode (GoBD)
  if (inv.status === 'draft') assertPeriodOpen(company, inv.invoice_date);
  const tpl = await getTemplate(company.id, 'invoice', company.locale);
  const ctx = buildContext(company, client, {
    ...inv,
    total: fmtMoney(inv.total, inv.currency || company.currency, company.locale),
    balance: fmtMoney(inv.balance, inv.currency || company.currency, company.locale),
    due_date: fmtDate(inv.due_date, company.locale),
  });
  const subject = opts.subject || render(tpl.subject, ctx);
  const body = opts.body || render(tpl.body, ctx);
  let attachments = [];
  if (opts.attach_pdf !== false) {
    try {
      await docs.attachCreditFor(company.id, inv);
      attachments = [{ filename: `${inv.number}.pdf`, content: await generateInvoicePdf(inv, company, { einvoice: true }) }];
    } catch (_) {
      /* PDF optional */
    }
  }
  const mail = await sendMail(company, { to, subject, text: body, attachments, entity: 'invoice', entityId: inv.id });
  // Nur ein zugestellter (bzw. ohne SMTP simulierter) Versand stellt den Entwurf aus – bedingt, damit parallele
  // Statuswechsel nicht überschrieben werden; danach neue Archivversion (Status „versendet“)
  let issued = false;
  if (inv.status === 'draft' && mail.status !== 'failed') {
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
      .catch((e) => console.error('GoBD-Archivierung:', e.message));
  }
  webhooks.dispatch(company.id, 'invoice.sent', { ...inv, to }).catch(() => {});
  return { ok: true, status: mail.status, error: mail.error, to };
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
  for (const r of rows) r.effective_status = deriveInvoiceStatus(r);
  res.json({ data: rows, total, limit, offset, ...serverTimeField(since) });
});

/**
 * Zurück auf „Entwurf“ geht nur, solange die Rechnung nie ausgestellt war: Entwürfe darf man löschen und umnummerieren,
 * ausgestellte Rechnungen nicht (GoBD) – Korrektur über Storno bzw. Gutschrift.
 */
function assertStatusChange(inv, status) {
  if (status === 'draft' && inv.status !== 'draft') {
    throw Object.assign(new Error('Ausgestellte Rechnungen können nicht zurück auf Entwurf gesetzt werden – bitte stornieren (GoBD).'), { status: 409 });
  }
}

/** Sammelaktionen: Status setzen, als bezahlt markieren, per E-Mail versenden, löschen. */
const ALLOWED_BULK_STATUS = ['draft', 'sent', 'viewed', 'cancelled', 'overdue'];
const BULK_ACTIONS = ['status', 'mark_paid', 'email', 'delete'];
router.post('/bulk', async (req, res) => {
  const b = req.body || {};
  const action = b.action;
  const status = b.status;
  const ids = Array.isArray(b.ids)
    ? [...new Set(b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  if (!ids.length) return res.status(400).json({ error: 'Keine Belege ausgewählt' });
  if (ids.length > 500) return res.status(400).json({ error: 'Höchstens 500 Belege je Sammelaktion' });
  if (!BULK_ACTIONS.includes(action)) return res.status(400).json({ error: 'Unbekannte Aktion' });
  if (action === 'email') require('../offline').assertOnline();
  if (action === 'status' && !ALLOWED_BULK_STATUS.includes(status)) return res.status(400).json({ error: 'Ungültiger Status' });
  const payment = { date: b.payment_date || businessToday(), method: METHODS.includes(b.method) ? b.method : 'bank_transfer' };
  if (action === 'mark_paid') {
    // „als bezahlt markieren“ bucht Zahlungen → zusätzlich Schreibrecht auf Zahlungen
    assertCan(req, 'payments', 'write');
    if (!isIsoDate(payment.date)) return res.status(400).json({ error: 'Ungültiges Zahlungsdatum' });
    // Wie bei POST /api/payments entscheidet das Zahlungsdatum über die Periodensperre (→ 423)
    assertPeriodOpen(req.company, payment.date);
  }

  const results = { action, requested: ids.length, succeeded: 0, failed: 0, items: [] };
  for (const id of ids) {
    let inv;
    try {
      inv = await docs.getInvoice(req.company.id, id);
      if (!inv) throw new Error('nicht gefunden');
      if (action !== 'mark_paid') assertPeriodOpen(req.company, inv.invoice_date);
      if (action === 'status') {
        assertStatusChange(inv, status);
        const released = await releaseDepositsFor(req.company, inv, { status });
        await db.run(
          `UPDATE invoices SET status=?, sent_at=CASE WHEN ?='sent' THEN COALESCE(sent_at, now()) ELSE sent_at END, updated_at=now() WHERE id=?`,
          status,
          status,
          id
        );
        await docs.recordDepositChange(req.company, req.user.id, released, releasedMessage(inv));
        await archive
          .archiveDocument(req.company, 'invoice', await docs.getInvoice(req.company.id, id), req.user.id)
          .catch((e) => console.error('GoBD-Archivierung:', e.message));
        await log(req.company.id, req.user.id, 'invoice', id, 'status', `Status ${inv.number} → ${status} (Sammelaktion)`);
      } else if (action === 'mark_paid') {
        const paid = await markInvoicePaid(req.company, id, payment);
        await archive
          .archiveDocument(req.company, 'invoice', await docs.getInvoice(req.company.id, id), req.user.id)
          .catch((e) => console.error('GoBD-Archivierung:', e.message));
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
        const r = await emailInvoice(req.company, inv, req.user, {});
        if (!r.ok) throw new Error(r.error);
      } else {
        if (inv.status !== 'draft') throw Object.assign(new Error('Ausgestellte Rechnungen können nicht gelöscht werden – bitte stornieren (GoBD).'), { status: 409 });
        const released = await releaseDepositsFor(req.company, inv, { deleting: true });
        // Ohne Löschvermerk im Archiv nicht löschen (GoBD) – Fehler brechen ab
        await archive.archiveDeletion(req.company, 'invoice', inv, req.user.id);
        await db.run('DELETE FROM invoices WHERE id=?', id);
        await log(req.company.id, req.user.id, 'invoice', id, 'deleted', `Rechnung ${inv.number} gelöscht (Sammelaktion)`);
        await docs.recordDepositChange(req.company, req.user.id, released, releasedMessage(inv));
      }
      results.succeeded += 1;
      results.items.push({ id, number: inv.number, ok: true });
    } catch (e) {
      results.failed += 1;
      results.items.push({ id, number: inv && inv.number, error: itemError(e, { req }) });
    }
  }
  res.json({ data: results });
});

router.get('/:id', async (req, res) => {
  const inv = await docs.getInvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  inv.effective_status = deriveInvoiceStatus(inv);
  // Zahlungen gehören zum Modul „payments“: nur mit dessen Leserecht mitliefern (wie im Kundendetail)
  if (req.can('payments', 'read')) {
    inv.payments = await db.all('SELECT * FROM payments WHERE invoice_id=? AND company_id=? ORDER BY payment_date', inv.id, req.company.id);
  }
  inv.available_deposits = await docs.availableDeposits(req.company.id, inv);
  res.json({ data: inv });
});

router.post('/', async (req, res) => {
  // Verweis auf eine Ursprungsrechnung setzt nur POST /:id/credit (sonst ungeprüfter Fremdverweis)
  const { credit_for_invoice_id: _credit, ...b } = req.body || {};
  if (!b.client_id) return res.status(400).json({ error: 'Kunde ist erforderlich' });
  // Anlegen nur als Entwurf oder versendet; bezahlt/storniert ergeben sich aus Zahlungen bzw. der Statusaktion
  if (b.status !== undefined && !['draft', 'sent'].includes(b.status)) return res.status(400).json({ error: 'Ungültiger Status' });
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b });
  const inv = await docs.createInvoice(req.company, b);
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'created', `Rechnung ${inv.number} erstellt`);
  await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  webhooks.dispatch(req.company.id, 'invoice.created', inv).catch(() => {});
  res.status(201).json({ data: inv });
});

router.put('/:id', async (req, res) => {
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b, table: 'invoices', id: req.params.id });
  // Statuswechsel nur über POST /:id/status (Anzahlungen, Protokoll, Archiv)
  if (b.status !== undefined) {
    const cur = await db.get('SELECT status FROM invoices WHERE id=? AND company_id=?', req.params.id, req.company.id);
    if (cur && cur.status !== b.status) return res.status(400).json({ error: 'Den Status bitte über die Statusaktion ändern.' });
  }
  let inv;
  try {
    inv = await docs.updateInvoice(req.company, req.params.id, b, { expectedVersion: expectedVersion(req) });
  } catch (e) {
    // Veralteter Stand (ADR-0011): 409 mit dem aktuellen Beleg
    if (e && e.stale) throw conflict(await docs.getInvoice(req.company.id, req.params.id));
    throw e;
  }
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'updated', `Rechnung ${inv.number} aktualisiert`);
  await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  res.json({ data: inv });
});

router.delete('/:id', async (req, res) => {
  const inv = await docs.getInvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  // Nur Entwürfe löschen; ausgestellte Rechnungen werden storniert (GoBD: Belege bleiben erhalten)
  if (inv.status !== 'draft') return res.status(409).json({ error: 'Ausgestellte Rechnungen können nicht gelöscht werden – bitte stornieren (GoBD).' });
  assertPeriodOpen(req.company, inv.invoice_date);
  const released = await releaseDepositsFor(req.company, inv, { deleting: true });
  // Ohne Löschvermerk im Archiv nicht löschen (GoBD) – Fehler brechen ab
  await archive.archiveDeletion(req.company, 'invoice', inv, req.user.id);
  await db.run('DELETE FROM invoices WHERE id=?', inv.id);
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'deleted', `Rechnung ${inv.number} gelöscht`);
  await docs.recordDepositChange(req.company, req.user.id, released, releasedMessage(inv));
  res.json({ ok: true });
});

router.post('/:id/status', async (req, res) => {
  const inv = await db.get('SELECT * FROM invoices WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  assertPeriodOpen(req.company, inv.invoice_date);
  const status = (req.body || {}).status;
  const allowed = ['draft', 'sent', 'viewed', 'cancelled', 'overdue'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'Ungültiger Status' });
  assertStatusChange(inv, status);
  const released = await releaseDepositsFor(req.company, inv, { status });
  await db.run(
    `UPDATE invoices SET status=?, sent_at=CASE WHEN ?='sent' THEN COALESCE(sent_at, now()) ELSE sent_at END,
     updated_at=now() WHERE id=?`,
    status,
    status,
    inv.id
  );
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'status', `Status ${inv.number} → ${status}`);
  await docs.recordDepositChange(req.company, req.user.id, released, releasedMessage(inv));
  const updated = await docs.getInvoice(req.company.id, inv.id);
  await archive.archiveDocument(req.company, 'invoice', updated, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  res.json({ data: updated });
});

/** Rechnung/Gutschrift/Proforma per E-Mail versenden (echter SMTP-Versand, falls konfiguriert). */
router.post('/:id/email', async (req, res) => {
  require('../offline').assertOnline();
  const inv = await docs.getInvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  const b = req.body || {};
  // Genau ein Empfänger; ein anderer als die Kundenadresse nur mit Verwaltungsrecht (sonst Versand beliebiger Texte an
  // beliebige Adressen über den SMTP-Server der Firma)
  if (b.to !== undefined && b.to !== '') {
    const to = String(b.to).trim();
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to)) return res.status(400).json({ error: 'Ungültige E-Mail-Adresse' });
    const own = String((inv.client && inv.client.email) || '').trim().toLowerCase();
    if (to.toLowerCase() !== own && !req.can('admin', 'write')) {
      return res.status(403).json({ error: 'Andere Empfänger als die Kundenadresse nur mit Verwaltungsrecht.' });
    }
  }
  if (typeof b.subject === 'string' && /[\r\n]/.test(b.subject)) return res.status(400).json({ error: 'Ungültiger Betreff' });
  const r = await emailInvoice(req.company, inv, req.user, b);
  if (!r.ok) return res.status(r.status).json({ error: r.error });
  res.json({
    ok: true,
    status: r.status,
    error: r.error,
    message:
      r.status !== 'simulated' ? `E-Mail an ${r.to} gesendet.` : 'E-Mail simuliert (kein SMTP konfiguriert).',
  });
});

/** Rechnung für die XRechnung laden; Gutschriften mit Verweis auf die Ursprungsrechnung (BG-3). */
/**
 * Pflichtangaben für eine gültige E-Rechnung prüfen (Fehler/Hinweise für die Oberfläche vor dem Download).
 * Standard ist die XRechnung; `?format=zugferd` prüft die Angaben für das ZUGFeRD-PDF (Profil EN 16931).
 */
router.get('/:id/xrechnung/check', async (req, res) => {
  const inv = await docs.getInvoiceForEinvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  const profile = req.query.format === 'zugferd' ? 'en16931' : 'xrechnung';
  const issues = xrechnungIssues(inv, req.company, inv.client || {}, inv.items, { profile });
  res.json({ data: { valid: !issues.some((i) => i.level === 'error'), issues } });
});

/**
 * XRechnung/E-Rechnung als XML (UBL 2.1, XRechnung 3.0); Gutschriften als UBL-CreditNote.
 * Das XML kommt auch bei fehlenden Pflichtangaben; `X-Einvoice-Valid: false` zeigt dann an, dass es ungültig ist
 * (Einzelheiten liefert `…/xrechnung/check`).
 */
router.get('/:id/xrechnung', async (req, res) => {
  const inv = await docs.getInvoiceForEinvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  const xml = xrechnung(inv, req.company, inv.client || {}, inv.items);
  const valid = !xrechnungIssues(inv, req.company, inv.client || {}, inv.items).some((i) => i.level === 'error');
  res.setHeader('X-Einvoice-Valid', String(valid));
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${inv.number}-xrechnung.xml`));
  res.send(xml);
});

/** Gutschrift zu einer Rechnung erzeugen. */
router.post('/:id/credit', async (req, res) => {
  const inv = await docs.getInvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  // Gutschrift nur zu einer ausgestellten Rechnung (keine Gutschrift/Proforma, kein Entwurf/Storno) und nur einmal
  if ((inv.invoice_type || 'invoice') !== 'invoice' || ['draft', 'cancelled'].includes(inv.status)) {
    return res.status(400).json({ error: 'Eine Gutschrift ist nur zu einer ausgestellten Rechnung möglich.' });
  }
  const prior = await db.get(
    "SELECT number FROM invoices WHERE company_id=? AND credit_for_invoice_id=? AND status <> 'cancelled' LIMIT 1",
    req.company.id,
    inv.id
  );
  if (prior) return res.status(409).json({ error: `Zu dieser Rechnung gibt es bereits die Gutschrift ${prior.number}.` });
  await docs.assertDepositNotApplied(req.company.id, inv);
  const credit = await docs.createInvoice(req.company, {
    client_id: inv.client_id,
    invoice_type: 'credit',
    po_number: inv.number,
    invoice_date: businessToday(),
    status: 'draft',
    notes: (req.body && req.body.notes) || `Gutschrift zu Rechnung ${inv.number}`,
    terms: inv.terms,
    footer: inv.footer,
    currency: inv.currency,
    discount: inv.discount,
    is_amount_discount: inv.is_amount_discount,
    credit_for_invoice_id: inv.id,
    items: inv.items.map((it) => ({
      product_id: it.product_id,
      description: it.description,
      quantity: it.quantity,
      unit_price: it.unit_price,
      tax_rate: it.tax_rate,
      discount: it.discount,
      // Abzugszeilen einer Schlussrechnung bleiben als solche erhalten (Rabattbasis wie im Original)
      deposit_invoice_id: it.deposit_invoice_id || null,
    })),
  }, { keepDepositLines: true });
  await log(req.company.id, req.user.id, 'invoice', credit.id, 'created', `Gutschrift ${credit.number} zu ${inv.number}`);
  await archive.archiveDocument(req.company, 'invoice', credit, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  res.status(201).json({ data: credit });
});

/**
 * Anzahlungsrechnungen in einer Entwurfs-Schlussrechnung anrechnen: Body `{ deposit_ids: [..] }`.
 * Je Anzahlung und Steuersatz entsteht eine Abzugszeile (Menge −1, positiver Einzelpreis).
 */
router.post('/:id/apply-deposits', async (req, res) => {
  const b = req.body || {};
  const inv = await docs.applyDeposits(req.company, req.params.id, b.deposit_ids);
  const ids = (inv.applied_deposits || []).map((d) => d.id).filter((id) => (b.deposit_ids || []).map(Number).includes(id));
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'updated', `Anzahlungen in Rechnung ${inv.number} angerechnet`);
  await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  await docs.recordDepositChange(req.company, req.user.id, ids, (dep) => `Anzahlung ${dep.number} in Schlussrechnung ${inv.number} angerechnet`);
  inv.effective_status = deriveInvoiceStatus(inv);
  res.json({ data: inv });
});

router.get('/:id/pdf', async (req, res) => {
  const inv = await docs.getInvoiceForEinvoice(req.company.id, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Rechnung nicht gefunden' });
  // Fehler gehen an den zentralen Fehlerhandler (Monitoring, keine Interna in der Antwort).
  // Mit eingeschaltetem ZUGFeRD ein PDF/A-3 mit eingebetteter E-Rechnung (sofern die Pflichtangaben vollständig sind).
  const buffer = await generateInvoicePdf(inv, req.company, { einvoice: true });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${inv.number}.pdf`));
  res.send(buffer);
});

module.exports = router;
