'use strict';

/**
 * Update procedure and maintenance check for the database and the GoBD chain of evidence.
 *
 * Callers: `scripts/maintenance.js` (CLI, `npm run db:check` / `npm run db:update`) and on top of it
 * `deploy/belegbaum-host update|check` (in the container with the new image, before the application starts).
 *
 * `check()` only reads: connection, schema state, WORM triggers, chain and document archive of every company.
 *
 * `update()` runs in fixed steps and aborts at the first error:
 *   1. Pre-check (read-only) – if it fails, nothing is backed up, migrated or logged.
 *   2. Backup (`backup.createBackup({ kind: 'update' })`) – only if migrations are pending.
 *   3. Migrations (`db.migrate()`, each in its own transaction).
 *   4. Post-check – every company verified deeply, and the links that existed before the update are unchanged
 *      (link no. n_before still carries the hash from before; the hash chaining binds all earlier ones to it).
 *   5. One chain link `system.update` per company (only if migrations were applied) and one line in the
 *      update log `<backup folder>/update-log.jsonl` (every run, also failed ones).
 *
 * The procedure never repairs: a chain that was already broken before is reported, not changed
 * (AGENTS.md, rules 4 and 6).
 *
 * The field names and values of the update log, the seal, the marker and the `--json` output are German and stay so:
 * they are stored in running installations, monitoring reads them, and after a way back an older program version has to
 * understand what a newer one has written.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const db = require('./db');
const archive = require('./archive');
const backup = require('./backup');
const { readEnv } = require('./envAliases');
const { translateError } = require('./errorMessages');
const { loadMigrations } = require('./migrations');
const pkg = require('../package.json');

const WORM_TRIGGER = [
  { tabelle: 'audit_chain', trigger: 'belegbaum_worm_audit_chain' },
  { tabelle: 'archive_documents', trigger: 'belegbaum_worm_archive_documents' },
  { tabelle: 'cash_entries', trigger: 'belegbaum_worm_cash_entries', migration: '0059_cash_book' },
];

/**
 * Marker in `schema_migrations` while an update has begun migrations but has not passed the post-check yet.
 * It is in the database itself: a backup from before the update does not contain it, so a way back removes it
 * by itself. While it is there, the server does not start and every abort counts as "changed" (exit 2).
 */
const INCOMPLETE_MARKER = '~update-unvollstaendig';

/** Key of the session lock: at most one update at a time per database. */
const LOCK_KEY = 0x62656c65; // "bele"

