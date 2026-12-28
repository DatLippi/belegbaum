'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const backup = require('../src/backup');

test('backup: file names – structure, kind, validation against path traversal', () => {
  const name = backup.buildName('manual', new Date('2026-09-28T16:45:07.123Z'));
  assert.equal(name, 'belegbaum-20260928-164507-manual.tar.gz');
  assert.equal(backup.kindOf(name), 'manual');
  assert.equal(backup.kindOf('belegbaum-20260928-164507-pre-restore.tar.gz'), 'pre-restore');
  for (const bad of ['../belegbaum-20260928-164507-manual.tar.gz', 'belegbaum-x.tar.gz', 'belegbaum-20260928-164507-evil.tar.gz', 'restore-log.jsonl', '', null]) {
    assert.equal(backup.isValidName(bad), false, `should be invalid: ${bad}`);
  }
});

test('backup: pg calls never carry the password in the arguments', () => {
  const env = backup.pgEnv({ PGPASSWORD: 'streng-geheim', PGDATABASE: 'x' });
  assert.equal(env.PGPASSWORD, 'streng-geheim');
  assert.equal(env.PGHOST, '127.0.0.1');
  const args = [...backup.dumpArgs('/tmp/db.dump'), ...backup.restoreSqlArgs('/tmp/db.dump'), ...backup.psqlArgs()];
  assert.ok(!args.some((a) => a.includes('streng-geheim')));
  assert.ok(backup.psqlArgs().includes('--single-transaction'));
  assert.ok(backup.psqlArgs().join(' ').includes('ON_ERROR_STOP=1'));
  assert.ok(backup.dumpArgs('/tmp/db.dump').includes('--format=custom'));
});

test('backup: table of contents of the archive – allowed entries', () => {
  const ok = backup.validateListing(['manifest.json', 'db.dump', 'uploads/', 'uploads/1-ab.pdf'], ['-', '-', 'd', '-']);
  assert.deepEqual(ok, { ok: true });
  assert.equal(backup.validateListing(['./manifest.json', './db.dump', './uploads/'], ['-', '-', 'd']).ok, true);
});

test('backup: table of contents of the archive – symlinks, traversal and foreign files are rejected', () => {
  const base = { names: ['manifest.json', 'db.dump'], types: ['-', '-'] };
  const withEntry = (name, type) => backup.validateListing([...base.names, name], [...base.types, type]);
  assert.equal(withEntry('uploads/link', 'l').ok, false);
  assert.equal(withEntry('uploads/hard', 'h').ok, false);
  assert.equal(withEntry('../etc/passwd', '-').ok, false);
  assert.equal(withEntry('uploads/../../x', '-').ok, false);
  assert.equal(withEntry('uploads/sub/x', '-').ok, false);
  assert.equal(withEntry('server.js', '-').ok, false);
  assert.equal(backup.validateListing(['manifest.json'], ['-']).ok, false, 'db.dump is missing');
  assert.equal(backup.validateListing(['manifest.json', 'db.dump'], ['-']).ok, false, 'the lists do not match');
  assert.equal(backup.validateListing([], []).ok, false);
});

test('backup: manifest – format, completeness and version compatibility', () => {
  const known = ['0001_baseline', '0002_performance_indexes'];
  const good = { format: 1, migrations: ['0001_baseline'], db_sha256: 'abc' };
  assert.equal(backup.checkManifest(good, known).ok, true);
  assert.equal(backup.checkManifest(null, known).status, 400);
  assert.equal(backup.checkManifest({ ...good, format: 2 }, known).status, 400);
  assert.equal(backup.checkManifest({ format: 1, migrations: [] }, known).status, 400);
  // Markers such as "~update-unvollstaendig" are not migrations and do not block a restore
  assert.equal(backup.checkManifest({ ...good, migrations: ['0001_baseline', '~update-unvollstaendig'] }, known).ok, true);
  const newer = backup.checkManifest({ ...good, migrations: ['0001_baseline', '0099_zukunft'] }, known);
  assert.equal(newer.ok, false);
  assert.equal(newer.status, 409);
  assert.match(newer.reason, /0099_zukunft/);
});

test('backup: major version from pg_dump --version', () => {
  assert.equal(backup.parseToolMajor('pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)'), 16);
  assert.equal(backup.parseToolMajor('pg_dump (PostgreSQL) 15.8'), 15);
  assert.equal(backup.parseToolMajor(null), null);
});
