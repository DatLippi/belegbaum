'use strict';

/**
 * Cash book (src/cashBook.js), off by default.
 *
 * - `companies.cash_book` shows it; `cash_book_start` is set once by the opening entry and stays
 * - `expenses.payment_method`: how it was paid, '' = not stated. Only `cash` matters so far
 * - `cash_entries`: append-only like the archive (same trigger). `payment_id` and `expense_id` carry no foreign key,
 *   because the entry outlives the payment or expense
 */
module.exports = {
  id: '0059_cash_book',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS cash_book BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS cash_book_start DATE;
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT '';
      CREATE TABLE IF NOT EXISTS cash_entries (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        entry_date DATE NOT NULL,
        recorded_on DATE NOT NULL,
        kind TEXT NOT NULL,
        amount NUMERIC(14,2) NOT NULL,
        counted NUMERIC(14,2),
        reference TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        payment_id INTEGER,
        expense_id INTEGER,
        reverses_id INTEGER REFERENCES cash_entries(id),
        created_by INTEGER,
        created_at TIMESTAMP NOT NULL DEFAULT now(),
        UNIQUE (company_id, seq),
        UNIQUE (reverses_id)
      );
      CREATE INDEX IF NOT EXISTS idx_cash_entries_date ON cash_entries(company_id, entry_date, seq);
      CREATE INDEX IF NOT EXISTS idx_cash_entries_payment ON cash_entries(company_id, payment_id) WHERE payment_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_cash_entries_expense ON cash_entries(company_id, expense_id) WHERE expense_id IS NOT NULL;
      DROP TRIGGER IF EXISTS belegbaum_worm_cash_entries ON cash_entries;
      CREATE TRIGGER belegbaum_worm_cash_entries
        BEFORE UPDATE OR DELETE OR TRUNCATE ON cash_entries
        FOR EACH STATEMENT EXECUTE FUNCTION belegbaum_block_mutation();
    `);
  },
};
