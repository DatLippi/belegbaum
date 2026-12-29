'use strict';

/**
 * E-invoice mailbox: fetch incoming XRechnung XML/ZUGFeRD PDF attachments from one IMAP mailbox per company and record
 * them as an expense as with an upload (`POST /api/expenses/einvoice`, `src/expenseEinvoice.js`). One mailbox per
 * company
 * (`einvoice_inboxes`), credentials encrypted (`sealText()`/`openText()`). The connection goes only through
 * `netGuard.lookup()` (no internal targets except via `BELEGBAUM_OUTBOUND_ALLOW`), as with sending by SMTP in
 * `src/mailer.js`.
 *
 * With `receipt_drafts` switched on, PDFs and pictures that are no e-invoice become a draft of an expense
 * (`src/expenseDrafts.js`): nothing is booked until somebody takes it over.
 *
 * Messages without a recognisable attachment are skipped silently (the inbox may contain other mail too).
 * Messages WITH an attachment that cannot be read as an e-invoice or cannot be booked (period lock, broken file) count
 * as a failure: the cursor moves on anyway (no permanent retry on every run), and the latest failures are kept for
 * review in `recent_failures` (settings). Duplicates (already recorded) are not an error.
 */
const net = require('net');
const { ImapFlow } = require('imapflow');
const db = require('./db');
const netGuard = require('./netGuard');
const { openText } = require('./secretBox');
const { parseEinvoice } = require('./einvoiceImport');
const expenseEinvoice = require('./expenseEinvoice');
const expenseDrafts = require('./expenseDrafts');
const { receiptType } = require('./expenseReceipts');
const push = require('./push');

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // as with the upload (multer limit in routes/expenses.js)
const MAX_MESSAGE_BYTES = 30 * 1024 * 1024; // files of one mail that are held in memory for a draft
const MAX_FILES_PER_MESSAGE = 10;
const CLOCK_TOLERANCE_MS = 10 * 60 * 1000; // between this server and the mail server
const MIN_PICTURE_BYTES = 20 * 1024; // smaller pictures are logos and icons of a signature
const MAX_MESSAGES_PER_RUN = 200; // a backlog is worked off over several runs, no permanent blocking
const MAX_RECENT_FAILURES = 20;
const OVERALL_TIMEOUT_MS = 2 * 60 * 1000;

/** Current mailbox of a company (or `null` if none is set up). */
async function loadConfig(companyId) {
  return db.get('SELECT * FROM einvoice_inboxes WHERE company_id=?', companyId);
}

/**
 * Recognise attachments that could be an e-invoice: the file name ends in `.xml`/`.pdf` or the content type is
 * XML or PDF. Searches multipart nodes recursively; plain text/HTML parts of the mail text never match.
 * With `pictures` photos count too, but not what belongs to the HTML text (multipart/related) or is as small as a logo.
 * @param {import('imapflow').MessageStructureObject} node
 * @param {{ pictures?: boolean }} [opts]
 * @returns {{ part: string, filename: string, isPdf: boolean, isPicture?: boolean, size: number }[]}
 */
function findAttachmentParts(node, { pictures = false } = {}, out = [], related = false) {
  if (!node) return out;
  if (Array.isArray(node.childNodes) && node.childNodes.length) {
    const inside = related || String(node.type || '').toLowerCase() === 'multipart/related';
    for (const child of node.childNodes) findAttachmentParts(child, { pictures }, out, inside);
    return out;
  }
  const filename = (node.dispositionParameters && node.dispositionParameters.filename) || (node.parameters && node.parameters.name) || '';
  const type = String(node.type || '').toLowerCase();
  const isPdf = /\.pdf$/i.test(filename) || type === 'application/pdf';
  const isXml = /\.xml$/i.test(filename) || type === 'application/xml' || type === 'text/xml';
  if (isPdf || isXml) out.push({ part: node.part || '1', filename: filename || `anhang.${isPdf ? 'pdf' : 'xml'}`, isPdf, size: node.size || 0 });
  else if (pictures && (/^image\/(jpe?g|png|webp)$/.test(type) || (type === 'application/octet-stream' && /\.(jpe?g|png|webp)$/i.test(filename))) && (node.size || 0) >= MIN_PICTURE_BYTES && (!related || node.disposition === 'attachment')) {
    out.push({ part: node.part || '1', filename: filename || `foto.${type.split('/')[1]}`, isPdf: false, isPicture: true, size: node.size || 0 });
  }
  return out;
}

