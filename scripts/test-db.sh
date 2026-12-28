#!/usr/bin/env bash
# Creates a fresh test database and applies the migrations.
# Usage: ./scripts/test-db.sh   (or via `npm run test:integration`)
#
# With BELEGBAUM_TEST_DB_SLOTS=N (N > 0) the test database only serves as a template and N copies `<name>_1 … _N` are
# created – one per test process running in parallel (see test/helpers/testDb.js).
#
# Environment:
#   BELEGBAUM_TEST_DB_NAME   name of the test database (default: belegbaum_test)
#   BELEGBAUM_TEST_DB_SLOTS  number of copies for the parallel run (default: 0 = none)
#   BELEGBAUM_ADMIN_PSQL     admin psql command (default: sudo -u postgres psql)
#   PGUSER                   owner of the test database (default: belegbaum)
set -euo pipefail
DB="${BELEGBAUM_TEST_DB_NAME:-belegbaum_test}"
SLOTS="${BELEGBAUM_TEST_DB_SLOTS:-0}"
ADMIN_PSQL="${BELEGBAUM_ADMIN_PSQL:-sudo -u postgres psql}"
OWNER="${PGUSER:-belegbaum}"
cd "$(dirname "$0")/.."

# Remove the template and all copies of a previous run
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
echo "Test database $DB ready (copies for the parallel run: $SLOTS)."
