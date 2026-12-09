'use strict';

/**
 * Datensicherung & Wiederherstellung (instanzweit, alle Mandanten).
 *
 * Ein Backup ist eine Datei `belegbaum-YYYYMMDD-HHMMSS-<art>.tar.gz` mit
 *  - `db.dump`       – pg_dump im Custom-Format (konsistenter Snapshot)
 *  - `uploads/`      – Kopie der Anhänge (BELEGBAUM_UPLOAD_DIR)
 *  - `manifest.json` – Version, Migrationen, SHA-256 des Dumps
 * Daneben liegt `<name>.json` (Manifest + Größe), damit die Liste ohne Entpacken auskommt.
 *
 * Ein Restore legt vorher immer ein Sicherheits-Backup (`-pre-restore`) an, schaltet den
 * Wartungsmodus ein, spielt den Dump in einer einzigen Transaktion ein, zieht Migrationen
 * nach und protokolliert den Vorgang in der GoBD-Kette jeder Firma sowie in
 * `restore-log.jsonl` (außerhalb der DB, überlebt jeden Restore).
 *
 * Externe Programme (pg_dump, pg_restore, tar) laufen per spawn mit Argument-Array –
 * ohne Shell; das DB-Passwort wird nur über PGPASSWORD übergeben, nie über argv.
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
 * Konfiguration & reine Hilfsfunktionen (unit-testbar)
 * ------------------------------------------------------------------ */

function backupDir() {
  return process.env.BELEGBAUM_BACKUP_DIR || path.join(__dirname, '..', 'data', 'backups');
}

/** Gleicher Pfad wie in routes/attachments.js. */
function uploadDir() {
  return process.env.BELEGBAUM_UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads');
}


/** Hauptversion des Datenbankservers (16, 17 …) oder null. */
async function serverMajorVersion() {
  const row = await db.get('SHOW server_version_num');
  return row ? Math.floor(Number(row.server_version_num) / 10000) : null;
}

/**
 * Das pg-Werkzeug, das zur Hauptversion des Servers passt. Ein Dump lässt sich nur mit einem `pg_restore` gleicher
 * Hauptversion zurückspielen (ein neueres schreibt Parameter, die ein älterer Server nicht kennt, z. B.
 * `transaction_timeout`). Ist die Umgebungsvariable gesetzt, gilt sie; sonst das Werkzeug der Server-Hauptversion unter
 * /usr/lib/postgresql/<N>/bin (Docker-Image: 16 und 17), sonst das auf dem PATH.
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

/** Verbindungsdaten wie in db.js – als Umgebung für die pg-Werkzeuge. */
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
 * SQL, das alles Eigene im aktuellen Schema entfernt (Tabellen, Ansichten, Sequenzen; CASCADE). Ein Restore mit
 * `--clean` löscht nur, was im Dump steht: Eine Tabelle, die erst eine spätere Migration angelegt hat und per
 * Fremdschlüssel auf `users` zeigt, würde das Löschen von `users` blockieren. Beim Zurückspielen läuft dieses SQL
 * deshalb in derselben Transaktion vor dem Dump (WORM-Trigger sperren nur UPDATE/DELETE/TRUNCATE, nicht DROP).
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

/** psql: leert das Schema und spielt den Dump in EINER Transaktion ein (pg_restore erzeugt das SQL, psql führt es aus). */
function psqlArgs() {
  return ['--no-psqlrc', '--quiet', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '--command', SCHEMA_LEEREN_SQL, '--file', '-'];
}

/** SQL des Dumps ausgeben lassen (kein --single-transaction/--dbname: das übernimmt psql). */
function restoreSqlArgs(file) {
  return ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--file', '-', file];
}

const RESTORE_FEHLER = 'Das Zurückspielen ist fehlgeschlagen. Die Datenbank ist unverändert (die Wiederherstellung läuft in einer Transaktion). Einzelheiten stehen im Fehlerprotokoll der Instanz.';

