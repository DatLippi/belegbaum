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
    const pfad = `/usr/lib/postgresql/${major}/bin/${name}`;
    if (fs.existsSync(pfad)) return pfad;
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
const SCHEMA_LEEREN_SQL = `SET client_min_messages = warning; -- keine NOTICE-Zeilen (CASCADE) im Fehlertext
DO $leeren$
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
$leeren$;`;

/**
 * psql: empties the schema and applies the dump in ONE transaction (pg_restore generates the SQL, psql executes it).
 */
function psqlArgs() {
  return ['--no-psqlrc', '--quiet', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '--command', SCHEMA_LEEREN_SQL, '--file', '-'];
}

/** Have the SQL of the dump printed (no --single-transaction/--dbname: psql takes care of that). */
function restoreSqlArgs(file) {
  return ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--file', '-', file];
}

const RESTORE_FEHLER = 'Das Zurückspielen ist fehlgeschlagen. Die Datenbank ist unverändert (die Wiederherstellung läuft in einer Transaktion). Einzelheiten stehen im Fehlerprotokoll der Instanz.';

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
    rs.on('error', (e) => finish(new Error(`${restoreCmd} ist nicht ausführbar: ${e.message}`)));
    ps.on('error', (e) => finish(new Error(`${psqlCmd} ist nicht ausführbar: ${e.message}`)));
    rs.on('close', (c) => {
      rsCode = c;
      if (c !== 0) return finish(new Error(`pg_restore fehlgeschlagen (Code ${c}): ${rsErr.trim().slice(-800)}`));
      ps.stdin.end(); // only now is the script complete
    });
    ps.on('close', (c) => {
      if (c !== 0) return finish(new Error(`psql fehlgeschlagen (Code ${c}): ${psErr.trim().slice(-800)}`));
      if (rsCode === null) return finish(new Error('psql endete, bevor pg_restore fertig war'));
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
  if (!names.length || names.length !== types.length) return { ok: false, reason: 'Archiv-Inhaltsverzeichnis ist unlesbar' };
  let hasManifest = false;
  let hasDump = false;
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i].replace(/^\.\//, '');
    const type = types[i];
    if (type !== '-' && type !== 'd') return { ok: false, reason: `Unzulässiger Eintragstyp im Archiv: ${names[i]}` };
    if (name === 'manifest.json' && type === '-') hasManifest = true;
    else if (name === 'db.dump' && type === '-') hasDump = true;
    else if ((name === 'uploads' || name === 'uploads/') && type === 'd') continue;
    else if (name.startsWith('uploads/') && type === '-' && isFlatName(name.slice(8))) continue;
    else if (name === '' && type === 'd') continue;
    else return { ok: false, reason: `Unzulässiger Eintrag im Archiv: ${names[i]}` };
  }
  if (!hasManifest || !hasDump) return { ok: false, reason: 'Archiv enthält kein manifest.json oder db.dump' };
  return { ok: true };
}

