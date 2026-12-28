-- Restricted database role for Belegbaum.
--
-- A restore applies arbitrary SQL via pg_restore. If the application runs with a superuser role (in Docker,
-- POSTGRES_USER is a superuser), a manipulated backup would have access to the whole database server (e.g. COPY … PROGRAM).
-- This script creates a role without special rights and hands the database, the schema and all objects over to it. After
-- that the application (PGUSER/PGPASSWORD) runs with this role; migrations, seed reset, backup and restore keep working.
--
-- Run it as the previous owner (superuser), connected to the database of the application:
--   psql -v app_role=belegbaum_app -v app_password='LONG-RANDOM-PASSWORD' -d belegbaum -f scripts/db-app-role.sql
-- Docker Compose:
--   docker compose exec -T db psql -U belegbaum -d belegbaum -v app_role=belegbaum_app \
--     -v app_password='LONG-RANDOM-PASSWORD' < scripts/db-app-role.sql
-- Then switch PGUSER/PGPASSWORD of the application to the new role and restart it.
-- Idempotent: running it again only sets the password anew and hands over objects added since.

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
  -- Tables (including the sequences bound to columns)
  FOR r IN SELECT c.oid::regclass AS obj FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO %I', r.obj, app);
  END LOOP;
  -- other sequences and views
  FOR r IN SELECT c.oid::regclass AS obj, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('S', 'v', 'm') AND pg_get_userbyid(c.relowner) <> app LOOP
    EXECUTE format('ALTER %s %s OWNER TO %I',
      CASE r.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' ELSE 'MATERIALIZED VIEW' END, r.obj, app);
  END LOOP;
  -- Functions (among others the WORM trigger functions)
  FOR r IN SELECT p.oid::regprocedure AS obj FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) <> app LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO %I', r.obj, app);
  END LOOP;
END $$;

SELECT format('Done: %s owns %s tables; superuser: %s', :'app_role',
  (SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner = :'app_role'),
  (SELECT rolsuper FROM pg_roles WHERE rolname = :'app_role')) AS result;
