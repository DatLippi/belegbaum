'use strict';

/**
 * Versioned migration system.
 *
 * - `0001_baseline` is the existing schema (`SCHEMA` from `db.js`), so that the
 *   history of the existing database is recorded without gaps.
 * - New changes belong in `src/migrations/` as a numbered file (e.g.
 *   `0003_add_xyz.js`) with `module.exports = { id, up(exec) }`. They run exactly
 *   once and are recorded in `schema_migrations`.
 * - The baseline itself is no longer changed; it only serves as the starting point.
 */

const fs = require('fs');
const path = require('path');
const db = require('./db');

const DIR = path.join(__dirname, 'migrations');

function loadMigrations(baseline) {
  const list = [{ id: '0001_baseline', up: (exec) => exec(baseline) }];
  if (fs.existsSync(DIR)) {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.js')).sort();
    for (const file of files) {
      const m = require(path.join(DIR, file));
      if (!m || !m.id || typeof m.up !== 'function') {
        throw new Error(`Invalid migration: ${file} (id and up required)`);
      }
      list.push(m);
    }
  }
  return list;
}

/** `until`: stop after this migration (tests use it for the schema of an earlier version). */
async function runMigrations(baseline, { logger = console, until = '' } = {}) {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TIMESTAMP NOT NULL DEFAULT now()
  );`);
  const applied = new Set((await db.all('SELECT id FROM schema_migrations')).map((r) => r.id));
  const migrations = loadMigrations(baseline);
  const newlyApplied = [];
  for (const m of migrations) {
    if (applied.has(m.id)) continue;
    await db.tx(async (t) => {
      // Indexes on large tables may take longer than the general statement limit
      await t.exec('SET LOCAL statement_timeout = 0');
      await m.up((sql) => t.exec(sql));
      await t.run('INSERT INTO schema_migrations (id) VALUES (?)', m.id);
    });
    newlyApplied.push(m.id);
    logger.log(`  ✓ Migration applied: ${m.id}`);
    if (m.id === until) break;
  }
  return { applied: newlyApplied, total: migrations.length };
}

module.exports = { runMigrations, loadMigrations };
