'use strict';

/**
 * `invoice_items.discount_exempt`: the document discount is not applied to this line (dunning fees). Stored invoices keep
 * their totals: existing lines stay `false`, also dunning fees that were discounted in the past.
 */
module.exports = {
  id: '0048_discount_exempt_items',
  async up(exec) {
    await exec('ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS discount_exempt BOOLEAN NOT NULL DEFAULT false;');
  },
};
