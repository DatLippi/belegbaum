'use strict';

/**
 * Prices with up to six decimals, for goods that cost fractions of a cent (1,000 screws at 0.125). With two decimals the stored price
 * did not give the amount of its line any more. Existing prices keep their value.
 */
const COLUMNS = {
  invoice_items: 'unit_price',
  quote_items: 'unit_price',
  recurring_invoice_items: 'unit_price',
  recurring_quote_items: 'unit_price',
  order_document_items: 'unit_price',
  purchase_order_items: 'unit_price',
  products: 'price',
  client_product_prices: 'price',
  client_group_prices: 'price',
};

module.exports = {
  id: '0071_unit_price_decimals',
  async up(exec) {
    for (const [table, column] of Object.entries(COLUMNS)) await exec(`ALTER TABLE ${table} ALTER COLUMN ${column} TYPE NUMERIC(18,6)`);
    // The check after the update looks for the quote of every invoice
    await exec('CREATE INDEX IF NOT EXISTS idx_quotes_converted_invoice ON quotes (converted_invoice_id) WHERE converted_invoice_id IS NOT NULL');
  },
};