/**
 * pg_restore (SQL nach stdout) → psql (Schema leeren + SQL einspielen) in einer Transaktion.
 * Bricht pg_restore ab, wird psql beendet, ohne dass sein Eingabestrom endet: Das Ende des Stroms würde psql als
 * vollständiges Skript lesen und die Transaktion abschließen; so wird sie zurückgerollt.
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
    ps.stdin.on('error', () => {}); // psql bricht bei einem Fehler ab: EPIPE ist dann Folge, nicht Ursache
    rs.on('error', (e) => finish(new Error(`${restoreCmd} ist nicht ausführbar: ${e.message}`)));
    ps.on('error', (e) => finish(new Error(`${psqlCmd} ist nicht ausführbar: ${e.message}`)));
    rs.on('close', (c) => {
      rsCode = c;
      if (c !== 0) return finish(new Error(`pg_restore fehlgeschlagen (Code ${c}): ${rsErr.trim().slice(-800)}`));
      ps.stdin.end(); // erst jetzt ist das Skript vollständig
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

/** Dateiname im Archiv unterhalb von uploads/: flach, ohne Pfadanteile. */
function isFlatName(n) {
  return !!n && n !== '.' && n !== '..' && !/[/\\\0]/.test(n);
}

/**
 * Prüft das Inhaltsverzeichnis eines Archivs. `names` stammt aus `tar -tzf`,
 * `types` aus der ersten Spalte von `tar -tvzf` (gleiche Reihenfolge).
 * Erlaubt: manifest.json, db.dump, uploads/ und flache Dateien darin – nur reguläre
 * Dateien und Ordner (keine Symlinks/Hardlinks/Geräte).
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

/** Prüft das Manifest gegen die bekannten Migrationen dieser Version. */
function checkManifest(manifest, knownMigrations) {
  if (!manifest || typeof manifest !== 'object') return { ok: false, status: 400, reason: 'Manifest fehlt oder ist ungültig' };
  if (manifest.format !== FORMAT) return { ok: false, status: 400, reason: `Nicht unterstütztes Backup-Format (${manifest.format})` };
  if (!Array.isArray(manifest.migrations) || typeof manifest.db_sha256 !== 'string') {
    return { ok: false, status: 400, reason: 'Manifest ist unvollständig' };
  }
  // Marken wie „~update-unvollstaendig“ (src/wartung.js) sind keine Migrationen
  const unknown = manifest.migrations.filter((id) => !String(id).startsWith('~') && !knownMigrations.includes(id));
  if (unknown.length) {
    return { ok: false, status: 409, reason: `Backup stammt aus einer neueren Version (unbekannte Migrationen: ${unknown.join(', ')})` };
  }
  return { ok: true };
}

/** Hauptversion aus `pg_dump (PostgreSQL) 16.15 …`. */
function parseToolMajor(versionOutput) {
  const m = /(\d+)(?:\.(\d+))?/.exec(String(versionOutput || ''));
  return m ? Number(m[1]) : null;
}

/* ------------------------------------------------------------------ *
 * Prozesse & Dateien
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

/** Kopiert alle regulären Dateien (flach) von `from` nach `to`; liefert die Anzahl. */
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
 * Sperre: immer nur ein Backup oder Restore gleichzeitig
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
    // Kettenstand und Dump aus demselben Snapshot: so stimmt der Stand im Manifest genau mit dem Dump überein
    // (daran misst das Zurückspielen, wie viele Kettenglieder danach fehlen würden)
    const stand = await db.pool.connect();
    let chain = [];
    let userIds = [];
    try {
      await stand.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // Die Verbindung hält nur den Snapshot und ruht, solange pg_dump läuft; bei großen Beständen dauert das länger
      // als das Leerlauf-Limit des Pools (60 s) – sonst bricht die Sicherung mit „idle-in-transaction timeout“ ab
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
    // Backups enthalten alle Mandantendaten und Secrets → nur für den Dienstbenutzer lesbar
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

/** Erstellt ein Backup (`manual`, `auto` oder `update` – Letzteres legt `src/wartung.js` vor Migrationen an). */
async function createBackup({ kind = 'manual', userId = null } = {}) {
  if (!KINDS.includes(kind) || kind === 'pre-restore') throw httpError(400, 'Unbekannte Backup-Art.');
  return withLock(() => createBackupTracked({ kind, userId }));
}

/** Backup erzeugen und Erfolg/Fehler im Monitoring festhalten. */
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

/** Alle Backups, neueste zuerst. */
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
      meta = { created_at: stat.mtime.toISOString() }; // z. B. manuell hineinkopiert
    }
    const kind = kindOf(name);
    list.push({ ...meta, name, kind, size: stat.size, deletable: kind !== 'pre-restore' });
  }
  return list;
}

/** Absoluter Pfad eines vorhandenen Backups (400 bei ungültigem Namen, 404 wenn nicht da). */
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

