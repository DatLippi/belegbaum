'use strict';

/** PDF design per company (`classic`, `modern`, `compact`; allow list in the server). */
module.exports = {
  id: '0012_pdf_design',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS pdf_design TEXT NOT NULL DEFAULT 'classic';
    `);
  },
};
