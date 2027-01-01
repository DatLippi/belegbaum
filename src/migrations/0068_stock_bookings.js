'use strict';

/**
 * What every invoice and credit note has moved in the stock, so that deleting and cancelling give back exactly that, once (`src/stock.js`).
 * `quantity` is the change of the stock: negative for goods that left, positive for goods that came back.
 *
 * Earlier versions did not write it down. For their documents the items of products with a tracked stock are entered, also for cancelled
 * ones: their goods were never given back. What deleted drafts have taken is added up per product from the archive, without a document
 * (`invoice_id` is NULL). `src/updateReview.js` names both. Since when a product has been tracked is not stored, so an invoice from before
 * that moment gets a booking too. No stock is changed here and the archive is only read.
 */
module.exports = {
  id: '0068_stock_bookings',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS stock_bookings (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER REFERENCES invoices(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        quantity NUMERIC(14,3) NOT NULL,
        UNIQUE (invoice_id, product_id)
      );
      CREATE INDEX IF NOT EXISTS idx_stock_bookings_product ON stock_bookings(product_id);
      CREATE INDEX IF NOT EXISTS idx_stock_bookings_company ON stock_bookings(company_id);
      INSERT INTO stock_bookings (invoice_id, product_id, company_id, quantity)
        SELECT i.id, p.id, i.company_id, SUM(round(ii.quantity, 3)) * CASE WHEN i.invoice_type='credit' THEN 1 ELSE -1 END
        FROM invoices i
        JOIN invoice_items ii ON ii.invoice_id=i.id
        JOIN products p ON p.id=ii.product_id AND p.company_id=i.company_id AND p.track_stock
        WHERE i.invoice_type IN ('invoice','credit') AND NOT i.is_legacy
        GROUP BY i.id, p.id, i.company_id, i.invoice_type
        HAVING SUM(round(ii.quantity, 3)) <> 0
        ON CONFLICT DO NOTHING;
      INSERT INTO stock_bookings (invoice_id, product_id, company_id, quantity)
        SELECT NULL, p.id, p.company_id, SUM(x.quantity) FROM (
          SELECT a.company_id, it->>'product_id' AS product_id,
                 CASE WHEN it->>'quantity' ~ '^-?[0-9]+([.][0-9]+)?$' THEN round((it->>'quantity')::numeric, 3) ELSE 0 END
                   * CASE WHEN a.content->>'invoice_type'='credit' THEN 1 ELSE -1 END AS quantity
          FROM archive_documents a
          CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.content->'items')='array' THEN a.content->'items' END) it
          WHERE a.entity='invoice' AND a.status='deleted' AND a.content->>'invoice_type' IN ('invoice','credit')
        ) x JOIN products p ON p.id::text=x.product_id AND p.company_id=x.company_id AND p.track_stock
        GROUP BY p.id, p.company_id HAVING SUM(x.quantity) <> 0;
    `);
  },
};