/** Löscht automatische Backups über `keep` hinaus (manuelle/Pre-Restore bleiben). */
async function pruneAutoBackups(keep = Number(process.env.BELEGBAUM_BACKUP_KEEP || 14)) {
  const autos = (await listBackups()).filter((b) => b.kind === 'auto');
  const remove = autos.slice(Math.max(0, keep));
  for (const b of remove) await deleteBackup(b.name);
  return remove.map((b) => b.name);
}

/**
 * Räumt Update-Sicherungen auf: die jüngsten `keep` bleiben (BELEGBAUM_BACKUP_KEEP_UPDATE, Standard 5). Ein noch offenes
 * Update (Marke gesetzt) behält seine Sicherung immer; sie ist der Rückweg.
 * @param {number} [keep]
 * @returns {Promise<string[]>} Namen der gelöschten Sicherungen
 */
async function pruneUpdateBackups(keep = Number(process.env.BELEGBAUM_BACKUP_KEEP_UPDATE || 5)) {
  const marke = await db.get("SELECT 1 AS da FROM schema_migrations WHERE id LIKE '~%'").catch(() => null);
  if (marke) return [];
  const alle = (await listBackups()).filter((b) => b.kind === 'update');
  const weg = alle.slice(Math.max(1, keep));
  for (const b of weg) await deleteBackup(b.name);
  return weg.map((b) => b.name);
}

/** Versionen von pg_dump und Server – die Hauptversionen müssen übereinstimmen (siehe pgTool). */
async function toolsInfo() {
  let dumpVersion = null;
  try {
    dumpVersion = (await runTool(await pgTool('pg_dump', 'BELEGBAUM_PG_DUMP'), ['--version'])).stdout.trim();
  } catch {
    /* Werkzeug fehlt – wird unten als inkompatibel gemeldet */
  }
  let restoreVersion = null;
  try {
    restoreVersion = (await runTool(await pgTool('pg_restore', 'BELEGBAUM_PG_RESTORE'), ['--version'])).stdout.trim();
  } catch {
    /* Werkzeug fehlt – gilt unten als inkompatibel */
  }
  let psqlVersion = null;
  try {
    psqlVersion = (await runTool(await pgTool('psql', 'BELEGBAUM_PSQL'), ['--version'])).stdout.trim();
  } catch {
    /* psql fehlt: das Zurückspielen geht nicht (restoreInOneTransaction) */
  }
  const serverMajor = await serverMajorVersion();
  const dumpMajor = parseToolMajor(dumpVersion);
  const restoreMajor = parseToolMajor(restoreVersion);
  return {
    pg_dump_version: dumpVersion,
    pg_restore_version: restoreVersion,
    psql_version: psqlVersion,
    server_major: serverMajor,
    // Beide Werkzeuge müssen zur Server-Hauptversion passen: das eine macht die Sicherung, das andere ist der Rückweg
    compatible: serverMajor !== null && dumpMajor === serverMajor && restoreMajor === serverMajor && psqlVersion !== null,
  };
}

/* ------------------------------------------------------------------ *
 * Restore
 * ------------------------------------------------------------------ */

