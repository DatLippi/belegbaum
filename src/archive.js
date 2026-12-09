'use strict';

const crypto = require('crypto');
const db = require('./db');

/* ------------------------------------------------------------------ *
 * Kanonisierung & Hashing
 * ------------------------------------------------------------------ */

/** Deterministic JSON: Objektschlüssel rekursiv sortiert. */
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

/** Hash eines Kettenglieds – bindet Vorgänger-Hash und alle Felder ein. */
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
 * Hash-Kette (append-only)
 * ------------------------------------------------------------------ */

/**
 * Hängt ein Glied an die unternehmensweite Hash-Kette an.
 * Serialisiert konkurrierende Schreiber über einen Advisory-Lock.
 * Optional kann ein vorhandener Transaktions-Executor übergeben werden.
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
 * WORM-Belegarchiv (versionierte Snapshots inkl. PDF)
 * ------------------------------------------------------------------ */

async function loadPdf(company, entity, record) {
  // Lazy require, um Zyklen zu vermeiden.
  const { generateInvoicePdf, generateQuotePdf } = require('./pdfService');
  if (entity === 'quote') return generateQuotePdf(record, company);
  if (entity !== 'invoice') return null; // andere Belegarten (z. B. Eingangsrechnungen) haben kein erzeugtes PDF
  // Archiviert wird das PDF so, wie es an Kunden geht: bei eingeschaltetem ZUGFeRD mit eingebetteter E-Rechnung,
  // deren XML-Teil maßgeblich ist. Kopie, damit der Verweis auf die Ursprungsrechnung nicht im Datensatz landet.
  const { attachCreditFor } = require('./documents');
  return generateInvoicePdf(await attachCreditFor(company.id, { ...record }), company, { einvoice: true });
}

// Zugangsdaten gehören nicht ins unlöschbare Archiv: öffentliche Beleg-Links (wer sie kennt, sieht/bezahlt den Beleg)
// und Portal-Secrets eines mitgeladenen Kunden. Für den Beleginhalt sind sie ohne Bedeutung.
const SNAPSHOT_SECRETS = ['public_token', 'portal_password_hash', 'portal_totp_secret', 'tracking_token'];

function snapshot(record) {
  const clone = { ...record };
  delete clone.balance_after; // nicht persistente Hilfsfelder
  for (const f of SNAPSHOT_SECRETS) delete clone[f];
  if (clone.client && typeof clone.client === 'object') {
    clone.client = { ...clone.client };
    for (const f of SNAPSHOT_SECRETS) delete clone.client[f];
  }
  return clone;
}

const DOCUMENT_DATE = { quote: 'quote_date', expense: 'expense_date' };

/**
 * Legt eine unveränderliche Version eines Belegs ab und verlinkt sie mit der
 * vorherigen Version. Das PDF wird – falls erzeugbar – mit archiviert.
 */
async function archiveDocument(company, entity, record, userId) {
  let pdf;
  try {
    pdf = await loadPdf(company, entity, record);
  } catch (_) {
    pdf = null;
  }
  return storeVersion(company, entity, record, pdf, userId);
}

/**
 * Eingangsbeleg im Original ablegen – z. B. eine empfangene E-Rechnung (XML oder ZUGFeRD-PDF) unverändert, wie sie
 * eingegangen ist. Die Datei steht in der Spalte `pdf` (Binärdaten), ihr Hash in `pdf_hash` (Tiefenprüfung).
 * Mit `executor` läuft die Ablage in einer bestehenden Transaktion.
 * @param {Buffer} original
 */
function archiveOriginal(company, entity, record, original, userId, executor) {
  return storeVersion(company, entity, record, original, userId, executor);
}

