'use strict';

/**
 * Mahnungen idempotent: je Rechnung und Mahnstufe höchstens eine (nicht fehlgeschlagene) Mahnung. Parallele Läufe
 * oder ein Fehler nach dem Versand führten sonst zu Doppelmails und doppelten Gebühren. Vorhandene Dubletten werden
 * als `duplicate` markiert (nicht gelöscht), damit der Index angelegt werden kann.
 */
module.exports = {
  id: '0031_reminder_unique_level',
  async up(exec) {
    await exec(`
      UPDATE invoice_reminders r SET status='duplicate'
       WHERE r.status NOT IN ('failed','duplicate')
         AND EXISTS (SELECT 1 FROM invoice_reminders r2
                      WHERE r2.invoice_id=r.invoice_id AND r2.level=r.level AND r2.status NOT IN ('failed','duplicate') AND r2.id < r.id);
      CREATE UNIQUE INDEX IF NOT EXISTS ux_invoice_reminders_level
        ON invoice_reminders (invoice_id, level) WHERE status NOT IN ('failed','duplicate');
    `);
  },
};
