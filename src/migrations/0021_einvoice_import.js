'use strict';

/**
 * Record received e-invoices as expenses (e-invoice step 3).
 *
 * - `expenses.document_number`: invoice number of the vendor (also for the duplicate check).
 * - `expenses.einvoice`: data read from the e-invoice (format, vendor, tax, items, notes, checksum of the
 *   original file). The original itself is stored immutably in the GoBD archive (`archive_documents`,
 *   document type `expense`).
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