/** "1 company", "3 companies" (count with singular or plural). */
function count(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Shorten long lists of migrations: "0001_baseline … 0042_user_look". */
function listShort(ids) {
  return ids.length > 4 ? `${ids[0]} … ${ids[ids.length - 1]}` : ids.join(', ');
}

/** Known migrations of this code against those applied in the database. */
async function schemaState() {
  const known = loadMigrations('').map((m) => m.id);
  const t = await db.get("SELECT to_regclass('schema_migrations') IS NOT NULL AS da");
  // applied_at is in the session time of the database (mostly UTC); convert it to business time for the message
  const rows = t && t.da
    ? await db.all(
        `SELECT id, to_char((applied_at AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE ?, 'DD.MM.YYYY HH24:MI') AS zeit
           FROM schema_migrations ORDER BY id`,
        process.env.BELEGBAUM_TIMEZONE || 'Europe/Berlin'
      )
    : [];
  const marker = rows.find((r) => r.id === INCOMPLETE_MARKER);
  const applied = rows.filter((r) => r.id !== INCOMPLETE_MARKER).map((r) => r.id);
  const set = new Set(applied);
  return {
    neu: !(t && t.da),
    unvollstaendig: marker ? String(marker.zeit) : null,
    angewendet: applied,
    ausstehend: known.filter((id) => !set.has(id)),
    unbekannt: applied.filter((id) => !known.includes(id)),
  };
}

/** Values of `zustand` in words for people. */
const WORM_STATE_TEXT = { fehlt: 'is missing', aktiv: 'is active', abgeschaltet: 'is switched off' };

/** All WORM triggers must exist and be active (tgenabled 'O' or 'A'); one with a `migration` only once that has run. */
async function wormState() {
  const rows = await db.all(
    `SELECT c.relname AS tabelle, t.tgname AS trigger, t.tgenabled::text AS an
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.oid IN (to_regclass('audit_chain'), to_regclass('archive_documents'), to_regclass('cash_entries'))`
  );
  const applied = new Set((await db.all('SELECT id FROM schema_migrations')).map((m) => m.id));
  return WORM_TRIGGER.filter((w) => !w.migration || applied.has(w.migration)).map(({ migration: _, ...w }) => {
    const z = rows.find((r) => r.tabelle === w.tabelle && r.trigger === w.trigger);
    const active = !!z && (z.an === 'O' || z.an === 'A');
    return { ...w, ok: active, zustand: !z ? 'fehlt' : active ? 'aktiv' : 'abgeschaltet' };
  });
}

/**
 * Other sessions on this database (e.g. a server that is still running). Our own connections carry
 * the same `application_name` (the CLI sets `PGAPPNAME`) and do not count.
 */
async function otherConnections() {
  const r = await db.get(
    `SELECT COUNT(*) AS n, string_agg(DISTINCT coalesce(nullif(application_name, ''), 'without a name'), ', ') AS names
       FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
        AND application_name IS DISTINCT FROM current_setting('application_name')`
  );
  return { count: r ? r.n : 0, names: (r && r.names) || '' };
}

/** Is the process running in a Docker container (Compose installation)? Then the hints name the Compose commands. */
function inContainer() {
  return process.env.BELEGBAUM_CONTAINER === '1' || fs.existsSync('/.dockerenv');
}

/** Compose forms of the ways after an incomplete update (service name `belegbaum`, see docker-compose.yml). */
function composeCommands(backupName) {
  return {
    // With `restart: unless-stopped` the service restarts after every abort: first stop it, then resume, then start it
    // again
    resume: 'docker compose stop belegbaum && docker compose run --rm belegbaum npm run db:update && docker compose up -d belegbaum',
    rollback: `docker compose stop belegbaum && docker compose run --rm belegbaum node scripts/maintenance.js rollback ${backupName || '<backup>'} --yes`,
  };
}

/** "pg_dump (PostgreSQL) 18.3 / pg_restore (PostgreSQL) 18.3" for messages. */
function toolVersions(w) {
  return [w.pg_dump_version, w.pg_restore_version].filter(Boolean).join(' / ') || 'pg_dump/pg_restore';
}

/** Message about open foreign connections; the Belegbaum server calls itself `belegbaum-server` (see src/server.js). */
function connectionsText(v) {
  const names = v.names ? v.names.split(', ') : [];
  const server = names.includes('belegbaum-server');
  const rest = names.filter((n) => n !== 'belegbaum-server');
  const who = [server ? 'the Belegbaum server is still running' : null, rest.length ? `others: ${rest.join(', ')}` : null].filter(Boolean).join('; ');
  return `${count(v.count, 'other connection', 'other connections')} to the database open (${who})`;
}

/** State per company: check result plus count and last hash of chain and archive. */
async function companyState({ deep = true } = {}) {
  const companies = await db.all('SELECT id, name FROM companies ORDER BY id');
  const result = [];
  for (const f of companies) {
    const v = await archive.verify(f.id, { deep: deep });
    const chain = await db.get('SELECT COUNT(*) AS n, MAX(seq) AS seq FROM audit_chain WHERE company_id=?', f.id);
    const lastLink = chain && chain.n ? await db.get('SELECT hash FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', f.id) : null;
    const documents = await db.get('SELECT COUNT(*) AS n FROM archive_documents WHERE company_id=?', f.id);
    const lastDocument = documents && documents.n ? await db.get('SELECT hash FROM archive_documents WHERE company_id=? ORDER BY id DESC LIMIT 1', f.id) : null;
    result.push({
      id: f.id,
      name: f.name,
      ok: v.ok,
      grund: v.ok ? '' : reasonWithPlace(v),
      kette: { anzahl: chain ? chain.n : 0, hash: lastLink ? lastLink.hash : '' },
      archiv: { anzahl: documents ? documents.n : 0, hash: lastDocument ? lastDocument.hash : '' },
    });
  }
  return result;
}

const COMPANY_MISSING = 'Company is missing after the update';

/**
 * Compares the state after the update with the one before: every company from before still exists, link no.
 * n (the count from before) still carries the hash from before (chain by `seq`, archive by `id`). Together with
 * `verify` (every link refers to the hash of its predecessor) all older links are thus unchanged.
 */
async function compareState(before) {
  const deviations = [];
  for (const f of before) {
    const found = await db.get('SELECT id FROM companies WHERE id=?', f.id);
    if (!found) {
      deviations.push({ firma: f.id, name: f.name, grund: COMPANY_MISSING });
      continue;
    }
    if (f.kette.anzahl) {
      const n = await db.get('SELECT COUNT(*) AS n FROM audit_chain WHERE company_id=?', f.id);
      if (n && Number(n.n) < f.kette.anzahl) {
        deviations.push({ firma: f.id, name: f.name, grund: `The chain is shorter than in the seal (${n.n} instead of ${f.kette.anzahl} links)` });
        continue;
      }
      const g = await db.get('SELECT hash FROM audit_chain WHERE company_id=? ORDER BY seq OFFSET ? LIMIT 1', f.id, f.kette.anzahl - 1);
      if (!g || g.hash !== f.kette.hash) deviations.push({ firma: f.id, name: f.name, grund: `The chain up to link no. ${f.kette.anzahl} is no longer the same: at least one chain link up to there has changed (rewritten)` });
    }
    if (f.archiv.anzahl) {
      const g = await db.get('SELECT hash FROM archive_documents WHERE company_id=? ORDER BY id OFFSET ? LIMIT 1', f.id, f.archiv.anzahl - 1);
      if (!g || g.hash !== f.archiv.hash) deviations.push({ firma: f.id, name: f.name, grund: `The archive up to version no. ${f.archiv.anzahl} is no longer the same: at least one archive version up to there has changed (rewritten)` });
    }
  }
  return deviations;
}

const NO_LINK = 'Chain incomplete (log entries without a chain link)';

/** Finding of archive.verify as a sentence, with the position of the break (link number, or document and version). */
function reasonWithPlace(v) {
  if (!v.chain.ok && v.chain.reason) return `${v.chain.reason}${v.chain.broken_at != null ? ` (link no. ${v.chain.broken_at})` : ''}`;
  if (!v.archive.ok && v.archive.reason) {
    const b = v.archive.broken_at;
    return `${v.archive.reason}${b && typeof b === 'object' ? ` (${b.entity} ${b.entity_id}, version ${b.version})` : ''}`;
  }
  return NO_LINK;
}

/** Findings of `reasonWithPlace` as versions before 2026-12-28 wrote them to the update log: in German. */
function legacyReason(reason) {
  if (reason === NO_LINK) return 'Kette unvollständig (Protokolleinträge ohne Kettenglied)';
  const [, text, place] = /** @type {RegExpMatchArray} */ (reason.match(/^(.*?)( \((?:link no\. \d+|\w+ \d+, version \d+)\))?$/s));
  return translateError(text, 'de') + (place || '').replace('link no.', 'Glied Nr.').replace(', version ', ', Version ');
}

/** Same finding? An update begun with an older version has noted its findings in German and may be resumed with this one. */
function sameReason(noted, reason) {
  return noted === reason || noted === legacyReason(reason);
}

/** Findings that the operator confirmed for the last update (`--known-chain-fault`). The chain cannot be repaired, so they stay for good. */
async function knownChainFindings() {
  const last = (await readUpdateLog()).find((e) => e.ok === true && e.schritt !== 'zurueck'); // newest first
  return (last && last.kette_befunde) || [];
}

/** Is the result of `archive.verify` for this company one of them? */
const isKnownChainFinding = (known, companyId, result) => known.some((k) => k.id === companyId && sameReason(k.grund, reasonWithPlace(result)));

/** Core tables whose rows an update must never lose (users, companies and their documents), with a label. */
const COUNT_TABLES = [
  ['users', 'user', 'users'],
  ['companies', 'company', 'companies'],
  ['company_users', 'membership', 'memberships'],
  ['clients', 'client', 'clients'],
  ['invoices', 'invoice', 'invoices'],
  ['quotes', 'quote', 'quotes'],
  ['order_documents', 'order document', 'order documents'],
  ['payments', 'payment', 'payments'],
  ['expenses', 'expense', 'expenses'],
];

/**
 * Row counts of the core tables and the IDs of users and companies. An update migrates the database in place;
 * afterwards this state proves that no user, no company and no document has been lost.
 * @returns {Promise<{ zahlen: Record<string, number>, benutzer: number[], firmen: number[] }>}
 */
async function recordCounts() {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const [table] of COUNT_TABLES) {
    const found = await db.get('SELECT to_regclass(?) AS t', table);
    if (!found || !found.t) continue;
    const n = await db.get(`SELECT COUNT(*) AS n FROM ${table}`);
    counts[table] = Number(n ? n.n : 0);
  }
  const ids = async (table) => (table in counts ? (await db.all(`SELECT id FROM ${table} ORDER BY id`)).map((r) => Number(r.id)) : []);
  return { zahlen: counts, benutzer: await ids('users'), firmen: await ids('companies') };
}

