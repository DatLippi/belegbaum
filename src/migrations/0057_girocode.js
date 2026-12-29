'use strict';

/**
 * GiroCode on invoice PDFs (src/girocode.js), on by default. It repeats what the invoice already says and appears only with
 * a valid IBAN. Archived PDFs stay as they are.
 */
module.exports = {
  id: '0057_girocode',
  async up(exec) {
    await exec('ALTER TABLE companies ADD COLUMN IF NOT EXISTS girocode BOOLEAN NOT NULL DEFAULT true;');
  },
};
