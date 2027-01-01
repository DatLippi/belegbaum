'use strict';

/**
 * Helper for database integration tests. Works only against the
 * test database (`BELEGBAUM_TEST_DB_NAME`, default `belegbaum_test`),
 * which has been created beforehand by `scripts/test-db.sh`.
 *
 * Important: `process.env.PGDATABASE` must be set BEFORE `src/db.js` is loaded,
 * so that the pool points to the test database.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE_DB = process.env.BELEGBAUM_TEST_DB_NAME || 'belegbaum_test';
const SLOTS = Number(process.env.BELEGBAUM_TEST_DB_SLOTS) || 0;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

/**
 * Parallel run: every test process occupies its own database copy (`<name>_1 … _N`, created by
 * scripts/test-db.sh). The occupation is a lock file with a PID; files of dead processes are taken over.
 */
function claimSlot() {
  const dir = path.join(os.tmpdir(), `belegbaum-testdb-${BASE_DB}`);
  fs.mkdirSync(dir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let i = 1; i <= SLOTS; i++) {
      const lock = path.join(dir, String(i));
      try {
        fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      } catch (_) {
        const owner = Number(fs.readFileSync(lock, 'utf8'));
        if (owner && !alive(owner)) fs.rmSync(lock, { force: true });
        continue;
      }
      process.on('exit', () => fs.rmSync(lock, { force: true }));
      return `${BASE_DB}_${i}`;
    }
  }
  throw new Error(`No free test database (${SLOTS} copies) – --test-concurrency must not exceed BELEGBAUM_TEST_DB_SLOTS.`);
}

// A pool that already exists points to the database of the environment, and reset() would empty that one
if (require.cache[require.resolve('../../src/db')]) {
  throw new Error('src/db.js was loaded before test/helpers/testDb.js – require modules from src/ only after startApp().');
}
process.env.PGDATABASE = SLOTS > 0 ? claimSlot() : BASE_DB;

const db = require('../../src/db');

const ALL_TABLES = [
  'login_throttle', 'users', 'companies', 'clients', 'products', 'invoices', 'invoice_items', 'quotes', 'quote_items',
  'payments', 'expenses', 'activity_log', 'company_users', 'company_invites', 'email_templates', 'email_log',
  'reminder_levels', 'invoice_reminders', 'recurring_invoices', 'recurring_invoice_items',
  'projects', 'tasks', 'time_entries', 'vendors', 'purchase_orders', 'purchase_order_items',
  'attachments', 'custom_fields', 'api_tokens', 'webhooks', 'webhook_deliveries',
  'bank_transactions', 'signatures', 'exchange_rates', 'text_snippets', 'recurring_expenses', 'client_product_prices',
  'audit_chain', 'archive_documents', 'cash_entries', 'error_events', 'saved_reports',
  'sync_tombstones', 'failure_alerts',
].join(', ');

async function init() {
  await db.init();
  return db;
}

/** Empties all domain tables (WORM triggers briefly disabled). */
async function reset() {
  await db.exec(
    'ALTER TABLE audit_chain DISABLE TRIGGER belegbaum_worm_audit_chain;\n' +
      'ALTER TABLE archive_documents DISABLE TRIGGER belegbaum_worm_archive_documents;\n' +
      'ALTER TABLE cash_entries DISABLE TRIGGER belegbaum_worm_cash_entries;'
  );
  try {
    await db.exec(`TRUNCATE ${ALL_TABLES} RESTART IDENTITY CASCADE`);
  } finally {
    await db.exec(
      'ALTER TABLE audit_chain ENABLE TRIGGER belegbaum_worm_audit_chain;\n' +
        'ALTER TABLE archive_documents ENABLE TRIGGER belegbaum_worm_archive_documents;\n' +
        'ALTER TABLE cash_entries ENABLE TRIGGER belegbaum_worm_cash_entries;'
    );
  }
}

/** Creates a test company with one client. */
async function seedCompany() {
  const u = await db.run('INSERT INTO users (email, password_hash, name) VALUES (?,?,?)', 'test@example.org', 'x', 'Test');
  const c = await db.run('INSERT INTO companies (user_id, name, currency) VALUES (?,?,?)', u.lastInsertRowid, 'Test GmbH', 'EUR');
  await db.run('INSERT INTO company_users (company_id, user_id, role) VALUES (?,?,?)', c.lastInsertRowid, u.lastInsertRowid, 'owner');
  const cl = await db.run('INSERT INTO clients (company_id, name) VALUES (?,?)', c.lastInsertRowid, 'Kunde AG');
  return {
    user: await db.get('SELECT * FROM users WHERE id=?', u.lastInsertRowid),
    company: await db.get('SELECT * FROM companies WHERE id=?', c.lastInsertRowid),
    client: await db.get('SELECT * FROM clients WHERE id=?', cl.lastInsertRowid),
  };
}

module.exports = { db, init, reset, seedCompany };
