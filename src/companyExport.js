'use strict';

/**
 * Everything of one company in one ZIP file, to take along: documents as they lie in the archive, receipts, uploads, all records, the log
 * with its hash chain, checksums, and a page (`index.html`) that shows it all without Belegbaum.
 *
 * - Only reads. The log entry is written by the route before the export starts.
 * - Files come unchanged from the archive, never newly made. Only the XRechnung of an invoice is made now, because Belegbaum does not
 *   store it; it is left out where the archived PDF already contains the e-invoice.
 * - The file goes to the receiver piece by piece. Only one document and the list of all documents (without content) are in memory.
 * - Records come from one snapshot of the database. They go into a temporary file first, so that a slow receiver does not keep the
 *   transaction open. The archive and the chain only grow, so the last ID of the snapshot is their limit.
 * - A restore in the meantime ends the export: otherwise the file would mix two states of the database.
 * - `TABLES` says what is exported. test/integration/http-company-export.integration.test.js fails for a new table that is
 *   neither there nor in `LEFT_OUT`, and for a column that looks like a credential.
 */

const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const db = require('./db');
const lists = require('./exports');
const cashBook = require('./cashBook');
const documents = require('./documents');
const maintenance = require('./maintenance');
const { uploadDir } = require('./backup');
const { receiptType } = require('./expenseReceipts');
const { withoutSecrets, CLIENT_SECRET_FIELDS } = require('./redact');
const { ZipWriter } = require('./zip');
const { overviewPage } = require('./companyExportPage');

const PAGE = 1000;
/** Archive versions with their content are far larger than other rows. */
const ARCHIVE_PAGE = 100;

/**
 * Exported tables. `omit`: credentials, which never leave the server. `of`: table without a company of its own, with the column
 * that leads to its parent.
 * @type {Record<string, { omit?: string[], of?: [string, string] }>}
 */
const TABLES = {
  clients: { omit: [...CLIENT_SECRET_FIELDS, 'portal_token_version', 'portal_totp_last_step'] },
  client_groups: {},
  client_group_prices: {},
  client_product_prices: {},
  vendors: {},
  products: {},
  stock_bookings: {},
  invoices: { omit: ['public_token'] },
  invoice_items: { of: ['invoices', 'invoice_id'] },
  invoice_reminders: {},
  quotes: { omit: ['public_token'] },
  quote_items: { of: ['quotes', 'quote_id'] },
  signatures: {},
  order_documents: {},
  order_document_items: { of: ['order_documents', 'document_id'] },
  recurring_invoices: {},
  recurring_invoice_items: { of: ['recurring_invoices', 'recurring_invoice_id'] },
  recurring_quotes: {},
  recurring_quote_items: { of: ['recurring_quotes', 'recurring_quote_id'] },
  payments: {},
  payment_attempts: { omit: ['token'] },
  bank_transactions: {},
  cash_entries: {},
  expenses: {},
  expense_receipts: {},
  expense_drafts: {},
  recurring_expenses: {},
  purchase_orders: {},
  purchase_order_items: { of: ['purchase_orders', 'purchase_order_id'] },
  assets: {},
  projects: {},
  tasks: {},
  time_entries: {},
  running_timers: {},
  attachments: {},
  custom_fields: {},
  exchange_rates: {},
  text_snippets: {},
  email_templates: {},
  email_log: { omit: ['tracking_token'] },
  reminder_levels: {},
  saved_reports: {},
  activity_log: {},
};

