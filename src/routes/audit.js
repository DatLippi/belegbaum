'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const archive = require('../archive');
const { forbidden } = require('../permissions');
const router = express.Router();

/**
 * Archivierte Belegart → Modul: Das Modul `audit` zeigt Protokoll und Hash-Kette, vollständige
 * Beleginhalte und PDFs aber nur mit Leserecht auf die Belegart selbst (wie bei Anhängen).
 */
const ARCHIVE_MODULE = { invoice: 'invoices', quote: 'quotes', expense: 'expenses' };
const archiveModule = (entity) => ARCHIVE_MODULE[entity] || 'admin';
const readableEntities = (req) => Object.keys(ARCHIVE_MODULE).filter((e) => req.can(archiveModule(e), 'read'));
function assertArchiveAccess(req, entity) {
  const mod = archiveModule(String(entity || ''));
  if (!req.can(mod, 'read')) throw forbidden(mod, 'read');
}

/** Übersicht der Hash-Kette (neueste zuerst, paginiert). */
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
 * Firmenspezifische GoBD-Verfahrensdokumentation als Markdown-Download.
 * Die Vorlage in docs/ wird mit den aktuellen Firmen- und Integritätsdaten
 * gefüllt, sodass das Dokument den Systemzustand zum Erstellungszeitpunkt belegt.
 */
router.get('/verfahrensdokumentation', async (req, res) => {
  const file = path.join(__dirname, '..', '..', 'docs', 'GoBD-Verfahrensdokumentation.md');
  let md;
  try {
    md = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return res.status(500).json({ error: 'Vorlage der Verfahrensdokumentation nicht gefunden' });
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
      : `FEHLERHAFT – ${verification.chain && !verification.chain.ok ? 'Kette: ' + verification.chain.reason : ''}${verification.archive && !verification.archive.ok ? ' Archiv: ' + verification.archive.reason : ''}`,
  };
  for (const [key, value] of Object.entries(replacements)) md = md.split(key).join(String(value));
  const safeName = String(c.name || 'Firma').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'Firma';
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `GoBD-Verfahrensdokumentation-${safeName}.md`));
  res.send(md);
});

/** Integritätsprüfung: `?deep=1` prüft zusätzlich die archivierten PDF-Bytes. */
router.get('/verify', async (req, res) => {
  const deep = req.query.deep === '1' || req.query.deep === 'true';
  res.json({ data: await archive.verify(req.company.id, { deep }) });
});

/** Vollständiger Audit-Export (JSON) für Prüfer / Betriebsprüfung. */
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
  const verification = await archive.verify(req.company.id, { deep: false });
  const payload = {
    format: 'belegbaum-gobd-audit',
    version: 1,
    company: { id: req.company.id, name: req.company.name },
    generated_at: new Date().toISOString(),
    verification,
    chain,
    archive: docs,
    // Belegarten ohne Leserecht fehlen im Export
    archive_omitted: Object.keys(ARCHIVE_MODULE).filter((e) => !readable.includes(e)),
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `belegbaum-gobd-audit-${req.company.id}.json`));
  res.send(JSON.stringify(payload));
});

/** Archivierte Belege (ohne PDF-Bytes, gruppierbar). */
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

/** Alle Versionen zu einem Beleg. */
router.get('/archive/:entity/:id', async (req, res) => {
  assertArchiveAccess(req, req.params.entity);
  const rows = await db.all(
    `SELECT id, version, number, document_date, status, content_hash, pdf_hash, hash, archived_by, occurred_at
     FROM archive_documents WHERE company_id=? AND entity=? AND entity_id=? ORDER BY version DESC`,
    req.company.id,
    req.params.entity,
    req.params.id
  );
  if (!rows.length) return res.status(404).json({ error: 'Keine Archivversion gefunden' });
  res.json({ data: rows });
});

/** Eine konkrete Archivversion inkl. vollständigem Inhalt. */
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
  if (!row) return res.status(404).json({ error: 'Archivversion nicht gefunden' });
  res.json({ data: row });
});

/** Archiviertes PDF einer Version (die zum Ausstellungszeitpunkt gültige Datei). */
router.get('/archive/:entity/:id/:version/pdf', async (req, res) => {
  assertArchiveAccess(req, req.params.entity);
  const row = await db.get(
    `SELECT pdf, number, version FROM archive_documents WHERE company_id=? AND entity=? AND entity_id=? AND version=?`,
    req.company.id,
    req.params.entity,
    req.params.id,
    req.params.version
  );
  if (!row) return res.status(404).json({ error: 'Archivversion nicht gefunden' });
  if (!row.pdf) return res.status(404).json({ error: 'Für diese Version ist kein PDF archiviert' });
  // Eingangsrechnungen liegen im Original vor – als XML (XRechnung) oder PDF (ZUGFeRD)
  const isPdf = row.pdf.subarray(0, 1024).toString('latin1').includes('%PDF-');
  res.setHeader('Content-Type', isPdf ? 'application/pdf' : 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', contentDisposition('attachment', `${row.number || 'beleg'}-v${row.version}.${isPdf ? 'pdf' : 'xml'}`));
  res.send(row.pdf);
});

module.exports = router;
