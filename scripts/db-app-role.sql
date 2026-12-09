-- Eingeschränkte Datenbank-Rolle für Belegbaum.
--
-- Ein Restore spielt per pg_restore beliebiges SQL ein. Läuft die Anwendung mit einer Superuser-Rolle (in Docker ist
-- POSTGRES_USER Superuser), hätte ein manipuliertes Backup Zugriff auf den ganzen Datenbank-Server (z. B. COPY … PROGRAM).
-- Dieses Skript legt eine Rolle ohne Sonderrechte an und überträgt ihr Datenbank, Schema und alle Objekte. Danach läuft
-- die Anwendung (PGUSER/PGPASSWORD) mit dieser Rolle; Migrationen, Seed-Reset, Backup und Restore funktionieren weiter.
--
-- Aufruf als bisheriger Eigentümer (Superuser), mit der Datenbank der Anwendung verbunden:
--   psql -v app_role=belegbaum_app -v app_password='LANGES-ZUFALLSPASSWORT' -d belegbaum -f scripts/db-app-role.sql
-- Docker Compose:
--   docker compose exec -T db psql -U belegbaum -d belegbaum -v app_role=belegbaum_app \
--     -v app_password='LANGES-ZUFALLSPASSWORT' < scripts/db-app-role.sql
-- Anschließend PGUSER/PGPASSWORD der Anwendung auf die neue Rolle umstellen und neu starten.
-- Idempotent: ein erneuter Aufruf setzt nur das Passwort neu und überträgt neu hinzugekommene Objekte.

\set ON_ERROR_STOP on

SELECT set_config('belegbaum.app_role', :'app_role', false);

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION', :'app_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role') \gexec
ALTER ROLE :"app_role" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_password';

SELECT format('ALTER DATABASE %I OWNER TO %I', current_database(), :'app_role') \gexec
ALTER SCHEMA public OWNER TO :"app_role";

DO $$
DECLARE
  app text := current_setting('belegbaum.app_role');
  r record;
BEGIN
  -- Tabellen (samt der an Spalten gebundenen Sequenzen)
  FOR r IN SELECT c.oid::regclass AS obj FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO %I', r.obj, app);
  END LOOP;
  -- übrige Sequenzen und Views
  FOR r IN SELECT c.oid::regclass AS obj, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('S', 'v', 'm') AND pg_get_userbyid(c.relowner) <> app LOOP
    EXECUTE format('ALTER %s %s OWNER TO %I',
      CASE r.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' ELSE 'MATERIALIZED VIEW' END, r.obj, app);
  END LOOP;
  -- Funktionen (u. a. die WORM-Trigger-Funktionen)
  FOR r IN SELECT p.oid::regprocedure AS obj FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) <> app LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO %I', r.obj, app);
  END LOOP;
END $$;

SELECT format('Fertig: %s besitzt %s Tabellen; Superuser: %s', :'app_role',
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner = :'app_role'),
  (SELECT rolsuper FROM pg_roles WHERE rolname = :'app_role')) AS ergebnis;