/** Tables that are not among the records, and why. */
const LEFT_OUT = {
  companies: 'exported on its own, without mail server and keys',
  users: 'only names and roles of the team, see team()',
  company_users: 'see team()',
  audit_chain: 'exported as the log',
  archive_documents: 'exported as the archive',
  expense_draft_files: 'exported as files',
  api_tokens: 'credentials',
  company_gateways: 'credentials of the payment providers',
  company_invites: 'credentials',
  einvoice_inboxes: 'credentials of the mailbox',
  portal_login_tokens: 'credentials',
  webhooks: 'the addresses and keys are credentials',
  webhook_deliveries: 'belongs to webhooks',
  user_tokens: 'credentials of the account',
  app_sessions: 'sign-in of the account',
  app_session_used_hashes: 'sign-in of the account',
  passkeys: 'sign-in of the account',
  passkey_challenges: 'sign-in of the account',
  push_devices: 'sign-in of the account',
  revoked_sessions: 'sign-in of the account',
  login_throttle: 'sign-in of the account',
  push_sent: 'state of the program',
  demo_records: 'state of the program',
  sync_tombstones: 'state of the program',
  sync_resets: 'state of the program',
  update_review_done: 'state of the program',
  schema_migrations: 'state of the program',
  failure_alerts: 'state of the program, all companies',
  error_events: 'state of the program, all companies',
  feedback: 'messages to the operator, not business records',
};

/** Columns with the ID of a user, in the exported tables, the log and the archive: everyone named there appears in team.json. */
const USER_COLUMNS = {
  activity_log: 'user_id', archive_documents: 'archived_by', audit_chain: 'user_id', cash_entries: 'created_by', email_log: 'resolved_by', expense_receipts: 'created_by',
  running_timers: 'user_id', saved_reports: 'user_id', signatures: 'recorded_by_user_id', tasks: 'assigned_user_id', time_entries: 'user_id',
};

/** Mail server of the company: where it is and who signs in there is nobody's business outside. */
const COMPANY_OMIT = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_secure'];

const FOLDER = { invoice: 'rechnungen', quote: 'angebote', order_confirmation: 'auftragsbestaetigungen', delivery_note: 'lieferscheine', expense: 'belege' };
const CHECKSUMS = 'pruefsummen.sha256';
/** File types that no browser runs scripts in. Only these become links in the overview, because uploads come from strangers. */
const LINKABLE = /\.(pdf|png|jpe?g|webp|gif|txt|csv)$/i;

const day = (v) => (v ? String(v).slice(0, 10) : '');

/* ---------- File names ---------- */

/** Bytes of one part of a file name. Three parts and their additions stay below 200: Linux allows 255, Windows 260 characters for the whole path. */
const MAX_PART = 55;

/** Part of a file name that is harmless on every system: no folders, no control or direction characters, not too long. */
function safeName(value, max = MAX_PART) {
  const text = String(value ?? '').normalize('NFC')
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
    .replace(/[<>:"/\\|?*\s]+/g, '_')
    .replace(/^[._~-]+/, '');
  let short = '';
  for (const ch of text) {
    if (Buffer.byteLength(short + ch) > max) break;
    short += ch;
  }
  return short.replace(/[._]+$/, '');
}

/** Stem and ending of an uploaded file name. */
function splitName(name) {
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || '').trim());
  return ext ? { stem: String(name).trim().slice(0, ext.index), ext: ext[1].toLowerCase() } : { stem: String(name || ''), ext: '' };
}

/** Gives out every path only once, regardless of upper and lower case (Windows, macOS). */
function pathGiver() {
  const used = new Set();
  return (folder, parts, ext) => {
    const stem = parts.map((p) => safeName(p)).filter(Boolean).join('_') || 'datei';
    // A folder in front keeps reserved names such as CON from standing alone; on Windows they are not allowed there either
    const base = /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem.split('.')[0]) ? `_${stem}` : stem;
    for (let i = 1; ; i++) {
      const file = `${folder}/${base}${i > 1 ? `-${i}` : ''}${ext ? `.${ext}` : ''}`;
      if (used.has(file.toLowerCase())) continue;
      used.add(file.toLowerCase());
      return file;
    }
  };
}

/* ---------- Reading ---------- */

/** All rows of a query in pages by ID. @param {(afterId: number) => Promise<any[]>} load @param {number} size */
async function* paged(load, size) {
  for (let after = 0; ;) {
    const rows = await load(after);
    if (rows.length) yield rows;
    if (rows.length < size) return;
    after = rows[rows.length - 1].id;
  }
}

/** Rows as a JSON array with one row per line, so that large files stay readable. @param {AsyncIterable<any[]>} pages */
async function* jsonArray(pages) {
  let first = true;
  for await (const rows of pages) {
    yield (first ? '[\n' : ',\n') + rows.map((r) => JSON.stringify(r)).join(',\n');
    first = false;
  }
  yield first ? '[]\n' : '\n]\n';
}

