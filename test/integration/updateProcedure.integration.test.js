'use strict';

/**
 * Update procedure (src/updateProcedure.js) against a real test database: every error path with a planted error, and the clean
 * control. It checks what the procedure promises: if the pre-check fails, there is neither a migration nor a backup nor
 * a
 * chain link; after success all links that existed before are unchanged.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// Mark our own connections (like scripts/maintenance.js), backups into a throwaway folder
process.env.PGAPPNAME = `belegbaum-test-maintenance-${process.pid}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-maintenance-'));
process.env.BELEGBAUM_BACKUP_DIR = path.join(tmp, 'backups');
process.env.BELEGBAUM_UPLOAD_DIR = path.join(tmp, 'uploads');

const test = require('node:test');
const assert = require('node:assert/strict');
const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const { db, init, reset, seedCompany } = require('../helpers/testDb');
const archive = require('../../src/archive');
const docs = require('../../src/documents');
const utils = require('../../src/utils');
const procedure = require('../../src/updateProcedure');
const backup = require('../../src/backup');
const maintenance = require('../../src/maintenance');
const { loadMigrations } = require('../../src/migrations');

const opts = { skip: !enabled };
// The last migration is idempotent (ADD COLUMN IF NOT EXISTS) and serves as the "pending" migration
const LATEST = loadMigrations('').at(-1).id;

test.before(async () => {
  if (enabled) await init();
});

test.after(async () => {
  if (enabled) {
    await db.run('DELETE FROM schema_migrations WHERE id=?', '9999_future');
    await db.migrate({ logger: { log: () => {} } });
    await db.pool.end();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Company with 3 chain links and 2 archive versions of an invoice. */
async function companyWithChain(name = 'Test GmbH') {
  await reset();
  // Remove the "update incomplete" marker of a previous test (reset() does not empty schema_migrations)
  await db.run('DELETE FROM schema_migrations WHERE id=?', procedure.INCOMPLETE_MARKER);
  // The update log belongs to the state of the database: reset along with it, every test begins without an open run
  fs.rmSync(procedure.updateLogFile(), { force: true });
  await db.migrate({ logger: { log: () => {} } });
  const { company, client } = await seedCompany();
  if (name !== 'Test GmbH') await db.run('UPDATE companies SET name=? WHERE id=?', name, company.id);
  for (const i of [1, 2, 3]) await utils.log(company.id, null, 'test', null, 'probe', `Entry ${i}`);
  const inv = await docs.createInvoice(company, { client_id: client.id, items: [{ description: 'A', quantity: 1, unit_price: 100, tax_rate: 19 }] });
  await archive.archiveDocument(company, 'invoice', inv, null);
  await archive.archiveDocument(company, 'invoice', { ...inv, notes: 'second version' }, null);
  return company;
}

async function makePending() {
  await db.run('DELETE FROM schema_migrations WHERE id=?', LATEST);
}

async function isApplied(id) {
  return !!(await db.get('SELECT 1 AS da FROM schema_migrations WHERE id=?', id));
}

function backupFiles() {
  const dir = process.env.BELEGBAUM_BACKUP_DIR;
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.tar.gz')) : [];
}

async function chainOf(companyId) {
  return db.all('SELECT seq, hash, event_type FROM audit_chain WHERE company_id=? ORDER BY seq', companyId);
}

async function documentsOf(companyId) {
  return db.all('SELECT id, hash FROM archive_documents WHERE company_id=? ORDER BY id', companyId);
}

/** Plants an error in the WORM table (triggers off only for this statement). */
async function tamper(sql) {
  await db.exec('ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain;');
  try {
    await db.exec(sql);
  } finally {
    await db.exec('ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain;');
  }
}

test('Update: clean database with a pending migration – backed up, migrated, chain unchanged, record appended', opts, async () => {
  const company = await companyWithChain();
  const chainBefore = await chainOf(company.id);
  const documentsBefore = await documentsOf(company.id);
  await makePending();

  const r = await procedure.update();

  assert.equal(r.ok, true, r.fehler);
  assert.deepEqual(r.migrationen, [LATEST]);
  assert.equal(await isApplied(LATEST), true);
  assert.match(r.sicherung, /^belegbaum-\d{8}-\d{6}-update\.tar\.gz$/);
  assert.ok(backupFiles().includes(r.sicherung), 'backup is in the folder');
  // All links that existed before are bit-identical, exactly one new link system.update after them
  const chainAfter = await chainOf(company.id);
  assert.deepEqual(chainAfter.slice(0, chainBefore.length), chainBefore);
  assert.equal(chainAfter.length, chainBefore.length + 1);
  assert.equal(chainAfter.at(-1).event_type, 'system.update');
  assert.deepEqual(await documentsOf(company.id), documentsBefore);
  assert.equal((await archive.verify(company.id, { deep: true })).ok, true);
  // Log line
  const [last] = await procedure.readUpdateLog(1);
  assert.equal(last.ok, true);
  assert.deepEqual(last.migrationen, [LATEST]);
});

test('Update: nothing pending – no backup, no chain link, exit ok (control)', opts, async () => {
  const company = await companyWithChain();
  const chainBefore = await chainOf(company.id);
  const backupsBefore = backupFiles().length;

  const r = await procedure.update();

  assert.equal(r.ok, true, r.fehler);
  assert.deepEqual(r.migrationen, []);
  assert.equal(r.sicherung, null);
  assert.equal(backupFiles().length, backupsBefore);
  assert.deepEqual(await chainOf(company.id), chainBefore);
  assert.equal((await procedure.check()).ok, true);
});

test('Update: tampered chain – abort in the pre-check, nothing migrated, backed up or appended', opts, async () => {
  const company = await companyWithChain();
  await tamper(`UPDATE audit_chain SET message='tampered' WHERE company_id=${company.id} AND seq=2`);
  const chainBefore = await chainOf(company.id);
  // Exactly one finding (nothing is pending) must be enough to keep check from reporting "in order"
  const onlyChain = await procedure.check();
  assert.equal(onlyChain.ok, false);
  assert.equal(onlyChain.befunde.length, 1);
  await makePending();
  const backupsBefore = backupFiles().length;

  const r = await procedure.update();

  assert.equal(r.ok, false);
  assert.equal(r.schritt, 'vorpruefung');
  assert.equal(r.veraendert, false);
  assert.match(r.details.join(' '), /Company \d+ \(Test GmbH\)/);
  assert.equal(await isApplied(LATEST), false, 'the migration must not run');
  assert.equal(backupFiles().length, backupsBefore, 'no backup');
  assert.deepEqual(await chainOf(company.id), chainBefore, 'no chain link');
  const p = await procedure.check();
  assert.equal(p.ok, false);
  assert.ok(p.befunde.some((b) => b.includes('Test GmbH')));
});

test('Update: database newer than the program (unknown migration) – abort before anything is written', opts, async () => {
  const company = await companyWithChain();
  const chainBefore = await chainOf(company.id);
  await makePending();
  await db.run('INSERT INTO schema_migrations (id) VALUES (?)', '9999_future');
  try {
    const r = await procedure.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.match(r.fehler, /9999_future/);
    assert.equal(await isApplied(LATEST), false);
    assert.deepEqual(await chainOf(company.id), chainBefore);
    const p = await procedure.check();
    assert.deepEqual(p.schema.unbekannt, ['9999_future']);
  } finally {
    await db.run('DELETE FROM schema_migrations WHERE id=?', '9999_future');
  }
});

test('check/update: a switched-off WORM trigger is reported, the update refuses', opts, async () => {
  await companyWithChain();
  await makePending();
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    const p = await procedure.check();
    assert.equal(p.ok, false);
    assert.equal(p.worm.find((w) => w.tabelle === 'archive_documents').zustand, 'abgeschaltet');
    const r = await procedure.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.equal(await isApplied(LATEST), false);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
});

test('post-check: a rewritten chain that is consistent in itself is noticed in the comparison', opts, async () => {
  const company = await companyWithChain();
  const before = await procedure.companyState();
  // Replace the chain completely: same length, valid hashes, different content – verify alone does not see that
  await tamper(`DELETE FROM audit_chain WHERE company_id=${company.id}`);
  await db.exec(`DELETE FROM activity_log WHERE company_id=${company.id}`);
  for (const i of [1, 2, 3]) await archive.appendAuditEntry(company.id, { entity: 'test', action: 'probe', message: `Different ${i}`, payload: { i } });
  assert.equal((await archive.verify(company.id)).ok, true);
  const deviations = await procedure.compareState(before);
  assert.equal(deviations.length, 1);
  assert.match(deviations[0].grund, /chain up to link no\. 3/);
  // Control: unchanged → no deviation
  assert.deepEqual(await procedure.compareState(await procedure.companyState()), []);
});

