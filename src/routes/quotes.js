'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const db = require('../db');
const docs = require('../documents');
const { log, assertPeriodOpen, round } = require('../utils');
const { parsePagination, fetchPage } = require('../pagination');
const { generateQuotePdf } = require('../pdfService');
const archive = require('../archive');
const { assertOwned, itemProducts } = require('../ownership');
const { enforceLockedPrices } = require('../pricing');
const { itemError } = require('../errorHandler');
const { assertCan } = require('../permissions');
const { validateSignature } = require('../signature');
const webhooks = require('../webhooks');
const router = express.Router();
const { updatedSince, serverTimeField } = require('../sync');
const { expectedVersion, conflict } = require('../concurrency');

const QUOTE_STATUS = ['draft', 'sent', 'approved', 'expired'];

/**
 * Angenommene oder umgewandelte Angebote bleiben angenommen: Ein Zurücksetzen würde sie wieder bearbeitbar machen,
 * während die Unterschrift des Kunden daran hängt.
 */
function assertQuoteStatusChange(q, status) {
  if ((q.status === 'approved' || q.converted_invoice_id) && status !== q.status) {
    throw Object.assign(new Error('Angenommene oder umgewandelte Angebote können nicht mehr geändert werden.'), { status: 409 });
  }
}

/** Nach einer Umwandlung: angerechnete Anzahlungen protokollieren/archivieren und Hinweis auf Entwürfe liefern. */
async function afterConvert(req, quoteId, inv) {
  const applied = inv.applied_deposits || [];
  await docs.recordDepositChange(req.company, req.user.id, applied.map((d) => d.id), (dep) => `Anzahlung ${dep.number} in Schlussrechnung ${inv.number} angerechnet`);
  const skipped = (await docs.listQuoteDeposits(req.company.id, quoteId)).filter((d) => d.status === 'draft' && !d.deposit_applied_to);
  return {
    deposits_applied: applied.map((d) => ({ id: d.id, number: d.number })),
    deposits_skipped: skipped.map((d) => ({ id: d.id, number: d.number, status: d.status })),
    notice: skipped.length
      ? `Anzahlungsrechnungen im Entwurf wurden nicht angerechnet: ${skipped.map((d) => d.number).join(', ')}. ` +
        'Nach dem Versand über „Anzahlungen anrechnen“ in der Schlussrechnung nachholen.'
      : undefined,
  };
}

/**
 * Mit dem öffentlichen Link nimmt der Kunde das Angebot an – das ist eine Schreibaktion. Wer Angebote nur lesen darf,
 * bekommt den Link nicht (sonst könnte er im Namen des Kunden annehmen).
 */
function withoutPublicToken(req, row) {
  if (!row || req.can('quotes', 'write')) return row;
  const { public_token: _token, ...rest } = row;
  return rest;
}

router.get('/', async (req, res) => {
  const { q = '', status = '', client_id = '', from = '', to = '', sort = 'quote_date', dir = 'desc' } = req.query;
  const allowedSort = ['quote_date', 'valid_until', 'number', 'total', 'created_at', 'status'];
  const s = allowedSort.includes(sort) ? sort : 'quote_date';
  const d = dir === 'asc' ? 'ASC' : 'DESC';
  const params = [req.company.id];
  let where = 'qt.company_id = ?';
  if (status) {
    where += ' AND qt.status = ?';
    params.push(status);
  } else {
    where += ` AND qt.status != 'converted'`;
  }
  if (client_id) {
    where += ' AND qt.client_id = ?';
    params.push(client_id);
  }
  if (from) {
    where += ' AND qt.quote_date >= ?';
    params.push(from);
  }
  if (to) {
    where += ' AND qt.quote_date <= ?';
    params.push(to);
  }
  if (q) {
    where += ' AND (qt.number ILIKE ? OR c.name ILIKE ?)';
    params.push(`%${q}%`, `%${q}%`);
  }
  const since = await updatedSince(req, 'qt.updated_at');
  where += since.sql;
  params.push(...since.params);
  const pagination = parsePagination(req.query);
  const base = `SELECT qt.*, c.name AS client_name FROM quotes qt JOIN clients c ON c.id = qt.client_id WHERE ${where} ORDER BY qt.${s} ${d}, qt.id DESC`;
  const count = `SELECT COUNT(*) AS n FROM quotes qt JOIN clients c ON c.id = qt.client_id WHERE ${where}`;
  const { rows, total, limit, offset } = await fetchPage(base, count, params, pagination);
  res.json({ data: rows.map((r) => withoutPublicToken(req, r)), total, limit, offset, ...serverTimeField(since) });
});

