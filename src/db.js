'use strict';

// Lädt .env, falls vorhanden (PGHOST, PGDATABASE, PGUSER, PGPASSWORD, PGPORT …)
try {
  require('dotenv').config({ quiet: true }); // quiet: keine Startmeldung in den JSON-Logs (ab dotenv 17)
} catch (_) {
  /* dotenv optional */
}

const { Pool, types } = require('pg');

/* ------------------------------------------------------------------ *
 * Typ-Parser: PostgreSQL-Werte so zurückgeben, wie es die Anwendung
 * bisher erwartet (Zahlen als JS-number, Datum/Zeit als String).
 * ------------------------------------------------------------------ */
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10))); // int8 / bigint (COUNT)
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v))); // numeric
types.setTypeParser(1082, (v) => v); // date  -> 'YYYY-MM-DD'
types.setTypeParser(1114, (v) => v); // timestamp -> 'YYYY-MM-DD HH:MM:SS'
types.setTypeParser(1184, (v) => v); // timestamptz

const pool = new Pool({
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER || 'belegbaum',
  // Ersatzwert nur für die lokale Entwicklung; in Produktion meldet src/securityChecks.js ein fehlendes PGPASSWORD
  password: process.env.PGPASSWORD || 'belegbaum',
  database: process.env.PGDATABASE || 'belegbaum',
  max: Number(process.env.PGPOOL_MAX || 10),
  idleTimeoutMillis: 30000,
  // Grenzen, damit hängende bzw. teure Abfragen den Pool nicht für alle Mandanten blockieren: Warten auf eine
  // Verbindung, Laufzeit je Anweisung, offene Transaktion ohne Aktivität (Migrationen heben das Statement-Limit auf)
  connectionTimeoutMillis: Number(process.env.PGPOOL_CONNECT_TIMEOUT_MS || 10000),
  statement_timeout: Number(process.env.BELEGBAUM_DB_STATEMENT_TIMEOUT_MS || 60000),
  idle_in_transaction_session_timeout: Number(process.env.BELEGBAUM_DB_IDLE_TX_TIMEOUT_MS || 60000),
});

pool.on('error', (err) => console.error('PostgreSQL-Pool-Fehler:', err.message));

/* ------------------------------------------------------------------ *
 * Query-Helfer. Platzhalter werden von "?" auf "$1, $2 …" umgeschrieben,
 * damit die Query-Strings kompakt bleiben.
 * ------------------------------------------------------------------ */
