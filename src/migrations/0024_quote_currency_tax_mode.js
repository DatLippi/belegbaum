'use strict';

/**
 * Angebote führen Währung und Steuermodus wie Rechnungen.
 *
 * `quotes.currency`/`tax_mode` existierten, wurden aber nie geschrieben (nur Spalten-Standardwerte). Bisher galt
 * faktisch die Firmenwährung und bei der Umwandlung der Steuermodus des Kunden. Daher:
 * - Altbestand bekommt die Firmenwährung.
 * - `tax_mode` NULL = Altbestand ohne eigenen Modus; die Umwandlung ermittelt ihn wie bisher aus dem Kunden.
 * - Vorlagen für wiederkehrende Angebote bekommen eine Währung (NULL = Firmenwährung).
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
