#!/bin/sh
# Container start: the application never runs as root.
#
# If the container starts as root (default), the data folder then belongs to the user "node" – including volumes from the
# time before this change whose files still belong to root. After that the process runs with that user's rights
# (setpriv from util-linux). If the container is already started with a different user (`user:` in Compose), everything
# stays unchanged.
set -e

# Restricted database role (docker-compose.yml, scripts/docker-db-init.sh): if PGPASSWORD_APP is set, the application
# connects as PGUSER_APP instead of as the administrator of the database.
if [ -n "${PGPASSWORD_APP:-}" ]; then
  PGUSER="${PGUSER_APP:-belegbaum_app}"
  PGPASSWORD="$PGPASSWORD_APP"
  export PGUSER PGPASSWORD
fi
unset PGPASSWORD_APP

DATA_DIR="${BELEGBAUM_DATA_DIR:-/app/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # Change the owner only if necessary (saves time on start with many attachments)
  if [ -n "$(find "$DATA_DIR" ! -user node -print -quit)" ]; then
    chown -R node:node "$DATA_DIR"
  fi
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
