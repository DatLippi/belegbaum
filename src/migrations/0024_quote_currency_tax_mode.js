'use strict';

/**
 * Quotes carry currency and tax mode like invoices.
 *
 * `quotes.currency`/`tax_mode` existed but were never written (only column defaults). In effect the company
 * currency applied until now, and on conversion the tax mode of the client. Therefore:
 * - Older data gets the company currency.
 * - `tax_mode` NULL = older data without its own mode; the conversion takes it from the client as before.
 * - Templates for recurring quotes get a currency (NULL = company currency).
 */
module.exports = {
  id: '0024_quote_currency_tax_mode',
  async up(exec) {
    await exec(`
      UPDATE quotes q SET currency = c.currency FROM companies c
        WHERE c.id = q.company_id AND COALESCE(c.currency, '') <> '' AND q.currency <> c.currency;
      ALTER TABLE quotes ALTER COLUMN tax_mode DROP NOT NULL;
      ALTER TABLE quotes ALTER COLUMN tax_mode DROP DEFAULT;
      UPDATE quotes SET tax_mode = NULL;
      ALTER TABLE recurring_quotes ADD COLUMN IF NOT EXISTS currency TEXT;
    `);
  },
};
