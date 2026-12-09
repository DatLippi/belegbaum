'use strict';

/**
 * Kunden-Stammdaten: Kundennummer, Kurzname, Art, Pflegestatus, Herkunft und Testkunden-Kennzeichen auf `clients`.
 *
 * - Die Kundennummer kommt aus EINER Sequenz (`kundennummer_seq` in diesem Schema, Start 1000). Auch per API
 *   oder CSV angelegte Kunden bekommen sie dadurch automatisch. Testkunden tragen `ist_simulation` und eine
 *   S-Nummer; ihre Nummer vergibt die aufrufende Stelle selbst.
 * - `slug` (Kurzname für Verweise/URLs) ist bewusst nullable und optional.
 * - `typ`, `status` und `ist_simulation` sind Text/Boolean mit Prüfregel statt PG-Enum, damit sich die Werte
 *   ohne Typänderung erweitern lassen.
 * - `created_at`/`updated_at` sind bewusst `timestamptz` (nicht wie sonst in Belegbaum `timestamp`): Die Tabelle
 *   kann auch von Importen oder Werkzeugen außerhalb der Anwendung beschrieben werden und soll absolute
 *   Zeitpunkte führen, nicht Wanduhrzeit in der Zeitzone der Sitzung.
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

    // Formatregeln für Kundennummer, Kurzname, Art und Status. ADD CONSTRAINT kennt kein IF NOT EXISTS -> über den Katalog absichern.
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
