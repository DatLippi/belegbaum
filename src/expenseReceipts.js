'use strict';

/**
 * Receipts of an expense: PDF or picture. The file goes unchanged into the GoBD archive (`archive.archiveOriginal()`,
 * like a received e-invoice); `expense_receipts` only says which archive versions belong to the expense. Removing a
 * receipt therefore takes it off the expense, the archived file stays.
 *
 * Files that API clients attached through `/api/attachments` (entity `expense`) count as receipts too. They stay where
 * they are: outside the archive.
 */
const db = require('./db');
const archive = require('./archive');
const { log, assertPeriodOpen } = require('./utils');
const { wellFormed } = require('./http');
const { httpError } = require('./errorHandler');

const MAX_RECEIPT_BYTES = 15 * 1024 * 1024; // as with e-invoices and attachments
const MAX_RECEIPTS = 20; // per expense

/** Type by content, never by file name or by what the browser claims. Only these types are stored and shown. */
function receiptType(buffer) {
  const text = (start, end) => buffer.subarray(start, end).toString('latin1');
  if (text(0, 1024).includes('%PDF-')) return 'application/pdf';
  if (text(0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Description of a file to store; throws 400 if it is neither a PDF nor a picture.
 * @param {{ buffer: Buffer, originalname?: string }} file
 */
function describe(file) {
  const mime = receiptType(file.buffer);
  if (!mime) throw httpError(400, 'Receipts must be PDF, JPEG, PNG or WebP files.');
  // wellFormed() last: cutting can split an emoji, and half of it cannot be stored
  const filename = wellFormed(String(file.originalname || '').replace(/\s+/g, ' ').trim().slice(-200)) || `receipt.${mime.split('/')[1]}`;
  return { filename, mime, size: file.buffer.length, sha256: archive.sha256(file.buffer) };
}

const ATTACHED = `FROM attachments a WHERE a.company_id=e.company_id AND a.entity_id=e.id AND lower(a.entity) IN ('expense', 'expenses')`;
const STORED = 'FROM expense_receipts r WHERE r.company_id=e.company_id AND r.expense_id=e.id AND r.removed_at IS NULL';

/** SQL for an `expenses e`: number of receipts, and whether one is missing (an e-invoice is its own receipt). */
const COUNT_SQL = `((SELECT COUNT(*) ${STORED}) + (SELECT COUNT(*) ${ATTACHED}))::int`;
const MISSING_SQL = `(e.einvoice IS NULL AND NOT e.no_receipt AND NOT EXISTS (SELECT 1 ${STORED}) AND NOT EXISTS (SELECT 1 ${ATTACHED}))`;

/** Receipts of an expense, oldest first. `source` says which address serves the file. */
async function list(companyId, expenseId) {
  const stored = await db.all(
    `SELECT id, filename, mime, size, sha256, created_at FROM expense_receipts
      WHERE company_id=? AND expense_id=? AND removed_at IS NULL ORDER BY id`,
    companyId,
    expenseId
  );
  const attached = await db.all(
    `SELECT a.id, a.original_name AS filename, a.mime, a.size, a.created_at FROM attachments a
      WHERE a.company_id=? AND a.entity_id=? AND lower(a.entity) IN ('expense', 'expenses') ORDER BY a.id`,
    companyId,
    expenseId
  );
  return [...stored.map((r) => ({ ...r, source: 'archive' })), ...attached.map((r) => ({ ...r, source: 'attachment' }))];
}

/** Lock the expense for the transaction and check the period; 404 if it does not belong to the company. */
async function lockExpense(t, company, expenseId) {
  const expense = await t.get('SELECT * FROM expenses WHERE id=? AND company_id=? FOR UPDATE', expenseId, company.id);
  if (!expense) throw httpError(404, 'Expense not found');
  assertPeriodOpen(company, expense.expense_date);
  return expense;
}

/** Apps that sync by `updated_at` must notice a new or removed receipt. */
const touch = (q, company, expenseId) => q.run('UPDATE expenses SET updated_at=now() WHERE id=? AND company_id=?', expenseId, company.id);

/**
 * Add a receipt inside a transaction: file into the archive, link, log entry.
 * @param {any} t transaction
 * @param {{ buffer: Buffer, originalname?: string }} file
 */
async function add(t, company, userId, expenseId, file) {
  const receipt = describe(file);
  const expense = await lockExpense(t, company, expenseId);
  const present = await t.all('SELECT sha256 FROM expense_receipts WHERE company_id=? AND expense_id=? AND removed_at IS NULL', company.id, expense.id);
  if (present.some((r) => r.sha256 === receipt.sha256)) throw httpError(409, 'This file is already attached to the expense.');
  if (present.length >= MAX_RECEIPTS) throw httpError(400, `An expense can have at most ${MAX_RECEIPTS} receipts.`);
  const { version } = await archive.archiveOriginal(company, 'expense', { ...expense, receipt }, file.buffer, userId, t);
  const info = await t.run(
    `INSERT INTO expense_receipts (company_id, expense_id, archive_version, filename, mime, size, sha256, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    company.id, expense.id, version, receipt.filename, receipt.mime, receipt.size, receipt.sha256, userId
  );
  await touch(t, company, expense.id);
  await log(company.id, userId, 'expense', expense.id, 'receipt_added',
    `Beleg „${receipt.filename}“ hinzugefügt (Archivversion ${version}, SHA-256 ${receipt.sha256.slice(0, 16)}…)`, t);
  return { id: info.lastInsertRowid, ...receipt, source: 'archive' };
}

/** Take a receipt off the expense. The archived file stays. */
function remove(company, userId, expenseId, receiptId) {
  return db.tx(async (t) => {
    const expense = await lockExpense(t, company, expenseId);
    const receipt = await t.get(
      `UPDATE expense_receipts SET removed_at=now() WHERE id=? AND expense_id=? AND company_id=? AND removed_at IS NULL
       RETURNING filename, archive_version`,
      receiptId, expense.id, company.id
    );
    if (!receipt) throw httpError(404, 'Receipt not found');
    await touch(t, company, expense.id);
    await log(company.id, userId, 'expense', expense.id, 'receipt_removed',
      `Beleg „${receipt.filename}“ entfernt (bleibt als Archivversion ${receipt.archive_version} erhalten)`, t);
  });
}

/** File of a receipt from the archive, or undefined. */
function load(companyId, expenseId, receiptId) {
  return db.get(
    `SELECT r.filename, r.mime, d.pdf AS content FROM expense_receipts r
       JOIN archive_documents d ON d.company_id=r.company_id AND d.entity='expense' AND d.entity_id=r.expense_id AND d.version=r.archive_version
      WHERE r.id=? AND r.expense_id=? AND r.company_id=? AND r.removed_at IS NULL`,
    receiptId, expenseId, companyId
  );
}

/** Did the expense ever have an archived receipt? Then its deletion needs a note in the archive. */
async function everArchived(companyId, expenseId, q = db) {
  return !!(await q.get('SELECT 1 AS x FROM expense_receipts WHERE company_id=? AND expense_id=? LIMIT 1', companyId, expenseId));
}

module.exports = { MAX_RECEIPT_BYTES, MAX_RECEIPTS, touch, COUNT_SQL, MISSING_SQL, receiptType, describe, list, add, remove, load, everArchived };
