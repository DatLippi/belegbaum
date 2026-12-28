'use strict';

/**
 * Basis for the conflict check and delta sync of the mobile app (ADR-0011).
 *
 * 1. `updated_at` on all synchronised tables (`timestamptz`; new on the five that did not have it yet) and a
 *    trigger that sets it to `now()` on EVERY update. Many places (payments, status changes, archiving) did not set it
 *    by hand until now; without the trigger a delta sync would miss such changes and the conflict check
 *    (`If-Match`) would not notice them.
 * 2. `sync_tombstones`: deletion notes (company, kind, ID, time), written by a trigger after every DELETE. They tell
 *    the
 *    app which entries have disappeared. Deliberately without a foreign key to `companies`: when a company is deleted,
 *    the triggers of the rows deleted by cascade fire, and the reference would then be invalid. Kept for 90 days
 *    (`src/sync.js`), after that the scheduler cleans up.
 *
 * 3. `sync_resets`: points in time at which the data was reset without deletion notes (backup restore, seed reset).
 *    If the app's sync state is older, it must load everything again (`full_resync_required`).
 *
 * The WORM tables (`audit_chain`, `archive_documents`) stay untouched.
 */
const TABLES = [
  // [table, name of the kind in the API]
  ['clients', 'clients'],
  ['invoices', 'invoices'],
  ['quotes', 'quotes'],
  ['expenses', 'expenses'],
  ['time_entries', 'time'],
  ['tasks', 'tasks'],
  ['projects', 'projects'],
  ['products', 'products'],
];
/** Tables that lack `updated_at`. */
const NEW_COLUMN = ['expenses', 'time_entries', 'tasks', 'projects', 'products'];

module.exports = {
  id: '0039_sync_versionen',
  async up(exec) {
    const columns = NEW_COLUMN.map((t) => `ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();`).join('\n');
    // Since 0036 `clients` has its own trigger (`belegbaum_clients_touch`) with the same rule: two triggers would be
    // redundant.
    const triggers = TABLES.map(
      ([table, entity]) => `
      ${
        table === 'clients'
          ? ''
          : `DROP TRIGGER IF EXISTS belegbaum_touch_updated_at ON ${table};
      CREATE TRIGGER belegbaum_touch_updated_at BEFORE UPDATE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION belegbaum_touch_updated_at();`
      }
      CREATE INDEX IF NOT EXISTS idx_${table}_company_updated ON ${table} (company_id, updated_at);
      DROP TRIGGER IF EXISTS belegbaum_record_deletion ON ${table};
      CREATE TRIGGER belegbaum_record_deletion AFTER DELETE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION belegbaum_record_deletion('${entity}');`
    ).join('\n');
    await exec(`
      ${columns}

      CREATE OR REPLACE FUNCTION belegbaum_touch_updated_at() RETURNS trigger AS $$
      BEGIN
        -- Wie belegbaum_clients_touch (0036): ein Update ohne Änderung lässt den Zeitstempel stehen, sonst sieht jedes
        -- sinnlose Schreiben (z. B. Upsert-Import) wie eine Änderung aus und löst Neuladen und falsche 409 aus.
        IF NEW IS DISTINCT FROM OLD THEN
          NEW.updated_at := now();
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TABLE IF NOT EXISTS sync_tombstones (
        id BIGSERIAL PRIMARY KEY,
        company_id INTEGER NOT NULL,
        entity TEXT NOT NULL,
        entity_id INTEGER NOT NULL,
        deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS sync_tombstones_company_time ON sync_tombstones (company_id, deleted_at);
      CREATE INDEX IF NOT EXISTS sync_tombstones_deleted_at ON sync_tombstones (deleted_at);

      CREATE TABLE IF NOT EXISTS sync_resets (
        id SERIAL PRIMARY KEY,
        reset_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        reason TEXT NOT NULL DEFAULT ''
      );

      -- SECURITY DEFINER mit festem search_path: Auch eine andere Datenbankrolle (z. B. ein Import-Werkzeug), die clients direkt
      -- ändert, hat evtl. weder INSERT auf sync_tombstones noch dasselbe search_path wie die App. Ohne beides schlüge dort jedes DELETE fehl.
      CREATE OR REPLACE FUNCTION belegbaum_record_deletion() RETURNS trigger AS $$
      BEGIN
        INSERT INTO sync_tombstones (company_id, entity, entity_id) VALUES (OLD.company_id, TG_ARGV[0], OLD.id);
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT;

      ${triggers}
    `);
  },
};