test('post-check: a rewritten document archive that is consistent in itself is noticed in the comparison', opts, async () => {
  const company = await companyWithChain();
  const before = await procedure.companyState();
  const inv = await db.get('SELECT * FROM invoices WHERE company_id=? LIMIT 1', company.id);
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    await db.exec(`DELETE FROM archive_documents WHERE company_id=${company.id}`);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
  await archive.archiveDocument(company, 'invoice', { ...inv, notes: 'another first version' }, null);
  await archive.archiveDocument(company, 'invoice', { ...inv, notes: 'another second version' }, null);
  assert.equal((await archive.verifyArchive(company.id)).ok, true);
  const deviations = await procedure.compareState(before);
  assert.equal(deviations.length, 1);
  assert.match(deviations[0].grund, /archive up to version no\. 2/);
});

test('Update: foreign connection (running server) – abort, allowed with --ignore-connections', opts, async () => {
  await companyWithChain();
  await makePending();
  const { Client } = require('pg');
  const foreign = new Client({
    host: process.env.PGHOST || '127.0.0.1',
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER || 'belegbaum',
    password: process.env.PGPASSWORD || 'belegbaum',
    database: process.env.PGDATABASE,
    application_name: 'belegbaum-server-probe',
  });
  await foreign.connect();
  try {
    const r = await procedure.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.equal(r.schritt, 'vorpruefung');
    assert.match(r.fehler, /belegbaum-server-probe/);
    assert.equal(await isApplied(LATEST), false);
    const r2 = await procedure.update({ ignoreConnections: true });
    assert.equal(r2.ok, true, r2.fehler);
  } finally {
    await foreign.end();
  }
});

test('Update: a second update at the same time is refused (session lock)', opts, async () => {
  await companyWithChain();
  await makePending();
  const holder = await db.pool.connect();
  await holder.query('SELECT pg_advisory_lock($1)', [procedure.LOCK_KEY]);
  try {
    const r = await procedure.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.match(r.fehler, /Another update/);
    assert.equal(await isApplied(LATEST), false);
  } finally {
    await holder.query('SELECT pg_advisory_unlock($1)', [procedure.LOCK_KEY]);
    holder.release();
  }
});

test('Update: the migration fails – `veraendert` is honest, the backup is named', opts, async () => {
  await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    await original(o);
    throw new Error('Probe: migration aborts');
  };
  try {
    const r = await procedure.update();
    assert.equal(r.ok, false);
    assert.equal(r.schritt, 'migration');
    assert.equal(r.veraendert, true);
    assert.deepEqual(r.migrationen, [LATEST]);
    assert.match(r.sicherung, /-update\.tar\.gz$/);
    const [last] = await procedure.readUpdateLog(1);
    assert.equal(last.ok, false);
    assert.equal(last.veraendert, true);
  } finally {
    db.migrate = original;
  }
});

test('server start: a pending migration runs through the procedure; no start with a broken chain', opts, async () => {
  const quiet = { log: () => {} };
  let company = await companyWithChain();
  await makePending();
  const r = await procedure.onStart({ logger: quiet });
  assert.equal(r.ok, true);
  assert.equal(await isApplied(LATEST), true);
  assert.equal((await chainOf(company.id)).at(-1).event_type, 'system.update');

  // Up to date → nothing to do
  assert.deepEqual(await procedure.onStart({ logger: quiet }), { skipped: true });

  company = await companyWithChain();
  await tamper(`UPDATE audit_chain SET message='x' WHERE company_id=${company.id} AND seq=1`);
  await makePending();
  await assert.rejects(() => procedure.onStart({ logger: quiet }), /\(vorpruefung\)/);
  assert.equal(await isApplied(LATEST), false);
});

test('server start in a restart loop: a failed run is not repeated, no further backups', opts, async () => {
  const quiet = { log: () => {} };
  await companyWithChain();
  await makePending();
  fs.rmSync(procedure.updateLogFile(), { force: true }); // without history from the tests before
  const original = db.migrate;
  db.migrate = async () => {
    throw new Error('Probe: migration aborts');
  };
  try {
    await assert.rejects(() => procedure.onStart({ logger: quiet }), /migration/);
    const afterFirstAttempt = backupFiles().length;
    for (let i = 0; i < 3; i++) await assert.rejects(() => procedure.onStart({ logger: quiet }), /No new attempt/);
    assert.equal(backupFiles().length, afterFirstAttempt, 'restarts create no backups');
  } finally {
    db.migrate = original;
  }
  // An explicit command tries again – and now succeeds
  const r = await procedure.update();
  assert.equal(r.ok, true, r.fehler);
  assert.deepEqual(await procedure.onStart({ logger: quiet }), { skipped: true });
});

test('CLI: exit codes of check, seal --compare and update', opts, async () => {
  const { spawnSync } = require('child_process');
  const cli = path.join(__dirname, '..', '..', 'scripts', 'maintenance.js');
  const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', env: { ...process.env } });

  const company = await companyWithChain();
  assert.equal(run(['check', '--fast']).status, 0);
  const seal = run(['seal', '--json']);
  assert.equal(seal.status, 0);
  assert.equal(run(['seal', '--compare'], seal.stdout).status, 0);
  assert.equal(run(['seal', '--compare'], 'not json').status, 64);
  assert.equal(run(['nosuchcommand']).status, 64);

  await tamper(`UPDATE audit_chain SET message='tampered' WHERE company_id=${company.id} AND seq=1`);
  const comparison = run(['seal', '--compare'], seal.stdout);
  assert.equal(comparison.status, 1);
  assert.match(comparison.stdout, /difference found/);
  assert.equal(run(['check', '--fast']).status, 1);
  await makePending();
  const update = run(['update']);
  assert.equal(update.status, 1, update.stdout);
  assert.match(update.stdout, /not changed/);
  assert.equal(await isApplied(LATEST), false);
});

test('abort after a change: the marker stays in the database, start blocked, resuming completes', opts, async () => {
  const quiet = { log: () => {} };
  const company = await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    await original(o);
    throw new Error('Probe: abort after the migration');
  };
  let first;
  try {
    first = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.equal(first.veraendert, true);
  const p = await procedure.check();
  assert.equal(p.ok, false);
  assert.ok(p.schema.unvollstaendig, 'marker is set');
  assert.deepEqual(p.schema.unbekannt, [], 'the marker does not count as an unknown migration');
  await assert.rejects(() => procedure.onStart({ logger: quiet }), /not complete/);
  // in the container the message names the Compose commands
  process.env.BELEGBAUM_CONTAINER = '1';
  try {
    await assert.rejects(() => procedure.onStart({ logger: quiet }), /docker compose run --rm belegbaum npm run db:update/);
  } finally {
    delete process.env.BELEGBAUM_CONTAINER;
  }

  // Second run: nothing is pending any more, yet no "nothing to do" and no new backup
  const backupsBefore = backupFiles();
  const second = await procedure.update();
  assert.equal(second.ok, true, second.fehler);
  assert.equal(second.fortsetzung, true);
  assert.equal(second.sicherung, first.sicherung, 'the backup of the first run remains the way back');
  assert.deepEqual(backupFiles().filter((n) => !backupsBefore.includes(n)), [], 'no new backup of the half-updated state');
  const link = (await chainOf(company.id)).at(-1);
  assert.equal(link.event_type, 'system.update');
  const text = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(text.message, /Fortsetzung/);
  assert.equal((await procedure.schemaState()).unvollstaendig, null, 'marker removed');
  assert.deepEqual(await procedure.onStart({ logger: quiet }), { skipped: true });
});

test('migration fails without a change: veraendert=false, marker removed again', opts, async () => {
  await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async () => {
    throw new Error('Probe: fails at once');
  };
  try {
    const r = await procedure.update();
    assert.equal(r.ok, false);
    assert.equal(r.schritt, 'migration');
    assert.equal(r.veraendert, false);
    assert.equal((await procedure.schemaState()).unvollstaendig, null);
  } finally {
    db.migrate = original;
  }
});

