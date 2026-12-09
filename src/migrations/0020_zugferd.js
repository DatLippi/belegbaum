'use strict';

/**
 * ZUGFeRD/Factur-X: Firmen können Rechnungs-PDFs als PDF/A-3 mit eingebetteter E-Rechnung (CII, Profil EN 16931)
 * erzeugen lassen. Standardmäßig aus – bestehende Installationen behalten ihr bisheriges PDF.
 */
module.exports = {
  id: '0020_zugferd',
  async up(exec) {
    await exec(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS zugferd BOOLEAN NOT NULL DEFAULT false;`);
  },
};
