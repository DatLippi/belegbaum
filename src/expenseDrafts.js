'use strict';

/**
 * Drafts of expenses: PDFs and pictures that arrived in the mailbox (src/einvoiceInbox.js) and are no e-invoice. Nothing is
 * booked until somebody enters the amount and takes the draft over. Until then the files are not in the archive either:
 * anybody can send mail to the mailbox, and what is in the archive stays there.
 */
const db = require('./db');
const archive = require('./archive');
const receipts = require('./expenseReceipts');
const { createExpense } = require('./expenses');
const cashBook = require('./cashBook');
const { log } = require('./utils');
const { wellFormed } = require('./http');
const { httpError } = require('./errorHandler');

// Per company: a flood of mail must not fill the database
const MAX_OPEN_DRAFTS = 200;
const MAX_OPEN_BYTES = 500 * 1024 * 1024;

const cut = (value, length = 300) => wellFormed(String(value == null ? '' : value).trim().slice(0, length));

/**
 * Store the files of a mail as one draft. Files that are already a receipt or wait in another draft are left out.
 * @param {number} companyId
 * @param {{ messageId?: string, name?: string, address?: string, subject?: string, date?: Date | string | null }} mail
 * @param {{ buffer: Buffer, originalname: string }[]} files PDFs and pictures (`receipts.receiptType()`)
 * @returns {Promise<'draft' | 'duplicate'>}
 */
function createFromMail(companyId, mail, files) {
  const described = files.map((f) => ({ ...receipts.describe(f), content: f.buffer }));
  const messageId = cut(mail.messageId, 500) || `sha256:${archive.sha256(described.map((f) => f.sha256).join())}`;
  const date = mail.date ? new Date(mail.date) : null;
  return db.tx(async (t) => {
    await t.get('SELECT pg_advisory_xact_lock(hashtext(?))', `expense-drafts:${companyId}`);
    // The same mail again (mailbox read from the start): also if the draft has been taken over or dismissed since
    if (await t.get('SELECT id FROM expense_drafts WHERE company_id=? AND message_id=?', companyId, messageId)) return 'duplicate';
    const known = new Set((await t.all(
      `SELECT sha256 FROM expense_receipts WHERE company_id=? AND removed_at IS NULL AND sha256 = ANY(?)
       UNION SELECT f.sha256 FROM expense_draft_files f JOIN expense_drafts d ON d.id=f.draft_id
        WHERE f.company_id=? AND d.status='open' AND f.sha256 = ANY(?)`,
      companyId, described.map((f) => f.sha256), companyId, described.map((f) => f.sha256)
    )).map((r) => r.sha256));
    const fresh = described.filter((f) => !known.has(f.sha256) && known.add(f.sha256));
    if (!fresh.length) return 'duplicate';
    const open = await t.get(
      `SELECT COUNT(DISTINCT d.id)::int AS n, COALESCE(SUM(f.size), 0)::bigint AS bytes
         FROM expense_drafts d LEFT JOIN expense_draft_files f ON f.draft_id=d.id WHERE d.company_id=? AND d.status='open'`,
      companyId
    );
    if (open.n >= MAX_OPEN_DRAFTS || Number(open.bytes) >= MAX_OPEN_BYTES) {
      throw Object.assign(httpError(409, 'Too many open drafts from the mailbox. Please take over or dismiss some of them first.'), { draftsFull: true });
    }
    const draft = await t.run(
      `INSERT INTO expense_drafts (company_id, message_id, sender_name, sender_address, subject, received_at) VALUES (?,?,?,?,?,?)`,
      companyId, messageId, cut(mail.name), cut(mail.address), cut(mail.subject),
      date && !Number.isNaN(date.getTime()) ? date.toISOString() : null
    );
    for (const f of fresh) {
      await t.run(
        'INSERT INTO expense_draft_files (company_id, draft_id, filename, mime, size, sha256, content) VALUES (?,?,?,?,?,?,?)',
        companyId, draft.lastInsertRowid, f.filename, f.mime, f.size, f.sha256, f.content
      );
    }
    return 'draft';
  });
}

/** Open drafts with their files (without content), oldest first. */
async function list(companyId) {
  const drafts = await db.all(
    `SELECT id, sender_name, sender_address, subject, received_at, created_at FROM expense_drafts
      WHERE company_id=? AND status='open' ORDER BY id`,
    companyId
  );
  const files = await db.all(
    `SELECT f.id, f.draft_id, f.filename, f.mime, f.size FROM expense_draft_files f JOIN expense_drafts d ON d.id=f.draft_id
      WHERE f.company_id=? AND d.status='open' ORDER BY f.id`,
    companyId
  );
  return drafts.map((d) => ({ ...d, files: files.filter((f) => f.draft_id === d.id).map(({ draft_id: _, ...f }) => f) }));
}

function loadFile(companyId, draftId, fileId) {
  return db.get('SELECT filename, mime, content FROM expense_draft_files WHERE id=? AND draft_id=? AND company_id=? AND content IS NOT NULL', fileId, draftId, companyId);
}

/** Close an open draft and empty its files; 404 if somebody else was faster. */
async function close(t, companyId, draftId, status) {
  const draft = await t.get(
    `UPDATE expense_drafts SET status=?, decided_at=now() WHERE id=? AND company_id=? AND status='open' RETURNING sender_address, subject`,
    status, draftId, companyId
  );
  if (!draft) throw httpError(404, 'Draft not found or already processed');
  const files = await t.all('SELECT id, filename, content FROM expense_draft_files WHERE draft_id=? AND company_id=? ORDER BY id', draftId, companyId);
  await t.run('UPDATE expense_draft_files SET content=NULL WHERE draft_id=? AND company_id=?', draftId, companyId);
  return { ...draft, files };
}

/**
 * Take a draft over: record the expense from the form and archive the chosen files as its receipts, all or nothing.
 * @param {any} b expense as in `POST /api/expenses`, plus `file_ids` (missing: all files)
 */
function accept(company, userId, draftId, b) {
  return db.tx(async (t) => {
    // Company row before archive: createExpense() locks it for the cash book
    await cashBook.lockCompany(t, company.id);
    // Archive before log, like everywhere else: createExpense() writes the log first, and the other order can deadlock
    await archive.lockArchive(t, company.id);
    const draft = await close(t, company.id, draftId, 'accepted');
    const wanted = Array.isArray(b.file_ids) ? b.file_ids.map(Number) : draft.files.map((f) => f.id);
    const files = draft.files.filter((f) => wanted.includes(f.id));
    if (!files.length) throw httpError(400, 'Please select at least one receipt.');
    const expenseId = await createExpense(t, company, userId, b);
    for (const f of files) await receipts.add(t, company, userId, expenseId, { buffer: f.content, originalname: f.filename });
    return expenseId;
  });
}

function dismiss(company, userId, draftId) {
  return db.tx(async (t) => {
    const draft = await close(t, company.id, draftId, 'dismissed');
    await log(company.id, userId, 'expense', null, 'draft_dismissed', `Beleg-Entwurf aus dem Postfach verworfen (${draft.sender_address || '–'}, „${draft.subject}“)`, t);
  });
}

module.exports = { MAX_OPEN_DRAFTS, createFromMail, list, loadFile, accept, dismiss };