test('migration fails and the state cannot be read: counts as changed', opts, async () => {
  await companyWithChain();
  await makePending();
  const originalMigrate = db.migrate;
  const originalGet = db.get;
  db.migrate = async () => {
    db.get = async () => {
      throw new Error('Probe: connection gone');
    };
    throw new Error('Probe: connection gone');
  };
  let r;
  try {
    r = await procedure.update();
  } finally {
    db.migrate = originalMigrate;
    db.get = originalGet;
  }
  assert.equal(r.ok, false);
  assert.equal(r.veraendert, true);
  // clean up: the resumption completes
  assert.equal((await procedure.update()).ok, true);
});

test('deep check: a missing archived PDF is reported with its place; chain with the link number', opts, async () => {
  const company = await companyWithChain();
  const inv = await db.get('SELECT * FROM invoices WHERE company_id=? LIMIT 1', company.id);
  await archive.archiveOriginal(company, 'invoice', { ...inv, notes: 'with PDF' }, Buffer.from('%PDF-1.4 probe'), null, undefined);
  assert.equal((await archive.verifyArchive(company.id, { deep: true })).ok, true);
  assert.equal((await procedure.check({ deep: true })).ok, true);
  // PDF bytes disappear, the hash stays
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    await db.exec(`UPDATE archive_documents SET pdf=NULL WHERE company_id=${company.id} AND pdf IS NOT NULL`);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
  assert.equal((await archive.verifyArchive(company.id)).ok, true, 'without the deep check it goes unnoticed');
  const v = await archive.verifyArchive(company.id, { deep: true });
  assert.equal(v.ok, false);
  assert.match(v.reason, /PDF is missing/);
  const r = await procedure.check({ deep: true });
  assert.equal(r.ok, false);
  assert.match(r.firmen[0].grund, /PDF is missing \(invoice \d+, version \d+\)/);
  // Chain: link number in the finding
  await companyWithChain();
  await tamper("UPDATE audit_chain SET message='different' WHERE seq=3");
  const k = await procedure.check({ deep: true });
  assert.match(k.firmen[0].grund, /\(link no\. 3\)/);
});

test('seal comparison: a shortened chain is called shortened, not "link changed"', opts, async () => {
  await companyWithChain();
  const before = await procedure.companyState();
  const seal = JSON.parse(JSON.stringify(before));
  seal[0].kette.anzahl = 99;
  const a = await procedure.compareState(seal);
  assert.equal(a.length, 1);
  assert.match(a[0].grund, /shorter than in the seal \(\d+ instead of 99 links\)/);
});

test('way back without a server: after exit 2 `maintenance.js rollback` restores the backup without migrating', opts, async () => {
  const { spawnSync } = require('child_process');
  const company = await companyWithChain();
  await makePending();
  const chainBefore = await chainOf(company.id);
  const schemaBefore = (await procedure.schemaState()).angewendet;
  const original = db.migrate;
  db.migrate = async (o) => {
    await original(o);
    throw new Error('Probe: abort after the migration');
  };
  let run;
  try {
    run = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.equal(run.veraendert, true);
  assert.ok(run.sicherung, 'backup named');
  assert.ok((await procedure.schemaState()).unvollstaendig, 'marker is set');

  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'maintenance.js'), ...args], { env: process.env, encoding: 'utf8' });
  // without --yes: only announce, change nothing
  const dryRun = cli('rollback', run.sicherung, '--ignore-connections');
  assert.equal(dryRun.status, 64, dryRun.stderr);
  assert.ok((await procedure.schemaState()).unvollstaendig, 'unchanged');
  // with --yes
  const r = cli('rollback', run.sicherung, '--yes', '--ignore-connections');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const later = await procedure.schemaState();
  assert.equal(later.unvollstaendig, null, 'marker is gone');
  assert.deepEqual(later.angewendet, schemaBefore, 'state from before the update, not migrated again');
  assert.deepEqual(later.ausstehend, [LATEST]);
  const now = await chainOf(company.id);
  assert.deepEqual(now.slice(0, chainBefore.length), chainBefore, 'all earlier links unchanged');
  assert.equal((await archive.verify(company.id, { deep: true })).ok, true);
  assert.match(r.stdout, /previous state backed up/);
  // The server may start again with this state (on start the procedure then runs as usual)
  const p = await procedure.check();
  assert.equal(p.schema.unvollstaendig, null);
});

test('way back without a server: a table with a foreign key from an earlier migration of the same run does not block restoring', opts, async () => {
  const { spawnSync } = require('child_process');
  const company = await companyWithChain();
  await makePending();
  await db.run('DROP TABLE IF EXISTS probe_fk');
  const chainBefore = await chainOf(company.id);
  const original = db.migrate;
  db.migrate = async (o) => {
    await original(o);
    // like a new migration that refers to users/companies; the dump of the backup does not know the table
    await db.run('CREATE TABLE probe_fk (id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id), company_id INTEGER REFERENCES companies(id))');
    throw new Error('Probe: second migration fails');
  };
  let run;
  try {
    run = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.equal(run.veraendert, true);
  assert.ok(run.sicherung);
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'maintenance.js'), ...args], { env: process.env, encoding: 'utf8' });
  const r = cli('rollback', run.sicherung, '--yes', '--ignore-connections');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const found = await db.get("SELECT to_regclass('probe_fk') AS t");
  assert.equal(found.t, null, 'table of the failed migration is gone');
  assert.equal((await procedure.schemaState()).unvollstaendig, null, 'marker is gone');
  const now = await chainOf(company.id);
  assert.deepEqual(now.slice(0, chainBefore.length), chainBefore);
  assert.equal((await archive.verify(company.id, { deep: true })).ok, true);
});

test('the update refuses if pg_dump does not match the major version of the server (a way back would not be possible)', opts, async () => {
  await companyWithChain();
  await makePending();
  const before = process.env.BELEGBAUM_PG_DUMP;
  const dir = fs.mkdtempSync(path.join(tmp, 'wrong-'));
  const wrong = path.join(dir, 'pg_dump');
  fs.writeFileSync(wrong, '#!/bin/sh\necho "pg_dump (PostgreSQL) 99.0"\n', { mode: 0o755 });
  process.env.BELEGBAUM_PG_DUMP = wrong;
  const backupsBefore = backupFiles().length;
  try {
    const r = await procedure.update();
    assert.equal(r.ok, false);
    assert.equal(r.veraendert, false);
    assert.equal(r.art, 'werkzeug');
    assert.match(r.fehler, /could not be restored/);
    assert.equal(await isApplied(LATEST), false, 'nothing migrated');
    assert.equal(backupFiles().length, backupsBefore, 'no backup');
    assert.equal((await procedure.schemaState()).unvollstaendig, null, 'no marker');
  } finally {
    if (before === undefined) delete process.env.BELEGBAUM_PG_DUMP;
    else process.env.BELEGBAUM_PG_DUMP = before;
  }
});

/** Call of the CLI as a process of its own (exit code and output as for the operator). */
function cli(...args) {
  const { spawnSync } = require('child_process');
  return spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'maintenance.js'), ...args], { env: process.env, encoding: 'utf8' });
}

/** Script that runs instead of a pg tool (throwaway folder). */
function toolScript(name, content) {
  const file = path.join(fs.mkdtempSync(path.join(tmp, 'tool-')), name);
  fs.writeFileSync(file, `#!/bin/sh\n${content}\n`, { mode: 0o755 });
  return file;
}

