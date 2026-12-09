'use strict';

/**
 * Pflichtangaben für gültige E-Rechnungen (XRechnung 3.0 / EN16931).
 *
 * - `companies.tax_number`: Steuernummer (BT-32). Ohne USt-IdNr. ist sie die einzige zulässige Steuerkennung des
 *   Verkäufers (BR-S-02, § 14 Abs. 4 Nr. 2 UStG); sie erscheint auch auf dem PDF.
 * - `clients.buyer_reference`: Leitweg-ID bzw. Käuferreferenz (BT-10) – bei öffentlichen Auftraggebern Pflicht.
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
