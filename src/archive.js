'use strict';

const crypto = require('crypto');
const db = require('./db');

/* ------------------------------------------------------------------ *
 * Canonicalisation & hashing
 * ------------------------------------------------------------------ */

/** Deterministic JSON: object keys sorted recursively. */
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

const hashPayload = (payload) => sha256(canonical(payload || {}));

/** Hash of a chain link – binds the previous hash and all fields. */
function chainHash(e) {
  return sha256(
    [
      e.prev_hash || '',
      e.seq,
      e.event_type || '',
      e.entity || '',
      e.entity_id == null ? '' : e.entity_id,
      e.user_id == null ? '' : e.user_id,
      e.message || '',
      e.payload_hash || '',
      e.occurred_at,
    ].join('|')
  );
}

function archiveHash(e) {
  return sha256(
    [
      e.prev_hash || '',
      e.entity,
      e.entity_id,
      e.version,
      e.number || '',
      e.document_date ? String(e.document_date).slice(0, 10) : '',
      e.status || '',
      e.content_hash || '',
      e.pdf_hash || '',
      e.occurred_at,
    ].join('|')
  );
}

/* ------------------------------------------------------------------ *
 * Appending to the hash chain
 * ------------------------------------------------------------------ */

/**
 * Appends a link to the company-wide hash chain.
 * Serialises competing writers through an advisory lock.
 * Optionally an existing transaction executor can be passed in.
 */
async function appendAuditEntry(companyId, entry, executor) {
  const event_type = entry.event_type || `${entry.entity || 'event'}.${entry.action || 'change'}`;
  const payload = entry.payload || {};
  const work = async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(?, ?)', [companyId, 1]);
    const last = await t.get('SELECT seq, hash FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', companyId);
    const seq = (last ? last.seq : 0) + 1;
    const prev_hash = last ? last.hash : '';
    const occurred_at = new Date().toISOString();
    const payload_hash = hashPayload(payload);
    const hash = chainHash({
      prev_hash,
      seq,
      event_type,
      entity: entry.entity || '',
      entity_id: entry.entity_id,
      user_id: entry.user_id,
      message: entry.message || '',
      payload_hash,
      occurred_at,
    });
    await t.run(
      `INSERT INTO audit_chain (company_id, seq, event_type, entity, entity_id, user_id, message, payload, payload_hash, prev_hash, hash, occurred_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      companyId,
      seq,
      event_type,
      entry.entity || '',
      entry.entity_id || null,
      entry.user_id || null,
      entry.message || '',
      JSON.stringify(payload),
      payload_hash,
      prev_hash,
      hash,
      occurred_at
    );
    return { seq, hash, prev_hash, occurred_at };
  };
  return executor ? work(executor) : db.tx(work);
}

/* ------------------------------------------------------------------ *
 * WORM document archive (versioned snapshots including PDF)
 * ------------------------------------------------------------------ */

async function loadPdf(company, entity, record, executor) {
  // Lazy require, to avoid cycles.
  const { generateInvoicePdf, generateQuotePdf, generateOrderDocumentPdf } = require('./pdfService');
  if (entity === 'quote') return generateQuotePdf(record, company);
  if (entity === 'order_confirmation' || entity === 'delivery_note') return generateOrderDocumentPdf(record, company);
  if (entity !== 'invoice') return null; // other document types (e.g. incoming invoices) have no generated PDF
  // The PDF is archived as it goes to customers: with ZUGFeRD switched on it has the e-invoice embedded, whose XML part
  // is authoritative. A copy, so that the reference to the original invoice does not end up in the record.
  const { attachCreditFor } = require('./documents');
  return generateInvoicePdf(await attachCreditFor(company.id, { ...record }, executor), company, { einvoice: true });
}

// Credentials do not belong in the undeletable archive: public document links (whoever knows them sees/pays the
// document) and portal secrets of a client loaded along with it. They mean nothing for the content of the document.
const SNAPSHOT_SECRETS = ['public_token', 'portal_password_hash', 'portal_totp_secret', 'tracking_token'];

function snapshot(record) {
  const clone = { ...record };
  delete clone.balance_after; // helper fields that are not persistent
  for (const f of SNAPSHOT_SECRETS) delete clone[f];
  if (clone.client && typeof clone.client === 'object') {
    clone.client = { ...clone.client };
    for (const f of SNAPSHOT_SECRETS) delete clone.client[f];
  }
  return clone;
}

const DOCUMENT_DATE = { quote: 'quote_date', expense: 'expense_date', order_confirmation: 'document_date', delivery_note: 'document_date' };

/**
 * Stores an immutable version of a document and links it to the previous version.
 * The PDF is archived along with it if it can be generated. With `executor` the storing runs in an existing transaction.
 */
async function archiveDocument(company, entity, record, userId, executor) {
  let pdf;
  try {
    pdf = await loadPdf(company, entity, record, executor);
  } catch (_) {
    pdf = null;
  }
  return storeVersion(company, entity, record, pdf, userId, executor);
}

/**
 * Store an incoming document in the original – e.g. a received e-invoice (XML or ZUGFeRD PDF) unchanged, just as it
 * arrived. The file is in the column `pdf` (binary data), its hash in `pdf_hash` (deep check).
 * With `executor` the storing runs in an existing transaction.
 * @param {Buffer} original
 */
function archiveOriginal(company, entity, record, original, userId, executor) {
  return storeVersion(company, entity, record, original, userId, executor);
}

/** Writers of the archive wait for each other per company. Transactions that also write the log take this lock first. */
const lockArchive = (t, companyId) => t.query('SELECT pg_advisory_xact_lock(?, ?)', [companyId, 2]);

function storeVersion(company, entity, record, pdf, userId, executor) {
  const content = snapshot(record);
  const content_hash = hashPayload(content);
  const pdf_hash = pdf ? sha256(pdf) : '';
  const document_date = record[DOCUMENT_DATE[entity] || 'invoice_date'];
  const number = record.number || record.document_number || '';
  const work = async (t) => {
    await lockArchive(t, company.id);
    const lastVersion = await t.get(
      'SELECT version, hash FROM archive_documents WHERE company_id=? AND entity=? AND entity_id=? ORDER BY version DESC LIMIT 1',
      company.id,
      entity,
      record.id
    );
    const version = (lastVersion ? lastVersion.version : 0) + 1;
    const prevCompany = await t.get('SELECT hash FROM archive_documents WHERE company_id=? ORDER BY id DESC LIMIT 1', company.id);
    const prev_hash = prevCompany ? prevCompany.hash : '';
    const occurred_at = new Date().toISOString();
    const hash = archiveHash({
      prev_hash,
      entity,
      entity_id: record.id,
      version,
      number,
      document_date,
      status: record.status || '',
      content_hash,
      pdf_hash,
      occurred_at,
    });
    await t.run(
      `INSERT INTO archive_documents
        (company_id, entity, entity_id, version, number, document_date, status, content, content_hash, pdf, pdf_hash, prev_hash, hash, archived_by, occurred_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      company.id,
      entity,
      record.id,
      version,
      number,
      document_date || null,
      record.status || '',
      JSON.stringify(content),
      content_hash,
      pdf,
      pdf_hash,
      prev_hash,
      hash,
      userId || null,
      occurred_at
    );
    return { version, hash, content_hash, pdf_hash, occurred_at };
  };
  return executor ? work(executor) : db.tx(work);
}

