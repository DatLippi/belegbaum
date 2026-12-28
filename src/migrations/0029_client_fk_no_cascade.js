'use strict';

/**
 * Documents no longer cascade with the client: until now, whoever deleted a client could delete invoices, quotes and
 * payments along with it – without the period lock, a deletion note in the archive or a rights check (GoBD). Now the
 * database prevents that (NO ACTION: check at the end of the statement, so that deleting a whole company still
 * cascades).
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