test('records: an update that loses a user does not pass the post-check; otherwise the output shows the records', opts, async () => {
  await companyWithChain();
  await makePending();
  const messages = [];
  const ok = await procedure.update({ report: (_s, t) => messages.push(t) });
  assert.equal(ok.ok, true, ok.fehler);
  assert.ok(messages.some((t) => /^Records kept: .*1 user.*1 company/.test(t)), messages.join(' | '));
  assert.ok(messages.some((t) => /^Chain intact: 1 company, \d+ chain links, 2 archive versions, checked deeply\.$/.test(t)), messages.join(' | '));

  await makePending();
  const original = db.migrate;
  const before = await db.get('SELECT COUNT(*) AS n FROM users');
  db.migrate = async (o) => {
    const r = await original(o);
    // a faulty migration that clears away a user together with the membership
    await db.run('DELETE FROM company_users WHERE user_id=(SELECT MIN(id) FROM users)');
    await db.run('DELETE FROM users WHERE id=(SELECT MIN(id) FROM users)');
    return r;
  };
  let run;
  try {
    run = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.equal(run.ok, false);
  assert.equal(run.schritt, 'nachpruefung');
  assert.equal(run.art, 'bestand', 'missing records: only the way back helps ' + run.details.join(' / '));
  assert.equal(run.veraendert, true);
  assert.ok(run.details.some((d) => /^Users: \d+ → \d+/.test(d)), run.details.join(' | '));
  assert.ok(run.details.some((d) => /Users with ID/.test(d)));
  assert.ok(Number(before.n) >= 1);
});

test('resuming: the seal from before the aborted update is checked, the chain link names all migrations', opts, async () => {
  const company = await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    await original(o);
    throw new Error('Probe: abort after the migration');
  };
  let first;
  try {
    first = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.equal(first.veraendert, true);
  // The initial state is in the log as the anchor "begonnen", written BEFORE the marker
  const anchor = (await procedure.readUpdateLog(10)).find((e) => e.ereignis === 'begonnen');
  assert.ok(anchor, 'anchor in the log');
  assert.ok(Array.isArray(anchor.siegel) && anchor.siegel.length === 1, 'seal in the anchor');
  assert.ok(anchor.bestand && anchor.bestand.zahlen.users >= 1, 'records in the anchor');
  assert.ok(anchor.fingerabdruck && Object.keys(anchor.fingerabdruck).length === 1, 'fingerprint in the anchor (also with an intact chain)');
  assert.equal(anchor.sicherung, first.sicherung);

  // Chain rewritten in between (same length, valid hashes): the resumption refuses
  await tamper(`DELETE FROM audit_chain WHERE company_id=${company.id}`);
  await db.exec(`DELETE FROM activity_log WHERE company_id=${company.id}`);
  for (const i of [1, 2, 3]) await archive.appendAuditEntry(company.id, { entity: 'test', action: 'probe', message: `Different ${i}`, payload: { i } });
  const refused = await procedure.update();
  assert.equal(refused.ok, false);
  assert.equal(refused.veraendert, true);
  assert.equal(refused.art, 'fingerabdruck');
  assert.equal(refused.schritt, 'vorpruefung');
  assert.match(refused.fehler, /changed since the aborted update/);
  assert.ok((await procedure.schemaState()).unvollstaendig, 'marker stays');
});

test('resuming: the chain link also names the migrations of the aborted run', opts, async () => {
  const company = await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    await original(o);
    throw new Error('Probe: abort after the migration');
  };
  try {
    await procedure.update();
  } finally {
    db.migrate = original;
  }
  const second = await procedure.update();
  assert.equal(second.ok, true, second.fehler);
  assert.deepEqual(second.migrationen, []);
  const link = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(link.message, new RegExp(`1 Migration \\(${LATEST}\\)`));
});

test('log: program version per run; an abort names the version of the last successful run', opts, async () => {
  await companyWithChain();
  const buildBefore = process.env.BELEGBAUM_BUILD;
  try {
    process.env.BELEGBAUM_BUILD = 'aaa1111';
    await makePending();
    const ok = await procedure.update();
    assert.equal(ok.ok, true, ok.fehler);
    assert.equal((await procedure.readUpdateLog(1))[0].commit, 'aaa1111');

    process.env.BELEGBAUM_BUILD = 'bbb2222';
    await makePending();
    const original = db.migrate;
    db.migrate = async (o) => {
      await original(o);
      throw new Error('Probe: abort after the migration');
    };
    let run;
    try {
      run = await procedure.update();
    } finally {
      db.migrate = original;
    }
    assert.equal(run.veraendert, true);
    assert.equal(run.commit, 'bbb2222');
    assert.equal(run.vorherigerStand.commit, 'aaa1111');
    const out = cli('update', '--json', '--ignore-connections');
    // the resumption runs through without an error here; what matters is that the JSON output does not contain the seal
    assert.ok(!/"siegel"/.test(out.stdout));
  } finally {
    if (buildBefore === undefined) delete process.env.BELEGBAUM_BUILD;
    else process.env.BELEGBAUM_BUILD = buildBefore;
  }
});

test('tidying up: only the latest update backups stay, with an open update all of them', opts, async () => {
  await companyWithChain();
  for (const n of fs.readdirSync(process.env.BELEGBAUM_BACKUP_DIR)) fs.rmSync(path.join(process.env.BELEGBAUM_BACKUP_DIR, n), { force: true });
  for (let i = 0; i < 7; i += 1) await backup.createBackup({ kind: 'update' });
  assert.equal(backupFiles().length, 7);
  // open update: nothing is deleted
  await db.run('INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT (id) DO NOTHING', procedure.INCOMPLETE_MARKER);
  assert.deepEqual(await backup.pruneUpdateBackups(5), []);
  await db.run('DELETE FROM schema_migrations WHERE id=?', procedure.INCOMPLETE_MARKER);
  const removed = await backup.pruneUpdateBackups(5);
  assert.equal(removed.length, 2);
  assert.equal(backupFiles().length, 5);
  // it is the oldest ones that go
  assert.ok(removed.every((n) => backupFiles().every((b) => n < b)));
});

test('way back: first names what was created after the backup and demands --accept-losses; afterwards it is gone', opts, async () => {
  const company = await companyWithChain();
  const saved = await backup.createBackup({ kind: 'update' });
  assert.ok(Array.isArray(saved.chain) && saved.chain[0].chain_links >= 3, 'chain state in the manifest');
  await utils.log(company.id, null, 'test', null, 'probe', 'after the backup 1');
  await utils.log(company.id, null, 'test', null, 'probe', 'after the backup 2');
  const chainBefore = (await chainOf(company.id)).length;

  const without = cli('rollback', saved.name, '--yes', '--ignore-connections');
  assert.equal(without.status, 64, without.stdout + without.stderr);
  assert.match(without.stdout, /Company \d+ \(.*\): 2 chain links/);
  assert.match(without.stdout, /--accept-losses/);
  assert.equal((await chainOf(company.id)).length, chainBefore, 'unchanged without a confirmation');

  const withYes = cli('rollback', saved.name, '--yes', '--accept-losses', '--ignore-connections');
  assert.equal(withYes.status, 0, withYes.stdout + withYes.stderr);
  assert.match(withYes.stdout, /Records: 1 user, 1 company/);
  // 3 links from the backup + the link "Datensicherung wiederhergestellt"; the two later ones are gone
  const after = await chainOf(company.id);
  assert.equal(after.length, chainBefore - 2 + 1);
  const link = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(link.message, /nicht in der Sicherung, nur in belegbaum-.*-pre-restore\.tar\.gz: Firma \d+ \(.*\): 2 Kettenglieder/);

  // Control: without a loss no confirmation is needed
  const fresh = await backup.createBackup({ kind: 'update' });
  const clear = cli('rollback', fresh.name, '--yes', '--ignore-connections');
  assert.equal(clear.status, 0, clear.stdout + clear.stderr);
  assert.match(clear.stdout, /Nothing is lost/);
});

test('restore: if pg_restore aborts in the middle, the database stays unchanged and no backup is left behind', opts, async () => {
  const company = await companyWithChain();
  const saved = await backup.createBackup({ kind: 'update' });
  const users = (await db.all('SELECT id FROM users ORDER BY id')).map((u) => u.id);
  const migrations = (await db.all('SELECT id FROM schema_migrations ORDER BY id')).map((m) => m.id);
  const chainBefore = await chainOf(company.id);
  const filesBefore = backupFiles();

  const before = process.env.BELEGBAUM_PG_RESTORE;
  // prints SQL that would delete the user table, and then aborts
  process.env.BELEGBAUM_PG_RESTORE = toolScript('pg_restore', "echo 'SELECT 1;'; sleep 1; echo 'error in the middle of restoring' >&2; exit 1");
  try {
    await assert.rejects(
      () => backup.restoreBackup({ archivePath: backup.backupPath(saved.name), label: saved.name, migrate: false }),
      /** @param {any} e */ (e) => e.status === 500 && /Restoring failed/.test(e.message) && /error in the middle of restoring/.test(e.raw) && e.veraendert === false
    );
  } finally {
    if (before === undefined) delete process.env.BELEGBAUM_PG_RESTORE;
    else process.env.BELEGBAUM_PG_RESTORE = before;
  }
  assert.deepEqual((await db.all('SELECT id FROM users ORDER BY id')).map((u) => u.id), users, 'users unchanged');
  assert.deepEqual((await db.all('SELECT id FROM schema_migrations ORDER BY id')).map((m) => m.id), migrations);
  assert.deepEqual(await chainOf(company.id), chainBefore, 'chain unchanged');
  assert.deepEqual(backupFiles(), filesBefore, 'no pre-restore backup left behind');
});

