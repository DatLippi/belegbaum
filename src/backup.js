'use strict';

/**
 * Backup & restore (instance-wide, all tenants).
 *
 * A backup is a file `belegbaum-YYYYMMDD-HHMMSS-<kind>.tar.gz` with
 *  - `db.dump`       – pg_dump in the custom format (consistent snapshot)
 *  - `uploads/`      – copy of the attachments (BELEGBAUM_UPLOAD_DIR)
 *  - `manifest.json` – version, migrations, SHA-256 of the dump
 * Next to it lies `<name>.json` (manifest + size), so that the list works without unpacking.
 *
 * A restore always creates a safety backup first (`-pre-restore`), switches maintenance mode on, applies the dump in a
 * single transaction, catches up on migrations and records the event in the GoBD chain of every company and in
 * `restore-log.jsonl` (outside the database, survives every restore).
 *
 * External programs (pg_dump, pg_restore, tar) run via spawn with an argument array – without a shell; the database
 * password is only passed via PGPASSWORD, never via argv.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const db = require('./db');
const maintenance = require('./maintenance');
const monitoring = require('./monitoring');
const pkg = require('../package.json');

const FORMAT = 1;
const KINDS = ['manual', 'auto', 'pre-restore', 'update'];
const NAME_RE = /^belegbaum-\d{8}-\d{6}-(manual|auto|pre-restore|update)\.tar\.gz$/;
const RESTORE_LOG = 'restore-log.jsonl';

const { httpError } = require('./errorHandler');

/* ------------------------------------------------------------------ *
 * Configuration & pure helper functions (unit-testable)
 * ------------------------------------------------------------------ */

function backupDir() {
  return process.env.BELEGBAUM_BACKUP_DIR || path.join(__dirname, '..', 'data', 'backups');
}

/** Same path as in routes/attachments.js. */
function uploadDir() {
  return process.env.BELEGBAUM_UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads');
}


/** Major version of the database server (16, 17 …) or null. */
async function serverMajorVersion() {
  const row = await db.get('SHOW server_version_num');
  return row ? Math.floor(Number(row.server_version_num) / 10000) : null;
}

/**
 * The pg tool that matches the major version of the server. A dump can only be restored with a `pg_restore` of the same
 * major version (a newer one writes parameters that an older server does not know, e.g. `transaction_timeout`).
 * If the environment variable is set, it applies; otherwise the tool of the server's major version under
 * /usr/lib/postgresql/<N>/bin (Docker image: 16 and 17), otherwise the one on the PATH.
 */
async function pgTool(name, envName) {
  if (process.env[envName]) return process.env[envName];
  const major = await serverMajorVersion().catch(() => null);
  if (major) {
    const fullPath = `/usr/lib/postgresql/${major}/bin/${name}`;
    if (fs.existsSync(fullPath)) return fullPath;
  }
  return name;
}

/** Connection data as in db.js – as an environment for the pg tools. */
function pgEnv(base = process.env) {
  return {
    ...base,
    PGHOST: base.PGHOST || '127.0.0.1',
    PGPORT: String(base.PGPORT || 5432),
    PGUSER: base.PGUSER || 'belegbaum',
    PGPASSWORD: base.PGPASSWORD || 'belegbaum',
    PGDATABASE: base.PGDATABASE || 'belegbaum',
  };
}

function dumpArgs(file) {
  return ['--format=custom', '--no-owner', '--no-privileges', '--file', file];
}

/**
 * SQL that removes everything of our own in the current schema (tables, views, sequences; CASCADE). A restore with
 * `--clean` deletes only what is in the dump: a table that a later migration created and that points to `users` by
 * foreign key would block the deletion of `users`. That is why, on restore, this SQL runs in the same transaction
 * before
 * the dump (WORM triggers only block UPDATE/DELETE/TRUNCATE, not DROP).
 */
