'use strict';

/** Verdict on a restored backup (src/restoreDrill.js): what is a fault of the backup and what is not. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';
const opts = { skip: !enabled };
const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-drill-'));
const previous = { uploads: process.env.BELEGBAUM_UPLOAD_DIR, backups: process.env.BELEGBAUM_BACKUP_DIR };

let db;
let company;
let verdict;

test.beforeEach(async () => {
  if (!enabled) return;
  const helpers = require('../helpers/testDb');
  ({ db } = helpers);
  await helpers.reset();
  process.env.BELEGBAUM_UPLOAD_DIR = uploads;
  process.env.BELEGBAUM_BACKUP_DIR = path.join(uploads, 'backups');
  fs.rmSync(process.env.BELEGBAUM_BACKUP_DIR, { recursive: true, force: true });
  ({ verdict } = require('../../src/restoreDrill'));
  const user = await db.get("INSERT INTO users (email, password_hash, name) VALUES ('owner@example.org', 'x', 'Owner') RETURNING id");
  company = await db.get("INSERT INTO companies (user_id, name) VALUES (?, 'Example GmbH') RETURNING id", user.id);
  for (const text of ['Eintrag 1', 'Eintrag 2']) await require('../../src/utils').log(company.id, null, 'company', company.id, 'updated', text);
});

test.after(async () => {
  for (const [name, value] of [['BELEGBAUM_UPLOAD_DIR', previous.uploads], ['BELEGBAUM_BACKUP_DIR', previous.backups]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(uploads, { recursive: true, force: true });
  await require('../../src/db').pool.end();
});

const attach = (filename) => db.run("INSERT INTO attachments (company_id, entity, filename) VALUES (?,'client',?)", company.id, filename);
const breakChain = () =>
  db.exec("ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain; UPDATE audit_chain SET message='x' WHERE seq=1; ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain");

test('a complete backup passes', opts, async () => {
  fs.writeFileSync(path.join(uploads, 'a.pdf'), 'a');
  await attach('a.pdf');
  const r = await verdict();
  assert.deepEqual([r.ok, r.companies, r.links, r.files, r.findings, r.notes], [true, 1, 2, 1, [], []]);
});

test('a broken chain is a finding, a fault confirmed during an update is a note', opts, async () => {
  await breakChain();
  const broken = await verdict();
  assert.equal(broken.ok, false);
  assert.match(broken.findings.join(), new RegExp(`Company ${company.id}: `));
  const { updateLogFile, reasonWithPlace } = require('../../src/updateProcedure');
  const reason = reasonWithPlace(await require('../../src/archive').verify(company.id, { deep: true }));
  fs.mkdirSync(path.dirname(updateLogFile()), { recursive: true });
  fs.writeFileSync(updateLogFile(), `${JSON.stringify({ ok: true, schritt: 'fertig', migrationen: [], kette_befunde: [{ id: company.id, grund: reason }] })}\n`);
  const known = await verdict();
  assert.equal(known.ok, true, known.findings.join());
  assert.match(known.notes.join(), /confirmed during an update/);
});

test('missing write protection is a finding', opts, async () => {
  await db.exec('ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain');
  try {
    assert.match((await verdict()).findings.join(), /write protection of audit_chain/);
  } finally {
    await db.exec('ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain');
  }
});

test('attachments: one missing file is a note, all missing is a finding', opts, async () => {
  fs.writeFileSync(path.join(uploads, 'a.pdf'), 'a');
  await attach('a.pdf');
  await attach('gone.pdf');
  const one = await verdict();
  assert.deepEqual([one.ok, one.files, one.notes], [true, 1, ['1 of 2 attachments have no file.']]);
  fs.rmSync(path.join(uploads, 'a.pdf'));
  assert.deepEqual((await verdict()).findings, ['2 of 2 attachments have no file.']);
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(uploads, `${i}.pdf`), 'x');
  for (let i = 0; i < 20; i++) await attach(`${i}.pdf`);
  await attach('lost-1.pdf');
  await attach('lost-2.pdf');
  assert.deepEqual((await verdict()).findings, ['4 of 24 attachments have no file.'], 'more than a few are a loss');
});

test('a backup from before the last update passes with a note, one from a newer version does not', opts, async () => {
  const last = await db.get('SELECT id FROM schema_migrations ORDER BY id DESC LIMIT 1');
  await db.run('DELETE FROM schema_migrations WHERE id=?', last.id);
  try {
    const r = await verdict();
    assert.equal(r.ok, true, r.findings.join());
    assert.match(r.notes.join(), /before the last update \(1 migration pending\)/);
  } finally {
    await db.run('INSERT INTO schema_migrations (id) VALUES (?)', last.id);
  }
  await db.run("INSERT INTO schema_migrations (id) VALUES ('9999_future')");
  try {
    assert.match((await verdict()).findings.join(), /newer program version/);
  } finally {
    await db.run("DELETE FROM schema_migrations WHERE id='9999_future'");
  }
});