/**
 * What is missing after the update: row counts that have dropped and user/company IDs that have disappeared (empty =
 * all kept).
 */
function recordDeviations(before, after, allowed = []) {
  const deviations = [];
  for (const [table, , many] of COUNT_TABLES) {
    if (!(table in before.zahlen) || allowed.includes(table)) continue;
    const a = before.zahlen[table];
    const b = after.zahlen[table] ?? 0;
    if (b < a) deviations.push(`${many[0].toUpperCase()}${many.slice(1)}: ${a} → ${b} (${a - b} fewer after the update)`);
  }
  const missing = (before, after) => (before || []).filter((id) => !after.includes(id));
  const b = allowed.includes('users') ? [] : missing(before.benutzer, after.benutzer);
  if (b.length) deviations.push(`Users with ID ${b.slice(0, 5).join(', ')}${b.length > 5 ? ' …' : ''} no longer exist after the update`);
  const f = allowed.includes('companies') ? [] : missing(before.firmen, after.firmen);
  if (f.length) deviations.push(`Companies with ID ${f.slice(0, 5).join(', ')}${f.length > 5 ? ' …' : ''} no longer exist after the update`);
  return deviations;
}

/**
 * Fingerprint of chain and document archive per company over the entire content of the rows (not just the hash column):
 * count and md5 over the md5 of all rows. With a confirmed chain fault it replaces the check by
 * `archive.verify`, which reports only the first finding: any further change to chain or archive shows up here.
 */
/**
 * Columns over which the fingerprint is built: the content of the row without the PDF (`pdf_hash` instead) and without
 * columns added later. A migration that adds a column to a WORM table therefore does not change it; and there is
 * no need to read the PDFs.
 */
const FINGERPRINT_COLUMNS = {
  audit_chain: ['id', 'company_id', 'seq', 'event_type', 'entity', 'entity_id', 'user_id', 'message', 'payload', 'payload_hash', 'prev_hash', 'hash', 'occurred_at'],
  archive_documents: ['id', 'company_id', 'entity', 'entity_id', 'version', 'number', 'document_date', 'status', 'content', 'content_hash', 'pdf_hash', 'prev_hash', 'hash', 'archived_by', 'occurred_at'],
};
/** SQL expression that turns a row (alias `t`) into text over the fixed columns. */
const fingerprintRow = (table) => `concat_ws('|', ${FINGERPRINT_COLUMNS[/** @type {'audit_chain' | 'archive_documents'} */ (table)].map((c) => `COALESCE(t.${c}::text, '~')`).join(', ')})`;

async function chainFingerprint() {
  const chain = await db.all('SELECT company_id, COUNT(*)::int AS n FROM audit_chain GROUP BY company_id');
  const archiveRows = await db.all('SELECT company_id, COUNT(*)::int AS n FROM archive_documents GROUP BY company_id');
  /** @type {Record<string, { kette: [number, string], archiv: [number, string] }>} */
  const state = {};
  const line = async (table, order, id, n) => {
    const r = await db.get(
      `SELECT md5(COALESCE(string_agg(md5(${fingerprintRow(table)}), '' ORDER BY t.${order}), '')) AS h FROM (SELECT * FROM ${table} WHERE company_id=? ORDER BY ${order} LIMIT ?) t`, id, n);
    return /** @type {[number, string]} */ ([n, r ? r.h : '']);
  };
  for (const k of chain) state[k.company_id] = { kette: await line('audit_chain', 'seq', k.company_id, k.n), archiv: [0, ''] };
  for (const a of archiveRows) {
    state[a.company_id] = state[a.company_id] || { kette: [0, ''], archiv: [0, ''] };
    state[a.company_id].archiv = await line('archive_documents', 'id', a.company_id, a.n);
  }
  return state;
}

/**
 * With a confirmed fault `archive.verify` reports only the first finding: whatever was appended after the state from
 * before the update is therefore checked one by one (every previous hash must be the hash of the predecessor).
 */
async function appendedFindings(before) {
  const deviations = [];
  for (const [id, f] of Object.entries(before)) {
    for (const [kind, table, order] of [['kette', 'audit_chain', 'seq'], ['archiv', 'archive_documents', 'id']]) {
      const n = f[kind][0];
      const r = await db.all(
        `SELECT x.${order} AS pos FROM (SELECT ${order}, prev_hash, LAG(hash) OVER (ORDER BY ${order}) AS vorg, ROW_NUMBER() OVER (ORDER BY ${order}) AS rn FROM ${table} WHERE company_id=?) x WHERE x.rn > ? AND x.prev_hash IS DISTINCT FROM x.vorg`,
        Number(id), n);
      if (r.length) deviations.push(`Company ${id}: ${kind === 'kette' ? 'In the chain' : 'In the document archive'} an entry was appended after the state from before the update whose previous hash is wrong`);
    }
  }
  return deviations;
}

/**
 * Compares the state after the update with the fingerprint from before: appending is allowed, any change up to there is
 * not.
 */
async function fingerprintDeviations(before) {
  const deviations = [];
  for (const [id, f] of Object.entries(before)) {
    for (const [kind, table, order] of [['kette', 'audit_chain', 'seq'], ['archiv', 'archive_documents', 'id']]) {
      const [n, h] = f[kind];
      if (!n) continue;
      const r = await db.get(
        `SELECT md5(COALESCE(string_agg(md5(${fingerprintRow(table)}), '' ORDER BY t.${order}), '')) AS h, COUNT(*)::int AS n FROM (SELECT * FROM ${table} WHERE company_id=? ORDER BY ${order} LIMIT ?) t`, Number(id), n);
      if (!r || r.n < n || r.h !== h) deviations.push(`Company ${id}: ${kind === 'kette' ? 'The chain up to the state from before the update is no longer the same' : 'The document archive up to the state from before the update is no longer the same'} (at least one entry changed or removed)`);
    }
  }
  return deviations;
}