function convert(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function normalizeParams(params) {
  if (params.length === 1 && Array.isArray(params[0])) return params[0];
  return params;
}

function maybeReturningId(sql) {
  const s = sql.trim().replace(/;+\s*$/, '');
  if (/^insert\s/i.test(s) && !/returning\s/i.test(s)) return `${s} RETURNING id`;
  return s;
}

async function all(sql, ...params) {
  const res = await pool.query(convert(sql), normalizeParams(params));
  return res.rows;
}

async function get(sql, ...params) {
  const res = await pool.query(convert(sql), normalizeParams(params));
  return res.rows[0];
}

async function run(sql, ...params) {
  const isInsert = /^\s*insert\s/i.test(sql);
  const statement = isInsert ? maybeReturningId(sql) : sql;
  const res = await pool.query(convert(statement), normalizeParams(params));
  return {
    lastInsertRowid: isInsert ? res.rows[0] && res.rows[0].id : undefined,
    changes: res.rowCount,
    rows: res.rows,
  };
}

async function exec(sql) {
  await pool.query(sql);
}

/** Transaktion: fn erhält einen Executor mit denselben get/all/run-Methoden. */
async function tx(fn) {
  const client = await pool.connect();
  const executor = {
    query: (sql, params = []) => client.query(convert(sql), normalizeParams(params)),
    exec: (sql) => client.query(sql),
    all: async (sql, ...params) => (await client.query(convert(sql), normalizeParams(params))).rows,
    get: async (sql, ...params) => (await client.query(convert(sql), normalizeParams(params))).rows[0],
    run: async (sql, ...params) => {
      const isInsert = /^\s*insert\s/i.test(sql);
      const statement = isInsert ? maybeReturningId(sql) : sql;
      const res = await client.query(convert(statement), normalizeParams(params));
      return {
        lastInsertRowid: isInsert ? res.rows[0] && res.rows[0].id : undefined,
        changes: res.rowCount,
        rows: res.rows,
      };
    },
  };
  try {
    await client.query('BEGIN');
    const result = await fn(executor);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ *
 * Schema
 * ------------------------------------------------------------------ */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS companies (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  address1 TEXT NOT NULL DEFAULT '',
  address2 TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  postal_code TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  vat_number TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'EUR',
  locale TEXT NOT NULL DEFAULT 'de',
  logo TEXT NOT NULL DEFAULT '',
  invoice_prefix TEXT NOT NULL DEFAULT 'RE-',
  invoice_next_number INTEGER NOT NULL DEFAULT 1,
  quote_prefix TEXT NOT NULL DEFAULT 'AN-',
  quote_next_number INTEGER NOT NULL DEFAULT 1,
  payment_prefix TEXT NOT NULL DEFAULT 'ZA-',
  payment_next_number INTEGER NOT NULL DEFAULT 1,
  invoice_terms TEXT NOT NULL DEFAULT '',
  invoice_footer TEXT NOT NULL DEFAULT '',
  payment_terms_days INTEGER NOT NULL DEFAULT 14,
  tax_label TEXT NOT NULL DEFAULT 'USt.',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clients (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  address1 TEXT NOT NULL DEFAULT '',
  address2 TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  postal_code TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  vat_number TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  archived BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_clients_company ON clients(company_id);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price NUMERIC(14,2) NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'Stk.',
  tax_rate NUMERIC(6,3) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_products_company ON products(company_id);

CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  po_number TEXT NOT NULL DEFAULT '',
  invoice_date DATE NOT NULL,
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT NOT NULL DEFAULT '',
  terms TEXT NOT NULL DEFAULT '',
  footer TEXT NOT NULL DEFAULT '',
  discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  is_amount_discount BOOLEAN NOT NULL DEFAULT false,
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL DEFAULT 0,
  amount_paid NUMERIC(14,2) NOT NULL DEFAULT 0,
  balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  public_token TEXT NOT NULL,
  sent_at TIMESTAMP,
  paid_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  updated_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_invoices_company ON invoices(company_id);
CREATE INDEX IF NOT EXISTS idx_invoices_client ON invoices(client_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_token ON invoices(public_token);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_number ON invoices(company_id, number);

CREATE TABLE IF NOT EXISTS invoice_items (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  product_id INTEGER,
  description TEXT NOT NULL DEFAULT '',
  quantity NUMERIC(14,4) NOT NULL DEFAULT 1,
  unit_price NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(6,3) NOT NULL DEFAULT 0,
  discount NUMERIC(6,3) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_items_invoice ON invoice_items(invoice_id);

CREATE TABLE IF NOT EXISTS quotes (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  po_number TEXT NOT NULL DEFAULT '',
  quote_date DATE NOT NULL,
  valid_until DATE,
  status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT NOT NULL DEFAULT '',
  terms TEXT NOT NULL DEFAULT '',
  footer TEXT NOT NULL DEFAULT '',
  discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  is_amount_discount BOOLEAN NOT NULL DEFAULT false,
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL DEFAULT 0,
  public_token TEXT NOT NULL,
  converted_invoice_id INTEGER,
  sent_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  updated_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_quotes_company ON quotes(company_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_quotes_number ON quotes(company_id, number);

CREATE TABLE IF NOT EXISTS quote_items (
  id SERIAL PRIMARY KEY,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  product_id INTEGER,
  description TEXT NOT NULL DEFAULT '',
  quantity NUMERIC(14,4) NOT NULL DEFAULT 1,
  unit_price NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(6,3) NOT NULL DEFAULT 0,
  discount NUMERIC(6,3) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  number TEXT NOT NULL,
  payment_date DATE NOT NULL,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  method TEXT NOT NULL DEFAULT 'bank_transfer',
  transaction_reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_company ON payments(company_id);
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);

CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  vendor TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  expense_date DATE NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  notes TEXT NOT NULL DEFAULT '',
  billable BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_expenses_company ON expenses(company_id);

CREATE TABLE IF NOT EXISTS activity_log (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL,
  user_id INTEGER,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  action TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

/* ============================================================
 * Erweiterungen (Milestone: Kommunikation, Compliance, Automatisierung)
 * ============================================================ */

-- --- Firmen: E-Mail/SMTP, Mahnwesen, Nummernkreise, DATEV ---
ALTER TABLE companies ADD COLUMN IF NOT EXISTS mail_from TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS mail_from_name TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS smtp_host TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS smtp_port INTEGER NOT NULL DEFAULT 587;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS smtp_user TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS smtp_pass TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS smtp_secure BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS dunning_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS dunning_fee NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS credit_prefix TEXT NOT NULL DEFAULT 'GU-';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS credit_next_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS proforma_prefix TEXT NOT NULL DEFAULT 'PF-';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS proforma_next_number INTEGER NOT NULL DEFAULT 1;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS datev_consultant_number TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS datev_client_number TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS datev_account_revenue TEXT NOT NULL DEFAULT '8400';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS datev_account_debit TEXT NOT NULL DEFAULT '1200';

-- --- Benutzer: 2FA ---
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;

-- --- Mandanten / Team ---
CREATE TABLE IF NOT EXISTS company_users (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE(company_id, user_id)
);
-- Bestandsfirmen: Eigentümer als Mitglied nachtragen (idempotent)
INSERT INTO company_users (company_id, user_id, role)
SELECT c.id, c.user_id, 'owner' FROM companies c
WHERE NOT EXISTS (SELECT 1 FROM company_users cu WHERE cu.company_id = c.id AND cu.user_id = c.user_id);

-- --- Belege: Typ, Währung, Custom-Felder ---
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS invoice_type TEXT NOT NULL DEFAULT 'invoice';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'EUR';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS exchange_rate NUMERIC(14,6) NOT NULL DEFAULT 1;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS credit_for_invoice_id INTEGER;
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'EUR';
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_password_hash TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS custom JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS vendor_id INTEGER;

-- --- E-Mail Vorlagen + Protokoll ---
CREATE TABLE IF NOT EXISTS email_templates (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'invoice',
  name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS email_log (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  entity TEXT NOT NULL DEFAULT '',
  entity_id INTEGER,
  to_email TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'sent',
  error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

-- --- Mahnwesen ---
CREATE TABLE IF NOT EXISTS reminder_levels (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  level INTEGER NOT NULL,
  days_after_due INTEGER NOT NULL DEFAULT 14,
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  fee NUMERIC(14,2) NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invoice_reminders (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  level INTEGER NOT NULL,
  fee NUMERIC(14,2) NOT NULL DEFAULT 0,
  to_email TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'sent',
  sent_at TIMESTAMP NOT NULL DEFAULT now()
);

-- --- Wiederkehrende Rechnungen ---
CREATE TABLE IF NOT EXISTS recurring_invoices (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  number TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT 'monthly',
  interval_count INTEGER NOT NULL DEFAULT 1,
  start_date DATE NOT NULL,
  next_run_date DATE NOT NULL,
  end_date DATE,
  remaining_cycles INTEGER NOT NULL DEFAULT 0,
  auto_send BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'active',
  notes TEXT NOT NULL DEFAULT '',
  terms TEXT NOT NULL DEFAULT '',
  footer TEXT NOT NULL DEFAULT '',
  discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  is_amount_discount BOOLEAN NOT NULL DEFAULT false,
  currency TEXT NOT NULL DEFAULT 'EUR',
  due_days INTEGER NOT NULL DEFAULT 14,
  generated_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS recurring_invoice_items (
  id SERIAL PRIMARY KEY,
  recurring_invoice_id INTEGER NOT NULL REFERENCES recurring_invoices(id) ON DELETE CASCADE,
  product_id INTEGER,
  description TEXT NOT NULL DEFAULT '',
  quantity NUMERIC(14,4) NOT NULL DEFAULT 1,
  unit_price NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(6,3) NOT NULL DEFAULT 0,
  discount NUMERIC(6,3) NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- --- Projekte / Aufgaben / Zeiterfassung ---
CREATE TABLE IF NOT EXISTS projects (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  budget NUMERIC(14,2) NOT NULL DEFAULT 0,
  hourly_rate NUMERIC(14,2) NOT NULL DEFAULT 0,
  start_date DATE,
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'active',
  custom JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tasks (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  description TEXT NOT NULL DEFAULT '',
  billable BOOLEAN NOT NULL DEFAULT true,
  hourly_rate NUMERIC(14,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS time_entries (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  user_id INTEGER,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  minutes INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  billable BOOLEAN NOT NULL DEFAULT true,
  hourly_rate NUMERIC(14,2) NOT NULL DEFAULT 0,
  invoiced_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

-- --- Lieferanten / Bestellungen ---
CREATE TABLE IF NOT EXISTS vendors (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address1 TEXT NOT NULL DEFAULT '',
  postal_code TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  vat_number TEXT NOT NULL DEFAULT '',
  iban TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  po_date DATE NOT NULL,
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT NOT NULL DEFAULT '',
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS purchase_order_items (
  id SERIAL PRIMARY KEY,
  purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  description TEXT NOT NULL DEFAULT '',
  quantity NUMERIC(14,4) NOT NULL DEFAULT 1,
  unit_price NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_rate NUMERIC(6,3) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- --- Anhänge ---
CREATE TABLE IF NOT EXISTS attachments (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  entity TEXT NOT NULL DEFAULT '',
  entity_id INTEGER,
  filename TEXT NOT NULL DEFAULT '',
  original_name TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT '',
  size BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

-- --- Custom-Felder ---
CREATE TABLE IF NOT EXISTS custom_fields (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  entity TEXT NOT NULL DEFAULT 'client',
  name TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  field_type TEXT NOT NULL DEFAULT 'text',
  options TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- --- API-Tokens / Webhooks ---
CREATE TABLE IF NOT EXISTS api_tokens (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id INTEGER,
  name TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL,
  last_used_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS webhooks (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  event TEXT NOT NULL DEFAULT '*',
  secret TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id SERIAL PRIMARY KEY,
  webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '',
  status INTEGER,
  error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

/* ============================================================
 * Milestone 2: Portal, Zahlungen, Bank, E-Signatur, Inventar …
 * ============================================================ */

-- Firmen: Nummern-Vorlagen, Bank, Zahlungsanbieter, Steuer
ALTER TABLE companies ADD COLUMN IF NOT EXISTS invoice_number_pattern TEXT NOT NULL DEFAULT '{prefix}{YYYY}-{0000}';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS quote_number_pattern TEXT NOT NULL DEFAULT '{prefix}{YYYY}-{0000}';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS credit_number_pattern TEXT NOT NULL DEFAULT '{prefix}{YYYY}-{0000}';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS proforma_number_pattern TEXT NOT NULL DEFAULT '{prefix}{YYYY}-{0000}';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS payment_number_pattern TEXT NOT NULL DEFAULT '{prefix}{YYYY}-{0000}';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS bank_details TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS default_tax_mode TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS stripe_secret TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS stripe_publishable TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS stripe_webhook_secret TEXT NOT NULL DEFAULT '';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS portal_welcome TEXT NOT NULL DEFAULT '';

-- Kunden: Steuermodus, Portal
ALTER TABLE clients ADD COLUMN IF NOT EXISTS tax_mode TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE clients ADD COLUMN IF NOT EXISTS portal_last_login TIMESTAMP;

-- Produkte: Inventar
ALTER TABLE products ADD COLUMN IF NOT EXISTS track_stock BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_quantity NUMERIC(14,3) NOT NULL DEFAULT 0;

-- Belege: Steuermodus (Standard / Reverse-Charge / Innergemeinschaftlich / Export)
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_mode TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE quotes ADD COLUMN IF NOT EXISTS tax_mode TEXT NOT NULL DEFAULT 'standard';

-- Banktransaktionen
CREATE TABLE IF NOT EXISTS bank_transactions (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  booking_date DATE NOT NULL,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  counterparty TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  matched_invoice_id INTEGER,
  matched_payment_id INTEGER,
  raw TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

-- E-Signaturen (z.B. Angebotsannahme)
CREATE TABLE IF NOT EXISTS signatures (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL,
  entity TEXT NOT NULL DEFAULT 'quote',
  entity_id INTEGER NOT NULL,
  signer_name TEXT NOT NULL DEFAULT '',
  signer_email TEXT NOT NULL DEFAULT '',
  signature_data TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

-- Wechselkurse
CREATE TABLE IF NOT EXISTS exchange_rates (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  currency TEXT NOT NULL,
  rate NUMERIC(14,6) NOT NULL DEFAULT 1,
  rate_date DATE NOT NULL DEFAULT CURRENT_DATE
);

-- Wiederkehrende Ausgaben
CREATE TABLE IF NOT EXISTS recurring_expenses (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  vendor TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'EUR',
  notes TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT 'monthly',
  interval_count INTEGER NOT NULL DEFAULT 1,
  next_run_date DATE NOT NULL,
  end_date DATE,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

-- Kundenindividuelle Preise
CREATE TABLE IF NOT EXISTS client_product_prices (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  price NUMERIC(14,2) NOT NULL DEFAULT 0,
  UNIQUE(client_id, product_id)
);

/* ============================================================
 * Milestone 3: White-Label, Periodensperre (GoBD), Sprache
 * ============================================================ */
ALTER TABLE companies ADD COLUMN IF NOT EXISTS brand_color TEXT NOT NULL DEFAULT '#2563eb';
ALTER TABLE companies ADD COLUMN IF NOT EXISTS lock_date DATE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS lock_note TEXT NOT NULL DEFAULT '';
-- locale existiert bereits (Standard 'de'); hier nur sicherstellen:
ALTER TABLE companies ADD COLUMN IF NOT EXISTS locale TEXT NOT NULL DEFAULT 'de';

/* ============================================================
 * Milestone 4: Manipulationssichere GoBD-Archivierung
 * (append-only Hash-Kette + WORM-Belegarchiv)
 * ============================================================ */

-- Append-only Audit-/Hash-Kette: jede Buchung/Änderung wird verlinkt.
CREATE TABLE IF NOT EXISTS audit_chain (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  entity TEXT NOT NULL DEFAULT '',
  entity_id INTEGER,
  user_id INTEGER,
  message TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE (company_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_audit_chain_company ON audit_chain(company_id, seq);
CREATE INDEX IF NOT EXISTS idx_audit_chain_entity ON audit_chain(company_id, entity, entity_id);

-- Unveränderliches Belegarchiv (versionierte Snapshots inkl. PDF).
CREATE TABLE IF NOT EXISTS archive_documents (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  number TEXT NOT NULL DEFAULT '',
  document_date DATE,
  status TEXT NOT NULL DEFAULT '',
  content JSONB NOT NULL DEFAULT '{}'::jsonb,
  content_hash TEXT NOT NULL,
  pdf BYTEA,
  pdf_hash TEXT NOT NULL DEFAULT '',
  prev_hash TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL,
  archived_by INTEGER,
  occurred_at TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE (company_id, entity, entity_id, version)
);
CREATE INDEX IF NOT EXISTS idx_archive_documents_doc ON archive_documents(company_id, entity, entity_id);

-- WORM: UPDATE/DELETE/TRUNCATE auf Archiv und Kette verbieten.
CREATE OR REPLACE FUNCTION belegbaum_block_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'GoBD/WORM: % auf % ist nicht erlaubt (append-only).', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;
DROP TRIGGER IF EXISTS belegbaum_worm_audit_chain ON audit_chain;
CREATE TRIGGER belegbaum_worm_audit_chain
  BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_chain
  FOR EACH STATEMENT EXECUTE FUNCTION belegbaum_block_mutation();
DROP TRIGGER IF EXISTS belegbaum_worm_archive_documents ON archive_documents;
CREATE TRIGGER belegbaum_worm_archive_documents
  BEFORE UPDATE OR DELETE OR TRUNCATE ON archive_documents
  FOR EACH STATEMENT EXECUTE FUNCTION belegbaum_block_mutation();
`;

let initPromise = null;
function init() {
  if (!initPromise) {
    // Versioniertes Migrationssystem (Baseline = bestehendes SCHEMA).
    const { runMigrations } = require('./migrations');
    initPromise = runMigrations(SCHEMA).catch((e) => {
      initPromise = null; // erneuter Versuch möglich
      throw e;
    });
  }
  return initPromise;
}

const api = {
  pool,
  query: (sql, params = []) => pool.query(convert(sql), normalizeParams(Array.isArray(params) ? params : [params])),
  all,
  get,
  run,
  exec,
  tx,
  init,
  /** Führt ausstehende Migrationen erneut aus (ohne init-Memo), z. B. nach einem Restore oder in src/wartung.js. */
  migrate: (opts) => require('./migrations').runMigrations(SCHEMA, opts),
  convert,
};

// Wichtig: vor dem CLI-Block exportieren, damit `require('./migrations')` (das
// seinerseits `./db` lädt) die vollständigen Helfer vorfindet.
module.exports = api;

// Direkter Aufruf: `node src/db.js migrate` legt das Schema an.
if (require.main === module && process.argv[2] === 'migrate') {
  init()
    .then(() => {
      console.log(`Schema in PostgreSQL bereit (${process.env.PGDATABASE || 'belegbaum'} @ ${process.env.PGHOST || '127.0.0.1'}).`);
      return pool.end();
    })
    .catch((e) => {
      console.error('Migration fehlgeschlagen:', e.message);
      process.exit(1);
    });
}
