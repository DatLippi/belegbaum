'use strict';

/**
 * A backup in which pg_dump runs longer than the idle limit of the pool must not abort
 * (found in the test with 20 000 chain links: "terminating connection due to idle-in-transaction timeout").
 * The limit is lowered to 1 s here, a dump wrapper waits 3 s.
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
  // testDb sets PGDATABASE before src/db.js is loaded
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
