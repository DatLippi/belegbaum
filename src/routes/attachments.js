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
const receipts = require('../expenseReceipts');

/** Documents whose attachments belong to the accounts: create/delete only in an open period (GoBD). */
const DOC_DATE = {
  invoice: ['invoices', 'invoice_date'],
  quote: ['quotes', 'quote_date'],
  payment: ['payments', 'payment_date'],
  expense: ['expenses', 'expense_date'],
};

/** Attachments of an expense count as receipts: apps that sync must see the change. */
async function touchExpense(req, entity, entityId) {
  if (ownedKind(entity) === 'expense' && entityId) await receipts.touch(db, req.company, entityId);
}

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
// Browsers send file names in UTF-8 (the multer default latin1 garbled umlauts)
const upload = multer({ storage, limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 20, fieldSize: 64 * 1024, parts: 25 }, defParamCharset: 'utf8' });

const router = express.Router();

/**
 * Attachments inherit the right of their entity's module (view/download = read,
 * upload/delete = write). General or unknown entities belong to the administration.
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
  if (MODULE_IDS.includes(e) && e !== 'admin') return e; // plural (e.g. 'invoices')
  const singular = e.replace(/s$/, '');
  return ENTITY_MODULE[singular] || 'admin';
}
/**
 * Entity → reference type for `assertOwned()` (only known document types; `general` and the like have no reference).
 */
const OWNED_KINDS = ['invoice', 'quote', 'client', 'product', 'payment', 'expense', 'vendor', 'purchase_order', 'project', 'task', 'time'];
function ownedKind(entity) {
  const e = String(entity || '').toLowerCase();
  const singular = OWNED_KINDS.includes(e) ? e : e.replace(/s$/, '');
  return OWNED_KINDS.includes(singular) ? singular : null;
}

/**
 * Only harmless types are delivered with their content type; everything else (HTML, SVG, scripts …)
 * as a binary file – together with `attachment` and `nosniff` no browser renders active content.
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
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  const entity = req.body.entity || 'general';
  const entityId = req.body.entity_id ? Number(req.body.entity_id) : null;
  try {
    assertEntityAccess(req, entity, 'write');
    // The linked record must belong to the own company (tenant separation, ADR 0002)
    const kind = ownedKind(entity);
    if (kind && entityId) await assertOwned(req.company.id, { [kind]: entityId });
    await assertDocumentOpen(req, entity, entityId);
  } catch (e) {
    fs.unlink(req.file.path, () => {}); // discard the file already stored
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
      fs.unlink(req.file.path, () => {}); // no orphaned files
      throw e;
    });
  await log(req.company.id, req.user.id, ownedKind(entity) || 'attachment', entityId, 'attachment_added', `Anhang „${req.file.originalname}“ hinzugefügt`);
  await touchExpense(req, entity, entityId);
  res.status(201).json({ data: await db.get('SELECT * FROM attachments WHERE id=?', info.lastInsertRowid) });
});

router.get('/:id/download', async (req, res) => {
  const a = await db.get('SELECT * FROM attachments WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!a) return res.status(404).json({ error: 'Attachment not found' });
  assertEntityAccess(req, a.entity, 'read');
  const filePath = path.join(UPLOAD_DIR, a.filename);
  // Catch errors of the read stream (file deleted in the meantime, EMFILE, EACCES …) – an unhandled 'error' would
  // otherwise end the whole process (all tenants)
  let handle;
  try {
    handle = await fs.promises.open(filePath, 'r');
  } catch (_) {
    return res.status(404).json({ error: 'File not found' });
  }
  res.setHeader('Content-Type', downloadType(a.mime));
  res.setHeader('Content-Disposition', contentDisposition('attachment', a.original_name));
  // pipeline closes file and response even when the client aborts
  pipeline(handle.createReadStream(), res, (err) => {
    if (err && !res.headersSent) res.status(500).json({ error: 'File could not be read' });
  });
});

router.delete('/:id', async (req, res) => {
  const a = await db.get('SELECT * FROM attachments WHERE id=? AND company_id=?', req.params.id, req.company.id);
  if (!a) return res.status(404).json({ error: 'Attachment not found' });
  assertEntityAccess(req, a.entity, 'write');
  await assertDocumentOpen(req, a.entity, a.entity_id);
  const filePath = path.join(UPLOAD_DIR, a.filename);
  await db.run('DELETE FROM attachments WHERE id=? AND company_id=?', a.id, req.company.id);
  await log(req.company.id, req.user.id, ownedKind(a.entity) || 'attachment', a.entity_id, 'attachment_deleted', `Anhang „${a.original_name}“ gelöscht`);
  await touchExpense(req, a.entity, a.entity_id);
  await fs.promises.unlink(filePath).catch(() => {}); // already removed: does not matter
  res.json({ ok: true });
});

module.exports = router;