test('restore: without psql, rollback says so beforehand and creates no backup', opts, async () => {
  await companyWithChain();
  const saved = await backup.createBackup({ kind: 'update' });
  const filesBefore = backupFiles();
  const before = process.env.BELEGBAUM_PSQL;
  process.env.BELEGBAUM_PSQL = '/does/not/exist/psql';
  try {
    const r = cli('rollback', saved.name, '--yes', '--ignore-connections');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /psql was not found/);
  } finally {
    if (before === undefined) delete process.env.BELEGBAUM_PSQL;
    else process.env.BELEGBAUM_PSQL = before;
  }
  assert.deepEqual(backupFiles(), filesBefore);
});

test('restore in the interface: the migrations afterwards are in the chain link', opts, async () => {
  const company = await companyWithChain();
  await makePending();
  const saved = await backup.createBackup({ kind: 'update' });
  const r = await backup.restoreBackup({ archivePath: backup.backupPath(saved.name), label: saved.name });
  assert.deepEqual(r.migrated, [LATEST]);
  const link = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(link.message, new RegExp(`danach migriert: ${LATEST}`));
});

test('known chain fault: update only with a reason, the fault stays unrepaired and is noted in the log and the chain', opts, async () => {
  const company = await companyWithChain();
  await tamper(`UPDATE audit_chain SET message='tampered' WHERE company_id=${company.id} AND seq=2`);
  await makePending();
  // without a reason and with a reason that is too short: abort in the pre-check
  const without = await procedure.update();
  assert.equal(without.ok, false);
  assert.equal(without.veraendert, false);
  assert.equal(without.art, 'kette');
  assert.equal(without.schritt, 'vorpruefung');
  assert.match(without.fehler, /already not intact before the update/);
  assert.equal(await isApplied(LATEST), false);
  const short = await procedure.update({ knownFault: 'is known' });
  assert.equal(short.ok, false);
  assert.equal(short.art, 'kette');
  assert.equal(short.schritt, 'vorpruefung');
  assert.match(short.fehler, /too short/);
  assert.equal(await isApplied(LATEST), false);
  // exactly three words are not enough, four are the limit
  const three = await procedure.update({ knownFault: 'Link two known' });
  assert.match(three.fehler, /too short/);
  assert.equal(await isApplied(LATEST), false);

  const chainBefore = await chainOf(company.id);
  const reason = 'Link 2 changed in the restore test 2026-12-01, see process documentation 12';
  const messages = [];
  const r = await procedure.update({ knownFault: reason, report: (_s, t) => messages.push(t) });
  assert.equal(r.ok, true, r.fehler);
  assert.equal(await isApplied(LATEST), true);
  assert.ok(messages.some((t) => /confirmed as known/.test(t)));
  assert.ok(!messages.some((t) => /^Chain intact:/.test(t)), 'with a confirmed fault no intact chain is claimed');
  // the fault has not been repaired: link 2 stays as it was; exactly one link was added
  const chainAfter = await chainOf(company.id);
  assert.deepEqual(chainAfter.slice(0, chainBefore.length), chainBefore);
  assert.equal(chainAfter.length, chainBefore.length + 1);
  const link = await db.get('SELECT message FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  assert.match(link.message, /trotz bekannter Kettenstörung \(Begründung: Link 2 changed in the restore test/);
  const [entry] = await procedure.readUpdateLog(1);
  assert.equal(entry.kette_bekannt, reason);
  // the check stays honestly red
  assert.equal((await procedure.check()).ok, false);
});

test('known chain fault: another or new fault during the update is still a finding', opts, async () => {
  const company = await companyWithChain();
  await tamper(`UPDATE audit_chain SET message='tampered' WHERE company_id=${company.id} AND seq=2`);
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    // the "migration" additionally changes another link: that is not what was confirmed
    await tamper(`UPDATE audit_chain SET message='one more' WHERE company_id=${company.id} AND seq=1`);
    return res;
  };
  let r;
  try {
    r = await procedure.update({ knownFault: 'Link two is known' }); // exactly four words: the limit applies
  } finally {
    db.migrate = original;
  }
  assert.equal(r.ok, false);
  assert.equal(r.schritt, 'nachpruefung');
  assert.equal(r.veraendert, true);
});

test('CLI: --known-chain-fault needs a value, unknown options are refused', opts, async () => {
  const a = cli('update', '--known-chain-fault');
  assert.equal(a.status, 64, a.stdout + a.stderr);
  assert.match(a.stderr, /needs a value/);
  const b = cli('update', '--unknown');
  assert.equal(b.status, 64);
});

test('losses when restoring: unknown without a chain state; archive versions, new companies and users count; a different chain is an upper limit', opts, async () => {
  const company = await companyWithChain();
  const now = await db.get('SELECT COUNT(*) AS n FROM audit_chain WHERE company_id=?', company.id);
  const versions = await db.get('SELECT COUNT(*) AS n FROM archive_documents WHERE company_id=?', company.id);
  const lastLink = await db.get('SELECT hash FROM audit_chain WHERE company_id=? ORDER BY seq DESC LIMIT 1', company.id);
  const lastVersion = await db.get('SELECT hash FROM archive_documents WHERE company_id=? ORDER BY id DESC LIMIT 1', company.id);
  const users = (await db.all('SELECT id FROM users ORDER BY id')).map((u) => u.id);
  // older backups carry no chain state: unknown, not "nothing is lost"
  assert.equal(await backup.lossesAgainst(null), null);
  assert.equal(await backup.lossesAgainst({}), null);
  assert.equal(await backup.lossesAgainst({ chain: 'broken' }), null);
  // state as now (with hashes): nothing is lost
  const same = { chain: [{ company_id: company.id, chain_links: Number(now.n), chain_last_hash: lastLink.hash, archive_versions: Number(versions.n), archive_last_hash: lastVersion.hash }], user_ids: users };
  const none = await backup.lossesAgainst(same);
  assert.deepEqual(none, { firmen: [], benutzer: [] });
  assert.equal(backup.noLosses(none), true);
  assert.equal(backup.noLosses(null), false);
  // only archive versions are more recent (without a hash of the backup: difference): one version is lost, no chain
  // link
  const onlyDocuments = await backup.lossesAgainst({ chain: [{ company_id: company.id, chain_links: Number(now.n), archive_versions: Number(versions.n) - 1 }] });
  assert.deepEqual(onlyDocuments.firmen.map((f) => [f.chain_links, f.archive_versions, f.abweichend]), [[0, 1, false]]);
  assert.deepEqual(backup.lossText(onlyDocuments), [`Company ${company.id} (Test GmbH): 1 archive version`]);
  // a company that was not in the backup yet is lost together with its chain
  const added = await backup.lossesAgainst({ chain: [{ company_id: company.id + 1000, chain_links: 5, archive_versions: 5 }] });
  assert.deepEqual(added.firmen.map((f) => [f.chain_links, f.archive_versions]), [[Number(now.n), Number(versions.n)]]);
  // different chain: same length, different last hash (e.g. after an earlier way back) → upper limit instead of
  // "nothing"
  const differing = await backup.lossesAgainst({ chain: [{ company_id: company.id, chain_links: Number(now.n), chain_last_hash: 'other-hash', archive_versions: Number(versions.n), archive_last_hash: lastVersion.hash }], user_ids: users });
  assert.deepEqual(differing.firmen.map((f) => [f.chain_links, f.archive_versions, f.abweichend]), [[Number(now.n), 0, true]]);
  assert.match(backup.lossText(differing)[0], /upper limit/);
  // users created only after the backup are named
  const withUsers = await backup.lossesAgainst({ ...same, user_ids: [] });
  assert.equal(withUsers.benutzer.length, users.length);
  assert.match(backup.lossText(withUsers).at(-1), /^1 user created after the backup \(.+@.+\)$/);
  // Plural
  assert.match(backup.lossText({ firmen: [{ company_id: 1, name: 'X', chain_links: 3, archive_versions: 2, abweichend: false }], benutzer: [] })[0], /3 chain links and 2 archive versions/);
  assert.match(backup.lossText({ firmen: [{ company_id: 1, name: 'X', chain_links: 1, archive_versions: 0, abweichend: false }], benutzer: [] })[0], /1 chain link$/);
});

