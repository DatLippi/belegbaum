'use strict';

/**
 * Empfangene E-Rechnungen als Ausgabe erfassen (E-Rechnung Schritt 3).
 *
 * - `expenses.document_number`: Rechnungsnummer des Lieferanten (auch zur Dublettenprüfung).
 * - `expenses.einvoice`: eingelesene Daten der E-Rechnung (Format, Lieferant, Steuer, Positionen, Hinweise,
 *   Prüfsumme der Originaldatei). Das Original selbst liegt unveränderbar im GoBD-Archiv (`archive_documents`,
 *   Belegart `expense`).
 */
module.exports = {
  id: '0021_einvoice_import',
  async up(exec) {
    await exec(`
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS document_number TEXT NOT NULL DEFAULT '';
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS einvoice JSONB;
      CREATE INDEX IF NOT EXISTS idx_expenses_document_number ON expenses(company_id, document_number) WHERE document_number <> '';
    `);
  },
};
