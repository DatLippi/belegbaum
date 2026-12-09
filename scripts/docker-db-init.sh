#!/bin/sh
# Erststart der Datenbank in docker-compose.yml: legt die eingeschränkte Rolle der Anwendung an.
#
# Das Postgres-Image führt Skripte aus /docker-entrypoint-initdb.d/ nur aus, wenn das Datenvolume leer ist, also genau
# einmal beim ersten `docker compose up`. Ist PGPASSWORD_APP gesetzt, entsteht die Rolle PGUSER_APP (Standard
# belegbaum_app) ohne Superuser-Rechte und bekommt Datenbank und Schema übertragen (scripts/db-app-role.sql). Die
# Anwendung legt ihre Tabellen danach selbst als diese Rolle an.
# Ohne PGPASSWORD_APP bleibt alles wie früher: Die Anwendung nutzt POSTGRES_USER, und beim Start erscheint eine Warnung.
# Bestehende Volumes stellt docs/betrieb.md (Abschnitt „Datenbank“) um.
set -eu

if [ -z "${PGPASSWORD_APP:-}" ]; then
  echo "belegbaum: PGPASSWORD_APP nicht gesetzt – die Anwendung nutzt die Rolle ${POSTGRES_USER} (Superuser)."
  exit 0
fi

rolle="${PGUSER_APP:-belegbaum_app}"
case "$rolle" in
  *[!a-z0-9_]* | [0-9]*) echo "belegbaum: PGUSER_APP „$rolle“ ist ungültig (Kleinbuchstaben, Ziffern, _)." >&2; exit 1 ;;
esac
case "$PGPASSWORD_APP" in
  *[!A-Za-z0-9]*) echo "belegbaum: PGPASSWORD_APP darf nur Buchstaben und Ziffern enthalten (z. B. openssl rand -hex 24)." >&2; exit 1 ;;
esac

# Passwort über stdin statt als Argument, damit es nicht in der Prozessliste steht
{
  printf '\\set app_role %s\n' "$rolle"
  printf '\\set app_password %s\n' "$PGPASSWORD_APP"
  cat "${BELEGBAUM_APP_ROLE_SQL:-/belegbaum/db-app-role.sql}"
} | psql -q -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" >/dev/null

echo "belegbaum: Datenbank-Rolle $rolle (ohne Superuser) angelegt."
