'use strict';

/**
 * Mandatory details for valid e-invoices (XRechnung 3.0 / EN16931).
 *
 * - `companies.tax_number`: tax number (BT-32). Without a VAT ID it is the only permitted tax identifier of the
 *   seller (BR-S-02, § 14 Abs. 4 Nr. 2 UStG); it also appears on the PDF.
 * - `clients.buyer_reference`: Leitweg-ID or buyer reference (BT-10) – mandatory for public-sector clients.
 */
module.exports = {
  id: '0019_einvoice_fields',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS tax_number TEXT NOT NULL DEFAULT '';
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS buyer_reference TEXT NOT NULL DEFAULT '';
    `);
  },
};