/** Read a stream into a buffer with a size limit (attachments come from a foreign source). */
function bufferStream(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    stream.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        stream.destroy(new Error('Attachment exceeds the size limit.'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

/**
 * Create a new ImapFlow client for the stored configuration (not connected yet). SSRF protection as with sending by
 * SMTP in `src/mailer.js`: host names are resolved and checked beforehand via `netGuard.resolvePublic()` (only public
 * addresses or those allowed by `BELEGBAUM_OUTBOUND_ALLOW` – also as a literal, e.g. an internal IP address directly as
 * the host). The connection goes to the checked address; `servername` keeps SNI/certificate checks on the original host
 * name (a `lookup` hook would never be called for an IP as the host, because Node needs no name resolution for it –
 * that would otherwise be a gap).
 */
async function buildClient(row) {
  const host = String(row.host).trim();
  const target = await netGuard.resolvePublic(host);
  const client = new ImapFlow({
    host: target.address,
    port: row.port,
    secure: row.secure,
    servername: net.isIP(host) ? undefined : host,
    auth: { user: row.username, pass: openText(row.password) },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    tls: { minVersion: 'TLSv1.2' },
  });
  // Without a listener an 'error' event (socket timeout, broken connection) ends the whole process.
  // The running call fails with its own error anyway; here we only record what happened.
  client.on('error', (err) => {
    /** @type {any} */ (client).lastError = err;
  });
  return client;
}

/** Test connection + mailbox without fetching mails (for the "test connection" button). */
async function testConnection(row) {
  const client = await buildClient(row);
  try {
    await client.connect();
    const lock = await client.getMailboxLock(row.folder || 'INBOX');
    lock.release();
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/**
 * Process one message: record the first attachment that can be read and booked as an e-invoice. Returns
 * `'imported'`, `'duplicate'` or `'failed'`; throws if the connection is gone. With `receiptDrafts` a mail without an e-invoice becomes a `'draft'` of
 * its PDFs and pictures; `error` then names a file that is not part of it. `'waiting'`: too many drafts are open.
 */
async function processMessage(client, company, msg, parts, { receiptDrafts = false } = {}) {
  let lastError = null;
  let readable = false; // an e-invoice that could be read but not booked (e.g. period lock) is not turned into a draft
  let bytes = 0;
  const files = [];
  // The e-invoice counts, not the pictures next to it
  for (const part of [...parts].sort((a, b) => Number(!!a.isPicture) - Number(!!b.isPicture))) {
    let buf;
    let inv;
    try {
      // `size` is the size in the mail, in base64 (4 characters for 3 bytes, plus line breaks)
      if (part.size > MAX_ATTACHMENT_BYTES * 1.4) throw new Error('Attachment exceeds the size limit.');
      const { content } = await client.download(msg.uid, part.part, { uid: true });
      buf = await bufferStream(content, MAX_ATTACHMENT_BYTES);
    } catch (e) {
      // Connection gone or time limit: not the fault of this mail, the next run fetches it again
      if (client.usable === false) throw e;
      lastError = e;
      continue;
    }
    if (!part.isPicture) {
      try {
        inv = parseEinvoice(buf, company);
        readable = true;
        const vendor = await expenseEinvoice.findVendor(company.id, inv);
        const recorded = await expenseEinvoice.record(company, null, inv, {}, { buffer: buf, originalname: part.filename }, { vendor, source: 'email' });
        push.notifyAsync(company.id, 'einvoice_received', { entity: 'expense', id: Number(recorded.expense.id) });
        return { outcome: 'imported' };
      } catch (e) {
        if (e && e.status === 409) return { outcome: 'duplicate' };
        // A PDF without an e-invoice is what a draft is for, not a failure
        if (inv || !receiptDrafts || !receiptType(buf)) lastError = e;
      }
    }
    if (!receiptDrafts || !receiptType(buf)) continue;
    if (files.length >= MAX_FILES_PER_MESSAGE || bytes + buf.length > MAX_MESSAGE_BYTES) {
      lastError = new Error('The mail has too many or too large files. Not all of them are in the draft.');
      continue;
    }
    bytes += buf.length;
    files.push({ buffer: buf, originalname: part.filename });
  }
  if (readable || !files.length) return { outcome: 'failed', error: lastError };
  try {
    const envelope = msg.envelope || {};
    const from = (envelope.from && envelope.from[0]) || {};
    const outcome = await expenseDrafts.createFromMail(
      company.id,
      { messageId: envelope.messageId, name: from.name, address: from.address, subject: envelope.subject, date: envelope.date },
      files
    );
    return { outcome, error: outcome === 'draft' ? lastError : null };
  } catch (e) {
    return { outcome: e.draftsFull ? 'waiting' : 'failed', error: e };
  }
}

/** Fetch the mailbox of a company if it is set up and enabled; updates the cursor/error log. */
async function checkInbox(company) {
  const row = await loadConfig(company.id);
  if (!row || !row.enabled) return { skipped: true };
  if (!row.host || !row.username) return { skipped: true, reason: 'Mailbox configuration is incomplete' };

  const summary = { imported: 0, drafts: 0, duplicates: 0, skipped: 0, failed: 0 };
  const newFailures = [];
  let lastUid = Number(row.last_uid) || 0;
  let uidValidity = Number(row.uid_validity) || 0;
  let draftsUid = row.receipt_drafts_uid == null ? null : Number(row.receipt_drafts_uid);
  let waiting = null; // error of the first mail that found no room for its draft
  let connectError = '';
  let client = null;
  let deadline = null;
  try {
    client = await buildClient(row);
    deadline = setTimeout(() => client.close(), OVERALL_TIMEOUT_MS);
    await client.connect();
    const lock = await client.getMailboxLock(row.folder || 'INBOX');
    try {
      // Inside the lock a mailbox is always selected (otherwise getMailboxLock() would have thrown)
      const mailbox = /** @type {import('imapflow').MailboxObject} */ (client.mailbox);
      const mailboxUidValidity = Number(mailbox.uidValidity) || 0;
      // The server has reassigned the UIDs (UIDVALIDITY changed): start from the beginning; invoices already recorded
      // are still not booked twice, thanks to the duplicate check (invoice number/hash).
      const renumbered = !!uidValidity && mailboxUidValidity !== uidValidity;
      if (renumbered) lastUid = 0;
      uidValidity = mailboxUidValidity;
      // Drafts are for new mail only: not for what was in the mailbox before they were switched on
      if (row.receipt_drafts && (draftsUid === null || renumbered)) draftsUid = Math.max(0, (Number(mailbox.uidNext) || 1) - 1);
      const draftsSince = new Date(row.receipt_drafts_since).getTime() - CLOCK_TOLERANCE_MS;
      const wantsDraft = (msg) => row.receipt_drafts && (msg.uid > Number(draftsUid) || new Date(msg.internalDate).getTime() >= draftsSince);

      // First collect the headers of all new messages, then load the attachments: while `fetch()` is running, the
      // connection cannot take a second command (`download()` inside it aborts on a real server with "Connection not
      // available"; the library works through commands one after the other).
      /** @type {{ uid: number, envelope: any, bodyStructure: any, internalDate: any }[]} */
      const pending = [];
      if (mailbox.exists > 0) {
        for await (const msg of client.fetch(`${lastUid + 1}:*`, { uid: true, envelope: true, bodyStructure: true, internalDate: true }, { uid: true })) {
          if (msg.uid <= lastUid) continue; // With an open range IMAP also returns the last known UID again
          pending.push({ uid: msg.uid, envelope: msg.envelope, bodyStructure: msg.bodyStructure, internalDate: msg.internalDate });
        }
      }
      // Limit per run: the oldest first; whatever lies beyond it does not count as processed (lastUid unchanged),
      // so that the next run continues exactly there instead of skipping it
      pending.sort((a, b) => a.uid - b.uid);
      for (const msg of pending.slice(0, MAX_MESSAGES_PER_RUN)) {
        const receiptDrafts = wantsDraft(msg);
        const parts = findAttachmentParts(msg.bodyStructure, { pictures: receiptDrafts });
        if (!parts.length) {
          summary.skipped += 1;
          if (!waiting) lastUid = msg.uid;
          continue;
        }
        const result = await processMessage(client, company, msg, parts, { receiptDrafts });
        // No room for the draft: the cursor stays before this mail. Later mail is still read, because an e-invoice must
        // not wait for it; the duplicate checks keep it from being stored twice on the next run.
        if (result.outcome === 'waiting') waiting = waiting || result.error;
        if (!waiting) lastUid = msg.uid;
        if (result.outcome === 'imported') summary.imported += 1;
        else if (result.outcome === 'duplicate') summary.duplicates += 1;
        else if (result.outcome === 'draft') summary.drafts += 1;
        else summary.failed += 1;
        if (result.outcome === 'failed' || (result.error && result.outcome !== 'waiting')) {
          newFailures.push({
            subject: String((msg.envelope && msg.envelope.subject) || '').slice(0, 300),
            from: String((msg.envelope && msg.envelope.from && msg.envelope.from[0] && msg.envelope.from[0].address) || '').slice(0, 300),
            received_at: msg.envelope && msg.envelope.date ? new Date(msg.envelope.date).toISOString() : null,
            error: String((result.error && result.error.message) || 'Unknown error').slice(0, 500),
            at: new Date().toISOString(),
          });
        }
      }
    } finally {
      lock.release();
    }
  } catch (e) {
    connectError = e.message || String(e);
  } finally {
    if (deadline) clearTimeout(deadline);
    if (client) await client.logout().catch(() => client.close());
  }

  // If the connection broke in the middle, what was processed before counts: cursor and failures are up to date
  const failures = row.recent_failures || [];
  const same = (a, b) => ['subject', 'from', 'received_at', 'error'].every((key) => a[key] === b[key]);
  for (const f of newFailures) if (!failures.some((known) => same(known, f))) failures.push(f);
  const lastError = connectError || (waiting ? waiting.message : '');
  await db.run(
    `UPDATE einvoice_inboxes SET last_uid=?, uid_validity=?, receipt_drafts_uid=?, last_checked_at=now(), last_error=?, last_error_at=?,
       recent_failures=?::jsonb, imported_count=imported_count+?, updated_at=now() WHERE company_id=?`,
    lastUid,
    uidValidity,
    draftsUid,
    lastError,
    lastError ? new Date().toISOString() : row.last_error_at,
    JSON.stringify(failures.slice(-MAX_RECENT_FAILURES)),
    summary.imported,
    company.id
  );
  if (connectError) return { error: connectError };
  return summary;
}

/** Due jobs of the scheduler: only if an enabled mailbox exists (otherwise a cheap no-op without a connection). */
async function checkDue(company) {
  const row = await db.get('SELECT enabled FROM einvoice_inboxes WHERE company_id=? AND enabled=true', company.id);
  if (!row) return { skipped: true };
  return checkInbox(company);
}

module.exports = { loadConfig, testConnection, checkInbox, checkDue, findAttachmentParts, buildClient };
