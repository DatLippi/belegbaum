#!/bin/sh
# Container-Start: Die Anwendung läuft nie als root.
#
# Startet der Container als root (Standard), gehört das Datenverzeichnis danach dem Benutzer „node“ – auch Volumes aus
# der Zeit vor dieser Umstellung, deren Dateien noch root gehören. Anschließend läuft der Prozess mit dessen Rechten
# (setpriv aus util-linux). Wird der Container bereits mit anderem Benutzer gestartet (`user:` in Compose), bleibt
# alles unverändert.
set -e

# Eingeschränkte Datenbank-Rolle (docker-compose.yml, scripts/docker-db-init.sh): Ist PGPASSWORD_APP gesetzt,
# verbindet sich die Anwendung als PGUSER_APP statt als Verwalter der Datenbank.
if [ -n "${PGPASSWORD_APP:-}" ]; then
  PGUSER="${PGUSER_APP:-belegbaum_app}"
  PGPASSWORD="$PGPASSWORD_APP"
  export PGUSER PGPASSWORD
fi
unset PGPASSWORD_APP

DATA_DIR="${BELEGBAUM_DATA_DIR:-/app/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # Nur umstellen, wenn nötig (spart bei vielen Anhängen Zeit beim Start)
  if [ -n "$(find "$DATA_DIR" ! -user node -print -quit)" ]; then
    chown -R node:node "$DATA_DIR"
  fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
