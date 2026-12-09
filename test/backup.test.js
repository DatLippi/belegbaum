'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const backup = require('../src/backup');

test('backup: Dateinamen – Aufbau, Art, Validierung gegen Pfad-Traversal', () => {
  const name = backup.buildName('manual', new Date('2026-09-28T16:45:07.123Z'));
  assert.equal(name, 'belegbaum-20260928-164507-manual.tar.gz');
  assert.equal(backup.kindOf(name), 'manual');
  assert.equal(backup.kindOf('belegbaum-20260928-164507-pre-restore.tar.gz'), 'pre-restore');
  for (const bad of ['../belegbaum-20260928-164507-manual.tar.gz', 'belegbaum-x.tar.gz', 'belegbaum-20260928-164507-evil.tar.gz', 'restore-log.jsonl', '', null]) {
    assert.equal(backup.isValidName(bad), false, `sollte ungültig sein: ${bad}`);
  }
});

test('backup: pg-Aufrufe tragen das Passwort nie in den Argumenten', () => {
  const env = backup.pgEnv({ PGPASSWORD: 'streng-geheim', PGDATABASE: 'x' });
  assert.equal(env.PGPASSWORD, 'streng-geheim');
  assert.equal(env.PGHOST, '127.0.0.1');
  const args = [...backup.dumpArgs('/tmp/db.dump'), ...backup.restoreSqlArgs('/tmp/db.dump'), ...backup.psqlArgs()];
  assert.ok(!args.some((a) => a.includes('streng-geheim')));
  assert.ok(backup.psqlArgs().includes('--single-transaction'));
  assert.ok(backup.psqlArgs().join(' ').includes('ON_ERROR_STOP=1'));
  assert.ok(backup.dumpArgs('/tmp/db.dump').includes('--format=custom'));
});

test('backup: Archiv-Inhaltsverzeichnis – erlaubte Einträge', () => {
  const ok = backup.validateListing(['manifest.json', 'db.dump', 'uploads/', 'uploads/1-ab.pdf'], ['-', '-', 'd', '-']);
  assert.deepEqual(ok, { ok: true });
  assert.equal(backup.validateListing(['./manifest.json', './db.dump', './uploads/'], ['-', '-', 'd']).ok, true);
});

test('backup: Archiv-Inhaltsverzeichnis – Symlinks, Traversal und Fremddateien werden abgewiesen', () => {
  const base = { names: ['manifest.json', 'db.dump'], types: ['-', '-'] };
  const withEntry = (name, type) => backup.validateListing([...base.names, name], [...base.types, type]);
  assert.equal(withEntry('uploads/link', 'l').ok, false);
  assert.equal(withEntry('uploads/hard', 'h').ok, false);
  assert.equal(withEntry('../etc/passwd', '-').ok, false);
  assert.equal(withEntry('uploads/../../x', '-').ok, false);
  assert.equal(withEntry('uploads/sub/x', '-').ok, false);
  assert.equal(withEntry('server.js', '-').ok, false);
  assert.equal(backup.validateListing(['manifest.json'], ['-']).ok, false, 'db.dump fehlt');
  assert.equal(backup.validateListing(['manifest.json', 'db.dump'], ['-']).ok, false, 'Listen passen nicht zusammen');
  assert.equal(backup.validateListing([], []).ok, false);
});

test('backup: Manifest – Format, Vollständigkeit und Versionskompatibilität', () => {
  const known = ['0001_baseline', '0002_performance_indexes'];
  const good = { format: 1, migrations: ['0001_baseline'], db_sha256: 'abc' };
  assert.equal(backup.checkManifest(good, known).ok, true);
  assert.equal(backup.checkManifest(null, known).status, 400);
  assert.equal(backup.checkManifest({ ...good, format: 2 }, known).status, 400);
  assert.equal(backup.checkManifest({ format: 1, migrations: [] }, known).status, 400);
  // Marken wie „~update-unvollstaendig“ sind keine Migrationen und blockieren das Zurückspielen nicht
  assert.equal(backup.checkManifest({ ...good, migrations: ['0001_baseline', '~update-unvollstaendig'] }, known).ok, true);
  const newer = backup.checkManifest({ ...good, migrations: ['0001_baseline', '0099_zukunft'] }, known);
  assert.equal(newer.ok, false);
  assert.equal(newer.status, 409);
  assert.match(newer.reason, /0099_zukunft/);
});

test('backup: Hauptversion aus pg_dump --version', () => {
  assert.equal(backup.parseToolMajor('pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)'), 16);
  assert.equal(backup.parseToolMajor('pg_dump (PostgreSQL) 15.8'), 15);
  assert.equal(backup.parseToolMajor(null), null);
});