/** Rows of an exported table. Names come from TABLES, never from a request. */
function tableRows(t, companyId, name) {
  const { omit = [], of } = TABLES[name];
  const where = of ? `${of[1]} IN (SELECT id FROM ${of[0]} WHERE company_id=?)` : 'company_id=?';
  const pages = paged((after) => t.all(`SELECT * FROM ${name} WHERE ${where} AND id > ? ORDER BY id LIMIT ${PAGE}`, companyId, after), PAGE);
  return (async function* () {
    for await (const rows of pages) {
      for (const row of rows) for (const column of omit) delete row[column];
      yield rows;
    }
  })();
}

/** Names behind the user IDs in the records: members with address and role, former ones only with their name. */
const team = (t, companyId) =>
  t.all(
    `SELECT u.id, u.name, CASE WHEN cu.id IS NULL THEN NULL ELSE u.email END AS email, cu.role, cu.permissions
       FROM users u LEFT JOIN company_users cu ON cu.user_id=u.id AND cu.company_id=?
      WHERE cu.id IS NOT NULL OR u.id IN (${Object.entries(USER_COLUMNS).map(([table, column]) => `SELECT ${column} FROM ${table} WHERE company_id=?`).join(' UNION ')}) ORDER BY u.id`,
    [companyId, ...Object.keys(USER_COLUMNS).map(() => companyId)]
  );

const single = async function* (rows) { yield rows; };

/* ---------- Plan: which file belongs to which document ---------- */

/** Documents for the overview; without a file they are listed as well. */
async function readDocuments(t, companyId) {
  return {
    invoices: await t.all(
      `SELECT i.id, i.number, i.invoice_type, i.invoice_date AS date, i.status, i.total, i.currency, i.is_legacy, c.name
         FROM invoices i LEFT JOIN clients c ON c.id=i.client_id AND c.company_id=i.company_id
        WHERE i.company_id=? ORDER BY i.invoice_date DESC, i.id DESC`, companyId),
    expenses: await t.all(
      `SELECT e.id, e.document_number AS number, e.expense_date AS date, e.category, e.amount AS total, e.currency, COALESCE(NULLIF(v.name,''), e.vendor) AS name
         FROM expenses e LEFT JOIN vendors v ON v.id=e.vendor_id AND v.company_id=e.company_id
        WHERE e.company_id=? ORDER BY e.expense_date DESC, e.id DESC`, companyId),
    quotes: await t.all(
      `SELECT q.id, q.number, q.quote_date AS date, q.status, q.total, q.currency, c.name
         FROM quotes q LEFT JOIN clients c ON c.id=q.client_id AND c.company_id=q.company_id
        WHERE q.company_id=? ORDER BY q.quote_date DESC, q.id DESC`, companyId),
    orders: await t.all(
      `SELECT o.id, o.kind, o.number, o.document_date AS date, o.status, o.total, o.currency, c.name
         FROM order_documents o LEFT JOIN clients c ON c.id=o.client_id AND c.company_id=o.company_id
        WHERE o.company_id=? ORDER BY o.document_date DESC, o.id DESC`, companyId),
  };
}

/** Uploads know their document as "invoice" or "invoices", in any case. */
const attachedTo = (a) => `${String(a.entity || '').toLowerCase().replace(/s$/, '')}:${a.entity_id}`;

/**
 * Gives every archived version, upload and waiting receipt its place in the ZIP file.
 * @returns {Promise<{ versions: any[], uploads: any[], drafts: any[], paths: Map<number, string>, place: ReturnType<typeof pathGiver> }>}
 */
