'use strict';

/**
 * Anzahlungs-/Abschlagsrechnungen mit Anrechnung in der Schlussrechnung.
 *
 * - `invoices.is_deposit`: Rechnung ist eine Anzahlungsrechnung (bleibt `invoice_type='invoice'`).
 * - `invoices.deposit_quote_id`: Angebot, zu dem die Anzahlung gehört.
 * - `invoices.deposit_applied_to`: Schlussrechnung, in der die Anzahlung angerechnet wurde.
 * - `invoice_items.deposit_invoice_id`: markiert Abzugspositionen („abzgl. Anzahlung …“) der
 *   Schlussrechnung; der Belegrabatt wird auf diese Zeilen nicht angewendet.
 */
module.exports = {
  id: '0014_deposit_invoices',
  async up(exec) {
    await exec(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS is_deposit BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL;
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_applied_to INTEGER REFERENCES invoices(id) ON DELETE SET NULL;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS deposit_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_invoices_deposit_quote ON invoices(deposit_quote_id) WHERE deposit_quote_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_invoices_deposit_applied ON invoices(deposit_applied_to) WHERE deposit_applied_to IS NOT NULL;
    `);
  },
};
