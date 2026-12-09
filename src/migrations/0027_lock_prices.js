'use strict';

/** Preise sperren: bei Produktpositionen weicht nur, wer das Modul „Verwaltung“ schreiben darf, vom Kundenpreis ab. */
module.exports = {
  id: '0027_lock_prices',
  async up(exec) {
    await exec(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS lock_prices BOOLEAN NOT NULL DEFAULT false;`);
  },
};