async function planFiles(t, companyId, docs) {
  const place = pathGiver();
  const expenses = new Map(docs.expenses.map((e) => [e.id, e]));
  const receipts = new Map((await t.all('SELECT expense_id, archive_version, filename, removed_at FROM expense_receipts WHERE company_id=?', companyId))
    .map((r) => [`${r.expense_id}:${r.archive_version}`, r]));
  const expenseParts = (e) => [day(e.date), e.name];

  const versions = [];
  /** Archive ID → file @type {Map<number, string>} */
  const paths = new Map();
  const pages = paged((after) => t.all(
    `SELECT id, entity, entity_id, version, number, document_date, status, occurred_at, pdf IS NOT NULL AS stored,
            CASE WHEN entity='expense' THEN substring(pdf FROM 1 FOR 1024) END AS head
       FROM archive_documents WHERE company_id=? AND id > ? ORDER BY id LIMIT ${PAGE}`, companyId, after), PAGE);
  for await (const rows of pages) {
    for (const { head, ...v } of rows) {
      if (v.stored) {
        const folder = `${FOLDER[v.entity] || 'weitere'}/${day(v.document_date).slice(0, 4) || 'ohne-datum'}`;
        if (v.entity === 'expense') {
          const expense = expenses.get(v.entity_id) || { date: v.document_date, name: '' };
          const { filename, removed_at: removedAt } = receipts.get(`${v.entity_id}:${v.version}`) || {};
          v.removed = !!removedAt;
          const type = receiptType(head);
          v.file = place(folder, [...expenseParts(expense), filename ? splitName(filename).stem : v.number || `beleg-${v.entity_id}`], type ? type.split('/')[1].replace('jpeg', 'jpg') : 'xml');
        } else v.file = place(folder, [v.number || `${v.entity}-${v.entity_id}`, `v${v.version}`], 'pdf');
        paths.set(v.id, v.file);
      }
      versions.push(v);
    }
  }

  const uploads = await t.all('SELECT id, entity, entity_id, filename, original_name, created_at FROM attachments WHERE company_id=? ORDER BY id', companyId);
  for (const a of uploads) {
    const { stem, ext } = splitName(a.original_name);
    const expense = attachedTo(a).startsWith('expense:') ? expenses.get(a.entity_id) : null;
    a.file = expense
      ? place(`belege/${day(expense.date).slice(0, 4) || 'ohne-datum'}`, [...expenseParts(expense), stem], ext)
      : place(`anhaenge/${safeName(String(a.entity || 'allgemein').toLowerCase()) || 'allgemein'}`, [a.entity_id, stem], ext);
  }

  const drafts = await t.all(
    `SELECT f.id, f.filename, d.sender_name, d.sender_address, d.subject, d.received_at FROM expense_draft_files f JOIN expense_drafts d ON d.id=f.draft_id AND d.company_id=f.company_id
      WHERE f.company_id=? AND f.content IS NOT NULL ORDER BY f.id`, companyId);
  for (const f of drafts) {
    const { stem, ext } = splitName(f.filename);
    f.file = place('belege/noch-nicht-gebucht', [day(f.received_at), stem], ext);
  }
  return { versions, uploads, drafts, paths, place };
}

/* ---------- Export ---------- */

// Only archive versions of early installations can still hold them; the archive itself cannot be changed any more
const CONTENT_SECRETS = ['public_token', 'portal_password_hash', 'portal_totp_secret', 'tracking_token'];

/** Archived content without credentials. `content_hash` then no longer matches, so the row says so. */
function withoutCredentials(row) {
  const held = [row.content, row.content && row.content.client].filter((o) => o && typeof o === 'object' && CONTENT_SECRETS.some((f) => o[f]));
  for (const o of held) for (const f of CONTENT_SECRETS) delete o[f];
  return held.length ? { ...row, credentials_removed: true } : row;
}

