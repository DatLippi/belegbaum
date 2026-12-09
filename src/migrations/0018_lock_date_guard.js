'use strict';

/**
 * Periodensperre nur vorwärts (GoBD-Festschreibung).
 *
 * - `companies.lock_date_set_at`: Zeitpunkt der letzten Vorwärts-Verschiebung. Binnen 24 Stunden darf der Eigentümer
 *   einen Tippfehler korrigieren (mit Begründung, protokolliert), danach ist die Sperre endgültig.
 * - `companies.lock_date_prev`: die davor bereits endgültige Sperre – eine Korrektur darf nie dahinter zurückgehen.
 *
 * Bestehende Sperren haben keinen Zeitpunkt und gelten damit sofort als endgültig.
 */
module.exports = {
  id: '0018_lock_date_guard',
  async up(exec) {
    await exec(`
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS lock_date_set_at TIMESTAMPTZ;
      ALTER TABLE companies ADD COLUMN IF NOT EXISTS lock_date_prev DATE;
    `);
  },
};
