'use strict';

/**
 * Beispieldaten: merkt sich je Firma die Datensätze, die POST /api/onboard/demo-data angelegt hat.
 * DELETE /api/onboard/demo-data entfernt nur diese Datensätze – nie Daten, die zufällig gleich heißen.
 */

module.exports = {
  id: '0044_demo_records',
  async up(exec) {
    await exec(`CREATE TABLE IF NOT EXISTS demo_records (
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      entity TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT now(),
      PRIMARY KEY (company_id, entity, entity_id)
    )`);
  },
};
