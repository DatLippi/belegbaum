'use strict';

/**
 * Asset register with depreciation (src/assets.js, src/depreciation.js), off by default.
 *
 * - `companies.asset_register` shows it and lets the cash basis report count depreciation instead of the full purchase
 * - `assets.cost` is the amount to depreciate; `vat_included` the VAT in it that is not deductible, because the limits for low-value
 *   assets are net for everyone
 * - `opening_year`, `opening_value`: book value on 1 January from an earlier register; Belegbaum calculates from there on
 * - `special`: special depreciation per year, `{ "2026": 1000 }`
 * - `expense_id`: the purchase. An expense with an asset cannot be deleted
 */
module.exports = {
  id: '0061_assets',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS asset_register BOOLEAN NOT NULL DEFAULT false;
      CREATE TABLE IF NOT EXISTS assets (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        acquired_on DATE NOT NULL,
        cost NUMERIC(14,2) NOT NULL,
        vat_included NUMERIC(14,2) NOT NULL DEFAULT 0,
        method TEXT NOT NULL,
        useful_life INTEGER,
        opening_year INTEGER,
        opening_value NUMERIC(14,2),
        special JSONB NOT NULL DEFAULT '{}'::jsonb,
        expense_id INTEGER REFERENCES expenses(id),
        disposed_on DATE,
        disposal_kind TEXT,
        disposal_value NUMERIC(14,2),
        disposal_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_assets_company ON assets (company_id, acquired_on);
      CREATE INDEX IF NOT EXISTS idx_assets_expense ON assets (expense_id) WHERE expense_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_assets_invoice ON assets (disposal_invoice_id) WHERE disposal_invoice_id IS NOT NULL;
      DROP TRIGGER IF EXISTS belegbaum_touch_updated_at ON assets;
      CREATE TRIGGER belegbaum_touch_updated_at BEFORE UPDATE ON assets
        FOR EACH ROW EXECUTE FUNCTION belegbaum_touch_updated_at();
    `);
  },
};
