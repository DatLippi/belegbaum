'use strict';

/**
 * E-invoice mailbox: fetch incoming XRechnung XML/ZUGFeRD PDF attachments from one IMAP mailbox per company and record
 * them as an expense as with an upload (`POST /api/expenses/einvoice`, `src/expenseEinvoice.js`). One mailbox per
 * company
 * (`einvoice_inboxes`), credentials encrypted (`sealText()`/`openText()`). The connection goes only through
 * `netGuard.lookup()` (no internal targets except via `BELEGBAUM_OUTBOUND_ALLOW`), as with sending by SMTP in
 * `src/mailer.js`.
 *
 * Messages without a recognisable XML/PDF attachment are skipped silently (the inbox may contain other mail too).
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
const push = require('./push');

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // as with the upload (multer limit in routes/expenses.js)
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
 * @param {import('imapflow').MessageStructureObject} node
 * @returns {{ part: string, filename: string, isPdf: boolean }[]}
 */
function findAttachmentParts(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node.childNodes) && node.childNodes.length) {
    for (const child of node.childNodes) findAttachmentParts(child, out);
    return out;
  }
  const filename = (node.dispositionParameters && node.dispositionParameters.filename) || (node.parameters && node.parameters.name) || '';
  const type = String(node.type || '').toLowerCase();
  const isPdf = /\.pdf$/i.test(filename) || type === 'application/pdf';
  const isXml = /\.xml$/i.test(filename) || type === 'application/xml' || type === 'text/xml';
  if (isPdf || isXml) out.push({ part: node.part || '1', filename: filename || `anhang.${isPdf ? 'pdf' : 'xml'}`, isPdf });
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
        stream.destroy(new Error('Anhang überschreitet das Größenlimit.'));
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
 * `'imported'`, `'duplicate'` or `'failed'`; `'skipped'` if no suitable attachment was found.
 */
async function processMessage(client, company, msg, parts) {
  let lastError = null;
  for (const part of parts) {
    let buf;
    try {
      const { content } = await client.download(msg.uid, part.part, { uid: true });
      buf = await bufferStream(content, MAX_ATTACHMENT_BYTES);
      const inv = parseEinvoice(buf, company);
      const vendor = await expenseEinvoice.findVendor(company.id, inv);
      const recorded = await expenseEinvoice.record(company, null, inv, {}, { buffer: buf, originalname: part.filename }, { vendor, source: 'email' });
      push.notifyAsync(company.id, 'einvoice_received', { entity: 'expense', id: Number(recorded.expense.id) });
      return { outcome: 'imported' };
    } catch (e) {
      if (e && e.status === 409) return { outcome: 'duplicate' };
      lastError = e;
    }
  }
  return { outcome: 'failed', error: lastError };
}

/** Fetch the mailbox of a company if it is set up and enabled; updates the cursor/error log. */
async function checkInbox(company) {
  const row = await loadConfig(company.id);
  if (!row || !row.enabled) return { skipped: true };
  if (!row.host || !row.username) return { skipped: true, reason: 'Postfach unvollständig konfiguriert' };

  const summary = { imported: 0, duplicates: 0, skipped: 0, failed: 0 };
  const newFailures = [];
  let lastUid = Number(row.last_uid) || 0;
  let uidValidity = Number(row.uid_validity) || 0;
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
      if (uidValidity && mailboxUidValidity !== uidValidity) lastUid = 0;
      uidValidity = mailboxUidValidity;

      let maxUid = lastUid;
      // First collect the headers of all new messages, then load the attachments: while `fetch()` is running, the
      // connection cannot take a second command (`download()` inside it aborts on a real server with "Connection not
      // available"; the library works through commands one after the other).
      /** @type {{ uid: number, envelope: any, bodyStructure: any }[]} */
      const pending = [];
      if (mailbox.exists > 0) {
        for await (const msg of client.fetch(`${lastUid + 1}:*`, { uid: true, envelope: true, bodyStructure: true }, { uid: true })) {
          if (msg.uid <= lastUid) continue; // With an open range IMAP also returns the last known UID again
          pending.push({ uid: msg.uid, envelope: msg.envelope, bodyStructure: msg.bodyStructure });
        }
      }
      // Limit per run: the oldest first; whatever lies beyond it does not count as processed (maxUid unchanged), so
      // that
      // the next run continues exactly there instead of skipping it
      pending.sort((a, b) => a.uid - b.uid);
      for (const msg of pending.slice(0, MAX_MESSAGES_PER_RUN)) {
        maxUid = Math.max(maxUid, msg.uid);
        const parts = findAttachmentParts(msg.bodyStructure);
        if (!parts.length) {
          summary.skipped += 1;
          continue;
        }
        const result = await processMessage(client, company, msg, parts);
        if (result.outcome === 'imported') summary.imported += 1;
        else if (result.outcome === 'duplicate') summary.duplicates += 1;
        else {
          summary.failed += 1;
          newFailures.push({
            subject: String((msg.envelope && msg.envelope.subject) || '').slice(0, 300),
            from: String((msg.envelope && msg.envelope.from && msg.envelope.from[0] && msg.envelope.from[0].address) || '').slice(0, 300),
            received_at: msg.envelope && msg.envelope.date ? new Date(msg.envelope.date).toISOString() : null,
            error: String((result.error && result.error.message) || 'Unbekannter Fehler').slice(0, 500),
            at: new Date().toISOString(),
          });
        }
      }
      lastUid = maxUid;
    } finally {
      lock.release();
    }
  } catch (e) {
    connectError = e.message || String(e);
  } finally {
    if (deadline) clearTimeout(deadline);
    if (client) await client.logout().catch(() => client.close());
  }

  const existingFailures = row.recent_failures || [];
  const failures = connectError ? existingFailures : [...existingFailures, ...newFailures].slice(-MAX_RECENT_FAILURES);
  await db.run(
    `UPDATE einvoice_inboxes SET last_uid=?, uid_validity=?, last_checked_at=now(), last_error=?, last_error_at=?,
       recent_failures=?::jsonb, imported_count=imported_count+?, updated_at=now() WHERE company_id=?`,
    connectError ? row.last_uid : lastUid,
    connectError ? row.uid_validity : uidValidity,
    connectError,
    connectError ? new Date().toISOString() : row.last_error_at,
    JSON.stringify(failures),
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
