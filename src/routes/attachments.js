'use strict';

const express = require('express');
const { contentDisposition } = require('../http');
const path = require('path');
const { pipeline } = require('stream');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const { MODULE_IDS, forbidden } = require('../permissions');
const { assertOwned } = require('../ownership');
const { assertPeriodOpen, log } = require('../utils');

/** Belege, deren Anhänge zur Buchführung gehören: Anlegen/Löschen nur in offener Periode (GoBD). */
const DOC_DATE = {
  invoice: ['invoices', 'invoice_date'],
  quote: ['quotes', 'quote_date'],
  payment: ['payments', 'payment_date'],
  expense: ['expenses', 'expense_date'],
};

async function assertDocumentOpen(req, entity, entityId) {
  const d = DOC_DATE[ownedKind(entity)];
  if (!d || !entityId) return;
  const row = await db.get(`SELECT ${d[1]} AS date FROM ${d[0]} WHERE id=? AND company_id=?`, entityId, req.company.id);
  if (row) assertPeriodOpen(req.company, row.date);
}

const UPLOAD_DIR = process.env.BELEGBAUM_UPLOAD_DIR || path.join(__dirname, '..', '..', 'data', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${path.extname(file.originalname)}`),
});
// Browser senden Dateinamen in UTF-8 (multer-Standard latin1 machte aus „Ü“ Zeichensalat)
const upload = multer({ storage, limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 20, fieldSize: 64 * 1024, parts: 25 }, defParamCharset: 'utf8' });

const router = express.Router();

/**
 * Anhänge erben das Recht des Moduls ihrer Entität (lesen/herunterladen = read,
 * hochladen/löschen = write). Allgemeine bzw. unbekannte Entitäten gehören zur Verwaltung.
 */
const ENTITY_MODULE = {
  invoice: 'invoices',
  quote: 'quotes',
  client: 'clients',
  product: 'products',
  payment: 'payments',
  expense: 'expenses',
  vendor: 'expenses',
  purchase_order: 'expenses',
  project: 'projects',
  task: 'projects',
  time: 'projects',
};
function moduleForEntity(entity) {
  const e = String(entity || '').toLowerCase();
  if (ENTITY_MODULE[e]) return ENTITY_MODULE[e];
  if (MODULE_IDS.includes(e) && e !== 'admin') return e; // Plural (z. B. 'invoices')
  const singular = e.replace(/s$/, '');
  return ENTITY_MODULE[singular] || 'admin';
}
/** Entität → Verweistyp für `assertOwned()` (nur bekannte Belegarten; `general` u. Ä. haben keinen Verweis). */
const OWNED_KINDS = ['invoice', 'quote', 'client', 'product', 'payment', 'expense', 'vendor', 'purchase_order', 'project', 'task', 'time'];
function ownedKind(entity) {
  const e = String(entity || '').toLowerCase();
  const singular = OWNED_KINDS.includes(e) ? e : e.replace(/s$/, '');
  return OWNED_KINDS.includes(singular) ? singular : null;
}

/**
 * Nur unbedenkliche Typen werden mit ihrem Content-Type ausgeliefert; alles andere (HTML, SVG, Skripte …)
 * als Binärdatei – zusammen mit `attachment` und `nosniff` rendert kein Browser aktive Inhalte.
 */
const SAFE_MIME = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain', 'text/csv'];
const downloadType = (mime) => (SAFE_MIME.includes(String(mime || '').toLowerCase()) ? String(mime).toLowerCase() : 'application/octet-stream');

function assertEntityAccess(req, entity, action) {
  const mod = moduleForEntity(entity);
  if (!req.can(mod, action)) throw forbidden(mod, action);
}

router.get('/', async (req, res) => {
  const params = [req.company.id];
  let where = 'company_id=?';
  if (req.query.entity) {
    assertEntityAccess(req, req.query.entity, 'read');
    where += ' AND entity=?';
    params.push(req.query.entity);
  }
  if (req.query.entity_id) {
    where += ' AND entity_id=?';
    params.push(req.query.entity_id);
  }
  const rows = await db.all(`SELECT * FROM attachments WHERE ${where} ORDER BY id DESC`, params);
  res.json({ data: rows.filter((a) => req.can(moduleForEntity(a.entity), 'read')) });
});

router.post('/', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Keine Datei empfangen' });
  const entity = req.body.entity || 'general';
  const entityId = req.body.entity_id ? Number(req.body.entity_id) : null;
  try {
    assertEntityAccess(req, entity, 'write');
    // Verknüpfter Datensatz muss zur eigenen Firma gehören (Mandantentrennung, ADR 0002)
    const kind = ownedKind(entity);
    if (kind && entityId) await assertOwned(req.company.id, { [kind]: entityId });
    await assertDocumentOpen(req, entity, entityId);
  } catch (e) {
    fs.unlink(req.file.path, () => {}); // bereits gespeicherte Datei verwerfen
    throw e;
  }
  const info = await db
    .run(
      `INSERT INTO attachments (company_id, entity, entity_id, filename, original_name, mime, size)
       VALUES (?,?,?,?,?,?,?)`,
      req.company.id,
      entity,
      entityId,
      req.file.filename,
      req.file.originalname,
      req.file.mimetype,
      req.file.size
    )
    .catch((e) => {
      fs.unlink(req.file.path, () => {}); // keine verwaisten Dateien
      throw e;
    });
  await log(req.company.id, req.user.id, ownedKind(entity) || 'attachment', entityId, 'attachment_added', `Anhang „${req.file.originalname}“ hinzugefügt`);
  res.status(201).json({ data: await db.get('SELECT * FROM attachments WHERE id=?', info.lastInsertRowid) });
});

router.get('/:id/download', async (req, res) => {
  const a = await db.get('SELECT * FROM attachments WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!a) return res.status(404).json({ error: 'Anhang nicht gefunden' });
  assertEntityAccess(req, a.entity, 'read');
  const filePath = path.join(UPLOAD_DIR, a.filename);
  // Fehler des Lesestroms (Datei inzwischen gelöscht, EMFILE, EACCES …) abfangen – ein unbehandelter 'error'
  // beendete sonst den ganzen Prozess (alle Mandanten)
  let handle;
  try {
    handle = await fs.promises.open(filePath, 'r');
  } catch (_) {
    return res.status(404).json({ error: 'Datei nicht gefunden' });
  }
  res.setHeader('Content-Type', downloadType(a.mime));
  res.setHeader('Content-Disposition', contentDisposition('attachment', a.original_name));
  // pipeline schließt Datei und Antwort auch bei Abbruch durch den Client
  pipeline(handle.createReadStream(), res, (err) => {
    if (err && !res.headersSent) res.status(500).json({ error: 'Datei konnte nicht gelesen werden' });
  });
});

router.delete('/:id', async (req, res) => {
  const a = await db.get('SELECT * FROM attachments WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!a) return res.status(404).json({ error: 'Anhang nicht gefunden' });
  assertEntityAccess(req, a.entity, 'write');
  await assertDocumentOpen(req, a.entity, a.entity_id);
  const filePath = path.join(UPLOAD_DIR, a.filename);
  await db.run('DELETE FROM attachments WHERE id=? AND company_id=?', a.id, req.company.id);
  await log(req.company.id, req.user.id, ownedKind(a.entity) || 'attachment', a.entity_id, 'attachment_deleted', `Anhang „${a.original_name}“ gelöscht`);
  await fs.promises.unlink(filePath).catch(() => {}); // bereits entfernt: egal
  res.json({ ok: true });
});

module.exports = router;
