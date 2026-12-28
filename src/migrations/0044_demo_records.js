'use strict';

/**
 * Sample data: remembers per company the records that POST /api/onboard/demo-data created.
 * DELETE /api/onboard/demo-data removes only these records – never data that happens to have the same name.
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
