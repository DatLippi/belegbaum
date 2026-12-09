'use strict';

/**
 * Wiederkehrende Angebote (Spiegel von `recurring_invoices`): Gültigkeit in Tagen statt Zahlungsziel,
 * kein Auto-Versand – erzeugt wird ein Entwurf oder ein als „versendet“ markiertes Angebot.
 */
module.exports = {
  id: '0009_recurring_quotes',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS recurring_quotes (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        frequency TEXT NOT NULL DEFAULT 'monthly',
        interval_count INTEGER NOT NULL DEFAULT 1,
        start_date DATE NOT NULL,
        next_run_date DATE NOT NULL,
        end_date DATE,
        remaining_cycles INTEGER NOT NULL DEFAULT 0,
        mark_sent BOOLEAN NOT NULL DEFAULT false,
        status TEXT NOT NULL DEFAULT 'active',
        notes TEXT NOT NULL DEFAULT '',
        terms TEXT NOT NULL DEFAULT '',
        footer TEXT NOT NULL DEFAULT '',
        discount NUMERIC(14,2) NOT NULL DEFAULT 0,
        is_amount_discount BOOLEAN NOT NULL DEFAULT false,
        valid_days INTEGER NOT NULL DEFAULT 30,
        generated_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_recurring_quotes_due ON recurring_quotes (company_id, status, next_run_date);

      CREATE TABLE IF NOT EXISTS recurring_quote_items (
        id SERIAL PRIMARY KEY,
        recurring_quote_id INTEGER NOT NULL REFERENCES recurring_quotes(id) ON DELETE CASCADE,
        product_id INTEGER,
        description TEXT NOT NULL DEFAULT '',
        quantity NUMERIC(14,4) NOT NULL DEFAULT 1,
        unit_price NUMERIC(14,2) NOT NULL DEFAULT 0,
        tax_rate NUMERIC(6,3) NOT NULL DEFAULT 0,
        discount NUMERIC(6,3) NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
    `);
  },
};
