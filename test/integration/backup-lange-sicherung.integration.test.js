'use strict';

/**
 * Eine Sicherung, bei der pg_dump länger läuft als das Leerlauf-Limit des Pools, darf nicht abbrechen
 * (Fund aus dem Test mit 20 000 Kettengliedern: „terminating connection due to idle-in-transaction timeout“).
 * Das Limit wird hier auf 1 s gesenkt, ein Dump-Wrapper wartet 3 s.
 */
process.env.BELEGBAUM_DB_IDLE_TX_TIMEOUT_MS = '1000';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const enabled = process.env.BELEGBAUM_TEST_DB === '1';

test('Sicherung übersteht ein pg_dump, das länger als das Leerlauf-Limit läuft', { skip: !enabled }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-lang-'));
  process.env.BELEGBAUM_BACKUP_DIR = path.join(dir, 'backups');
  const echt = execFileSync('sh', ['-c', 'command -v pg_dump']).toString().trim();
  const wrapper = path.join(dir, 'pg_dump');
  fs.writeFileSync(wrapper, `#!/bin/sh\nsleep 3\nexec "${echt}" "$@"\n`, { mode: 0o755 });
  process.env.BELEGBAUM_PG_DUMP = wrapper;
  // testDb setzt PGDATABASE vor dem Laden von src/db.js
  const testDb = require('../helpers/testDb');
  await testDb.reset();
  const backup = require('../../src/backup');
  const db = require('../../src/db');
  t.after(async () => {
    await db.pool.end();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const ergebnis = await backup.createBackup({ kind: 'update' });
  assert.ok(ergebnis.name, 'Sicherung hat einen Namen');
  assert.ok(fs.existsSync(path.join(process.env.BELEGBAUM_BACKUP_DIR, ergebnis.name)), 'Archiv liegt vor');
});