/** Records, lists and the plan of the files, all from one snapshot of the database. */
function writeRecords(zip, company, locale) {
  return db.tx(async (t) => {
    await t.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const fresh = await t.get('SELECT * FROM companies WHERE id=?', company.id);
    const own = withoutSecrets(fresh);
    for (const column of COMPANY_OMIT) delete own[column];
    await zip.addText('daten/companies.json', jsonArray(single([own])));
    await zip.addText('daten/team.json', jsonArray(single(await team(t, company.id))));
    for (const name of Object.keys(TABLES)) await zip.addText(`daten/${name}.json`, jsonArray(tableRows(t, company.id, name)));

    /** @type {[string, () => Promise<string>][]} */
    const csv = [
      ['rechnungen', () => lists.invoiceList(fresh, {}, t)],
      ['ausgaben', () => lists.expenseList(fresh, {}, t)],
      ['zahlungen', () => lists.paymentList(fresh, {}, t)],
      ['kunden', () => lists.clientList(fresh, t)],
      ['produkte', () => lists.productList(fresh, t)],
      ['kassenbuch', async () => cashBook.entriesCsv(await cashBook.entriesBetween(t, company.id, '0001-01-01', '9999-12-31'), locale === 'en')],
    ];
    for (const [name, build] of csv) await zip.addText(`listen/${name}.csv`, [await build()]);

    const docs = await readDocuments(t, company.id);
    const plan = await planFiles(t, company.id, docs);
    const chain = await t.get('SELECT seq, hash, occurred_at FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
    return { company: fresh, docs, plan, chain };
  });
}

/** Log with the hash chain and all archived versions with their content, up to the state of the snapshot. */
async function writeLog(zip, companyId, { plan, chain }) {
  const lastSeq = chain ? chain.seq : 0;
  const links = paged((after) => db.all(
    `SELECT seq AS id, seq, event_type, entity, entity_id, user_id, message, payload, payload_hash, prev_hash, hash, occurred_at
       FROM audit_chain WHERE company_id=? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ${PAGE}`, companyId, after, lastSeq), PAGE);
  await zip.addText('protokoll/hash-kette.json', jsonArray((async function* () {
    for await (const rows of links) yield rows.map(({ id, ...link }) => link);
  })()));
  const lastId = plan.versions.length ? plan.versions[plan.versions.length - 1].id : 0;
  const versions = paged((after) => db.all(
    `SELECT id, entity, entity_id, version, number, document_date, status, content, content_hash, pdf_hash, prev_hash, hash, archived_by, occurred_at
       FROM archive_documents WHERE company_id=? AND id > ? AND id <= ? ORDER BY id LIMIT ${ARCHIVE_PAGE}`, companyId, after, lastId), ARCHIVE_PAGE);
  await zip.addText('protokoll/archiv.json', jsonArray((async function* () {
    for await (const rows of versions) yield rows.map((row) => ({ ...withoutCredentials(row), file: plan.paths.get(row.id) || null }));
  })()));
}

/**
 * Archived files, uploads and waiting receipts, one after the other.
 * @returns {Promise<{ embedded: Map<number, number>, missing: Set<string> }>} invoices whose PDF contains the e-invoice (ID → version), files that are not there
 */
async function writeFiles(zip, companyId, plan, assertSameState) {
  /** @type {Map<number, number>} */
  const embedded = new Map();
  const missing = new Set();
  for (const v of plan.versions) {
    if (!v.file) continue;
    assertSameState();
    const row = await db.get('SELECT pdf FROM archive_documents WHERE id=? AND company_id=?', v.id, companyId);
    if (!row || !row.pdf) {
      missing.add(v.file);
      continue;
    }
    await zip.addBuffer(v.file, row.pdf);
    if (v.entity !== 'invoice') continue;
    if (row.pdf.includes('factur-x.xml')) embedded.set(v.entity_id, v.version);
    else embedded.delete(v.entity_id); // a later version without the e-invoice counts
  }
  for (const a of plan.uploads) {
    // basename(): the stored name is made by the server; even so nothing outside the folder is ever read
    const data = await fsp.readFile(path.join(uploadDir(), path.basename(a.filename))).catch(() => null);
    if (data) await zip.addBuffer(a.file, data);
    else missing.add(a.file);
  }
  for (const f of plan.drafts) {
    const row = await db.get('SELECT content FROM expense_draft_files WHERE id=? AND company_id=?', f.id, companyId);
    if (row && row.content) await zip.addBuffer(f.file, row.content);
    else missing.add(f.file); // booked or dismissed while the export was running
  }
  return { embedded, missing };
}

/** XRechnung of every issued invoice whose PDF does not contain it. @returns {Promise<Map<number, string>>} invoice ID → file */
async function writeEinvoices(zip, company, docs, plan, embedded, assertSameState) {
  const files = new Map();
  for (const inv of docs.invoices) {
    if (inv.is_legacy || embedded.has(inv.id) || ['draft', 'cancelled'].includes(inv.status) || !['invoice', 'credit'].includes(inv.invoice_type || 'invoice')) continue;
    assertSameState();
    const full = await documents.getInvoiceForEinvoice(company.id, inv.id);
    if (!full || lists.xrechnungIssues(full, company, full.client || {}, full.items).some((i) => i.level === 'error')) continue;
    const file = plan.place(`rechnungen/${day(inv.date).slice(0, 4) || 'ohne-datum'}`, [inv.number, 'xrechnung'], 'xml');
    await zip.addBuffer(file, Buffer.from(lists.xrechnung(full, company, full.client || {}, full.items), 'utf8'));
    files.set(inv.id, file);
  }
  return files;
}

/**
 * Runs `work` with the ZIP file going into a temporary file, then passes that on to the receiver. The file has no name from the start, so nobody
 * else can open it and nothing stays behind if the process ends.
 * @template T
 * @param {InstanceType<typeof ZipWriter>} zip
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
async function viaTemporaryFile(zip, work) {
  const name = path.join(os.tmpdir(), `belegbaum-export-${crypto.randomBytes(12).toString('hex')}`);
  const handle = await fsp.open(name, 'wx+', 0o600);
  /** @type {Error | null} */
  let failed = null;
  try {
    await fsp.unlink(name);
    const receiver = zip.out;
    const spool = fs.createWriteStream(name, { fd: handle.fd, autoClose: false });
    spool.on('error', (e) => { failed = e; });
    zip.out = spool;
    const result = await work();
    await new Promise((resolve, reject) => {
      spool.once('error', reject);
      if (failed) reject(failed);
      else spool.end(() => resolve(undefined));
    });
    zip.out = receiver;
    await zip.pass(fs.createReadStream(name, { fd: handle.fd, start: 0, autoClose: false }));
    return result;
  } catch (e) {
    // A full disk is the cause, not a receiver that has gone away
    throw failed || e;
  } finally {
    await handle.close();
  }
}