test('known chain fault: a second break or a changed document archive after the confirmed one is recognised, not reported as "intact"', opts, async () => {
  const company = await companyWithChain();
  await tamper(`UPDATE audit_chain SET message='tampered' WHERE company_id=${company.id} AND seq=2`);
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    // second break AFTER the confirmed one (verify no longer reports it while the first exists) and a changed archive
    await tamper(`UPDATE audit_chain SET message='second break' WHERE company_id=${company.id} AND seq=3`);
    await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
    try {
      await db.exec(`UPDATE archive_documents SET number='TAMPERED' WHERE company_id=${company.id} AND id=(SELECT MAX(id) FROM archive_documents WHERE company_id=${company.id})`);
    } finally {
      await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
    }
    return res;
  };
  let r;
  try {
    r = await procedure.update({ knownFault: 'Link two is known and documented' });
  } finally {
    db.migrate = original;
  }
  assert.equal(r.ok, false);
  assert.equal(r.schritt, 'nachpruefung');
  assert.equal(r.veraendert, true);
  assert.ok(r.details.some((d) => /The chain up to the state from before the update is no longer the same/.test(d)), r.details.join(' | '));
  assert.ok(r.details.some((d) => /The document archive up to the state from before the update is no longer the same/.test(d)), r.details.join(' | '));
});

test('resuming after a way back outside maintenance.js: the latest run without a marker counts, not the one before', opts, async () => {
  await companyWithChain();
  const abortUpdate = async () => {
    await makePending();
    const original = db.migrate;
    db.migrate = async (o) => {
      await original(o);
      throw new Error('Probe: abort after the migration');
    };
    try {
      return await procedure.update();
    } finally {
      db.migrate = original;
    }
  };
  // Run A aborts; the way back happens outside (like belegbaum-host rollback): no log entry about it
  await makePending();
  const state = await backup.createBackup({ kind: 'update' });
  const a = await abortUpdate();
  assert.equal(a.veraendert, true);
  const linesBeforeRollback = fs.readFileSync(procedure.updateLogFile(), 'utf8');
  const r = cli('rollback', state.name, '--yes', '--accept-losses', '--ignore-connections');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  fs.writeFileSync(procedure.updateLogFile(), linesBeforeRollback); // the way-back entry is missing, as with the host script
  // a draft deleted regularly between the runs: the data counts of run A no longer apply
  await db.run('DELETE FROM invoices WHERE id=(SELECT MAX(id) FROM invoices)');
  const b = await abortUpdate();
  assert.equal(b.veraendert, true);
  const open = await procedure.openRun();
  assert.equal(open.erster.sicherung, b.sicherung, 'the open run begins at run B');
  const resumed = await procedure.update();
  assert.equal(resumed.ok, true, resumed.fehler + ' ' + (resumed.details || []).join(' | '));
  assert.equal(resumed.sicherung, b.sicherung);
  // `record-rollback` (called by the host script) ends an open run in the log
  const c = await abortUpdate();
  assert.equal(c.veraendert, true);
  const v = cli('record-rollback', 'belegbaum-x-update.tar.gz');
  assert.equal(v.status, 0, v.stdout + v.stderr);
  assert.equal((await procedure.openRun()).eintraege.length, 0);
});

test('previous program version: a way-back entry does not count as a successful run', opts, async () => {
  await companyWithChain();
  const buildBefore = process.env.BELEGBAUM_BUILD;
  try {
    process.env.BELEGBAUM_BUILD = 'aaaa-X';
    await makePending();
    assert.equal((await procedure.update()).ok, true);
    process.env.BELEGBAUM_BUILD = 'bbbb-Y';
    await procedure.recordRollback({ sicherung: 'belegbaum-x-update.tar.gz' }); // way back with program Y
    process.env.BELEGBAUM_BUILD = 'cccc-Z';
    await makePending();
    const original = db.migrate;
    db.migrate = async (o) => {
      await original(o);
      throw new Error('Probe: abort after the migration');
    };
    let run;
    try {
      run = await procedure.update();
    } finally {
      db.migrate = original;
    }
    assert.equal(run.vorherigerStand.commit, 'aaaa-X', 'Y never ran successfully');
  } finally {
    if (buildBefore === undefined) delete process.env.BELEGBAUM_BUILD;
    else process.env.BELEGBAUM_BUILD = buildBefore;
  }
});

test('restore: maintenance mode already applies before the backup of the present state (nothing confirmed gets lost in between)', opts, async () => {
  await companyWithChain();
  const saved = await backup.createBackup({ kind: 'update' });
  const originalDump = process.env.BELEGBAUM_PG_DUMP;
  const originalRestore = process.env.BELEGBAUM_PG_RESTORE;
  const marker = path.join(tmp, 'pre-dump-ran');
  // slows pg_dump down, so that the test can look in the middle of the backup; reports that it ran
  process.env.BELEGBAUM_PG_DUMP = toolScript('pg_dump', `touch "${marker}"; sleep 2; exec "${originalDump || 'pg_dump'}" "$@"`);
  try {
    const run = backup.restoreBackup({ archivePath: backup.backupPath(saved.name), label: saved.name, migrate: false });
    const deadline = Date.now() + 15000;
    while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(marker), 'the backup of the present state is running');
    assert.equal(maintenance.status().active, true, 'maintenance mode is already active while it runs');
    await run;
  } finally {
    if (originalDump === undefined) delete process.env.BELEGBAUM_PG_DUMP;
    else process.env.BELEGBAUM_PG_DUMP = originalDump;
    if (originalRestore === undefined) delete process.env.BELEGBAUM_PG_RESTORE;
    else process.env.BELEGBAUM_PG_RESTORE = originalRestore;
  }
  assert.equal(maintenance.status().active, false, 'free again afterwards');
});

/** Foreign database connection (like a running server) until `end()` is called. */
async function foreignConnection() {
  const { Client } = require('pg');
  const c = new Client({
    host: process.env.PGHOST || '127.0.0.1', port: Number(process.env.PGPORT || 5432), user: process.env.PGUSER || 'belegbaum',
    password: process.env.PGPASSWORD || 'belegbaum', database: process.env.PGDATABASE, application_name: 'belegbaum-server-probe',
  });
  await c.connect();
  return { end: () => c.end() };
}

test('resuming: an early failed attempt in between (open connection) does not hide the loss of records', opts, async () => {
  await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const r = await original(o);
    await db.run('DELETE FROM company_users WHERE user_id=(SELECT MIN(id) FROM users)');
    await db.run('DELETE FROM users WHERE id=(SELECT MIN(id) FROM users)');
    return r;
  };
  let first;
  try {
    first = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.equal(first.art, 'bestand');
  assert.equal(first.veraendert, true);

  // the second attempt fails early on an open connection: the database counts as changed all the same
  const foreign = await foreignConnection();
  let early;
  try {
    early = await procedure.update();
  } finally {
    await foreign.end();
  }
  assert.equal(early.ok, false);
  assert.equal(early.art, 'verbindungen');
  assert.equal(early.veraendert, true, 'the marker is set: not "nothing changed"');
  assert.equal((await procedure.readUpdateLog(1))[0].fortsetzung, true);

  // third attempt: the loss of data is still recognised (pre-check), the way back is named
  const third = await procedure.update();
  assert.equal(third.ok, false);
  assert.equal(third.art, 'bestand');
  assert.equal(third.schritt, 'vorpruefung');
  assert.equal(third.sicherung, first.sicherung, 'the backup of the first run is also there after an abort in the pre-check');
  assert.ok(third.details.some((d) => /^Users: \d+ → \d+/.test(d)), third.details.join(' | '));
  assert.ok((await procedure.schemaState()).unvollstaendig, 'marker stays');
});

