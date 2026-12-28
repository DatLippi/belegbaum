'use strict';

/**
 * ZUGFeRD/Factur-X: companies can have invoice PDFs generated as PDF/A-3 with an embedded e-invoice (CII, profile
 * EN 16931). Off by default – existing installations keep their previous PDF.
 */
module.exports = {
  id: '0020_zugferd',
  async up(exec) {
    await exec(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS zugferd BOOLEAN NOT NULL DEFAULT false;`);
  },
};