/**
 * Writes the whole export to a stream; the caller ends it.
 * @param {import('stream').Writable} out
 * @param {any} company
 * @param {{ locale?: string, now?: Date }} [opts]
 */
async function writeCompanyExport(out, company, { locale = 'de', now = new Date() } = {}) {
  const zip = new ZipWriter(out, { now });
  const assertSameState = maintenance.watch();
  const state = await viaTemporaryFile(zip, () => writeRecords(zip, company, locale));
  assertSameState();
  await writeLog(zip, company.id, state);
  const { embedded, missing } = await writeFiles(zip, company.id, state.plan, assertSameState);
  const einvoices = await writeEinvoices(zip, state.company, state.docs, state.plan, embedded, assertSameState);
  assertSameState();

  /** Document → files, newest version first */
  const files = new Map();
  const add = (key, file) => files.set(key, [...(files.get(key) || []), file]);
  const known = (file) => ({ file, link: LINKABLE.test(file), missing: missing.has(file) });
  for (const v of [...state.plan.versions].reverse()) if (v.file) add(`${v.entity}:${v.entity_id}`, { ...known(v.file), version: v.version, removed: v.removed });
  for (const a of state.plan.uploads) add(attachedTo(a), { ...known(a.file), upload: true });
  await zip.addText('index.html', overviewPage({
    company: state.company, docs: state.docs, files, einvoices, embedded, versions: state.plan.versions,
    drafts: state.plan.drafts.map((d) => ({ ...d, ...known(d.file) })), uploads: state.plan.uploads.map((a) => ({ ...a, ...known(a.file), key: attachedTo(a) })),
    chain: state.chain, missing: missing.size, locale, now,
  }));
  await zip.addText(CHECKSUMS, [zip.entries.map((e) => `${e.sha256}  ${e.name}\n`).join('')]);
  await zip.finish();
  return { files: zip.entries.length, bytes: zip.offset };
}

module.exports = { writeCompanyExport, TABLES, LEFT_OUT, COMPANY_OMIT, USER_COLUMNS, CHECKSUMS, safeName, pathGiver };
