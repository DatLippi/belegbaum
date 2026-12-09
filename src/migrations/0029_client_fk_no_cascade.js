'use strict';

/**
 * Belege hängen nicht mehr kaskadierend am Kunden: Wer einen Kunden löscht, durfte bisher Rechnungen, Angebote und
 * Zahlungen mitlöschen – ohne Periodensperre, Löschvermerk im Archiv und Rechteprüfung (GoBD). Jetzt verhindert die
 * Datenbank das (NO ACTION: Prüfung am Ende der Anweisung, damit das Löschen einer ganzen Firma weiter kaskadiert).
 */
const TABLES = ['invoices', 'quotes', 'payments'];

module.exports = {
  id: '0029_client_fk_no_cascade',
  async up(exec) {
    for (const t of TABLES) {
      await exec(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_client_id_fkey;`);
      await exec(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_client_id_fkey FOREIGN KEY (client_id) REFERENCES clients(id);`);
    }
  },
};