/** Records the deletion as an immutable archive version of its own. */
async function archiveDeletion(company, entity, record, userId, executor) {
  return archiveDocument(
    company,
    entity,
    {
      ...record,
      status: 'deleted',
      deleted: true,
      deleted_at: new Date().toISOString(),
    },
    userId,
    executor
  );
}

/* ------------------------------------------------------------------ *
 * Verification
 * ------------------------------------------------------------------ */

/** Rows read at once. The check also runs in the background (src/failureAlerts.js) and must not load a whole archive into memory. */
const CHAIN_PAGE = 1000;
const ARCHIVE_PAGE = 200;

/** Yields the rows of a query page by page. `next` gets the last row (null at first) and returns the following page. */
async function* paged(size, next) {
  let last = null;
  for (;;) {
    const rows = await next(last);
    yield* rows;
    if (rows.length < size) return;
    last = rows[rows.length - 1];
  }
}

/** Number of rows of a company, for the result of a check that stopped early. */
const countOf = async (table, companyId) => (await db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE company_id=?`, companyId)).n;

async function verifyChain(companyId) {
  // Counted first: entries written during the check are then missing here and not in the chain, which would look like a fault
  const activity = await db.get('SELECT COUNT(*) AS n FROM activity_log WHERE company_id=?', companyId);
  const links = paged(CHAIN_PAGE, (last) =>
    db.all(
      `SELECT id, seq, event_type, entity, entity_id, user_id, message, payload, payload_hash, prev_hash, hash, occurred_at
       FROM audit_chain WHERE company_id=? ${last ? 'AND (seq, id) > (?, ?)' : ''} ORDER BY seq, id LIMIT ${CHAIN_PAGE}`,
      ...[companyId, ...(last ? [last.seq, last.id] : [])]
    )
  );
  const broken = async (r, reason) => ({ ok: false, count: await countOf('audit_chain', companyId), broken_at: r.seq, reason });
  let prev = '';
  let expectedSeq = 1;
  let count = 0;
  let lastLink = null;
  for await (const r of links) {
    if (r.seq !== expectedSeq) {
      return broken(r, `Gap in the chain (expected seq ${expectedSeq})`);
    }
    if (r.prev_hash !== prev) {
      return broken(r, 'Previous hash does not match (chain broken)');
    }
    const payload_hash = hashPayload(r.payload);
    if (payload_hash !== r.payload_hash) {
      return broken(r, 'Payload was changed');
    }
    const expected = chainHash({
      prev_hash: r.prev_hash,
      seq: r.seq,
      event_type: r.event_type,
      entity: r.entity,
      entity_id: r.entity_id,
      user_id: r.user_id,
      message: r.message,
      payload_hash: r.payload_hash,
      occurred_at: r.occurred_at,
    });
    if (expected !== r.hash) {
      return broken(r, 'Hash of the link does not match');
    }
    prev = r.hash;
    expectedSeq += 1;
    count += 1;
    lastLink = r;
  }
  const completeness = activity && activity.n > count ? { ok: false, activity: activity.n, chained: count } : { ok: true, activity: activity ? activity.n : 0, chained: count };
  return {
    ok: true,
    count,
    last_seq: lastLink ? lastLink.seq : 0,
    last_hash: prev,
    last_occurred_at: lastLink ? lastLink.occurred_at : null,
    completeness,
  };
}

async function verifyArchive(companyId, { deep = false } = {}) {
  // Never load PDF bytes into memory: in the deep check PostgreSQL computes the hash (sha256 from PG 11). The IDs of a page are chosen first,
  // so that it does so only for the rows of this page.
  const versions = paged(ARCHIVE_PAGE, (last) => db.all(
    `SELECT id, entity, entity_id, version, number, document_date, status, content, content_hash,
            ${deep ? "CASE WHEN pdf IS NULL THEN NULL ELSE encode(sha256(pdf), 'hex') END" : 'NULL'} AS pdf_actual_hash,
            pdf_hash, prev_hash, hash, occurred_at
     FROM archive_documents
     JOIN (SELECT id FROM archive_documents WHERE company_id=? ${last ? 'AND id > ?' : ''} ORDER BY id LIMIT ${ARCHIVE_PAGE}) page USING (id)
     ORDER BY id`,
    ...[companyId, ...(last ? [last.id] : [])]
  ));
  const broken = async (r, reason) => ({
    ok: false, count: await countOf('archive_documents', companyId), broken_at: { entity: r.entity, entity_id: r.entity_id, version: r.version }, reason,
  });
  let prev = '';
  let count = 0;
  for await (const r of versions) {
    if (r.prev_hash !== prev) {
      return broken(r, 'Previous hash does not match');
    }
    const content_hash = hashPayload(r.content);
    if (content_hash !== r.content_hash) {
      return broken(r, 'Document content was changed');
    }
    if (deep && r.pdf_hash && !r.pdf_actual_hash) {
      return broken(r, 'Archived PDF is missing');
    }
    if (deep && r.pdf_actual_hash && r.pdf_actual_hash !== r.pdf_hash) {
      return broken(r, 'Archived PDF was changed');
    }
    const expected = archiveHash({
      prev_hash: r.prev_hash,
      entity: r.entity,
      entity_id: r.entity_id,
      version: r.version,
      number: r.number,
      document_date: r.document_date,
      status: r.status,
      content_hash: r.content_hash,
      pdf_hash: r.pdf_hash,
      occurred_at: r.occurred_at,
    });
    if (expected !== r.hash) {
      return broken(r, 'Hash of the archive version does not match');
    }
    prev = r.hash;
    count += 1;
  }
  return { ok: true, count, last_hash: prev };
}

async function verify(companyId, opts = {}) {
  const [chain, archive] = await Promise.all([verifyChain(companyId), verifyArchive(companyId, opts)]);
  return {
    ok: chain.ok && archive.ok && (!chain.completeness || chain.completeness.ok),
    checked_at: new Date().toISOString(),
    chain,
    archive,
  };
}

async function stats(companyId) {
  const chain = await db.get('SELECT COUNT(*) AS n FROM audit_chain WHERE company_id=?', companyId);
  const docs = await db.get('SELECT COUNT(*) AS n FROM archive_documents WHERE company_id=?', companyId);
  const last = await db.get('SELECT seq, hash, occurred_at FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', companyId);
  const lastArchive = await db.get('SELECT hash, occurred_at FROM archive_documents WHERE company_id=? ORDER BY id DESC LIMIT 1', companyId);
  const activity = await db.get('SELECT COUNT(*) AS n FROM activity_log WHERE company_id=?', companyId);
  return {
    chain_count: chain ? chain.n : 0,
    archive_count: docs ? docs.n : 0,
    activity_count: activity ? activity.n : 0,
    last_chain: last || null,
    last_archive: lastArchive || null,
  };
}

module.exports = {
  canonical,
  sha256,
  hashPayload,
  appendAuditEntry,
  archiveDocument,
  archiveDeletion,
  archiveOriginal,
  lockArchive,
  verifyChain,
  verifyArchive,
  verify,
  stats,
};
