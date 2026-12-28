'use strict';

/**
 * Client master data: client number, short name, type, maintenance status, origin and test client marker on `clients`.
 *
 * - The client number comes from ONE sequence (`kundennummer_seq` in this schema, start 1000). Clients created via the
 *   API or CSV therefore get one automatically too. Test clients carry `ist_simulation` and an S number; the
 *   calling side assigns their number itself.
 * - `slug` (short name for references/URLs) is deliberately nullable and optional.
 * - `typ`, `status` and `ist_simulation` are text/boolean with a check constraint instead of a PG enum, so that the
 *   values can be extended without changing the type.
 * - `created_at`/`updated_at` are deliberately `timestamptz` (not `timestamp` as elsewhere in Belegbaum): the table
 *   may also be written by imports or tools outside the application and should hold absolute points in time,
 *   not wall-clock time in the time zone of the session.
 */
module.exports = {
  id: '0036_clients_stammdaten',
  async up(exec) {
    await exec(`
      CREATE SEQUENCE IF NOT EXISTS kundennummer_seq START WITH 1000 MINVALUE 1000;

      ALTER TABLE clients ADD COLUMN IF NOT EXISTS kundennummer TEXT;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS slug TEXT;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS typ TEXT NOT NULL DEFAULT 'firma';
      -- status ist der Pflegestatus (Interessent → aktiv → ruhend → beendet);
      -- neue Kunden sind zunächst Interessenten.
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'interessent';
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS quelle TEXT;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS ist_simulation BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE clients ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
      ALTER TABLE clients ALTER COLUMN created_at TYPE TIMESTAMPTZ;
      ALTER TABLE clients ALTER COLUMN updated_at TYPE TIMESTAMPTZ;

      -- Bestandskunden nachnummerieren, danach läuft die Nummer automatisch mit.
      UPDATE clients
         SET kundennummer = 'K-' || nextval('kundennummer_seq')
       WHERE kundennummer IS NULL;
      ALTER TABLE clients ALTER COLUMN kundennummer SET DEFAULT ('K-' || nextval('kundennummer_seq'));
      ALTER TABLE clients ALTER COLUMN kundennummer SET NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_kundennummer ON clients(company_id, kundennummer);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_slug ON clients(company_id, slug) WHERE slug IS NOT NULL;

      -- updated_at gehört der Tabelle, nicht einer Anwendung: der Trigger hält den Wert für jeden Schreiber.
      -- Unveränderte Zeilen (No-op-Update) lassen den Zeitstempel stehen – sonst sieht jede sinnlose
      -- Schreiboperation wie eine Änderung aus.
      CREATE OR REPLACE FUNCTION belegbaum_clients_touch() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW IS DISTINCT FROM OLD THEN
          NEW.updated_at := now();
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS belegbaum_clients_touch ON clients;
      CREATE TRIGGER belegbaum_clients_touch BEFORE UPDATE ON clients
        FOR EACH ROW EXECUTE FUNCTION belegbaum_clients_touch();
    `);

    // Format rules for client number, short name, type and status. ADD CONSTRAINT knows no IF NOT EXISTS -> guard it
    // via the catalogue.
    await exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clients_kundennummer_format') THEN
          ALTER TABLE clients ADD CONSTRAINT clients_kundennummer_format
            CHECK ((ist_simulation AND kundennummer ~ '^S-[0-9]{4,}$')
                OR (NOT ist_simulation AND kundennummer ~ '^K-[0-9]{4,}$'));
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clients_slug_format') THEN
          ALTER TABLE clients ADD CONSTRAINT clients_slug_format CHECK (slug IS NULL OR slug ~ '^[a-z0-9_-]+$');
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clients_typ_erlaubt') THEN
          ALTER TABLE clients ADD CONSTRAINT clients_typ_erlaubt CHECK (typ IN ('firma', 'privat'));
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clients_status_erlaubt') THEN
          ALTER TABLE clients ADD CONSTRAINT clients_status_erlaubt CHECK (status IN ('interessent', 'aktiv', 'ruhend', 'beendet'));
        END IF;
      END $$;
    `);
  },
};