function storeVersion(company, entity, record, pdf, userId, executor) {
  const content = snapshot(record);
  const content_hash = hashPayload(content);
  const pdf_hash = pdf ? sha256(pdf) : '';
  const document_date = record[DOCUMENT_DATE[entity] || 'invoice_date'];
  const number = record.number || record.document_number || '';
  const work = async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(?, ?)', [company.id, 2]);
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

/** Vermerkt die Löschung als eigene, unveränderliche Archivversion. */
async function archiveDeletion(company, entity, record, userId) {
  return archiveDocument(
    company,
    entity,
    {
      ...record,
      status: 'deleted',
      deleted: true,
      deleted_at: new Date().toISOString(),
    },
    userId
  );
}

/* ------------------------------------------------------------------ *
 * Verifikation
 * ------------------------------------------------------------------ */

async function verifyChain(companyId) {
  const rows = await db.all(
    'SELECT seq, event_type, entity, entity_id, user_id, message, payload, payload_hash, prev_hash, hash, occurred_at FROM audit_chain WHERE company_id=? ORDER BY seq',
    companyId
  );
  let prev = '';
  let expectedSeq = 1;
  for (const r of rows) {
    if (r.seq !== expectedSeq) {
      return { ok: false, count: rows.length, broken_at: r.seq, reason: `Lücke in der Kette (erwartet seq ${expectedSeq})` };
    }
    if (r.prev_hash !== prev) {
      return { ok: false, count: rows.length, broken_at: r.seq, reason: 'Vorgänger-Hash stimmt nicht (Kette unterbrochen)' };
    }
    const payload_hash = hashPayload(r.payload);
    if (payload_hash !== r.payload_hash) {
      return { ok: false, count: rows.length, broken_at: r.seq, reason: 'Nutzdaten wurden verändert' };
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
      return { ok: false, count: rows.length, broken_at: r.seq, reason: 'Hash des Glieds stimmt nicht' };
    }
    prev = r.hash;
    expectedSeq += 1;
  }
  const activity = await db.get('SELECT COUNT(*) AS n FROM activity_log WHERE company_id=?', companyId);
  const completeness = activity && activity.n > rows.length ? { ok: false, activity: activity.n, chained: rows.length } : { ok: true, activity: activity ? activity.n : 0, chained: rows.length };
  return {
    ok: true,
    count: rows.length,
    last_seq: rows.length ? rows[rows.length - 1].seq : 0,
    last_hash: prev,
    last_occurred_at: rows.length ? rows[rows.length - 1].occurred_at : null,
    completeness,
  };
}

async function verifyArchive(companyId, { deep = false } = {}) {
  // PDF-Bytes nie in den Speicher laden: bei der Tiefenprüfung rechnet PostgreSQL den Hash (sha256 ab PG 11)
  const rows = await db.all(
    `SELECT entity, entity_id, version, number, document_date, status, content, content_hash,
            ${deep ? "CASE WHEN pdf IS NULL THEN NULL ELSE encode(sha256(pdf), 'hex') END" : 'NULL'} AS pdf_actual_hash,
            pdf_hash, prev_hash, hash, occurred_at
     FROM archive_documents WHERE company_id=? ORDER BY id`,
    companyId
  );
  let prev = '';
  for (const r of rows) {
    if (r.prev_hash !== prev) {
      return { ok: false, count: rows.length, broken_at: { entity: r.entity, entity_id: r.entity_id, version: r.version }, reason: 'Vorgänger-Hash stimmt nicht' };
    }
    const content_hash = hashPayload(r.content);
    if (content_hash !== r.content_hash) {
      return { ok: false, count: rows.length, broken_at: { entity: r.entity, entity_id: r.entity_id, version: r.version }, reason: 'Beleginhalt wurde verändert' };
    }
    if (deep && r.pdf_hash && !r.pdf_actual_hash) {
      return { ok: false, count: rows.length, broken_at: { entity: r.entity, entity_id: r.entity_id, version: r.version }, reason: 'Archiviertes PDF fehlt' };
    }
    if (deep && r.pdf_actual_hash && r.pdf_actual_hash !== r.pdf_hash) {
      return { ok: false, count: rows.length, broken_at: { entity: r.entity, entity_id: r.entity_id, version: r.version }, reason: 'Archiviertes PDF wurde verändert' };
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
      return { ok: false, count: rows.length, broken_at: { entity: r.entity, entity_id: r.entity_id, version: r.version }, reason: 'Hash der Archivversion stimmt nicht' };
    }
    prev = r.hash;
  }
  return { ok: true, count: rows.length, last_hash: prev };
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
  verifyChain,
  verifyArchive,
  verify,
  stats,
};