/** Sammelaktionen: Status setzen, in Rechnungen umwandeln, löschen. */
router.post('/bulk', async (req, res) => {
  const b = req.body || {};
  const action = b.action;
  const status = b.status;
  const ids = Array.isArray(b.ids)
    ? [...new Set(b.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  if (!ids.length) return res.status(400).json({ error: 'Keine Belege ausgewählt' });
  if (ids.length > 500) return res.status(400).json({ error: 'Höchstens 500 Belege je Sammelaktion' });
  if (!['status', 'convert', 'delete'].includes(action)) return res.status(400).json({ error: 'Unbekannte Aktion' });
  if (action === 'status' && !QUOTE_STATUS.includes(status)) return res.status(400).json({ error: 'Ungültiger Status' });
  // Umwandeln legt Rechnungen an → zusätzlich Schreibrecht auf Rechnungen
  if (action === 'convert') assertCan(req, 'invoices', 'write');

  const results = { action, requested: ids.length, succeeded: 0, failed: 0, items: [] };
  for (const id of ids) {
    let q;
    try {
      q = await docs.getQuote(req.company.id, id);
      if (!q) throw new Error('nicht gefunden');
      const item = { id, number: q.number, ok: true };
      if (action === 'status') {
        if (q.converted_invoice_id) throw new Error('bereits in eine Rechnung umgewandelt');
        assertQuoteStatusChange(q, status);
        assertPeriodOpen(req.company, q.quote_date);
        await db.run(
          `UPDATE quotes SET status=?, sent_at=CASE WHEN ?='sent' THEN COALESCE(sent_at, now()) ELSE sent_at END, updated_at=now() WHERE id=?`,
          status,
          status,
          id
        );
        await archive
          .archiveDocument(req.company, 'quote', await docs.getQuote(req.company.id, id), req.user.id)
          .catch((e) => console.error('GoBD-Archivierung:', e.message));
        await log(req.company.id, req.user.id, 'quote', id, 'status', `Status ${q.number} → ${status} (Sammelaktion)`);
      } else if (action === 'convert') {
        if (q.converted_invoice_id) throw new Error('bereits in eine Rechnung umgewandelt');
        const inv = await docs.convertQuoteToInvoice(req.company, id);
        await log(req.company.id, req.user.id, 'quote', id, 'converted', `Angebot ${q.number} → Rechnung ${inv.number} (Sammelaktion)`);
        await archive.archiveDocument(req.company, 'quote', await docs.getQuote(req.company.id, id), req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
        await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
        const dep = await afterConvert(req, id, inv);
        item.invoice_id = inv.id;
        item.invoice_number = inv.number;
        if (dep.deposits_applied.length) item.deposits_applied = dep.deposits_applied;
        if (dep.notice) item.notice = dep.notice;
      } else {
        assertPeriodOpen(req.company, q.quote_date);
        // Ohne Löschvermerk im Archiv nicht löschen (GoBD) – Fehler brechen ab
        await archive.archiveDeletion(req.company, 'quote', q, req.user.id);
        await db.run('DELETE FROM quotes WHERE id=?', id);
        await log(req.company.id, req.user.id, 'quote', id, 'deleted', `Angebot ${q.number} gelöscht (Sammelaktion)`);
      }
      results.succeeded += 1;
      results.items.push(item);
    } catch (e) {
      results.failed += 1;
      results.items.push({ id, number: q && q.number, error: itemError(e, { req }) });
    }
  }
  res.json({ data: results });
});

router.get('/:id', async (req, res) => {
  const q = await docs.getQuote(req.company.id, req.params.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  q.deposits = await docs.listQuoteDeposits(req.company.id, q.id);
  const net = round(q.subtotal - q.discount_total);
  const used = q.deposits.filter((d) => d.status !== 'cancelled').reduce((s, d) => s + (d.subtotal - d.discount_total), 0);
  q.deposit_remaining = round(Math.max(0, net - used));
  res.json({ data: withoutPublicToken(req, q) });
});

/**
 * Anzahlungs-/Abschlagsrechnung zum Angebot anlegen: Body `{ percent }` oder `{ amount }` (netto).
 * Das Angebot bleibt unverändert; die Anzahlung wird bei der Umwandlung angerechnet.
 */
router.post('/:id/deposit', async (req, res) => {
  assertCan(req, 'invoices', 'write');
  const inv = await docs.createDepositInvoice(req.company, req.params.id, req.body || {});
  await log(req.company.id, req.user.id, 'invoice', inv.id, 'created', `Anzahlungsrechnung ${inv.number} zu Angebot ${inv.deposit_quote_number} erstellt`);
  await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  res.status(201).json({ data: inv });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!b.client_id) return res.status(400).json({ error: 'Kunde ist erforderlich' });
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  if (b.status !== undefined && !['draft', 'sent'].includes(b.status)) return res.status(400).json({ error: 'Ungültiger Status' });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b });
  const q = await docs.createQuote(req.company, b);
  await log(req.company.id, req.user.id, 'quote', q.id, 'created', `Angebot ${q.number} erstellt`);
  await archive.archiveDocument(req.company, 'quote', q, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  res.status(201).json({ data: q });
});

router.put('/:id', async (req, res) => {
  const b = req.body || {};
  await assertOwned(req.company.id, { client: b.client_id, product: itemProducts(b.items) });
  await enforceLockedPrices(req, { items: b.items, clientId: b.client_id, body: b, table: 'quotes', id: req.params.id });
  // Statuswechsel (z. B. angenommen) nur über die Statusaktion bzw. die Annahme durch den Kunden
  if (b.status !== undefined) {
    const cur = await db.get('SELECT status FROM quotes WHERE id=? AND company_id=?', req.params.id, req.company.id);
    if (cur && cur.status !== b.status) return res.status(400).json({ error: 'Den Status bitte über die Statusaktion ändern.' });
  }
  let q;
  try {
    q = await docs.updateQuote(req.company, req.params.id, b, { expectedVersion: expectedVersion(req) });
  } catch (e) {
    // Veralteter Stand (ADR-0011): 409 mit dem aktuellen Beleg
    if (e && e.stale) throw conflict(withoutPublicToken(req, await docs.getQuote(req.company.id, req.params.id)));
    throw e;
  }
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  await log(req.company.id, req.user.id, 'quote', q.id, 'updated', `Angebot ${q.number} aktualisiert`);
  await archive.archiveDocument(req.company, 'quote', q, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  res.json({ data: q });
});

router.delete('/:id', async (req, res) => {
  const q = await docs.getQuote(req.company.id, req.params.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  assertPeriodOpen(req.company, q.quote_date);
  // Ohne Löschvermerk im Archiv nicht löschen (GoBD) – Fehler brechen ab
  await archive.archiveDeletion(req.company, 'quote', q, req.user.id);
  await db.run('DELETE FROM quotes WHERE id=?', q.id);
  await log(req.company.id, req.user.id, 'quote', q.id, 'deleted', `Angebot ${q.number} gelöscht`);
  res.json({ ok: true });
});

router.post('/:id/status', async (req, res) => {
  const q = await db.get('SELECT * FROM quotes WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  assertPeriodOpen(req.company, q.quote_date);
  const status = (req.body || {}).status;
  if (!QUOTE_STATUS.includes(status)) return res.status(400).json({ error: 'Ungültiger Status' });
  assertQuoteStatusChange(q, status);
  await db.run(
    `UPDATE quotes SET status=?, sent_at=CASE WHEN ?='sent' THEN COALESCE(sent_at, now()) ELSE sent_at END,
     updated_at=now() WHERE id=?`,
    status,
    status,
    q.id
  );
  await log(req.company.id, req.user.id, 'quote', q.id, 'status', `Status ${q.number} → ${status}`);
  const updated = await docs.getQuote(req.company.id, q.id);
  await archive.archiveDocument(req.company, 'quote', updated, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  res.json({ data: updated });
});

/**
 * Unterschrift vor Ort: Der Mitarbeiter lässt den Kunden auf seinem Gerät unterschreiben (Mobile App). Läuft über
 * `acceptQuote()` (Status-/Ablaufprüfung, genau einmal, Periodensperre, Protokoll, GoBD-Snapshot); der angemeldete
 * Mitarbeiter wird als Erfasser in Unterschrift und Protokoll festgehalten. Body `{ signer_name, signature_data }`.
 */
router.post('/:id/accept-onsite', async (req, res) => {
  assertCan(req, 'quotes', 'write');
  const q = await db.get('SELECT * FROM quotes WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  const b = req.body || {};
  const { signerName, signatureData } = validateSignature({ signerName: b.signer_name, signatureData: b.signature_data });
  const accepted = await docs.acceptQuote(q, {
    signerName,
    signatureData,
    ip: req.ip || '',
    action: 'signed_onsite',
    message: `Angebot ${q.number} vor Ort angenommen von ${signerName} (erfasst von ${req.user.name || req.user.email})`,
    source: 'onsite',
    recordedByUserId: req.user.id,
  });
  webhooks.dispatch(req.company.id, 'quote.approved', { quote_id: q.id, number: q.number }).catch(() => {});
  res.json({ data: accepted });
});

router.post('/:id/convert', async (req, res) => {
  assertCan(req, 'invoices', 'write');
  const q = await db.get('SELECT * FROM quotes WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  if (q.converted_invoice_id) {
    return res.status(400).json({ error: 'Angebot wurde bereits umgewandelt' });
  }
  const inv = await docs.convertQuoteToInvoice(req.company, q.id);
  await log(req.company.id, req.user.id, 'quote', q.id, 'converted', `Angebot ${q.number} → Rechnung ${inv.number}`);
  await archive.archiveDocument(req.company, 'quote', await docs.getQuote(req.company.id, q.id), req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  await archive.archiveDocument(req.company, 'invoice', inv, req.user.id).catch((e) => console.error('GoBD-Archivierung:', e.message));
  const dep = await afterConvert(req, q.id, inv);
  res.json({ data: inv, ...dep });
});

router.get('/:id/pdf', async (req, res) => {
  const q = await docs.getQuote(req.company.id, req.params.id);
  if (!q) return res.status(404).json({ error: 'Angebot nicht gefunden' });
  // Fehler gehen an den zentralen Fehlerhandler (Monitoring, keine Interna in der Antwort)
  const buffer = await generateQuotePdf(q, req.company);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${q.number}.pdf`));
  res.send(buffer);
});

module.exports = router;