const EMPTY_SCHEMA_SQL = `SET client_min_messages = warning; -- no NOTICE lines (CASCADE) in the error text
DO $empty$
DECLARE r record;
BEGIN
  FOR r IN SELECT format('%I.%I', schemaname, matviewname) AS n FROM pg_matviews WHERE schemaname = current_schema() LOOP
    EXECUTE 'DROP MATERIALIZED VIEW IF EXISTS ' || r.n || ' CASCADE';
  END LOOP;
  FOR r IN SELECT format('%I.%I', schemaname, viewname) AS n FROM pg_views WHERE schemaname = current_schema() LOOP
    EXECUTE 'DROP VIEW IF EXISTS ' || r.n || ' CASCADE';
  END LOOP;
  FOR r IN SELECT format('%I.%I', schemaname, tablename) AS n FROM pg_tables WHERE schemaname = current_schema() LOOP
    EXECUTE 'DROP TABLE IF EXISTS ' || r.n || ' CASCADE';
  END LOOP;
  FOR r IN SELECT format('%I.%I', schemaname, sequencename) AS n FROM pg_sequences WHERE schemaname = current_schema() LOOP
    EXECUTE 'DROP SEQUENCE IF EXISTS ' || r.n || ' CASCADE';
  END LOOP;
END
$empty$;`;

/**
 * psql: empties the schema and applies the dump in ONE transaction (pg_restore generates the SQL, psql executes it).
 */
function psqlArgs() {
  return ['--no-psqlrc', '--quiet', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '--command', EMPTY_SCHEMA_SQL, '--file', '-'];
}

/** Have the SQL of the dump printed (no --single-transaction/--dbname: psql takes care of that). */
function restoreSqlArgs(file) {
  return ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--file', '-', file];
}

const RESTORE_ERROR = 'Restoring failed. The database is unchanged (the restore runs in one transaction). Details are in the instance error log.';

/**
 * pg_restore (SQL to stdout) → psql (empty the schema + apply the SQL) in one transaction.
 * If pg_restore aborts, psql is terminated without its input stream ending: psql would read the end of the stream as a
 * complete script and commit the transaction; this way it is rolled back.
 */
