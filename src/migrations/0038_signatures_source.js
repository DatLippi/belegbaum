'use strict';

/**
 * Unterschrift vor Ort (Mobile App): Die Tabelle `signatures` merkt sich, woher die Annahme kam
 * (`online` = öffentlicher Link/Portal, `onsite` = vor Ort am Gerät eines Mitarbeiters) und welcher Mitarbeiter die
 * Unterschrift erfasst hat (Zeuge/Erfasser). Bestehende Zeilen gelten als `online`, ohne Mitarbeiter.
 * Kein Fremdschlüssel: Die Zeile ist ein Beleg und soll auch dann unverändert bleiben, wenn das Konto später entfällt.
 */
module.exports = {
  id: '0038_signatures_source',
  async up(exec) {
    await exec(`
      ALTER TABLE signatures ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'online';
      ALTER TABLE signatures ADD COLUMN IF NOT EXISTS recorded_by_user_id INTEGER;
    `);
  },
};
