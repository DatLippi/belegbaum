'use strict';

/** PDF-Design je Firma (`classic`, `modern`, `compact`; Allow-List im Server). */
module.exports = {
  id: '0012_pdf_design',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS pdf_design TEXT NOT NULL DEFAULT 'classic';
    `);
  },
};