test('openRun: the latest anchor "begonnen" counts; runs in between do not hide it, older anchors are not used', opts, async () => {
  await companyWithChain();
  const line = (e) => JSON.stringify({ at: new Date().toISOString(), quelle: 'befehl', version: '0.9.0', migrationen: [], ausstehend: [], firmen: 1, ...e }) + '\n';
  const anchor = (name) => line({ ereignis: 'begonnen', sicherung: name, siegel: [], bestand: { zahlen: {}, benutzer: [], firmen: [] }, fingerabdruck: {}, ausstehend: ['0042_x'] });
  fs.writeFileSync(procedure.updateLogFile(), [
    anchor('belegbaum-old-update.tar.gz'), // earlier update, taken back outside (no entry about it)
    line({ ok: false, veraendert: true, sicherung: 'belegbaum-old-update.tar.gz', schritt: 'migration' }),
    anchor('belegbaum-new-update.tar.gz'),
    line({ ok: false, veraendert: false, unerreichbar: true, schritt: 'vorpruefung' }),
    line({ ok: false, veraendert: false, schritt: 'vorpruefung', fehler: 'SSL' }), // every failed attempt in between
    line({ ok: false, veraendert: true, fortsetzung: true, schritt: 'nachpruefung' }),
  ].join(''));
  const open = await procedure.openRun();
  assert.equal(open.erster.sicherung, 'belegbaum-new-update.tar.gz');
  assert.equal(open.eintraege.length, 4, 'the anchor and the three runs after it');
  assert.deepEqual(open.migrationen, ['0042_x'], 'the migrations of the update are in the anchor');

  // a completed run or way back ends the open update: no anchor any more
  fs.appendFileSync(procedure.updateLogFile(), line({ ok: true, schritt: 'zurueck', veraendert: true }));
  const later = await procedure.openRun();
  assert.equal(later.erster, null);
  assert.equal(later.eintraege.length, 0);
  // without any anchor (log lost, runs without a marker): no first one
  fs.writeFileSync(procedure.updateLogFile(), line({ ok: false, veraendert: true, sicherung: 'belegbaum-x-update.tar.gz', schritt: 'migration' }));
  assert.equal((await procedure.openRun()).erster, null, 'a run without an anchor begins nothing');
});

test('program version: without BELEGBAUM_BUILD the Git commit of the program folder (12 characters)', opts, async () => {
  const before = process.env.BELEGBAUM_BUILD;
  delete process.env.BELEGBAUM_BUILD;
  try {
    const state = procedure.programVersion();
    // in the working directory with Git: commit; without (image without .git): null – both are honest, never a
    // placeholder
    if (fs.existsSync(path.join(__dirname, '..', '..', '.git'))) assert.match(state, /^[0-9a-f]{12}$/);
    else assert.equal(state, null);
    process.env.BELEGBAUM_BUILD = 'x'.repeat(60);
    assert.equal(procedure.programVersion().length, 40, 'long identifiers are shortened');
  } finally {
    if (before === undefined) delete process.env.BELEGBAUM_BUILD;
    else process.env.BELEGBAUM_BUILD = before;
  }
});

test('known chain fault: the fingerprint of the first run also applies when resuming (no way around it with a second attempt)', opts, async () => {
  const company = await companyWithChain();
  await tamper(`UPDATE audit_chain SET message='tampered' WHERE company_id=${company.id} AND seq=2`);
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    await tamper(`UPDATE audit_chain SET message='second break' WHERE company_id=${company.id} AND seq=3`);
    return res;
  };
  let first;
  try {
    first = await procedure.update({ knownFault: 'Link two is known' });
  } finally {
    db.migrate = original;
  }
  assert.equal(first.ok, false);
  assert.equal(first.art, 'fingerabdruck', 'only the way back helps');
  // The cause is gone, but the change to link 3 is not: a second attempt must not call it "unchanged"
  const second = await procedure.update({ knownFault: 'Link two is known' });
  assert.equal(second.ok, false, 'the second attempt does not report "unchanged"');
  assert.equal(second.art, 'fingerabdruck');
  assert.equal(second.schritt, 'vorpruefung');
  assert.match(second.fehler, /changed since the aborted update/);
  assert.ok((await procedure.schemaState()).unvollstaendig, 'marker stays');
});

test('losses when restoring: a chain shorter than the one in the backup counts as different (upper limit)', opts, async () => {
  const company = await companyWithChain();
  const now = Number((await db.get('SELECT COUNT(*) AS n FROM audit_chain WHERE company_id=?', company.id)).n);
  const v = await backup.lossesAgainst({ chain: [{ company_id: company.id, chain_links: now + 2, chain_last_hash: 'other', archive_versions: 0 }], user_ids: [] });
  assert.deepEqual(v.firmen.map((f) => [f.chain_links, f.abweichend]), [[now, true]]);
});

test('resuming without an initial state in the log: no green line, only the way back', opts, async () => {
  await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    await original(o);
    throw new Error('Probe: abort after the migration');
  };
  try {
    await procedure.update();
  } finally {
    db.migrate = original;
  }
  fs.rmSync(procedure.updateLogFile(), { force: true }); // file lost
  const r = await procedure.update();
  assert.equal(r.ok, false);
  assert.equal(r.art, 'anker');
  assert.equal(r.veraendert, true);
  assert.match(r.fehler, /initial state .* is missing in the update log/);
  assert.ok((await procedure.schemaState()).unvollstaendig, 'marker stays');
});

test('process killed in the middle of the migration (SIGKILL): the initial state is in the log, resuming recognises the loss of records', opts, async () => {
  const { spawn } = require('child_process');
  await companyWithChain();
  await makePending();
  const patch = path.join(fs.mkdtempSync(path.join(tmp, 'patch-')), 'patch.js');
  fs.writeFileSync(patch, `
    const db = require(${JSON.stringify(path.join(__dirname, '..', '..', 'src', 'db'))});
    const original = db.migrate;
    db.migrate = async (o) => {
      const r = await original(o);
      await db.run('DELETE FROM company_users WHERE user_id=(SELECT MIN(id) FROM users)');
      await db.run('DELETE FROM users WHERE id=(SELECT MIN(id) FROM users)');
      await new Promise((x) => setTimeout(x, 30000)); // the process is killed here
      return r;
    };  `);
  const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'maintenance.js'), 'update', '--ignore-connections'], {
    env: { ...process.env, NODE_OPTIONS: `--require=${patch}` }, stdio: 'ignore',
  });
  const exited = new Promise((r) => child.on('exit', r));
  // wait until the users are gone (the migration has run and the marker is there), then kill hard
  const giveUpAt = Date.now() + 30000;
  for (;;) {
    const n = await db.get('SELECT COUNT(*) AS n FROM users');
    if (Number(n.n) === 0 || Date.now() > giveUpAt) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  await exited;
  assert.ok((await procedure.schemaState()).unvollstaendig, 'marker is set');
  const anchor = (await procedure.readUpdateLog(10)).find((e) => e.ereignis === 'begonnen');
  assert.ok(anchor && anchor.sicherung && anchor.fingerabdruck, 'the anchor is there although the run never finished');
  const resumed = await procedure.update({ ignoreConnections: true });
  assert.equal(resumed.ok, false);
  assert.equal(resumed.art, 'bestand');
  assert.equal(resumed.sicherung, anchor.sicherung, 'the message names the way back');
  assert.ok((await procedure.schemaState()).unvollstaendig, 'marker stays');
});

test('a migration that breaks a previously intact chain in the middle: only the way back, also with --known-chain-fault when resuming', opts, async () => {
  const company = await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    await tamper(`UPDATE audit_chain SET message='changed by the migration' WHERE company_id=${company.id} AND seq=2`);
    return res;
  };
  let first;
  try {
    first = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.equal(first.ok, false);
  assert.equal(first.schritt, 'nachpruefung');
  assert.equal(first.art, 'fingerabdruck', 'only the way back is offered');
  for (const opt of [{}, { knownFault: 'Cause found, see process documentation' }]) {
    const resumed = await procedure.update(opt);
    assert.equal(resumed.ok, false);
    assert.equal(resumed.art, 'fingerabdruck');
    assert.equal(resumed.schritt, 'vorpruefung');
    assert.match(resumed.fehler, /changed since the aborted update/);
    assert.doesNotMatch(resumed.fehler, /already not intact before the update/);
    assert.equal(resumed.sicherung, first.sicherung);
  }
});

test('the update does not begin if the initial state cannot be written to the log', opts, async () => {
  await companyWithChain();
  await makePending();
  fs.rmSync(procedure.updateLogFile(), { force: true });
  fs.mkdirSync(procedure.updateLogFile()); // the log is a folder: writing fails
  const originalError = console.error;
  console.error = () => {};
  let r;
  try {
    r = await procedure.update();
  } finally {
    console.error = originalError;
    fs.rmSync(procedure.updateLogFile(), { recursive: true, force: true });
  }
  assert.equal(r.ok, false);
  assert.equal(r.art, 'protokoll');
  assert.equal(r.veraendert, false, 'nothing changed yet');
  assert.equal(await isApplied(LATEST), false, 'nothing migrated');
  assert.equal((await procedure.schemaState()).unvollstaendig, null, 'no marker');
});