/** Summary for the output: "3 users, 1 company, 12 clients, 40 invoices". */
function recordCountText(b) {
  return COUNT_TABLES.filter(([t]) => t in b.zahlen && ['users', 'companies', 'clients', 'invoices'].includes(t))
    .map(([t, one, many]) => count(b.zahlen[t], one, many)).join(', ');
}

/**
 * Program version of this run: `BELEGBAUM_BUILD` (e.g. set in the Docker image) or the Git commit of the program
 * folder;
 * otherwise null. The log records it, so that after an abort it is clear which version to go back to.
 */
function programVersion() {
  if (process.env.BELEGBAUM_BUILD) return process.env.BELEGBAUM_BUILD.slice(0, 40);
  try {
    const dir = path.join(__dirname, '..');
    if (!fs.existsSync(path.join(dir, '.git'))) return null;
    return require('child_process').execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: dir, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Kinds of errors after which only the way back helps; they persist until the way back, even after later early aborts.
 */
const ROLLBACK_ONLY_KINDS = ['bestand', 'fingerabdruck', 'anker'];

/** Tables whose rows the given migrations may explicitly remove (`removes: ['clients']` in the migration). */
function declaredRemovals(ids) {
  return loadMigrations('').filter((m) => ids.includes(m.id)).flatMap((m) => (Array.isArray(m.removes) ? m.removes : []));
}

/**
 * Entries of the update run that is still open (newest first back to the last completed run): the first one that
 * changed the database carries the backup, seal and data counts from before the update.
 */
async function openRun() {
  const entries = await readUpdateLog(Number.MAX_SAFE_INTEGER); // up to the anchor, no matter how many runs lie in between
  const open = [];
  let first = null;
  for (const e of entries) {
    if (e.ok) break; // a completed run or a way back ends the open run
    open.push(e);
    // The anchor "begonnen" is in the log before the marker (seal, data counts, fingerprint, backup of the first run).
    // The latest anchor belongs to the open update; older ones belong to updates that were taken back – no matter how,
    // and
    // even if their end (e.g. a way back outside this program) is not in the log. Runs in between (early
    // aborts, unreachable database, resumptions) do not change that.
    if (e.ereignis === 'begonnen') {
      first = e;
      break;
    }
  }
  const migrations = [...new Set([...open].reverse().flatMap((e) => [...(e.migrationen || []), ...(e.ausstehend || [])]))];
  return { eintraege: open, erster: first, migrationen: migrations };
}

/**
 * The version a way back returns to: the last successful run with a different program version, otherwise the last
 * successful one.
 */
async function previousProgramVersion(current) {
  // Only real update runs count; a way-back entry carries the version that was taken back
  const ok = (await readUpdateLog(200)).filter((e) => e.ok && e.commit && e.schritt !== 'zurueck');
  const different = ok.find((e) => e.commit !== current);
  const e = different || ok[0];
  return e ? { commit: e.commit, version: e.version, at: e.at } : null;
}

/**
 * Read-only maintenance check. `ok` is true only if nothing is pending, nothing is unknown, all WORM
 * triggers are active and chain and archive of every company pass the (deep) check.
 */
async function check({ deep = true } = {}) {
  const schema = await schemaState();
  const worm = schema.neu ? [] : await wormState();
  const companies = schema.neu ? [] : await companyState({ deep });
  const findings = [];
  if (schema.neu) findings.push('The database is empty: no schema yet (npm run db:update creates it).');
  if (schema.unvollstaendig) findings.push(`The update of ${schema.unvollstaendig} is not complete (migrations begun, post-check not passed).`);
  if (schema.unbekannt.length) findings.push(`The database knows migrations that this program version does not know: ${schema.unbekannt.join(', ')}. The program is older than the database.`);
  if (!schema.neu && schema.ausstehend.length) findings.push(`${count(schema.ausstehend.length, 'migration', 'migrations')} pending: ${listShort(schema.ausstehend)}.`);
  for (const w of worm) if (!w.ok) findings.push(`Write protection (WORM) for ${w.tabelle}: trigger ${w.trigger} ${WORM_STATE_TEXT[w.zustand]}.`);
  for (const f of companies) if (!f.ok) findings.push(`Company ${f.id} (${f.name}): ${f.grund}.`);
  // If the last run of the open update found that only the way back helps, the check says so too
  const openKind = schema.unvollstaendig ? ((await openRun()).eintraege.find((e) => ROLLBACK_ONLY_KINDS.includes(e.art)) || {}).art || null : null;
  return { ok: findings.length === 0, version: pkg.version, tief: deep, schema, worm, firmen: companies, befunde: findings, offenerArt: openKind };
}

function updateLogFile() {
  return path.join(backup.backupDir(), 'update-log.jsonl');
}

/** Note in the log: a way back (backup restored) ends an open update; later runs start afresh. */
async function recordRollback({ sicherung: backupName, quelle: source = 'zurueck' }) {
  await writeUpdateLog({
    at: new Date().toISOString(), dauer_ms: 0, quelle: source, version: pkg.version, ok: true, schritt: 'zurueck',
    migrationen: [], ausstehend: [], sicherung: backupName, firmen: 0, veraendert: true, fehler: null, commit: programVersion(),
  });
}

async function writeUpdateLog(entry) {
  const file = updateLogFile();
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.appendFile(file, JSON.stringify(entry) + '\n', { mode: 0o600 });
}

/** Last entries of the update log, newest first. */
async function readUpdateLog(limit = 20) {
  let text;
  try {
    text = await fsp.readFile(updateLogFile(), 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return [];
    throw e;
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((z) => {
      try {
        return JSON.parse(z);
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean)
    .reverse()
    .slice(0, limit);
}

/** Understandable text for typical connection errors, otherwise null. */
function connectionErrorText(e) {
  if (/time zone .* not recognized/i.test(String(e && e.message))) return 'The time zone is unknown (BELEGBAUM_TIMEZONE, e.g. Europe/Berlin).';
  const code = e && /** @type {any} */ (e).code;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ETIMEDOUT') return 'The database is not reachable.';
  if (code === '28P01' || code === '28000') return 'The database rejected the sign-in (user or password).';
  if (code === '3D000') return 'The database does not exist (PGDATABASE).';
  if (/timeout exceeded when trying to connect/i.test(String(e && e.message))) return 'The database does not answer (timeout).';
  return null;
}

/** Error of the procedure: `schritt` says where it was, `veraendert` whether something had already been written. */
class UpdateError extends Error {
  /**
   * @param {string} message
   * @param {{ schritt: string, veraendert: boolean, details?: string[], art?: string }} info
   */
  constructor(message, { schritt: step, veraendert: changed, details = [], art: kind = step }) {
    super(message);
    this.schritt = step;
    this.veraendert = changed;
    this.details = details;
    /**
     * Kind of error for the hint "Weiter:" (verbindungen, unbekannt, worm, kette, sperre, unerreichbar, sicherung,
     * migration, nachpruefung …)
     */
    this.art = kind;
  }
}

/**
 * Runs the update. `report(step, text)` receives the progress (for the CLI).
 *
 * @param {{ report?: (step: string, text: string) => void, ignoreConnections?: boolean, ignoreTools?: boolean,
 *   alwaysBackup?: boolean, deep?: boolean, source?: 'befehl' | 'serverstart', knownFault?: string }} [opts]
 * @returns {Promise<{ ok: boolean, version: string, migrationen: string[], ausstehend: string[], sicherung:
 *   string|null,
 *           firmen: number, schritt: string, veraendert: boolean, fortsetzung?: boolean, unerreichbar?: boolean,
 *           art?: string, fehler?: string, details?: string[], commit?: string|null, vorherigerStand?: { commit:
 *           string, version: string, at: string }|null,
 *           siegel?: any[], bestand?: any, fingerabdruck?: any, bekannteStoerung?: any }>}
 */
async function update({ report = () => {}, ignoreConnections = false, ignoreTools = false, alwaysBackup = false, deep = true, source = 'befehl', knownFault = '' } = {}) {
  const start = new Date();
  /** @type {any} */
  const run = { ok: false, version: pkg.version, migrationen: [], ausstehend: [], sicherung: null, firmen: 0, schritt: 'vorpruefung', veraendert: false, commit: programVersion(), vorherigerStand: null };
  /** @type {import('pg').PoolClient | null} */
  let lock = null;
  let lockLost = false;
  const onLockError = () => { lockLost = true; };
  let locked = false;
  try {
    lock = await db.pool.connect();
    // If the connection breaks, the next call reports the error; without a listener the process would crash.
    // A lost session releases the lock: that is checked before the migrations.
    lock.on('error', onLockError);
    // The state of the marker is known before any further check: even an early abort (lock, foreign connection) then
    // knows
    // whether an aborted update has already changed the database, and writes that to the log
    const schema = await schemaState();
    run.ausstehend = schema.ausstehend;
    // An aborted update has already changed the database: every abort of this run then counts as "changed"
    const resuming = !!schema.unvollstaendig;
    run.veraendert = resuming;
    run.fortsetzung = resuming;
    // The open run (anchor in the log) is known beforehand too: the backup of the first run is the way back and
    // appears in every message, even on an early abort
    /** @type {any} */
    let open = null;
    if (resuming) {
      open = await openRun();
      if (open.erster && open.erster.sicherung) run.sicherung = open.erster.sicherung;
    }
    const r = await lock.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    locked = !!(r.rows[0] && r.rows[0].ok);
    if (!locked) throw new UpdateError('Another update is running on this database right now.', { schritt: 'vorpruefung', veraendert: resuming, art: 'sperre' });

    // 1. Pre-check – read-only
    const connections = await otherConnections();
    if (connections.count && !ignoreConnections) {
      throw new UpdateError(
        `${connectionsText(connections)}. Stop the server first.`,
        { schritt: 'vorpruefung', veraendert: resuming, art: 'verbindungen' }
      );
    }
    if (resuming) report('vorpruefung', `Resuming the incomplete update of ${schema.unvollstaendig} .`);
    if (schema.unbekannt.length) {
      throw new UpdateError(
        `The database is newer than this program (unknown migrations: ${schema.unbekannt.join(', ')}). Use the newer program version.`,
        { schritt: 'vorpruefung', veraendert: resuming, art: 'unbekannt' }
      );
    }
    /** @type {any[]} */
    let before = [];
    /** @type {any} */
    let countsBefore = null;
    /** @type {any} */
    let fingerprint = null;
    if (schema.neu) {
      report('vorpruefung', 'New, empty database: the schema is being created.');
    } else {
      const worm = await wormState();
      const missing = worm.filter((w) => !w.ok);
      if (missing.length) {
        throw new UpdateError('The write protection (WORM) of the chain of evidence is not fully active.', {
          schritt: 'vorpruefung',
          veraendert: resuming,
          art: 'worm',
          details: missing.map((w) => `${w.tabelle}: trigger ${w.trigger} ${w.zustand}`),
        });
      }
      countsBefore = await recordCounts();
      if (resuming) {
        // The resumption builds on the initial state that the first run wrote to the log before the marker
        // ("begonnen": seal, data counts, fingerprint, backup). If it is missing, the resumption cannot be checked:
        // only the way back.
        const first = open && open.erster;
        if (!first || !Array.isArray(first.siegel) || !first.bestand || !first.fingerabdruck) {
          throw new UpdateError('The initial state of the aborted update is missing in the update log. A resumption could not be checked; only the way back remains.', {
            schritt: 'vorpruefung', veraendert: true, art: 'anker', details: [`Log: ${updateLogFile()}`],
          });
        }
        const lost = recordDeviations(first.bestand, countsBefore, declaredRemovals([...schema.ausstehend, ...open.migrationen]));
        if (lost.length) {
          throw new UpdateError('Records have gone missing since the aborted update. The update is not resumed.', {
            schritt: 'vorpruefung', veraendert: true, art: 'bestand', details: lost,
          });
        }
        const deviations = await compareState(first.siegel);
        if (deviations.length) {
          // If only companies are missing, that is a loss of data, not a change of the chain; both: only the way back
          const onlyCompanies = deviations.every((a) => a.grund === COMPANY_MISSING);
          throw new UpdateError(onlyCompanies
            ? 'Records (companies) have gone missing since the aborted update. The update is not resumed.'
            : 'The chain of evidence has changed since the aborted update. The update is not resumed.', {
            schritt: 'vorpruefung',
            veraendert: true,
            art: onlyCompanies ? 'bestand' : 'fingerabdruck',
            details: deviations.map((x) => `Company ${x.firma} (${x.name}): ${x.grund}`),
          });
        }
        const changed = await fingerprintDeviations(first.fingerabdruck);
        if (changed.length) {
          throw new UpdateError('The chain or the document archive has changed since the aborted update. The update is not resumed.', {
            schritt: 'vorpruefung', veraendert: true, art: 'fingerabdruck', details: changed,
          });
        }
        report('vorpruefung', 'The initial state from before the aborted update still holds: chain, archive and records have not been changed since.');
        fingerprint = first.fingerabdruck;
        countsBefore = first.bestand;
      }
      before = await companyState({ deep });
      const broken = before.filter((f) => !f.ok);
      if (broken.length) {
        const justification = String(knownFault || '').trim();
        const details = broken.map((f) => `Company ${f.id} (${f.name}): ${f.grund}`);
        if (resuming) {
          // A fault that was not already known and confirmed at the beginning was caused by the update itself: only the
          // way back
          const known = (open && open.erster && open.erster.kette_befunde) || [];
          // An anchor without a deep check (--fast) cannot know findings of the deep check (PDF): the update is not
          // to blame
          const notChecked = (f) => open && open.erster && open.erster.tief === false && deep && /PDF/i.test(f.grund);
          const now = broken.filter((f) => !known.some((b) => b.id === f.id && sameReason(b.grund, f.grund)) && !notChecked(f));
          if (now.length) {
            throw new UpdateError('The chain of evidence was not faulty when the aborted update began; the update itself broke it. The update is not resumed.', {
              schritt: 'vorpruefung', veraendert: true, art: 'fingerabdruck', details: now.map((f) => `Company ${f.id} (${f.name}): ${f.grund}`),
            });
          }
        }
        // A known, clarified fault must not block the update forever – but only with a reason that is written to the
        // log and the chain, and only while nothing else changes (fingerprint). Nothing is ever repaired.
        if (!justification) {
          throw new UpdateError('The chain of evidence was already not intact before the update. The update does not change that.', {
            schritt: 'vorpruefung', veraendert: resuming, art: 'kette', details,
          });
        }
        if (justification.split(/\s+/).length < 4) {
          throw new UpdateError('The reason for the known chain fault is too short (at least four words: what is the cause, where is it documented).', {
            schritt: 'vorpruefung', veraendert: resuming, art: 'kette', details,
          });
        }
        run.bekannteStoerung = { begruendung: justification, befunde: broken.map((f) => ({ id: f.id, grund: f.grund })) };
        report('vorpruefung', `Chain not intact, but confirmed as known (${justification}): ${details.join('; ')}.`);
      }
      // Fingerprint over the entire content of chain and archive: the yardstick of the post-check (appending is
      // allowed,
      // otherwise nothing may change) and part of the initial state in the log
      if (!resuming && (schema.ausstehend.length || alwaysBackup)) fingerprint = await chainFingerprint();
      const links = before.reduce((s, f) => s + f.kette.anzahl, 0);
      const documents = before.reduce((s, f) => s + f.archiv.anzahl, 0);
      if (!run.bekannteStoerung) report('vorpruefung', `Chain intact: ${count(before.length, 'company', 'companies')}, ${count(links, 'chain link', 'chain links')}, ${count(documents, 'archive version', 'archive versions')}${deep ? ', deep check' : ''}.`);
    }
    run.firmen = before.length;
    run.siegel = before.map((f) => ({ id: f.id, name: f.name, kette: f.kette, archiv: f.archiv }));
    run.bestand = countsBefore;
    run.fingerabdruck = fingerprint || undefined;

    if (!schema.ausstehend.length && !alwaysBackup && !resuming) {
      run.ok = true;
      run.schritt = 'fertig';
      report('fertig', 'Nothing to do: all migrations have already been applied.');
      return run;
    }

    // 2. Backup – before any change
    run.schritt = 'sicherung';
    if (schema.neu) {
      report('sicherung', 'No backup needed: the database is empty.');
    } else if (resuming) {
      // A backup of the half-updated state does not help on the way back; the one from the first run is decisive
      report('sicherung', run.sicherung
        ? `Skipped: the backup of the aborted run is decisive (${run.sicherung}).`
        : 'Skipped: the backup of the aborted run is decisive (node scripts/maintenance.js log).');
    } else {
      // The backup is the way back: if it cannot be restored with the pg tools available, there is none.
      // Then nothing is migrated (except explicitly with --ignore-tools).
      const tools = await backup.toolsInfo().catch(() => null);
      if (tools && !tools.compatible && !ignoreTools) {
        throw new UpdateError(
          `The backup could not be restored: ${toolVersions(tools)} does not match the database server (major version ${tools.server_major}).`,
          { schritt: 'sicherung', veraendert: false, art: 'werkzeug' }
        );
      }
      try {
        const info = await backup.createBackup({ kind: 'update' });
        run.sicherung = info.name;
        // The backup is the way back: if pg_restore does not match the server, restoring in the interface fails
        const warning = tools && !tools.compatible
          ? ` – caution (--ignore-tools): ${toolVersions(tools)} does not match the server (major version ${tools.server_major}); restoring will probably fail.`
          : '';
        report('sicherung', `Backed up: ${info.name} (${Math.round(info.size / 1024)} KB)${warning}`);
      } catch (e) {
        throw new UpdateError(`Backup failed: ${/** @type {Error} */ (e).message}`, { schritt: 'sicherung', veraendert: false, art: 'sicherung' });
      }
    }

    if (lockLost) {
      throw new UpdateError('The connection that protects the update against a second update has broken. Nothing was migrated.', { schritt: 'sicherung', veraendert: resuming, art: 'sperre' });
    }

    // 3. Migrations – from the marker on the database counts as changed until the post-check has passed
    run.schritt = 'migration';
    if (schema.ausstehend.length) {
      if (!schema.neu && !resuming) {
        // The initial state goes into the log BEFORE the marker: if the process aborts after that (crash, SIGTERM), the
        // resumption can check against it. If writing fails, nothing has been changed yet.
        try {
          await writeUpdateLog({
            ereignis: 'begonnen', at: new Date().toISOString(), quelle: source, version: pkg.version, commit: run.commit, ausstehend: schema.ausstehend,
            sicherung: run.sicherung, siegel: run.siegel, bestand: countsBefore, fingerabdruck: fingerprint, tief: deep,
            kette_befunde: run.bekannteStoerung ? run.bekannteStoerung.befunde : undefined,
          });
        } catch (e) {
          throw new UpdateError(`The update log could not be written (${/** @type {Error} */ (e).message}); without the initial state the update does not begin.`, {
            schritt: 'migration', veraendert: false, art: 'protokoll',
          });
        }
      }
      run.veraendert = true;
      if (!schema.neu) await db.run('INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT (id) DO NOTHING', INCOMPLETE_MARKER);
      try {
        const res = await db.migrate({ logger: { log: () => {} } });
        run.migrationen = res.applied;
      } catch (e) {
        // Only if it is certain that no migration was applied does the run count as "not changed";
        // any uncertainty (e.g. a broken connection) stays "changed"
        let unchanged = false;
        try {
          const now = await schemaState();
          run.migrationen = schema.ausstehend.filter((id) => now.angewendet.includes(id));
          if (!run.migrationen.length && !resuming) {
            if (!schema.neu) await db.run('DELETE FROM schema_migrations WHERE id=?', INCOMPLETE_MARKER);
            unchanged = true;
          }
        } catch (_) {
          /* state unclear → changed */
        }
        throw new UpdateError(`Migration failed: ${/** @type {Error} */ (e).message}`, {
          schritt: 'migration',
          veraendert: !unchanged,
          art: 'migration',
          details: run.migrationen.length ? [`Already applied: ${run.migrationen.join(', ')}`] : [],
        });
      }
      report('migration', `${count(run.migrationen.length, 'migration', 'migrations')} applied: ${listShort(run.migrationen)}`);
    }

    if (!schema.ausstehend.length && resuming) report('migration', 'No migration pending any more (already applied in the aborted run).');

    // 4. Post-check
    run.schritt = 'nachpruefung';
    const schemaAfter = await schemaState();
    const worm = await wormState();
    const after = await companyState({ deep });
    const countsAfter = schema.neu ? null : await recordCounts();
    // A migration can explicitly declare that it removes rows of a core table (`removes: ['clients']`)
    const declared = declaredRemovals([...(open ? open.migrationen : []), ...(run.migrationen || [])]);
    const countDeviations = countsBefore && countsAfter ? recordDeviations(countsBefore, countsAfter, declared) : [];
    // "Company is missing" is a loss of data like the row counts that have dropped; the data check names the company
    // with its
    // ID, and an explicitly declared removal of companies (`removes: ['companies']`) is allowed
    const compared = (await compareState(before)).filter((a) => a.grund !== COMPANY_MISSING || !declared.includes('companies'));
    const companiesMissing = compared.filter((a) => a.grund === COMPANY_MISSING).length;
    const comparedDetails = compared.filter((a) => a.grund !== COMPANY_MISSING).map((a) => `Company ${a.firma} (${a.name}): ${a.grund}`);
    const details = [
      ...schemaAfter.ausstehend.map((id) => `Migration ${id} is still pending`),
      ...worm.filter((w) => !w.ok).map((w) => `${w.tabelle}: trigger ${w.trigger} ${w.zustand}`),
      // Only the unchanged fault confirmed beforehand is allowed; any other or new one is a finding
      ...after.filter((f) => !f.ok && !(run.bekannteStoerung && run.bekannteStoerung.befunde.some((b) => b.id === f.id && b.grund === f.grund)))
        .map((f) => `Company ${f.id} (${f.name}): ${f.grund}`),
      ...comparedDetails,
      // With a confirmed fault the fingerprint checks that nothing else in chain and archive was touched
      ...(fingerprint ? await fingerprintDeviations(fingerprint) : []),
      ...(fingerprint && run.bekannteStoerung ? await appendedFindings(fingerprint) : []),
      ...countDeviations,
    ];
    if (details.length) {
      // If only data is missing, resuming does not help: the output then offers only the way back
      // If chain or archive from before the update was touched, or data is missing, resuming does not help: only the
      // way back
      const fingerprintChanged = fingerprint ? details.filter((d) => /up to the state from before the update is no longer the same|appended after the state from before the update/.test(d)).length : 0;
      // If a company was in order before and no longer is now, the update broke it (also through a wrong link that was
      // appended): only the way back
      const newFault = after.some((f) => !f.ok && !(run.bekannteStoerung && run.bekannteStoerung.befunde.some((b) => b.id === f.id && b.grund === f.grund)));
      const onlyRecords = countDeviations.length + companiesMissing > 0 && details.length === countDeviations.length;
      throw new UpdateError('The post-check found deviations.', { schritt: 'nachpruefung', veraendert: run.veraendert, details, art: fingerprintChanged || newFault ? 'fingerabdruck' : onlyRecords ? 'bestand' : 'nachpruefung' });
    }
    report('nachpruefung', run.bekannteStoerung
      ? `Chain unchanged up to the update; the confirmed fault is still the same (not repaired), write protection active.`
      : `Chain unchanged and intact (${count(after.length, 'company', 'companies')}${deep ? ', deep check' : ''}), write protection active.`);
    if (countsAfter) report('nachpruefung', `Records kept: ${recordCountText(countsAfter)}.`);

    // 5. Proof in the chain of every company
    run.schritt = 'protokoll';
    if (run.migrationen.length || resuming) {
      const { log } = require('./utils');
      // On a resumption the migrations of the aborted runs count too
      const all = [...new Set([...(open ? open.migrationen : []), ...run.migrationen])];
      const commit = programVersion();
      const text = `Update auf Version ${pkg.version}${commit ? ` (Stand ${commit})` : ''}` + (resuming ? ` (Fortsetzung des Updates vom ${schema.unvollstaendig})` : '') +
        `: ${count(all.length, 'Migration', 'Migrationen')}${all.length ? ` (${all.join(', ')})` : ''}` +
        (run.sicherung ? `; Sicherung ${run.sicherung}` : '') +
        (run.bekannteStoerung ? `; trotz bekannter Kettenstörung (Begründung: ${run.bekannteStoerung.begruendung})` : '') +
        (deep ? '' : '; ohne PDF-Tiefenprüfung (--schnell)');
      for (const f of after) await log(f.id, null, 'system', null, 'update', text);
      if (after.length) report('protokoll', `Update recorded in the chain of every company (${count(after.length, 'new link', 'new links')} system.update).`);
    }
    // Only now is the update complete
    await db.run('DELETE FROM schema_migrations WHERE id=?', INCOMPLETE_MARKER);
    // Update backups are not collected forever: the latest ones stay (BELEGBAUM_BACKUP_KEEP_UPDATE, default 5)
    if (run.sicherung) {
      const removed = await backup.pruneUpdateBackups().catch(() => []);
      if (removed.length) report('protokoll', `${count(removed.length, 'older update backup', 'older update backups')} tidied up (the latest ones stay).`);
    }
    run.veraendert = run.migrationen.length > 0 || resuming;
    run.ok = true;
    run.schritt = 'fertig';
    return run;
  } catch (err) {
    // Any error before the database gave a first answer (also an unknown connection error such as SSL) means:
    // not reachable, state unknown
    const connectionError = !(err instanceof UpdateError) && !lock ? (connectionErrorText(err) || /** @type {Error} */ (err).message) : null;
    if (connectionError) run.unerreichbar = true;
    const e = err instanceof UpdateError ? err : new UpdateError(connectionError || /** @type {Error} */ (err).message, { schritt: run.schritt, veraendert: run.veraendert });
    run.fehler = e.message;
    run.art = connectionError ? 'unerreichbar' : e.art;
    run.details = e.details;
    run.veraendert = e.veraendert;
    run.schritt = e.schritt;
    if (run.veraendert) run.vorherigerStand = await previousProgramVersion(run.commit).catch(() => null);
    return run;
  } finally {
    if (lock) {
      if (locked) await lock.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
      // Close the connection instead of returning it to the pool: no listener is left behind, the session lock is
      // certainly gone
      lock.release(true);
    }
    // Every run is in the log – also "nothing to do" and aborts
    await writeUpdateLog({
      at: start.toISOString(),
      dauer_ms: Date.now() - start.getTime(),
      quelle: source,
      version: run.version,
      ok: run.ok,
      schritt: run.schritt,
      migrationen: run.migrationen,
      ausstehend: run.ausstehend,
      sicherung: run.sicherung,
      firmen: run.firmen,
      veraendert: run.veraendert,
      fehler: run.fehler || null,
      commit: run.commit,
      fortsetzung: run.fortsetzung || undefined,
      art: run.ok ? undefined : run.art,
      unerreichbar: run.unerreichbar || undefined,
      kette_bekannt: run.bekannteStoerung ? run.bekannteStoerung.begruendung : undefined,
      kette_befunde: run.bekannteStoerung ? run.bekannteStoerung.befunde : undefined,
    }).catch((e) => console.error(`Note: the update log could not be written (${e.message}).`));
  }
}

/**
 * Server start (`src/server.js`): if migrations are pending in an existing database, the same procedure runs as with
 * `npm run db:update` before the server accepts requests; if it fails, the server does not start. This way a start
 * after `git pull` or with a new image never migrates unchecked either. `db.init()` still creates an empty database
 * and leaves an up-to-date one alone, as before. Foreign connections are not checked here (further processes of the
 * same instance are allowed); the session lock prevents two simultaneous updates.
 * `BELEGBAUM_UPDATE_ON_START=0` switches this off (then `db.init()` migrates without a check, as before this
 * procedure).
 */
/**
 * @param {{ logger?: { log: (text: string) => void } }} [opts]
 * @returns {Promise<any>} result of `update()` or `{ skipped: true }`
 */
async function onStart({ logger = console } = {}) {
  const disabled = readEnv('BELEGBAUM_UPDATE_ON_START') === '0';
  // Even without the procedure the server does not start on a half-updated state: it would carry on unchecked after
  // that
  const schema = await schemaState().catch((e) => { if (disabled) return null; throw e; });
  if (!schema) return { skipped: true };
  if (schema.unvollstaendig) {
    const openAtStart = await openRun();
    const rollbackOnly = openAtStart.eintraege.some((e) => ROLLBACK_ONLY_KINDS.includes(e.art));
    if (rollbackOnly) {
      const file = (openAtStart.erster || {}).sicherung;
      throw new Error(
        `The update of ${schema.unvollstaendig} is not complete and cannot be resumed (records are missing, chain or archive were touched, or the initial state is missing); the server does not start. ` +
          (inContainer() ? `Way back: ${composeCommands(file).rollback}` : `Way back: stop the server, then node scripts/maintenance.js rollback ${file || '<backup from the log>'} --yes`) + ' (docs/betrieb.md "Updates").'
      );
    }
    throw new Error(
      `The update of ${schema.unvollstaendig} is not complete; the server does not start. ` +
        (inContainer()
          ? `Resume with ${composeCommands().resume}, or restore the backup from before the update: ${composeCommands(((await openRun()).erster || {}).sicherung).rollback} (docs/betrieb.md "Updates").`
          : 'Resume with npm run db:update, or restore the backup from before the update (docs/betrieb.md "Updates").')
    );
  }
  if (disabled || schema.neu || (!schema.ausstehend.length && !schema.unbekannt.length)) return { skipped: true };
  // Restart loop of a supervisor: do not repeat the same failed run on every start (every attempt would otherwise
  // create a new backup). An explicit `npm run db:update` tries again.
  const [last] = await readUpdateLog(1);
  if (last && !last.ok && last.quelle === 'serverstart' && last.version === pkg.version &&
      JSON.stringify(last.ausstehend || []) === JSON.stringify(schema.ausstehend)) {
    throw new Error(
      `The last update on start (${last.at}) failed (${last.schritt}): ${last.fehler}. ` +
        `No new attempt on start; clarify the finding, then run ${inContainer() ? composeCommands().resume : 'npm run db:update (or belegbaum-host update)'} .`
    );
  }
  logger.log(`  Update procedure: ${count(schema.ausstehend.length, 'migration', 'migrations')} pending …`);
  const r = await update({ ignoreConnections: true, source: 'serverstart', report: (_step, text) => logger.log(`  ✓ ${text}`) });
  if (!r.ok) {
    const e = new Error(
      `Update procedure aborted (${r.schritt}): ${r.fehler}` +
        ((r.details || []).length ? ` – ${r.details.join('; ')}` : '') +
        (r.veraendert
          ? `. The database was changed; restore the backup ${r.sicherung || '(none)'} , see docs/betrieb.md "Updates".`
          : '. The database is unchanged; start the previous program version and clarify the finding (npm run db:check).')
    );
    throw e;
  }
  return r;
}

module.exports = { INCOMPLETE_MARKER, recordCounts, recordCountText, recordDeviations, programVersion, openRun, inContainer, composeCommands, count, connectionsText, connectionErrorText, sameReason, reasonWithPlace, knownChainFindings, isKnownChainFinding, check, update, onStart, schemaState, wormState, WORM_STATE_TEXT, otherConnections, companyState, compareState, readUpdateLog, recordRollback, updateLogFile, LOCK_KEY };
