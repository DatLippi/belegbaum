'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const archive = require('../archive');
const { forbidden } = require('../permissions');
const { withReducedClient } = require('../redact');
const { receiptType } = require('../expenseReceipts');
const { translateError } = require('../errorMessages');
const router = express.Router();

/**
 * Archived document type → module: the module `audit` shows the log and hash chain, but complete document
 * contents and PDFs only with a read right for the document type itself (as with attachments).
 */
const ARCHIVE_MODULE = { invoice: 'invoices', quote: 'quotes', expense: 'expenses', order_confirmation: 'quotes', delivery_note: 'invoices' };
const archiveModule = (entity) => ARCHIVE_MODULE[entity] || 'admin';
const readableEntities = (req) => Object.keys(ARCHIVE_MODULE).filter((e) => req.can(archiveModule(e), 'read'));
function assertArchiveAccess(req, entity) {
  const mod = archiveModule(String(entity || ''));
  if (!req.can(mod, 'read')) throw forbidden(mod, 'read');
}

/** Overview of the hash chain (newest first, paginated). */
router.get('/', async (req, res) => {
  const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 100, 1), 500);
  const offset = Math.max(Math.trunc(Number(req.query.offset)) || 0, 0);
  const params = [req.company.id];
  let where = 'company_id = ?';
  if (req.query.entity) {
    where += ' AND entity = ?';
    params.push(req.query.entity);
  }
  if (req.query.entity_id) {
    where += ' AND entity_id = ?';
    params.push(Number(req.query.entity_id));
  }
  const rows = await db.all(
    `SELECT id, seq, event_type, entity, entity_id, user_id, message, payload, payload_hash, prev_hash, hash, occurred_at
     FROM audit_chain WHERE ${where} ORDER BY seq DESC LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset
  );
  const total = await db.get(`SELECT COUNT(*) AS n FROM audit_chain WHERE ${where}`, ...params);
  res.json({ data: rows, total: total ? total.n : 0 });
});

router.get('/stats', async (req, res) => {
  res.json({ data: await archive.stats(req.company.id) });
});

/**
 * Company-specific GoBD procedural documentation as a Markdown download.
 * The template in docs/ is filled with the current company and integrity data,
 * so that the document proves the state of the system at the time it was created.
 */
router.get('/verfahrensdokumentation', async (req, res) => {
  const file = path.join(__dirname, '..', '..', 'docs', 'GoBD-Verfahrensdokumentation.md');
  let md;
  try {
    md = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return res.status(500).json({ error: 'Procedure documentation template not found' });
  }
  const [stats, verification] = await Promise.all([archive.stats(req.company.id), archive.verify(req.company.id, { deep: false })]);
  const c = req.company;
  const address = [c.address1, [c.postal_code, c.city].filter(Boolean).join(' '), c.country].filter(Boolean).join(', ');
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString('de-DE') : '–');
  const replacements = {
    '{{COMPANY_NAME}}': c.name || '–',
    '{{COMPANY_ADDRESS}}': address || '–',
    '{{COMPANY_VAT}}': c.vat_number || '–',
    '{{COMPANY_EMAIL}}': c.email || '–',
    '{{COMPANY_PHONE}}': c.phone || '–',
    '{{GENERATED_AT}}': new Date().toLocaleString('de-DE'),
    '{{LOCK_DATE}}': c.lock_date ? String(c.lock_date).slice(0, 10) : 'keine',
    '{{CHAIN_COUNT}}': String(stats.chain_count),
    '{{CHAIN_LAST_HASH}}': stats.last_chain ? stats.last_chain.hash : '–',
    '{{CHAIN_LAST_SEQ}}': stats.last_chain ? String(stats.last_chain.seq) : '–',
    '{{CHAIN_LAST_TIME}}': stats.last_chain ? fmt(stats.last_chain.occurred_at) : '–',
    '{{ARCHIVE_COUNT}}': String(stats.archive_count),
    '{{ACTIVITY_COUNT}}': String(stats.activity_count),
    '{{VERIFY_STATUS}}': verification.ok
      ? 'Bestanden (Kette und Archiv konsistent)'
      : `FEHLERHAFT – ${verification.chain && !verification.chain.ok ? 'Kette: ' + translateError(verification.chain.reason, 'de') : ''}${verification.archive && !verification.archive.ok ? ' Archiv: ' + translateError(verification.archive.reason, 'de') : ''}`,
  };
  for (const [key, value] of Object.entries(replacements)) md = md.split(key).join(String(value));
  const safeName = String(c.name || 'Firma').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'Firma';
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `GoBD-Verfahrensdokumentation-${safeName}.md`));
  res.send(md);
});

/** Integrity check: `?deep=1` also checks the archived PDF bytes. */
router.get('/verify', async (req, res) => {
  const deep = req.query.deep === '1' || req.query.deep === 'true';
  res.json({ data: await archive.verify(req.company.id, { deep }) });
});

/** Complete audit export (JSON) for auditors / tax audits. */
router.get('/export', async (req, res) => {
  const chain = await db.all(
    'SELECT seq, event_type, entity, entity_id, user_id, message, payload, payload_hash, prev_hash, hash, occurred_at FROM audit_chain WHERE company_id=? ORDER BY seq',
    req.company.id
  );
  const readable = readableEntities(req);
  const docs = await db.all(
    `SELECT entity, entity_id, version, number, document_date, status, content, content_hash, pdf_hash, prev_hash, hash, archived_by, occurred_at
     FROM archive_documents WHERE company_id=? AND entity = ANY(?) ORDER BY id`,
    req.company.id,
    readable
  );
  // Same rights as the page of the cash book
  const cashEntries = req.can('payments', 'read') && req.can('expenses', 'read')
    ? await db.all('SELECT * FROM cash_entries WHERE company_id=? ORDER BY seq', req.company.id)
    : [];
  const assets = req.can('expenses', 'read') ? await db.all('SELECT * FROM assets WHERE company_id=? ORDER BY id', req.company.id) : [];
  const verification = await archive.verify(req.company.id, { deep: false });
  // The export goes to German tax auditors: findings in German, whatever the language of the interface
  for (const part of [verification.chain, verification.archive]) if (part.reason) part.reason = String(translateError(part.reason, 'de'));
  const payload = {
    format: 'belegbaum-gobd-audit',
    version: 1,
    company: { id: req.company.id, name: req.company.name },
    generated_at: new Date().toISOString(),
    verification,
    chain,
    cash_book: cashEntries,
    asset_register: assets,
    archive: req.can('clients', 'read') ? docs : docs.map(withReducedClient),
    // without the right for clients their records in the documents are reduced, so the content hash cannot be recalculated from them
    clients_reduced: !req.can('clients', 'read'),
    // document types without a read right are missing from the export
    archive_omitted: Object.keys(ARCHIVE_MODULE).filter((e) => !readable.includes(e)),
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `belegbaum-gobd-audit-${req.company.id}.json`));
  res.send(JSON.stringify(payload));
});

/** Archived documents (without PDF bytes, can be grouped). */
router.get('/archive', async (req, res) => {
  const params = [req.company.id, readableEntities(req)];
  let where = 'company_id = ? AND entity = ANY(?)';
  if (req.query.entity) {
    assertArchiveAccess(req, req.query.entity);
    where += ' AND entity = ?';
    params.push(req.query.entity);
  }
  if (req.query.entity_id) {
    where += ' AND entity_id = ?';
    params.push(Number(req.query.entity_id));
  }
  const rows = await db.all(
    `SELECT id, entity, entity_id, version, number, document_date, status, content_hash, pdf_hash, prev_hash, hash, archived_by, occurred_at
     FROM archive_documents WHERE ${where} ORDER BY entity, entity_id, version DESC`,
    ...params
  );
  res.json({ data: rows });
});

/** All versions of a document. */
router.get('/archive/:entity/:id', async (req, res) => {
  assertArchiveAccess(req, req.params.entity);
  const rows = await db.all(
    `SELECT id, version, number, document_date, status, content_hash, pdf_hash, hash, archived_by, occurred_at
     FROM archive_documents WHERE company_id=? AND entity=? AND entity_id=? ORDER BY version DESC`,
    req.company.id,
    req.params.entity,
    req.params.id
  );
  if (!rows.length) return res.status(404).json({ error: 'No archive version found' });
  res.json({ data: rows });
});

/** One specific archive version including its complete content. */
router.get('/archive/:entity/:id/:version', async (req, res) => {
  assertArchiveAccess(req, req.params.entity);
  const row = await db.get(
    `SELECT id, entity, entity_id, version, number, document_date, status, content, content_hash, pdf_hash, hash, archived_by, occurred_at
     FROM archive_documents WHERE company_id=? AND entity=? AND entity_id=? AND version=?`,
    req.company.id,
    req.params.entity,
    req.params.id,
    req.params.version
  );
  if (!row) return res.status(404).json({ error: 'Archive version not found' });
  res.json({ data: row });
});

/** Archived PDF of a version (the file valid at the time of issue). */
router.get('/archive/:entity/:id/:version/pdf', async (req, res) => {
  assertArchiveAccess(req, req.params.entity);
  const row = await db.get(
    `SELECT pdf, number, version FROM archive_documents WHERE company_id=? AND entity=? AND entity_id=? AND version=?`,
    req.company.id,
    req.params.entity,
    req.params.id,
    req.params.version
  );
  if (!row) return res.status(404).json({ error: 'Archive version not found' });
  if (!row.pdf) return res.status(404).json({ error: 'No PDF is archived for this version' });
  // Incoming invoices and receipts are stored in the original – as XML (XRechnung), PDF or picture
  const mime = receiptType(row.pdf);
  res.setHeader('Content-Type', mime || 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${row.number || 'beleg'}-v${row.version}.${mime ? mime.split('/')[1] : 'xml'}`));
  res.send(row.pdf);
});

module.exports = router;