/** Prüft das Archiv, entpackt es nach `staging` und liefert das Manifest. */
async function extractAndValidate(archivePath, staging) {
  let names;
  let types;
  try {
    names = (await runTool('tar', ['-tzf', archivePath], { env: process.env })).stdout.split('\n').filter(Boolean);
    const verbose = (await runTool('tar', ['-tvzf', archivePath], { env: process.env })).stdout.split('\n').filter(Boolean);
    types = verbose.map((l) => l[0]);
    // Entpackte Größe und Anzahl vorab begrenzen (Dekompressionsbombe füllt sonst die Platte)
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

/** Manifest einer Sicherung lesen, ohne das Archiv zu entpacken (nur zur Anzeige; die Prüfung macht extractAndValidate). */
async function readManifest(archivePath) {
  try {
    return JSON.parse((await runTool('tar', ['-xzOf', archivePath, 'manifest.json'], { env: process.env })).stdout);
  } catch {
    throw httpError(400, 'Manifest der Sicherung ist nicht lesbar.');
  }
}

/**
 * Was beim Zurückspielen der Sicherung verloren ginge: Kettenglieder und Archivversionen, die jetzt in der Datenbank
 * stehen und im Stand der Sicherung nicht vorhanden waren (auch ganze Firmen), und Benutzer, die erst nach der Sicherung
 * angelegt wurden. Weicht die Kette von der der Sicherung ab (anderer letzter Hash an der Stelle der Sicherung, etwa nach
 * einem früheren Rückweg), ist die Zahl eine Obergrenze (`abweichend`). `null`, wenn die Sicherung keinen Kettenstand trägt
 * (ältere Sicherungen). Der jetzige Stand bleibt nur in der „pre-restore“-Sicherung.
 * @returns {Promise<{ firmen: { company_id: number, name: string, chain_links: number, archive_versions: number, abweichend: boolean }[], benutzer: { id: number, email: string }[] } | null>}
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
  /** Verlust einer Reihe (Kette oder Archiv): Anzahl und, wenn bekannt, der Hash des letzten Eintrags der Sicherung prüfen. */
  const reihe = async (tabelle, ordnung, firma, aktuell, vorher, hashVorher) => {
    if (!vorher) return { weg: aktuell, abweichend: false };
    // Kürzer als die Sicherung: die jetzige Kette ist nicht deren Fortsetzung (etwa nach einem früheren Rückweg); wie viel
    // davon in der Sicherung steht, lässt sich ohne ihre Hashliste nicht sagen → Obergrenze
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

/** Nichts geht verloren? (`null` = unbekannt zählt nicht als „nichts“.) */
function verlusteLeer(v) {
  return !!v && v.firmen.length === 0 && v.benutzer.length === 0;
}

/** Verluste als Sätze für Ausgabe und Kettenglied. */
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

/** Restore-Verlauf, neueste zuerst. */
async function readRestoreLog(limit = 50) {
  const file = path.join(backupDir(), RESTORE_LOG);
  if (!fs.existsSync(file)) return [];
  const lines = (await fsp.readFile(file, 'utf8')).split('\n').filter(Boolean);
  const entries = [];
  for (const line of lines.slice(-limit).reverse()) {
    try {
      entries.push(JSON.parse(line));
    } catch {
      /* defekte Zeile überspringen */
    }
  }
  return entries;
}

/**
 * Stellt die gesamte Instanz aus einem Archiv wieder her.
 * `migrate: false` (nur `scripts/wartung.js zurueck`): den Stand des Backups lassen, wie er ist – der Rückweg zum vorherigen
 * Programmstand darf nicht wieder auf den neuen Stand migrieren.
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
    let eingespielt = false; // ab hier hat sich die Datenbank geändert; davor ist ein Abbruch folgenlos (eine Transaktion)
    try {
      const manifest = await extractAndValidate(archivePath, staging);
      // Erst in den Wartungsmodus, dann Verluste zählen und den jetzigen Stand sichern: so steht in der Sicherung und in der
      // Verlustzahl alles, was vor dem Wartungsmodus bestätigt wurde, und nichts kommt mehr dazu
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
        // Rohtext (pg_restore/psql) nur ins Fehlerprotokoll; Oberfläche und API bekommen einen verständlichen Satz
        throw Object.assign(httpError(500, RESTORE_FEHLER), { roh: e.message });
      }
      eingespielt = true;
      const migriert = migrate ? ((await db.migrate()) || {}).applied || [] : [];
      // Ein Restore setzt Zeilen und Löschvermerke zurück, ohne selbst welche zu erzeugen: Apps müssen alles neu laden.
      await require('./sync').markReset(`backup_restored:${label}`);
      // Nach dem Einspielen gelten Sitzungen wieder, die zum Backup-Zeitpunkt gültig waren (Passwörter, entfernte
      // Mitglieder, Portal-Kunden) → alle Sitzungen beenden; jeder meldet sich mit dem Stand des Backups neu an.
      await db.run('UPDATE users SET token_version = token_version + 1');
      await db.run('UPDATE clients SET portal_token_version = portal_token_version + 1');
      const uploads = await copyFlatFiles(path.join(staging, 'uploads'), uploadDir());

      // Den Restore selbst in der GoBD-Kette jeder Firma dokumentieren und die Kette prüfen.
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
      // Das Protokoll der Update-Läufe hält fest, dass dieser Stand zurückgespielt wurde (beendet ein offenes Update)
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
      // Nichts eingespielt (eine Transaktion, zurückgerollt): die Sicherung des unveränderten Stands ist überflüssig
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
  // Betrieb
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
  // reine Funktionen (Tests)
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
