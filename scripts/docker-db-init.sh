#!/bin/sh
# First start of the database in docker-compose.yml: creates the restricted role of the application.
#
# The Postgres image runs scripts from /docker-entrypoint-initdb.d/ only if the data volume is empty, so exactly once
# on the first `docker compose up`. If PGPASSWORD_APP is set, the role PGUSER_APP (default belegbaum_app) is created
# without superuser rights and gets the database and the schema (scripts/db-app-role.sql). The application then creates
# its tables itself as this role.
# Without PGPASSWORD_APP everything stays as before: the application uses POSTGRES_USER, and a warning appears on start.
# docs/betrieb.md (section "Datenbank") explains how to switch existing volumes.
set -eu

if [ -z "${PGPASSWORD_APP:-}" ]; then
  echo "belegbaum: PGPASSWORD_APP not set – the application uses the role ${POSTGRES_USER} (superuser)."
  exit 0
fi

role="${PGUSER_APP:-belegbaum_app}"
case "$role" in
  *[!a-z0-9_]* | [0-9]*) echo "belegbaum: PGUSER_APP '$role' is invalid (lower-case letters, digits, _)." >&2; exit 1 ;;
esac
case "$PGPASSWORD_APP" in
  *[!A-Za-z0-9]*) echo "belegbaum: PGPASSWORD_APP may only contain letters and digits (e.g. openssl rand -hex 24)." >&2; exit 1 ;;
esac

# Password via stdin instead of as an argument, so that it is not in the process list
{
  printf '\\set app_role %s\n' "$role"
  printf '\\set app_password %s\n' "$PGPASSWORD_APP"
  cat "${BELEGBAUM_APP_ROLE_SQL:-/belegbaum/db-app-role.sql}"
} | psql -q -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" >/dev/null

echo "belegbaum: database role $role (without superuser) created."