/** Checks the manifest against the known migrations of this version. */
function checkManifest(manifest, knownMigrations) {
  if (!manifest || typeof manifest !== 'object') return { ok: false, status: 400, reason: 'Manifest fehlt oder ist ungültig' };
  if (manifest.format !== FORMAT) return { ok: false, status: 400, reason: `Nicht unterstütztes Backup-Format (${manifest.format})` };
  if (!Array.isArray(manifest.migrations) || typeof manifest.db_sha256 !== 'string') {
    return { ok: false, status: 400, reason: 'Manifest ist unvollständig' };
  }
  // Markers such as "~update-unvollstaendig" (src/wartung.js) are not migrations
  const unknown = manifest.migrations.filter((id) => !String(id).startsWith('~') && !knownMigrations.includes(id));
  if (unknown.length) {
    return { ok: false, status: 409, reason: `Backup stammt aus einer neueren Version (unbekannte Migrationen: ${unknown.join(', ')})` };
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
    child.on('error', (e) => reject(httpError(500, `${cmd} ist nicht ausführbar: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) return resolve({ stdout, stderr });
      reject(httpError(500, `${path.basename(cmd)} fehlgeschlagen (Code ${code}): ${stderr.trim().slice(-800)}`));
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
  if (busy) throw httpError(409, 'Es läuft bereits eine Sicherung oder Wiederherstellung.');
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
    const stand = await db.pool.connect();
    let chain = [];
    let userIds = [];
    try {
      await stand.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // The connection only holds the snapshot and rests while pg_dump runs; with large databases that takes longer
      // than the
      // idle limit of the pool (60 s) – otherwise the backup aborts with "idle-in-transaction timeout"
      await stand.query('SET LOCAL idle_in_transaction_session_timeout = 0');
      const snap = (await stand.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
      chain = (await stand.query(
        `SELECT c.id AS company_id,
                (SELECT COUNT(*) FROM audit_chain a WHERE a.company_id = c.id)::int AS chain_links,
                (SELECT a.hash FROM audit_chain a WHERE a.company_id = c.id ORDER BY a.seq DESC LIMIT 1) AS chain_last_hash,
                (SELECT COUNT(*) FROM archive_documents d WHERE d.company_id = c.id)::int AS archive_versions,
                (SELECT d.hash FROM archive_documents d WHERE d.company_id = c.id ORDER BY d.id DESC LIMIT 1) AS archive_last_hash
           FROM companies c ORDER BY c.id`
      )).rows;
      userIds = (await stand.query('SELECT id FROM users ORDER BY id')).rows.map((r) => r.id);
      await runTool(await pgTool('pg_dump', 'BELEGBAUM_PG_DUMP'), [...dumpArgs(dumpFile), `--snapshot=${snap}`], { env });
      await stand.query('COMMIT');
    } catch (e) {
      await stand.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      stand.release();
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

/** Creates a backup (`manual`, `auto` or `update` – the latter is created by `src/wartung.js` before migrations). */
async function createBackup({ kind = 'manual', userId = null } = {}) {
  if (!KINDS.includes(kind) || kind === 'pre-restore') throw httpError(400, 'Unbekannte Backup-Art.');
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
  if (!isValidName(name)) throw httpError(400, 'Ungültiger Backup-Name.');
  const file = path.join(backupDir(), name);
  if (!fs.existsSync(file)) throw httpError(404, 'Backup nicht gefunden.');
  return file;
}

async function deleteBackup(name) {
  const file = backupPath(name);
  if (kindOf(name) === 'pre-restore') {
    throw httpError(409, 'Sicherheits-Backups vor einer Wiederherstellung können nicht gelöscht werden.');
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
  const marke = await db.get("SELECT 1 AS da FROM schema_migrations WHERE id LIKE '~%'").catch(() => null);
  if (marke) return [];
  const alle = (await listBackups()).filter((b) => b.kind === 'update');
  const weg = alle.slice(Math.max(1, keep));
  for (const b of weg) await deleteBackup(b.name);
  return weg.map((b) => b.name);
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
    if (verbose.length > 200000 || total > maxBytes) throw Object.assign(new Error('zu groß'), { tooLarge: true });
  } catch (e) {
    if (e && e.tooLarge) throw httpError(400, 'Das Backup ist entpackt zu groß oder enthält zu viele Dateien.');
    throw httpError(400, 'Die Datei ist kein gültiges Belegbaum-Backup (tar.gz).');
  }
  const listing = validateListing(names, types);
  if (!listing.ok) throw httpError(400, listing.reason);
  await runTool('tar', ['-xzf', archivePath, '-C', staging, '--no-same-owner', '--no-same-permissions'], { env: process.env });
  let manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(path.join(staging, 'manifest.json'), 'utf8'));
  } catch {
    throw httpError(400, 'Manifest ist nicht lesbar.');
  }
  const check = checkManifest(manifest, knownMigrationIds());
  if (!check.ok) throw httpError(check.status, check.reason);
  if ((await sha256File(path.join(staging, 'db.dump'))) !== manifest.db_sha256) {
    throw httpError(400, 'Prüfsumme des Datenbank-Dumps stimmt nicht – Backup ist beschädigt oder verändert.');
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
    throw httpError(400, 'Manifest der Sicherung ist nicht lesbar.');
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
async function verlusteGegen(manifest) {
  if (!manifest || !Array.isArray(manifest.chain)) return null;
  const alt = new Map(manifest.chain.map((c) => [Number(c.company_id), c]));
  const jetzt = await db.all(
    `SELECT c.id AS company_id, c.name,
            (SELECT COUNT(*) FROM audit_chain a WHERE a.company_id = c.id)::int AS chain_links,
            (SELECT COUNT(*) FROM archive_documents d WHERE d.company_id = c.id)::int AS archive_versions
       FROM companies c ORDER BY c.id`
  );
  /** Loss of one series (chain or archive): the count and, if known, check the hash of the last entry of the backup. */
  const reihe = async (tabelle, ordnung, firma, aktuell, vorher, hashVorher) => {
    if (!vorher) return { weg: aktuell, abweichend: false };
    // Shorter than the backup: the present chain is not its continuation (for instance after an earlier way back); how
    // much
    // of it is in the backup cannot be said without its list of hashes → upper limit
    if (aktuell < vorher) return { weg: aktuell, abweichend: true };
    if (hashVorher) {
      const g = await db.get(`SELECT hash FROM ${tabelle} WHERE company_id=? ORDER BY ${ordnung} OFFSET ? LIMIT 1`, firma, vorher - 1);
      if (!g || g.hash !== hashVorher) return { weg: aktuell, abweichend: true };
    }
    return { weg: Math.max(0, aktuell - vorher), abweichend: false };
  };
  const firmen = [];
  for (const f of jetzt) {
    const a = alt.get(Number(f.company_id));
    const k = await reihe('audit_chain', 'seq', f.company_id, f.chain_links, a ? Number(a.chain_links) : 0, a && a.chain_last_hash);
    const v = await reihe('archive_documents', 'id', f.company_id, f.archive_versions, a ? Number(a.archive_versions) : 0, a && a.archive_last_hash);
    if (k.weg > 0 || v.weg > 0) firmen.push({ company_id: f.company_id, name: f.name, chain_links: k.weg, archive_versions: v.weg, abweichend: k.abweichend || v.abweichend });
  }
  let benutzer = [];
  if (Array.isArray(manifest.user_ids)) {
    const bekannt = new Set(manifest.user_ids.map(Number));
    benutzer = (await db.all('SELECT id, email FROM users ORDER BY id')).filter((u) => !bekannt.has(Number(u.id)));
  }
  return { firmen, benutzer };
}

/** Is nothing lost? (`null` = unknown does not count as "nothing".) */
function verlusteLeer(v) {
  return !!v && v.firmen.length === 0 && v.benutzer.length === 0;
}

/** Losses as sentences for output and chain link. */
function verlusteText(v) {
  const zeilen = v.firmen.map((f) => {
    const teile = [];
    if (f.chain_links) teile.push(`${f.chain_links} Kettenglied${f.chain_links === 1 ? '' : 'er'}`);
    if (f.archive_versions) teile.push(`${f.archive_versions} Archivversion${f.archive_versions === 1 ? '' : 'en'}`);
    return `Firma ${f.company_id} (${f.name}): ${teile.join(' und ')}${f.abweichend ? ' (die Kette weicht von der Sicherung ab; die Zahl ist eine Obergrenze)' : ''}`;
  });
  if (v.benutzer.length) {
    const namen = v.benutzer.slice(0, 5).map((u) => u.email).join(', ') + (v.benutzer.length > 5 ? ' …' : '');
    zeilen.push(`${v.benutzer.length} Benutzer, die nach der Sicherung angelegt wurden (${namen})`);
  }
  return zeilen;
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

/**
 * Restores the entire instance from an archive.
 * `migrate: false` (only `scripts/wartung.js zurueck`): leave the state of the backup as it is – the way back to the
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
    let eingespielt = false; // from here on the database has changed; before that an abort has no consequences (one transaction)
    try {
      const manifest = await extractAndValidate(archivePath, staging);
      // First switch to maintenance mode, then count losses and back up the present state: this way the backup and the
      // number
      // of losses contain everything confirmed before maintenance mode, and nothing more is added
      maintenance.enter('restore');
      entered = true;
      await maintenance.waitForIdle({ exclude: 1 });
      await waitForScheduler();
      const verluste = await verlusteGegen(manifest);
      const pre = await createBackupTracked({ kind: 'pre-restore', userId });
      entry.pre_restore_backup = pre.name;
      preName = pre.name;

      const env = pgEnv();
      try {
        await restoreInOneTransaction(path.join(staging, 'db.dump'), env);
      } catch (e) {
        // Raw text (pg_restore/psql) only to the error log; interface and API get a sentence people can understand
        throw Object.assign(httpError(500, RESTORE_FEHLER), { roh: e.message });
      }
      eingespielt = true;
      const migriert = migrate ? ((await db.migrate()) || {}).applied || [] : [];
      // A restore resets rows and deletion notes without creating any itself: apps must load everything again.
      await require('./sync').markReset(`backup_restored:${label}`);
      // After the restore, sessions that were valid at the time of the backup are valid again (passwords, removed
      // members,
      // portal clients) → end all sessions; everyone signs in again with the state of the backup.
      await db.run('UPDATE users SET token_version = token_version + 1');
      await db.run('UPDATE clients SET portal_token_version = portal_token_version + 1');
      const uploads = await copyFlatFiles(path.join(staging, 'uploads'), uploadDir());

      // Document the restore itself in the GoBD chain of every company and verify the chain.
      const actor = userId ? await db.get('SELECT id FROM users WHERE id=?', userId) : null;
      const message = `Datensicherung ${label} (Stand ${manifest.created_at}) wiederhergestellt; vorheriger Zustand gesichert in ${pre.name}` +
        (migriert.length ? `; danach migriert: ${migriert.join(', ')}` : '') +
        (verluste && !verlusteLeer(verluste) ? `; nicht in der Sicherung, nur in ${pre.name}: ${verlusteText(verluste).join('; ')}` : '');
      const verify = [];
      for (const c of await db.all('SELECT id FROM companies ORDER BY id')) {
        await log(c.id, actor ? actor.id : null, 'system', null, 'backup_restored', message);
        const v = await archive.verify(c.id);
        verify.push({ company_id: c.id, ok: v.ok });
      }
      // The log of the update runs records that this state was restored (ends an open update)
      await require('./wartung').protokolliereRueckweg({ sicherung: label, quelle: migrate ? 'wiederherstellen' : 'zurueck' })
        .catch((e) => console.error(`Hinweis: Das Update-Protokoll ließ sich nicht schreiben (${e.message}).`));
      Object.assign(entry, { ok: true, backup_created_at: manifest.created_at, uploads_restored: uploads, verify });
      return {
        restored: label,
        backup_created_at: manifest.created_at,
        pre_restore_backup: pre.name,
        migrated: migriert,
        lost: verluste,
        verify,
        relogin: true,
      };
    } catch (e) {
      entry.error = e.message;
      e.veraendert = eingespielt;
      // Nothing was applied (one transaction, rolled back): the backup of the unchanged state is superfluous
      if (!eingespielt && preName) {
        await fsp.rm(path.join(dir, preName), { force: true }).catch(() => {});
        await fsp.rm(path.join(dir, sidecarName(preName)), { force: true }).catch(() => {});
        entry.pre_restore_backup = null;
      }
      if (!e.status || e.status >= 500) monitoring.captureError(e.roh ? Object.assign(new Error(e.roh), { status: e.status }) : e, { source: 'restore' });
      throw e;
    } finally {
      if (entered) maintenance.leave();
      entry.duration_ms = Date.now() - started;
      await appendRestoreLog(entry).catch((e) => console.error('Restore-Protokoll nicht schreibbar:', e.message));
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
  verlusteGegen,
  verlusteText,
  verlusteLeer,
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
