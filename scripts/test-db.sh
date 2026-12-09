#!/usr/bin/env bash
# Legt eine frische Test-Datenbank an und wendet die Migrationen an.
# Aufruf: ./scripts/test-db.sh   (oder über `npm run test:integration`)
#
# Mit BELEGBAUM_TEST_DB_SLOTS=N (N > 0) dient die Test-DB nur als Vorlage und es entstehen N Kopien
# `<name>_1 … _N` – eine je parallel laufendem Testprozess (siehe test/helpers/testDb.js).
#
# Umgebung:
#   BELEGBAUM_TEST_DB_NAME   Name der Test-DB (Standard: belegbaum_test)
#   BELEGBAUM_TEST_DB_SLOTS  Anzahl der Kopien für den Parallellauf (Standard: 0 = keine)
#   BELEGBAUM_ADMIN_PSQL     Admin-psql-Befehl (Standard: sudo -u postgres psql)
#   PGUSER                   Eigentümer der Test-DB (Standard: belegbaum)
set -euo pipefail
DB="${BELEGBAUM_TEST_DB_NAME:-belegbaum_test}"
SLOTS="${BELEGBAUM_TEST_DB_SLOTS:-0}"
ADMIN_PSQL="${BELEGBAUM_ADMIN_PSQL:-sudo -u postgres psql}"
OWNER="${PGUSER:-belegbaum}"
cd "$(dirname "$0")/.."

# Vorlage und alle Kopien eines früheren Laufs entfernen
DBS=$($ADMIN_PSQL -tAc "SELECT datname FROM pg_database WHERE datname='$DB' OR datname ~ '^${DB}_[0-9]+\$';")
for d in $DBS; do
  $ADMIN_PSQL -q -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$d' AND pid<>pg_backend_pid();" >/dev/null 2>&1 || true
  $ADMIN_PSQL -q -c "DROP DATABASE IF EXISTS $d;"
done
rm -rf "${TMPDIR:-/tmp}/belegbaum-testdb-$DB"

$ADMIN_PSQL -q -c "CREATE DATABASE $DB OWNER $OWNER;"
PGDATABASE="$DB" node src/db.js migrate

for i in $(seq 1 "$SLOTS"); do
  $ADMIN_PSQL -q -c "CREATE DATABASE ${DB}_$i TEMPLATE $DB OWNER $OWNER;"
done
echo "Testdatenbank $DB bereit (Kopien für den Parallellauf: $SLOTS)."
