'use strict';

/**
 * Client groups: group discount and product prices for the whole group.
 * Order of prices in documents: client price → group price → list price less group discount.
 */
module.exports = {
  id: '0008_client_groups',
  async up(exec) {
    await exec(`
      CREATE TABLE IF NOT EXISTS client_groups (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        discount NUMERIC(5,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT now(),
        UNIQUE (company_id, name)
      );

      CREATE TABLE IF NOT EXISTS client_group_prices (
        id SERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        group_id INTEGER NOT NULL REFERENCES client_groups(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        price NUMERIC(14,2) NOT NULL,
        UNIQUE (group_id, product_id)
      );

      ALTER TABLE clients ADD COLUMN IF NOT EXISTS group_id INTEGER REFERENCES client_groups(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_clients_group ON clients (company_id, group_id);
    `);
  },
};
