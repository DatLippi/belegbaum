'use strict';

/**
 * Grundlage für Konfliktprüfung und Delta-Sync der Mobile App (ADR-0011).
 *
 * 1. `updated_at` an allen synchronisierten Tabellen (`timestamptz`; bei den fünf, die sie noch nicht hatten, neu) und ein
 *    Trigger, der sie bei JEDEM Update auf `now()` setzt. Viele Stellen (Zahlungen, Statuswechsel, Archivierung) setzten sie
 *    bisher nicht von Hand; ohne den Trigger würde ein Delta-Sync solche Änderungen verpassen und die Konfliktprüfung
 *    (`If-Match`) sie nicht bemerken.
 * 2. `sync_tombstones`: Löschvermerke (Firma, Art, ID, Zeitpunkt), geschrieben von einem Trigger nach jedem DELETE. Die App
 *    erfährt darüber, welche Einträge verschwunden sind. Bewusst ohne Fremdschlüssel auf `companies`: Beim Löschen einer
 *    Firma feuern die Trigger der kaskadierend gelöschten Zeilen, der Verweis wäre dann ungültig. Aufbewahrung 90 Tage
 *    (`src/sync.js`), danach bereinigt der Scheduler.
 *
 * 3. `sync_resets`: Zeitpunkte, an denen der Datenbestand ohne Löschvermerke zurückgesetzt wurde (Backup-Restore, Seed-Reset).
 *    Liegt der Abgleichstand der App davor, muss sie alles neu laden (`full_resync_required`).
 *
 * Die WORM-Tabellen (`audit_chain`, `archive_documents`) bleiben unberührt.
 */
const TABLES = [
  // [Tabelle, Name der Art in der API]
  ['clients', 'clients'],
  ['invoices', 'invoices'],
  ['quotes', 'quotes'],
  ['expenses', 'expenses'],
  ['time_entries', 'time'],
  ['tasks', 'tasks'],
  ['projects', 'projects'],
  ['products', 'products'],
];
/** Tabellen, denen `updated_at` fehlt. */
const NEW_COLUMN = ['expenses', 'time_entries', 'tasks', 'projects', 'products'];

module.exports = {
  id: '0039_sync_versionen',
  async up(exec) {
    const columns = NEW_COLUMN.map((t) => `ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();`).join('\n');
    // `clients` hat seit 0036 einen eigenen Trigger (`belegbaum_clients_touch`) mit derselben Regel: zwei Trigger wären doppelt.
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