async function restoreInOneTransaction(dumpFile, env) {
  const restoreCmd = await pgTool('pg_restore', 'BELEGBAUM_PG_RESTORE');
  const psqlCmd = await pgTool('psql', 'BELEGBAUM_PSQL');
  return new Promise(/** @param {(v?: void) => void} resolve @param {(e: Error) => void} reject */ (resolve, reject) => {
    const rs = spawn(restoreCmd, restoreSqlArgs(dumpFile), { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const ps = spawn(psqlCmd, psqlArgs(), { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let rsErr = '';
    let psErr = '';
    let rsCode = null;
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      if (err) { rs.kill('SIGKILL'); ps.kill('SIGKILL'); return reject(err); }
      resolve();
    };
    rs.stderr.on('data', (d) => (rsErr += d));
    ps.stderr.on('data', (d) => (psErr += d));
    ps.stdout.resume();
    rs.stdout.pipe(ps.stdin, { end: false });
    ps.stdin.on('error', () => {}); // psql aborts on an error: EPIPE is then the consequence, not the cause
    rs.on('error', (e) => finish(new Error(`${restoreCmd} is not executable: ${e.message}`)));
    ps.on('error', (e) => finish(new Error(`${psqlCmd} is not executable: ${e.message}`)));
    rs.on('close', (c) => {
      rsCode = c;
      if (c !== 0) return finish(new Error(`pg_restore failed (code ${c}): ${rsErr.trim().slice(-800)}`));
      ps.stdin.end(); // only now is the script complete
    });
    ps.on('close', (c) => {
      if (c !== 0) return finish(new Error(`psql failed (code ${c}): ${psErr.trim().slice(-800)}`));
      if (rsCode === null) return finish(new Error('psql ended before pg_restore had finished'));
      finish();
    });
  });
}

function isValidName(name) {
  return typeof name === 'string' && NAME_RE.test(name);
}

function kindOf(name) {
  const m = NAME_RE.exec(name);
  return m ? m[1] : null;
}

function sidecarName(name) {
  return name.replace(/\.tar\.gz$/, '.json');
}

/** `belegbaum-20260928-164500-manual.tar.gz` (UTC). */
function buildName(kind, date = new Date()) {
  const iso = date.toISOString(); // 2026-09-28T16:45:00.000Z
  const stamp = iso.slice(0, 10).replace(/-/g, '') + '-' + iso.slice(11, 19).replace(/:/g, '');
  return `belegbaum-${stamp}-${kind}.tar.gz`;
}

/** File name in the archive below uploads/: flat, without path parts. */
function isFlatName(n) {
  return !!n && n !== '.' && n !== '..' && !/[/\\\0]/.test(n);
}

/**
 * Checks the table of contents of an archive. `names` comes from `tar -tzf`,
 * `types` from the first column of `tar -tvzf` (same order).
 * Allowed: manifest.json, db.dump, uploads/ and flat files in it – only regular
 * files and directories (no symlinks/hard links/devices).
 */
function validateListing(names, types) {
  if (!names.length || names.length !== types.length) return { ok: false, reason: 'The table of contents of the archive cannot be read' };
  let hasManifest = false;
  let hasDump = false;
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i].replace(/^\.\//, '');
    const type = types[i];
    if (type !== '-' && type !== 'd') return { ok: false, reason: `Entry type not allowed in the archive: ${names[i]}` };
    if (name === 'manifest.json' && type === '-') hasManifest = true;
    else if (name === 'db.dump' && type === '-') hasDump = true;
    else if ((name === 'uploads' || name === 'uploads/') && type === 'd') continue;
    else if (name.startsWith('uploads/') && type === '-' && isFlatName(name.slice(8))) continue;
    else if (name === '' && type === 'd') continue;
    else return { ok: false, reason: `Entry not allowed in the archive: ${names[i]}` };
  }
  if (!hasManifest || !hasDump) return { ok: false, reason: 'The archive contains no manifest.json or db.dump' };
  return { ok: true };
}

/** Checks the manifest against the known migrations of this version. */
function checkManifest(manifest, knownMigrations) {
  if (!manifest || typeof manifest !== 'object') return { ok: false, status: 400, reason: 'Manifest is missing or invalid' };
  if (manifest.format !== FORMAT) return { ok: false, status: 400, reason: `Unsupported backup format (${manifest.format})` };
  if (!Array.isArray(manifest.migrations) || typeof manifest.db_sha256 !== 'string') {
    return { ok: false, status: 400, reason: 'Manifest is incomplete' };
  }
  // Markers such as "~update-unvollstaendig" (src/updateProcedure.js) are not migrations
  const unknown = manifest.migrations.filter((id) => !String(id).startsWith('~') && !knownMigrations.includes(id));
  if (unknown.length) {
    return { ok: false, status: 409, reason: `The backup comes from a newer version (unknown migrations: ${unknown.join(', ')})` };
  }
  return { ok: true };
}

/** Major version from `pg_dump (PostgreSQL) 16.15 …`. */
function parseToolMajor(versionOutput) {
  const m = /(\d+)(?:\.(\d+))?/.exec(String(versionOutput || ''));
  return m ? Number(m[1]) : null;
}

/* ------------------------------------------------------------------ *
 * Processes & files
 * ------------------------------------------------------------------ */

/** @param {string} cmd @param {string[]} args @param {{ env?: NodeJS.ProcessEnv }} [opts] */
function runTool(cmd, args, { env = pgEnv() } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => reject(httpError(500, `${cmd} is not executable: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) return resolve({ stdout, stderr });
      reject(httpError(500, `${path.basename(cmd)} failed (code ${code}): ${stderr.trim().slice(-800)}`));
    });
  });
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Copies all regular files (flat) from `from` to `to`; returns the number. */
async function copyFlatFiles(from, to) {
  await fsp.mkdir(to, { recursive: true });
  if (!fs.existsSync(from)) return 0;
  let n = 0;
  for (const entry of await fsp.readdir(from, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    await fsp.copyFile(path.join(from, entry.name), path.join(to, entry.name));
    n += 1;
  }
  return n;
}

async function ensureDir() {
  const dir = backupDir();
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

function knownMigrationIds() {
  return require('./migrations')
    .loadMigrations('')
    .map((m) => m.id);
}

/* ------------------------------------------------------------------ *
 * Lock: only ever one backup or restore at a time
 * ------------------------------------------------------------------ */

let busy = false;
async function withLock(fn) {
  if (busy) throw httpError(409, 'A backup or restore is already running.');
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}

/* ------------------------------------------------------------------ *
 * Backup
 * ------------------------------------------------------------------ */

async function createBackupRaw({ kind, userId }) {
  const dir = await ensureDir();
  let date = new Date();
  while (fs.existsSync(path.join(dir, buildName(kind, date)))) date = new Date(date.getTime() + 1000);
  const name = buildName(kind, date);
  const staging = await fsp.mkdtemp(path.join(dir, '.staging-'));
  const target = path.join(dir, name);
  try {
    const env = pgEnv();
    const dumpFile = path.join(staging, 'db.dump');
    // Chain state and dump from the same snapshot: this way the state in the manifest matches the dump exactly
    // (the restore uses it to measure how many chain links would be missing afterwards)
    const state = await db.pool.connect();
    let chain = [];
    let userIds = [];
    try {
      await state.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // The connection only holds the snapshot and rests while pg_dump runs; with large databases that takes longer
      // than the
      // idle limit of the pool (60 s) – otherwise the backup aborts with "idle-in-transaction timeout"
      await state.query('SET LOCAL idle_in_transaction_session_timeout = 0');
      const snap = (await state.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
      chain = (await state.query(
        `SELECT c.id AS company_id,
                (SELECT COUNT(*) FROM audit_chain a WHERE a.company_id = c.id)::int AS chain_links,
                (SELECT a.hash FROM audit_chain a WHERE a.company_id = c.id ORDER BY a.seq DESC LIMIT 1) AS chain_last_hash,
                (SELECT COUNT(*) FROM archive_documents d WHERE d.company_id = c.id)::int AS archive_versions,
                (SELECT d.hash FROM archive_documents d WHERE d.company_id = c.id ORDER BY d.id DESC LIMIT 1) AS archive_last_hash
           FROM companies c ORDER BY c.id`
      )).rows;
      userIds = (await state.query('SELECT id FROM users ORDER BY id')).rows.map((r) => r.id);
      await runTool(await pgTool('pg_dump', 'BELEGBAUM_PG_DUMP'), [...dumpArgs(dumpFile), `--snapshot=${snap}`], { env });
      await state.query('COMMIT');
    } catch (e) {
      await state.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      state.release();
    }
    const uploadsCount = await copyFlatFiles(uploadDir(), path.join(staging, 'uploads'));
    const [version, migrations, companies] = await Promise.all([
      db.get('SHOW server_version'),
      db.all('SELECT id FROM schema_migrations ORDER BY id'),
      db.get('SELECT COUNT(*) AS n FROM companies'),
    ]);
    const manifest = {
      format: FORMAT,
      app_version: pkg.version,
      created_at: new Date().toISOString(),
      created_by: userId || null,
      kind,
      db_name: env.PGDATABASE,
      server_version: version ? version.server_version : '',
      migrations: migrations.map((m) => m.id),
      db_sha256: await sha256File(dumpFile),
      uploads_count: uploadsCount,
      companies_count: companies ? companies.n : 0,
      chain,
      user_ids: userIds,
    };
    await fsp.writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));
    const part = target + '.part';
    await runTool('tar', ['-czf', part, '-C', staging, 'manifest.json', 'db.dump', 'uploads'], { env: process.env });
    // Backups contain all tenant data and secrets → readable only by the service user
    await fsp.chmod(part, 0o600);
    await fsp.rename(part, target);
    const info = { ...manifest, name, size: (await fsp.stat(target)).size };
    await fsp.writeFile(path.join(dir, sidecarName(name)), JSON.stringify(info, null, 2), { mode: 0o600 });
    return info;
  } catch (e) {
    await fsp.rm(target + '.part', { force: true });
    throw e;
  } finally {
    await fsp.rm(staging, { recursive: true, force: true });
  }
}

/** Creates a backup (`manual`, `auto` or `update` – the latter is created by `src/updateProcedure.js` before migrations). */
async function createBackup({ kind = 'manual', userId = null } = {}) {
  if (!KINDS.includes(kind) || kind === 'pre-restore') throw httpError(400, 'Unknown backup type.');
  return withLock(() => createBackupTracked({ kind, userId }));
}

/** Create a backup and record success/failure in monitoring. */
async function createBackupTracked(opts) {
  try {
    const info = await createBackupRaw(opts);
    monitoring.recordBackup(true);
    return info;
  } catch (e) {
    if (e.status !== 409) {
      monitoring.recordBackup(false, e);
      monitoring.captureError(e, { source: 'backup' });
    }
    throw e;
  }
}

/** All backups, newest first. */
async function listBackups() {
  const dir = await ensureDir();
  const names = (await fsp.readdir(dir)).filter(isValidName).sort().reverse();
  const list = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const stat = await fsp.stat(file);
    let meta;
    try {
      meta = JSON.parse(await fsp.readFile(path.join(dir, sidecarName(name)), 'utf8'));
    } catch {
      meta = { created_at: stat.mtime.toISOString() }; // e.g. copied in by hand
    }
    const kind = kindOf(name);
    list.push({ ...meta, name, kind, size: stat.size, deletable: kind !== 'pre-restore' });
  }
  return list;
}

/** Absolute path of an existing backup (400 for an invalid name, 404 if it is not there). */
function backupPath(name) {
  if (!isValidName(name)) throw httpError(400, 'Invalid backup name.');
  const file = path.join(backupDir(), name);
  if (!fs.existsSync(file)) throw httpError(404, 'Backup not found.');
  return file;
}

async function deleteBackup(name) {
  const file = backupPath(name);
  if (kindOf(name) === 'pre-restore') {
    throw httpError(409, 'Safety backups taken before a restore cannot be deleted.');
  }
  await fsp.rm(file, { force: true });
  await fsp.rm(path.join(backupDir(), sidecarName(name)), { force: true });
}

/** Deletes automatic backups beyond `keep` (manual/pre-restore ones stay). */
async function pruneAutoBackups(keep = Number(process.env.BELEGBAUM_BACKUP_KEEP || 14)) {
  const autos = (await listBackups()).filter((b) => b.kind === 'auto');
  const remove = autos.slice(Math.max(0, keep));
  for (const b of remove) await deleteBackup(b.name);
  return remove.map((b) => b.name);
}

/**
 * Tidies up update backups: the latest `keep` stay (BELEGBAUM_BACKUP_KEEP_UPDATE, default 5). An update that is still
 * open (marker set) always keeps its backup; it is the way back.
 * @param {number} [keep]
 * @returns {Promise<string[]>} names of the deleted backups
 */
async function pruneUpdateBackups(keep = Number(process.env.BELEGBAUM_BACKUP_KEEP_UPDATE || 5)) {
  const marker = await db.get("SELECT 1 AS da FROM schema_migrations WHERE id LIKE '~%'").catch(() => null);
  if (marker) return [];
  const all = (await listBackups()).filter((b) => b.kind === 'update');
  const removed = all.slice(Math.max(1, keep));
  for (const b of removed) await deleteBackup(b.name);
  return removed.map((b) => b.name);
}

/** Versions of pg_dump and server – the major versions must match (see pgTool). */
async function toolsInfo() {
  let dumpVersion = null;
  try {
    dumpVersion = (await runTool(await pgTool('pg_dump', 'BELEGBAUM_PG_DUMP'), ['--version'])).stdout.trim();
  } catch {
    /* tool is missing – reported as incompatible below */
  }
  let restoreVersion = null;
  try {
    restoreVersion = (await runTool(await pgTool('pg_restore', 'BELEGBAUM_PG_RESTORE'), ['--version'])).stdout.trim();
  } catch {
    /* tool is missing – counts as incompatible below */
  }
  let psqlVersion = null;
  try {
    psqlVersion = (await runTool(await pgTool('psql', 'BELEGBAUM_PSQL'), ['--version'])).stdout.trim();
  } catch {
    /* psql is missing: restoring does not work (restoreInOneTransaction) */
  }
  const serverMajor = await serverMajorVersion();
  const dumpMajor = parseToolMajor(dumpVersion);
  const restoreMajor = parseToolMajor(restoreVersion);
  return {
    pg_dump_version: dumpVersion,
    pg_restore_version: restoreVersion,
    psql_version: psqlVersion,
    server_major: serverMajor,
    // Both tools must match the server's major version: one makes the backup, the other is the way back
    compatible: serverMajor !== null && dumpMajor === serverMajor && restoreMajor === serverMajor && psqlVersion !== null,
  };
}

/* ------------------------------------------------------------------ *
 * Restore
 * ------------------------------------------------------------------ */

/** Checks the archive, unpacks it to `staging` and returns the manifest. */
async function extractAndValidate(archivePath, staging) {
  let names;
  let types;
  try {
    names = (await runTool('tar', ['-tzf', archivePath], { env: process.env })).stdout.split('\n').filter(Boolean);
    const verbose = (await runTool('tar', ['-tvzf', archivePath], { env: process.env })).stdout.split('\n').filter(Boolean);
    types = verbose.map((l) => l[0]);
    // Limit unpacked size and count in advance (otherwise a decompression bomb fills the disk)
    const total = verbose.reduce((sum, l) => sum + (Number(l.trim().split(/\s+/)[2]) || 0), 0);
    const maxBytes = Number(process.env.BELEGBAUM_RESTORE_MAX_BYTES || 20 * 1024 ** 3);
    if (verbose.length > 200000 || total > maxBytes) throw Object.assign(new Error('too large'), { tooLarge: true });
  } catch (e) {
    if (e && e.tooLarge) throw httpError(400, 'The backup is too large when unpacked or contains too many files.');
    throw httpError(400, 'The file is not a valid Belegbaum backup (tar.gz).');
  }
  const listing = validateListing(names, types);
  if (!listing.ok) throw httpError(400, listing.reason);
  await runTool('tar', ['-xzf', archivePath, '-C', staging, '--no-same-owner', '--no-same-permissions'], { env: process.env });
  let manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(path.join(staging, 'manifest.json'), 'utf8'));
  } catch {
    throw httpError(400, 'Manifest is not readable.');
  }
  const check = checkManifest(manifest, knownMigrationIds());
  if (!check.ok) throw httpError(check.status, check.reason);
  if ((await sha256File(path.join(staging, 'db.dump'))) !== manifest.db_sha256) {
    throw httpError(400, 'Checksum of the database dump does not match – backup is damaged or altered.');
  }
  return manifest;
}

/**
 * Read the manifest of a backup without unpacking the archive (for display only; extractAndValidate does the check).
 */
async function readManifest(archivePath) {
  try {
    return JSON.parse((await runTool('tar', ['-xzOf', archivePath, 'manifest.json'], { env: process.env })).stdout);
  } catch {
    throw httpError(400, 'The backup manifest cannot be read.');
  }
}

/**
 * What restoring the backup would lose: chain links and archive versions that are in the database now and did not exist
 * in the state of the backup (also whole companies), and users who were only created after the backup. If the chain
 * differs from that of the backup (different last hash at the position of the backup, for instance after an earlier way
 * back), the number is an upper limit (`abweichend`). `null` if the backup carries no chain state (older backups).
 * The present state remains only in the "pre-restore" backup.
 * @returns {Promise<{ firmen: { company_id: number, name: string, chain_links: number, archive_versions: number,
 *   abweichend: boolean }[], benutzer: { id: number, email: string }[] } | null>}
 */
async function lossesAgainst(manifest) {
  if (!manifest || !Array.isArray(manifest.chain)) return null;
  const old = new Map(manifest.chain.map((c) => [Number(c.company_id), c]));
  const now = await db.all(
    `SELECT c.id AS company_id, c.name,
            (SELECT COUNT(*) FROM audit_chain a WHERE a.company_id = c.id)::int AS chain_links,
            (SELECT COUNT(*) FROM archive_documents d WHERE d.company_id = c.id)::int AS archive_versions
       FROM companies c ORDER BY c.id`
  );
  /** Loss of one series (chain or archive): the count and, if known, check the hash of the last entry of the backup. */
  const series = async (table, order, company, current, before, hashBefore) => {
    if (!before) return { removed: current, abweichend: false };
    // Shorter than the backup: the present chain is not its continuation (for instance after an earlier way back); how
    // much
    // of it is in the backup cannot be said without its list of hashes → upper limit
    if (current < before) return { removed: current, abweichend: true };
    if (hashBefore) {
      const g = await db.get(`SELECT hash FROM ${table} WHERE company_id=? ORDER BY ${order} OFFSET ? LIMIT 1`, company, before - 1);
      if (!g || g.hash !== hashBefore) return { removed: current, abweichend: true };
    }
    return { removed: Math.max(0, current - before), abweichend: false };
  };
  const companies = [];
  for (const f of now) {
    const a = old.get(Number(f.company_id));
    const k = await series('audit_chain', 'seq', f.company_id, f.chain_links, a ? Number(a.chain_links) : 0, a && a.chain_last_hash);
    const v = await series('archive_documents', 'id', f.company_id, f.archive_versions, a ? Number(a.archive_versions) : 0, a && a.archive_last_hash);
    if (k.removed > 0 || v.removed > 0) companies.push({ company_id: f.company_id, name: f.name, chain_links: k.removed, archive_versions: v.removed, abweichend: k.abweichend || v.abweichend });
  }
  let users = [];
  if (Array.isArray(manifest.user_ids)) {
    const known = new Set(manifest.user_ids.map(Number));
    users = (await db.all('SELECT id, email FROM users ORDER BY id')).filter((u) => !known.has(Number(u.id)));
  }
  return { firmen: companies, benutzer: users };
}

/** Is nothing lost? (`null` = unknown does not count as "nothing".) */
function noLosses(v) {
  return !!v && v.firmen.length === 0 && v.benutzer.length === 0;
}

const LOSS_TEXTS = {
  en: {
    links: (n) => `${n} chain link${n === 1 ? '' : 's'}`,
    versions: (n) => `${n} archive version${n === 1 ? '' : 's'}`,
    company: (id, name, parts) => `Company ${id} (${name}): ${parts.join(' and ')}`,
    differs: ' (the chain differs from the backup; the number is an upper limit)',
    users: (n, names) => `${n} user${n === 1 ? '' : 's'} created after the backup (${names})`,
  },
  de: {
    links: (n) => `${n} Kettenglied${n === 1 ? '' : 'er'}`,
    versions: (n) => `${n} Archivversion${n === 1 ? '' : 'en'}`,
    company: (id, name, parts) => `Firma ${id} (${name}): ${parts.join(' und ')}`,
    differs: ' (die Kette weicht von der Sicherung ab; die Zahl ist eine Obergrenze)',
    users: (n, names) => `${n} Benutzer, die nach der Sicherung angelegt wurden (${names})`,
  },
};

/** Losses as sentences: English for the output, German for the chain link (chain texts are German). */
function lossText(v, language = 'en') {
  const t = LOSS_TEXTS[language];
  const rows = v.firmen.map((f) => {
    const parts = [];
    if (f.chain_links) parts.push(t.links(f.chain_links));
    if (f.archive_versions) parts.push(t.versions(f.archive_versions));
    return t.company(f.company_id, f.name, parts) + (f.abweichend ? t.differs : '');
  });
  if (v.benutzer.length) {
    const names = v.benutzer.slice(0, 5).map((u) => u.email).join(', ') + (v.benutzer.length > 5 ? ' …' : '');
    rows.push(t.users(v.benutzer.length, names));
  }
  return rows;
}

async function waitForScheduler(timeoutMs = 60000) {
  const scheduler = require('./scheduler');
  const deadline = Date.now() + timeoutMs;
  while (scheduler.isRunning() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
}

async function appendRestoreLog(entry) {
  const dir = await ensureDir();
  await fsp.appendFile(path.join(dir, RESTORE_LOG), JSON.stringify(entry) + '\n');
}

/** Restore history, newest first. */
async function readRestoreLog(limit = 50) {
  const file = path.join(backupDir(), RESTORE_LOG);
  if (!fs.existsSync(file)) return [];
  const lines = (await fsp.readFile(file, 'utf8')).split('\n').filter(Boolean);
  const entries = [];
  for (const line of lines.slice(-limit).reverse()) {
    try {
      entries.push(JSON.parse(line));
    } catch {
      /* skip a broken line */
    }
  }
  return entries;
}

/** Ends all open one-time links, invitations and requests. Without migrations (rollback) a table may not exist yet. */
async function endOneTimeLinks() {
  for (const [table, sql] of [
    ['user_tokens', 'UPDATE user_tokens SET used_at = now() WHERE used_at IS NULL'],
    ['portal_login_tokens', 'UPDATE portal_login_tokens SET used_at = now() WHERE used_at IS NULL'],
    ['company_invites', 'DELETE FROM company_invites WHERE accepted_at IS NULL'],
    ['passkey_challenges', 'DELETE FROM passkey_challenges'],
  ]) {
    if ((await db.get('SELECT to_regclass(?) IS NOT NULL AS found', table)).found) await db.run(sql);
  }
}

/**
 * Restores the entire instance from an archive.
 * `migrate: false` (only `scripts/maintenance.js rollback`): leave the state of the backup as it is – the way back to the
 * previous program version must not migrate to the new state again.
 * @param {{ archivePath: string, label: string, userId?: number|null, migrate?: boolean }} opts
 */
async function restoreBackup({ archivePath, label, userId = null, migrate = true }) {
  return withLock(async () => {
    const { log } = require('./utils');
    const archive = require('./archive');
    const started = Date.now();
    const entry = { at: new Date().toISOString(), user_id: userId, backup: label, pre_restore_backup: null, ok: false };
    const dir = await ensureDir();
    const staging = await fsp.mkdtemp(path.join(dir, '.restore-'));
    let entered = false;
    let preName = null;
    let applied = false; // from here on the database has changed; before that an abort has no consequences (one transaction)
    try {
      const manifest = await extractAndValidate(archivePath, staging);
      // First switch to maintenance mode, then count losses and back up the present state: this way the backup and the
      // number
      // of losses contain everything confirmed before maintenance mode, and nothing more is added
      maintenance.enter('restore');
      entered = true;
      await maintenance.waitForIdle({ exclude: 1 });
      await waitForScheduler();
      const losses = await lossesAgainst(manifest);
      const pre = await createBackupTracked({ kind: 'pre-restore', userId });
      entry.pre_restore_backup = pre.name;
      preName = pre.name;

      const env = pgEnv();
      try {
        await restoreInOneTransaction(path.join(staging, 'db.dump'), env);
      } catch (e) {
        // Raw text (pg_restore/psql) only to the error log; interface and API get a sentence people can understand
        throw Object.assign(httpError(500, RESTORE_ERROR), { raw: e.message });
      }
      applied = true;
      const migrated = migrate ? ((await db.migrate()) || {}).applied || [] : [];
      // A restore resets rows and deletion notes without creating any itself: apps must load everything again.
      await require('./sync').markReset(`backup_restored:${label}`);
      // After the restore, sessions that were valid at the time of the backup are valid again (passwords, removed
      // members,
      // portal clients) → end all sessions; everyone signs in again with the state of the backup.
      await db.run('UPDATE users SET token_version = token_version + 1');
      await db.run('UPDATE clients SET portal_token_version = portal_token_version + 1');
      // The same goes for one-time links that were used or revoked after the backup
      await endOneTimeLinks();
      const uploads = await copyFlatFiles(path.join(staging, 'uploads'), uploadDir());

      // Document the restore itself in the GoBD chain of every company and verify the chain.
      const actor = userId ? await db.get('SELECT id FROM users WHERE id=?', userId) : null;
      const message = `Datensicherung ${label} (Stand ${manifest.created_at}) wiederhergestellt; vorheriger Zustand gesichert in ${pre.name}` +
        (migrated.length ? `; danach migriert: ${migrated.join(', ')}` : '') +
        (losses && !noLosses(losses) ? `; nicht in der Sicherung, nur in ${pre.name}: ${lossText(losses, 'de').join('; ')}` : '');
      const verify = [];
      for (const c of await db.all('SELECT id FROM companies ORDER BY id')) {
        await log(c.id, actor ? actor.id : null, 'system', null, 'backup_restored', message);
        const v = await archive.verify(c.id);
        verify.push({ company_id: c.id, ok: v.ok });
      }
      // The log of the update runs records that this state was restored (ends an open update)
      await require('./updateProcedure').recordRollback({ sicherung: label, quelle: migrate ? 'wiederherstellen' : 'zurueck' })
        .catch((e) => console.error(`Note: the update log could not be written (${e.message}).`));
      Object.assign(entry, { ok: true, backup_created_at: manifest.created_at, uploads_restored: uploads, verify });
      return {
        restored: label,
        backup_created_at: manifest.created_at,
        pre_restore_backup: pre.name,
        migrated: migrated,
        lost: losses,
        verify,
        relogin: true,
      };
    } catch (e) {
      entry.error = e.message;
      e.veraendert = applied;
      // Nothing was applied (one transaction, rolled back): the backup of the unchanged state is superfluous
      if (!applied && preName) {
        await fsp.rm(path.join(dir, preName), { force: true }).catch(() => {});
        await fsp.rm(path.join(dir, sidecarName(preName)), { force: true }).catch(() => {});
        entry.pre_restore_backup = null;
      }
      if (!e.status || e.status >= 500) monitoring.captureError(e.raw ? Object.assign(new Error(e.raw), { status: e.status }) : e, { source: 'restore' });
      throw e;
    } finally {
      if (entered) maintenance.leave();
      entry.duration_ms = Date.now() - started;
      await appendRestoreLog(entry).catch((e) => console.error('Restore log not writable:', e.message));
      await fsp.rm(staging, { recursive: true, force: true });
    }
  });
}

module.exports = {
  // operation
  createBackup,
  listBackups,
  backupPath,
  deleteBackup,
  pruneAutoBackups,
  restoreBackup,
  pruneUpdateBackups,
  readManifest,
  lossesAgainst,
  lossText,
  noLosses,
  readRestoreLog,
  toolsInfo,
  backupDir,
  uploadDir,
  // pure functions (tests)
  pgEnv,
  dumpArgs,
  psqlArgs,
  restoreSqlArgs,
  buildName,
  isValidName,
  kindOf,
  validateListing,
  checkManifest,
  parseToolMajor,
};
