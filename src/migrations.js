'use strict';

/**
 * Versioniertes Migrationssystem.
 *
 * - `0001_baseline` ist das bestehende Schema (`SCHEMA` aus `db.js`), damit die
 *   Historie der bestehenden Datenbank lückenlos erfasst ist.
 * - Neue Änderungen gehören als nummerierte Datei in `src/migrations/` (z. B.
 *   `0003_add_xyz.js`) mit `module.exports = { id, up(exec) }`. Sie laufen genau
 *   einmal und werden in `schema_migrations` protokolliert.
 * - Die Baseline selbst wird nicht mehr verändert; sie dient nur als Ausgangspunkt.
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
        throw new Error(`Ungültige Migration: ${file} (id und up erforderlich)`);
      }
      list.push(m);
    }
  }
  return list;
}

async function runMigrations(baseline, { logger = console } = {}) {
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
      // Indizes auf großen Tabellen dürfen länger dauern als das allgemeine Statement-Limit
      await t.exec('SET LOCAL statement_timeout = 0');
      await m.up((sql) => t.exec(sql));
      await t.run('INSERT INTO schema_migrations (id) VALUES (?)', m.id);
    });
    newlyApplied.push(m.id);
    logger.log(`  ✓ Migration angewendet: ${m.id}`);
  }
  return { applied: newlyApplied, total: migrations.length };
}

module.exports = { runMigrations, loadMigrations };
