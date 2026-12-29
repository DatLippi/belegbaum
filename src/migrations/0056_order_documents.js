'use strict';

/**
 * Order confirmations and delivery notes (src/orderDocuments.js), each with its own number range.
 *
 * - order_documents.quote_id / invoice_id: where the document comes from. `source_number` and `source_date` keep the
 *   reference printed on it when the quote or the draft invoice is deleted later.
 * - A delivery note has no prices: its amounts and those of its items stay NULL.
 * - client_id without ON DELETE CASCADE, as for invoices and quotes (0029): a client with documents is not deleted.
 */
module.exports = {
  id: '0056_order_documents',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS order_confirmation_prefix TEXT NOT NULL DEFAULT 'AB-';
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS order_confirmation_next_number INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS order_confirmation_number_pattern TEXT NOT NULL DEFAULT '{prefix}{YYYY}-{0000}';
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS delivery_note_prefix TEXT NOT NULL DEFAULT 'LS-';
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS delivery_note_next_number INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS delivery_note_number_pattern TEXT NOT NULL DEFAULT '{prefix}{YYYY}-{0000}';

      CREATE TABLE IF NOT EXISTS order_documents (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('order_confirmation', 'delivery_note')),
        client_id INTEGER NOT NULL REFERENCES clients(id),
        quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
        invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('quote', 'invoice')),
        source_number TEXT NOT NULL,
        source_date DATE NOT NULL,
        number TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'cancelled')),
        document_date DATE NOT NULL,
        delivery_date DATE,
        delivery_address TEXT NOT NULL DEFAULT '',
        po_number TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        terms TEXT NOT NULL DEFAULT '',
        footer TEXT NOT NULL DEFAULT '',
        currency TEXT,
        tax_mode TEXT,
        discount NUMERIC(14,2),
        is_amount_discount BOOLEAN,
        subtotal NUMERIC(14,2),
        discount_total NUMERIC(14,2),
        tax_total NUMERIC(14,2),
        total NUMERIC(14,2),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT order_documents_number_key UNIQUE (company_id, kind, number)
      );
      CREATE INDEX IF NOT EXISTS idx_order_documents_client ON order_documents (client_id);
      CREATE INDEX IF NOT EXISTS idx_order_documents_quote ON order_documents (quote_id) WHERE quote_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_order_documents_invoice ON order_documents (invoice_id) WHERE invoice_id IS NOT NULL;
      DROP TRIGGER IF EXISTS belegbaum_touch_updated_at ON order_documents;
      CREATE TRIGGER belegbaum_touch_updated_at BEFORE UPDATE ON order_documents
        FOR EACH ROW EXECUTE FUNCTION belegbaum_touch_updated_at();

      CREATE TABLE IF NOT EXISTS order_document_items (
        id SERIAL PRIMARY KEY,
        document_id INTEGER NOT NULL REFERENCES order_documents(id) ON DELETE CASCADE,
        product_id INTEGER,
        description TEXT NOT NULL DEFAULT '',
        quantity NUMERIC(14,4) NOT NULL,
        unit_price NUMERIC(14,2),
        tax_rate NUMERIC(6,3),
        discount NUMERIC(6,3),
        line_total NUMERIC(14,2),
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_order_document_items_document ON order_document_items (document_id);
    `);
  },
};