test('a migration appends a wrong link to an intact chain: only the way back; --known-chain-fault does not help when resuming either', opts, async () => {
  const company = await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    const m = await db.get('SELECT MAX(seq) AS s FROM audit_chain WHERE company_id=?', company.id);
    await db.run(
      "INSERT INTO audit_chain (company_id, seq, event_type, payload_hash, prev_hash, hash, occurred_at) VALUES (?, ?, 'probe', 'p', 'wrong-previous', 'h', 'now')",
      company.id, Number(m.s) + 1
    );
    return res;
  };
  let first;
  try {
    first = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.equal(first.ok, false);
  assert.equal(first.art, 'fingerabdruck', 'the update broke the chain: only the way back');
  for (const opt of [{}, { knownFault: 'Cause found, see process documentation' }]) {
    const resumed = await procedure.update(opt);
    assert.equal(resumed.ok, false);
    assert.equal(resumed.art, 'fingerabdruck');
    assert.match(resumed.fehler, /the update itself broke it/);
    assert.doesNotMatch(resumed.fehler, /already not intact before the update/);
  }
  assert.equal((await procedure.check()).offenerArt, 'fingerabdruck', 'the check names only the way back too');
});

test('fingerprint: a column added later to a WORM table is not tampering', opts, async () => {
  await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    await db.exec('ALTER TABLE audit_chain ADD COLUMN IF NOT EXISTS signatur TEXT');
    await db.exec('ALTER TABLE archive_documents ADD COLUMN IF NOT EXISTS signatur TEXT');
    return res;
  };
  let r;
  try {
    r = await procedure.update();
  } finally {
    db.migrate = original;
    await db.exec('ALTER TABLE audit_chain DROP COLUMN IF EXISTS signatur');
    await db.exec('ALTER TABLE archive_documents DROP COLUMN IF EXISTS signatur');
  }
  assert.equal(r.ok, true, r.fehler + ' ' + (r.details || []).join(' | '));
});

test('server start in the container names the backup of the open update (anchor), not that of an earlier one', opts, async () => {
  await companyWithChain();
  const line = (e) => JSON.stringify({ at: new Date().toISOString(), quelle: 'befehl', version: '0.9.0', migrationen: [], ausstehend: [], firmen: 1, ...e }) + '\n';
  fs.writeFileSync(procedure.updateLogFile(), [
    line({ ok: false, veraendert: true, sicherung: 'belegbaum-earlier-update.tar.gz', schritt: 'migration' }),
    line({ ereignis: 'begonnen', sicherung: 'belegbaum-open-update.tar.gz', siegel: [], bestand: { zahlen: {}, benutzer: [], firmen: [] }, fingerabdruck: {} }),
  ].join(''));
  await db.run('INSERT INTO schema_migrations (id) VALUES (?) ON CONFLICT (id) DO NOTHING', procedure.INCOMPLETE_MARKER);
  process.env.BELEGBAUM_CONTAINER = '1';
  try {
    await assert.rejects(() => procedure.onStart({ logger: { log: () => {} } }), /rollback belegbaum-open-update\.tar\.gz --yes/);
  } finally {
    delete process.env.BELEGBAUM_CONTAINER;
    await db.run('DELETE FROM schema_migrations WHERE id=?', procedure.INCOMPLETE_MARKER);
  }
});

test('openRun: more than 200 runs after the anchor do not hide it either', opts, async () => {
  await companyWithChain();
  const line = (e) => JSON.stringify({ at: new Date().toISOString(), quelle: 'befehl', version: '0.9.0', migrationen: [], ausstehend: [], firmen: 1, ...e }) + '\n';
  const many = Array.from({ length: 300 }, () => line({ ok: false, veraendert: true, fortsetzung: true, schritt: 'vorpruefung' })).join('');
  fs.writeFileSync(procedure.updateLogFile(), line({ ereignis: 'begonnen', sicherung: 'belegbaum-far-update.tar.gz' }) + many);
  assert.equal((await procedure.openRun()).erster.sicherung, 'belegbaum-far-update.tar.gz');
});

test('CLI: an unclassified connection error (SSL) reads "not reachable, state unknown", not "not changed"', opts, async () => {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'maintenance.js'), 'update'], {
    env: { ...process.env, PGSSLMODE: 'require' }, encoding: 'utf8',
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /not reachable: this run has changed nothing, and it could not check the state/);
  assert.doesNotMatch(r.stdout, /previous program version can keep running/);
});

test('confirmed fault: an appended link with a wrong previous hash of the same company is recognised', opts, async () => {
  const company = await companyWithChain();
  await tamper(`UPDATE audit_chain SET message='tampered' WHERE company_id=${company.id} AND seq=2`);
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    const m = await db.get('SELECT MAX(seq) AS s FROM audit_chain WHERE company_id=?', company.id);
    await db.run("INSERT INTO audit_chain (company_id, seq, event_type, payload_hash, prev_hash, hash, occurred_at) VALUES (?, ?, 'probe', 'p', 'wrong', 'h', 'now')", company.id, Number(m.s) + 1);
    return res;
  };
  let r;
  try {
    r = await procedure.update({ knownFault: 'Link two is known and documented' });
  } finally {
    db.migrate = original;
  }
  assert.equal(r.ok, false);
  assert.equal(r.art, 'fingerabdruck');
  assert.ok(r.details.some((d) => /an entry was appended after the state from before the update whose previous hash is wrong/.test(d)), r.details.join(' | '));
});

test('"only the way back" lasts until the way back: an early abort afterwards does not change check and server start', opts, async () => {
  const company = await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    const m = await db.get('SELECT MAX(seq) AS s FROM audit_chain WHERE company_id=?', company.id);
    await db.run("INSERT INTO audit_chain (company_id, seq, event_type, payload_hash, prev_hash, hash, occurred_at) VALUES (?, ?, 'probe', 'p', 'wrong', 'h', 'now')", company.id, Number(m.s) + 1);
    return res;
  };
  try {
    await procedure.update();
  } finally {
    db.migrate = original;
  }
  const foreign = await foreignConnection();
  try {
    const early = await procedure.update();
    assert.equal(early.art, 'verbindungen');
  } finally {
    await foreign.end();
  }
  assert.equal((await procedure.check()).offenerArt, 'fingerabdruck');
  await assert.rejects(() => procedure.onStart({ logger: { log: () => {} } }), /cannot be resumed.*Way back: stop the server, then node scripts\/maintenance\.js rollback belegbaum-.*-update\.tar\.gz --yes/);
});

test('resuming without --fast after a first run with --fast: a missing PDF is "not checked", no blame on the update', opts, async () => {
  const company = await companyWithChain();
  const inv = await db.get('SELECT * FROM invoices WHERE company_id=? LIMIT 1', company.id);
  await archive.archiveOriginal(company, 'invoice', inv, Buffer.from('%PDF-1.4 Probe'), null, undefined);
  // The archived PDF was already missing before (only the deep check sees that)
  await db.exec('ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;');
  try {
    await db.exec(`UPDATE archive_documents SET pdf=NULL WHERE company_id=${company.id} AND pdf_hash <> ''`);
  } finally {
    await db.exec('ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;');
  }
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    await original(o);
    throw new Error('Probe: abort after the migration');
  };
  try {
    const first = await procedure.update({ deep: false });
    assert.equal(first.veraendert, true, first.fehler + ' ' + (first.details || []).join(' | '));
  } finally {
    db.migrate = original;
  }
  const resumed = await procedure.update({ deep: true });
  assert.equal(resumed.ok, false);
  assert.equal(resumed.art, 'kette', 'the finding existed at the beginning (not checked): a reason is needed, no blame on the update');
  assert.doesNotMatch(resumed.fehler, /the update itself broke it/);
});

test('rollback with the backup of the aborted update needs no --accept-losses for what the update itself has written', opts, async () => {
  const company = await companyWithChain();
  await makePending();
  const original = db.migrate;
  db.migrate = async (o) => {
    const res = await original(o);
    const m = await db.get('SELECT MAX(seq) AS s FROM audit_chain WHERE company_id=?', company.id);
    await db.run("INSERT INTO audit_chain (company_id, seq, event_type, payload_hash, prev_hash, hash, occurred_at) VALUES (?, ?, 'probe', 'p', 'wrong', 'h', 'now')", company.id, Number(m.s) + 1);
    return res;
  };
  let first;
  try {
    first = await procedure.update();
  } finally {
    db.migrate = original;
  }
  assert.ok(first.sicherung);
  const r = cli('rollback', first.sicherung, '--yes', '--ignore-connections');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /discards what the aborted update itself has written/);
  const later = await procedure.check();
  assert.ok(later.firmen.every((f) => f.ok), 'the chain is intact again afterwards');
  assert.equal(later.schema.unvollstaendig, null, 'marker is gone');
});
