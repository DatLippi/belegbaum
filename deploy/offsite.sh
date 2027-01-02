# shellcheck shell=bash
# Encrypted backup of every instance at a second place, a weekly restore test, and the way back onto a new server.
# Loaded by belegbaum-host for `belegbaum-host offsite …`. Guide (German): docs/selbst-hosten.md.
#
# restic (BSD 2-Clause, https://restic.net) does the work in a container; nothing is installed on the server. Every
# backup of an instance is one snapshot with the instance as its host name:
#   /belegbaum/database.dump   the database (pg_dump)
#   /belegbaum/data            attachments, update log and restore log; not the app's own backups, which hold the same data again
#   /belegbaum/instanz.env     the settings, with the passwords and BELEGBAUM_SECRET
#   /belegbaum/systemmail.env  mail server for system mails, if there is one
#   /belegbaum/backup.env      name, time and program version
#
# $BELEGBAUM_HOME/offsite/: offsite.env (target and its credentials), key (encrypts the backup), ssh/ (for SFTP), cache/,
# work/ (database dump while a backup runs), state/<name> (last results). The test restores into a Docker volume and a
# database container of its own; it mounts nothing of the instance.

OFFSITE="$BELEGBAUM_HOME/offsite"
OFFSITE_ENV="$OFFSITE/offsite.env"
OFFSITE_KEY="$OFFSITE/key"
# Fixed version and checksum: this program sees all data of all instances
RESTIC_IMAGE="${BELEGBAUM_RESTIC_IMAGE:-restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a}"
PG_IMAGE="postgres:16-alpine"
SYSTEMD_DIR="${BELEGBAUM_SYSTEMD_DIR:-/etc/systemd/system}"
DEFAULT_KEEP="--keep-daily 14 --keep-weekly 8 --keep-monthly 12"
# Exit codes of restic
RESTIC_INCOMPLETE=3 RESTIC_NO_REPOSITORY=10 RESTIC_WRONG_KEY=12

offsite_usage() {
  cat <<'USAGE'
belegbaum-host offsite – encrypted backup at a second place

  offsite setup <place>               set it up: key, first backup, first restore test, timers
      /mnt/backup                     a mounted disk or network drive (not on the disk of this server)
      sftp://user@host//path          any server with SSH (storage box, NAS, second server)
      s3:https://host/bucket          S3 storage; asks for the access key
      rest:https://host/path          restic REST server; asks for user and password
  offsite backup [<name>]             back up now (all instances or one)
  offsite test [<name>]               restore the latest backup into a throwaway database and check it
  offsite status                      last results
  offsite list [<name>]               backups at the second place
  offsite key                         show the key again
  offsite restore <name> [--snapshot <id>] [--address <address>]
                                      create the instance on this server from its backup
  offsite forget <name>               delete all backups of an instance at the second place (asks first)
  offsite off                         stop the timers; backups and key stay
USAGE
}

now_utc() { date -u +%Y-%m-%dT%H:%M:%SZ; }

offsite_required() {
  [ -f "$OFFSITE_ENV" ] && [ -f "$OFFSITE_KEY" ] || fail "There is no second place yet: belegbaum-host offsite setup <place>"
}

# One offsite job at a time; a second one waits
offsite_lock() {
  command -v flock >/dev/null || return 0
  exec {OFFSITE_LOCK}>"$OFFSITE/.lock"
  flock -n "$OFFSITE_LOCK" || { info "Another offsite job is running, waiting for it …"; flock "$OFFSITE_LOCK"; }
}

# run_restic [options for docker run] -- <arguments of restic>
run_restic() {
  local options=() sftp=() target
  while [ "$1" != -- ]; do options+=("$1"); shift; done
  shift
  target="$(env_value "$OFFSITE_ENV" OFFSITE_TARGET)"
  case "$target" in
    # --mount fails if the folder is missing; -v would create an empty one in place of a drive that is not mounted
    /*) options+=(--mount "type=bind,src=$target,dst=/repository") ;;
    sftp:*) sftp=(-o "sftp.args=-i /offsite/ssh/id_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=30 -o ServerAliveInterval=60 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/offsite/ssh/known_hosts") ;;
  esac
  docker run --rm --env-file "$OFFSITE_ENV" -e RESTIC_PASSWORD_FILE=/offsite/key -e RESTIC_CACHE_DIR=/cache \
    -v "$OFFSITE_KEY:/offsite/key:ro" -v "$OFFSITE/ssh:/offsite/ssh" -v "$OFFSITE/cache:/cache" \
    ${options[@]+"${options[@]}"} "$RESTIC_IMAGE" ${sftp[@]+"${sftp[@]}"} --retry-lock 30m "$@"
}

# Word for the failure alerts: a wrong key needs a different answer than everything else
offsite_reason() { [ "$1" = "$RESTIC_WRONG_KEY" ] && echo key || echo failed; }

# --- Results: state/<name> on the host, and a copy for the failure alerts of the instance (src/failureAlerts.js) ---

offsite_state() { [ -f "$OFFSITE/state/$1" ] && env_value "$OFFSITE/state/$1" "$2" || true; }

# offsite_record <name> <BACKUP|TEST> ok <time> | failed <key|failed>
offsite_record() {
  local name="$1" part="$2" result="$3" value="$4" file="$OFFSITE/state/$1" json
  # Deleted while the job was running: do not bring its folder back
  [ -f "$(instance_dir "$name")/instanz.env" ] || return 0
  [ -f "$file" ] || echo "SINCE=$(now_utc)" >"$file"
  if [ "$result" = ok ]; then
    printf '%s_OK=%s\n%s_FAILED=\n%s_REASON=\n' "$part" "$value" "$part" "$part" >>"$file"
  else
    printf '%s_FAILED=%s\n%s_REASON=%s\n' "$part" "$(now_utc)" "$part" "$value" >>"$file"
  fi
  # The last line of a setting counts; keep only those
  awk -F= '{v[$1]=$0} END {for (k in v) print v[k]}' "$file" >"$file.new" && mv "$file.new" "$file"
  json="$(printf '{"since":"%s","backup":{"ok_at":"%s","failed_at":"%s","reason":"%s"},"test":{"ok_at":"%s","failed_at":"%s","reason":"%s"}}' \
    "$(offsite_state "$name" SINCE)" \
    "$(offsite_state "$name" BACKUP_OK)" "$(offsite_state "$name" BACKUP_FAILED)" "$(offsite_state "$name" BACKUP_REASON)" \
    "$(offsite_state "$name" TEST_OK)" "$(offsite_state "$name" TEST_FAILED)" "$(offsite_state "$name" TEST_REASON)")"
  # Through a container: the folder belongs to the application, and a link placed there must not lead out of it
  printf '%s\n' "$json" | docker run --rm -i --network none --mount "type=bind,src=$(instance_dir "$name")/data,dst=/data" "$PG_IMAGE" sh -c '
    set -e; cd /data; mkdir -p backups; rm -rf backups/.offsite-status
    cat >backups/.offsite-status; chown 1000:1000 backups backups/.offsite-status
    mv -f backups/.offsite-status backups/offsite-status.json' ||
    { warn "$name: the result could not be handed to the instance, so it cannot report it by mail."; return 1; }
}

offsite_names() {
  if [ -n "${1:-}" ]; then
    check_name "$1"
    [ -f "$(instance_dir "$1")/instanz.env" ] || fail "There is no instance \"$1\" (see: belegbaum-host list)."
    echo "$1"
    return
  fi
  local dir
  for dir in "$BELEGBAUM_HOME"/instanzen/*/; do
    [ -f "$dir/instanz.env" ] && [ ! -f "$dir/$RESTORE_MARKER" ] && basename "$dir"
  done
  return 0
}

# offsite_space <folder> <needed KB>; values that cannot be determined do not stop anything
offsite_space() {
  local free
  free="$(df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $4}')"
  [[ "$free" =~ ^[0-9]+$ && "$2" =~ ^[0-9]+$ ]] || return 0
  [ "$free" -gt "$2" ] || { warn "Not enough space in $1: $(($2 / 1024)) MB needed, $((free / 1024)) MB free."; return 1; }
}

# --- Backup ---

# Database of an instance into a file. Not during an update, which refuses to run next to other connections.
offsite_dump() (
  local name="$1" file="$2" started size code=0
  lock_databases
  started="$(instance_compose "$name" ps -q --status running db 2>/dev/null)" || started=""
  instance_compose "$name" up -d --wait db >/dev/null || return 1
  size="$(instance_compose "$name" exec -T db psql -X -U belegbaum -d belegbaum -tAc 'SELECT pg_database_size(current_database()) / 1024' </dev/null)" || code=1
  # Uncompressed, so that restic finds what has not changed since yesterday and stores only the rest (compressed).
  # Attachments in the archive take twice their size in a dump.
  if [ "$code" = 0 ] && offsite_space "$OFFSITE/work" "$((${size:-0} * 2 + 204800))"; then
    instance_compose "$name" exec -T db pg_dump -U belegbaum -Fc -Z0 belegbaum </dev/null >"$file" || code=1
  else
    code=1
  fi
  [ -n "$started" ] || instance_compose "$name" stop db >/dev/null 2>&1 || true
  return "$code"
)

offsite_backup_one() {
  local name="$1" dir work created code=0 mounts
  dir="$(instance_dir "$name")"
  work="$OFFSITE/work/$name"
  echo "== $name"
  rm -rf "${OFFSITE:?}/work/${name:?}"
  mkdir -p "$work"
  created="$(now_utc)"
  if ! offsite_dump "$name" "$work/database.dump"; then
    rm -rf "${work:?}"
    warn "$name: the database could not be read."
    offsite_record "$name" BACKUP failed failed || true
    return 1
  fi
  printf 'NAME=%s\nCREATED=%s\nVERSION=%s\n' "$name" "$created" "$(program_version)" >"$work/backup.env"
  mounts=(-v "$work/database.dump:/belegbaum/database.dump:ro" -v "$work/backup.env:/belegbaum/backup.env:ro"
    -v "$dir/instanz.env:/belegbaum/instanz.env:ro" -v "$dir/data:/belegbaum/data:ro")
  [ ! -f "$BELEGBAUM_HOME/systemmail.env" ] || mounts+=(-v "$BELEGBAUM_HOME/systemmail.env:/belegbaum/systemmail.env:ro")
  local arguments=(backup --quiet --host "$name" --group-by host --exclude '/belegbaum/data/backups/*'
    --exclude '!/belegbaum/data/backups/update-log.jsonl' --exclude '!/belegbaum/data/backups/restore-log.jsonl' /belegbaum)
  run_restic "${mounts[@]}" -- "${arguments[@]}" || code=$?
  if [ "$code" = "$RESTIC_INCOMPLETE" ]; then
    # An attachment was deleted while it was being read: once more
    code=0; run_restic "${mounts[@]}" -- "${arguments[@]}" || code=$?
  fi
  rm -rf "${work:?}"
  if [ "$code" != 0 ]; then
    warn "$name: backup at the second place FAILED (restic exit $code, message above)."
    offsite_record "$name" BACKUP failed "$(offsite_reason "$code")" || true
    return 1
  fi
  offsite_record "$name" BACKUP ok "$created" || return 1
  info "$name is backed up at the second place."
}

offsite_backup() {
  local names name failed=0
  names="$(offsite_names "${1:-}")"
  [ -n "$names" ] || { echo "No instances yet."; return 0; }
  # Locks left behind by a job that was cut off; locks in use stay
  run_restic -- unlock --quiet || true
  for name in $names; do offsite_backup_one "$name" || failed=1; done
  return "$failed"
}

# --- Restore test ---

# However the script ends: no unencrypted dump, no test database and no half-restored instance stays behind
offsite_cleanup() {
  offsite_test_clean
  rm -rf "${OFFSITE:?}"/work/*
  [ -z "${OFFSITE_RESTORING:-}" ] || offsite_discard "$OFFSITE_RESTORING"
}

offsite_test_clean() {
  local id="${OFFSITE_TEST:-}"
  [ -n "$id" ] || return 0
  docker rm -f -v "$id" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  docker volume rm -f "$id" >/dev/null 2>&1 || true
}

# PostgreSQL in the container starts twice on an empty folder; only the second one listens on TCP
offsite_wait_db() {
  local i
  for ((i = 0; i < 60; i++)); do
    "$@" pg_isready -q -h 127.0.0.1 -U belegbaum -d belegbaum </dev/null && return 0
    sleep 1
  done
  warn "The database does not start."
  return 1
}

# Restores as the role of the application, never as superuser: a backup may carry SQL of its own
# offsite_load <role> <command that runs in the database container>, with the dump on standard input
offsite_load() {
  local role="$1"; shift
  "$@" pg_restore -U "$role" -d belegbaum --no-owner --no-privileges --exit-on-error
}

offsite_drill() {
  local name="$1" id="$OFFSITE_TEST" size password code=0 created last
  size="$(run_restic -- stats latest --host "$name" --mode restore-size --json)" || return $?
  size="$(sed -n 's/.*"total_size":\([0-9]*\).*/\1/p' <<<"$size")"
  # The files and the database that is built from them
  offsite_space "$(docker info -f '{{.DockerRootDir}}')" "$((${size:-0} / 1024 * 2 + 512000))" || return 1
  docker volume create "$id" >/dev/null || return 1
  docker network create --internal "$id" >/dev/null || return 1
  # Without the local cache: everything has to come from the second place
  run_restic -v "$id:/restored" -- --no-cache restore latest:/belegbaum --quiet --host "$name" --target /restored || return $?
  password="$(openssl rand -hex 24)"
  docker run -d --name "$id" --network "$id" --network-alias db -v "$id:/restored:ro" \
    -e POSTGRES_DB=belegbaum -e POSTGRES_USER=belegbaum -e "POSTGRES_PASSWORD=$password" "$PG_IMAGE" >/dev/null || return 1
  created="$(docker exec "$id" cat /restored/backup.env | sed -n 's/^CREATED=//p')" || return 1
  last="$(offsite_state "$name" BACKUP_OK)"
  if [[ "$created" < "$last" ]]; then
    warn "$name: the latest backup at the second place is from $created, but there was one on $last. It is missing there."
    return 1
  fi
  offsite_wait_db docker exec "$id" || return 1
  role_script "$APP_ROLE" "$password" | docker exec -i "$id" psql -q -X -U belegbaum -d belegbaum -v ON_ERROR_STOP=1 >/dev/null || return 1
  docker exec "$id" sh -c 'cat /restored/database.dump' | offsite_load "$APP_ROLE" docker exec -i "$id" || return 1
  docker run --rm --network "$id" -v "$id:/restored:ro" -e PGHOST=db -e PGPORT=5432 -e PGDATABASE=belegbaum \
    -e "PGUSER=$APP_ROLE" -e "PGPASSWORD=$password" -e BELEGBAUM_SECRET=restore-test -e BELEGBAUM_OFFLINE=1 \
    -e BELEGBAUM_UPLOAD_DIR=/restored/data/uploads -e BELEGBAUM_BACKUP_DIR=/restored/data/backups \
    "$IMAGE" node scripts/maintenance.js check-restored || code=$?
  [ "$code" != 64 ] || return 64
  [ "$code" = 0 ] || return 1
  info "$name: the backup of $created can be restored."
}

offsite_test() {
  local names name keep failed=0 code=0 test_code
  names="$(offsite_names "${1:-}")"
  [ -n "$names" ] || { echo "No instances yet."; return 0; }
  run_restic -- unlock --quiet || true
  # Structure of everything, and a different twentieth of the data every week: this also finds damage in older backups
  info "Checking the second place …"
  run_restic -- --no-cache check --quiet --read-data-subset=5% || code=$?
  for name in $names; do
    echo "== $name"
    test_code="$code"
    if [ "$code" = 0 ]; then
      OFFSITE_TEST="belegbaum-offsite-test-$name"
      offsite_test_clean # left over from a run that was cut off
      offsite_drill "$name" || test_code=$?
      offsite_test_clean
    fi
    if [ "$test_code" = 0 ]; then
      offsite_record "$name" TEST ok "$(now_utc)" || failed=1
    elif [ "$test_code" = 64 ]; then
      # Says nothing about the backup, so it is no failed test; without a test for too long, the instance reports that
      failed=1
      warn "$name: not tested, the program image is older than this script. First: belegbaum-host update"
    else
      failed=1
      warn "$name: restore test NOT passed. The running instance was not touched."
      offsite_record "$name" TEST failed "$(offsite_reason "$test_code")" || true
    fi
  done
  [ "$failed" = 0 ] || return 1
  # Old backups only go once a full test has shown that the new ones are good
  [ -z "${1:-}" ] || return 0
  keep="$(env_value "$OFFSITE_ENV" OFFSITE_KEEP)"
  [ "$keep" != off ] || return 0
  local rules; read -ra rules <<<"${keep:-$DEFAULT_KEEP}"
  run_restic -- forget --quiet --group-by host "${rules[@]}" --prune || { warn "Old backups could not be removed."; return 1; }
}

# --- Setup ---

# Value from an earlier setup, if there was one
offsite_old_setting() { [ ! -f "$OFFSITE/offsite.env" ] || env_value "$OFFSITE/offsite.env" "$1"; }

# offsite_credential <file> <variable> <question> [optional]: from the environment or asked for; an empty answer keeps the value
# from the earlier setup of this place
offsite_credential() {
  local file="$1" name="$2" question="$3" value="${!2:-}" old=""
  if [ "$(offsite_old_setting OFFSITE_TARGET)" = "$(env_value "$file" OFFSITE_TARGET)" ]; then
    old="$(offsite_old_setting "$name")"
  fi
  if [ -z "$value" ]; then
    read -r -s -p "$question${old:+ (Enter keeps the stored value)}: " value || true
    echo
    value="${value:-$old}"
  fi
  [ -n "$value" ] || [ "${4:-}" = optional ] || fail "$question is missing."
  [ -z "$value" ] || printf '%s=%s\n' "$name" "$value" >>"$file"
}

offsite_show_key() {
  cat <<EOF

  KEY OF THE BACKUP:

      $(cat "$OFFSITE/key")

  Write it down or put it into a password manager NOW, outside this server.
  Without this key nobody can read the backup, not even you: if the server is lost and the key with it,
  the backup is worthless. Whoever has the key and access to the second place can read all data.
  Show it again, as long as this server exists: belegbaum-host offsite key

EOF
}

offsite_timers() {
  local host="$DEPLOY/belegbaum-host"
  if { [ "$(id -u)" != 0 ] && [ -z "${BELEGBAUM_SYSTEMD_DIR:-}" ]; } || [ ! -d "$SYSTEMD_DIR" ] || ! command -v systemctl >/dev/null; then
    warn "No timers set up (needs root and systemd). Run these two regularly, for example with cron:"
    echo "  30 2 * * *  BELEGBAUM_HOME=$BELEGBAUM_HOME $host offsite backup"
    echo "  30 4 * * 0  BELEGBAUM_HOME=$BELEGBAUM_HOME $host offsite test"
    return 0
  fi
  local job when text
  for job in backup test; do
    if [ "$job" = backup ]; then
      when='*-*-* 02:30' text='encrypted backup at the second place'
    else
      when='Sun 04:30' text='restore test of the backup at the second place'
    fi
    cat >"$SYSTEMD_DIR/belegbaum-offsite-$job.service" <<EOF
# Created by belegbaum-host offsite setup
[Unit]
Description=Belegbaum: $text
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment="BELEGBAUM_HOME=$BELEGBAUM_HOME" "BELEGBAUM_IMAGE=$IMAGE" "BELEGBAUM_RESTIC_IMAGE=${BELEGBAUM_RESTIC_IMAGE:-}"
ExecStart="$host" offsite $job
EOF
    cat >"$SYSTEMD_DIR/belegbaum-offsite-$job.timer" <<EOF
# Created by belegbaum-host offsite setup
[Unit]
Description=Belegbaum: $text

[Timer]
OnCalendar=$when
RandomizedDelaySec=45min
Persistent=true

[Install]
WantedBy=timers.target
EOF
    chmod 644 "$SYSTEMD_DIR/belegbaum-offsite-$job".{service,timer}
  done
  systemctl daemon-reload
  systemctl enable --now belegbaum-offsite-backup.timer belegbaum-offsite-test.timer
  info "Timers: backup every night, restore test every Sunday (systemctl list-timers 'belegbaum-offsite-*')."
}

# An instance of the same name as one in an existing backup would become the latest state there. That is right if it is the
# same one, and hides the real backup if it is a new, empty one.
offsite_same_instances() {
  local name names found answer
  names="$(offsite_names)"
  for name in $names; do
    found="$(run_restic -- snapshots --host "$name" --json)" || fail "The backups at the second place cannot be listed."
    [[ "$found" == *'"id"'* ]] || continue
    echo "The backup already contains an instance \"$name\", and there is one on this server."
    echo "To get the data from the backup, cancel, delete the instance here and run: belegbaum-host offsite restore $name"
    read -r -p "Only if it is the same instance: type its name to go on with its backups: " answer || true
    if [ "$answer" != "$name" ]; then
      rm -f "$OFFSITE/key.new" "$OFFSITE/offsite.env.new"
      fail "Cancelled. Nothing was changed."
    fi
  done
}

offsite_setup() {
  local target="${1:-}" repository new="$OFFSITE/offsite.env.new" code=0 created=0 log keep given
  [ -n "$target" ] || { offsite_usage; exit 2; }
  repository="$target"
  case "$target" in
    /*)
      [[ "$target" =~ ^/[A-Za-z0-9._/-]+$ ]] || fail "The path may contain letters, digits and . _ - / only."
      [ -d "$target" ] || fail "There is no folder $target. Is the drive mounted?"
      [ "$(stat -c %d "$target")" != "$(stat -c %d "$BELEGBAUM_HOME")" ] ||
        warn "$target is on the same disk as the instances. If this server fails, the backup is gone too: use another computer or a drive of its own."
      repository=/repository ;;
    sftp:*) [[ "$target" =~ ^sftp:[A-Za-z0-9._@:/-]+$ ]] || fail "Expected sftp://user@host//path" ;;
    s3:* | rest:*)
      [[ "$target" =~ ^(s3|rest):https?://[A-Za-z0-9._:/-]+$ ]] ||
        fail "Expected s3:https://host/bucket or rest:https://host/path, without user and password in the address."
      [[ "$target" != *:http://* ]] || warn "Without https, others on the way can read user and password of the second place." ;;
    *) fail "Unknown place \"$target\": a folder, sftp:, s3: or rest: (see: belegbaum-host offsite help)." ;;
  esac
  mkdir -p "$OFFSITE/ssh" "$OFFSITE/cache" "$OFFSITE/work" "$OFFSITE/state"
  offsite_lock
  keep="$(offsite_old_setting OFFSITE_KEEP)"
  cat >"$new" <<EOF
# Second place of the backup, created by belegbaum-host offsite setup. Contains secrets: do not pass it on.
OFFSITE_TARGET=$target
RESTIC_REPOSITORY=$repository
# What the weekly run keeps; off = delete nothing (for places that only allow adding)
OFFSITE_KEEP=${keep:-$DEFAULT_KEEP}
EOF
  case "$target" in
    s3:*)
      offsite_credential "$new" AWS_ACCESS_KEY_ID "Access key ID"
      offsite_credential "$new" AWS_SECRET_ACCESS_KEY "Secret access key" ;;
    rest:*)
      offsite_credential "$new" RESTIC_REST_USERNAME "User (empty: none)" optional
      offsite_credential "$new" RESTIC_REST_PASSWORD "Password (empty: none)" optional ;;
    sftp:*)
      if [ ! -f "$OFFSITE/ssh/id_ed25519" ]; then
        docker run --rm --network none -v "$OFFSITE/ssh:/ssh" --entrypoint ssh-keygen "$RESTIC_IMAGE" -q -t ed25519 -N '' -C belegbaum-offsite -f /ssh/id_ed25519 ||
          fail "The SSH key could not be created."
        echo "Allow this server at the second place: add this line to ~/.ssh/authorized_keys of the user there"
        echo "(or to the SSH keys in the customer area of the provider):"
        echo
        docker run --rm --network none -v "$OFFSITE/ssh:/ssh:ro" --entrypoint cat "$RESTIC_IMAGE" /ssh/id_ed25519.pub
        echo
        fail "Not finished yet. Add the line, then run the same command again."
      fi ;;
  esac
  OFFSITE_ENV="$new"
  if [ ! -f "$OFFSITE/key" ]; then
    # 128 random bits in groups of four, so that the key can be copied by hand
    OFFSITE_KEY="$OFFSITE/key.new"
    openssl rand -hex 16 | sed 's/..../&-/g; s/-$//' >"$OFFSITE_KEY"
  fi
  log="$(run_restic -- cat config 2>&1 >/dev/null)" || code=$?
  if [ "$code" = "$RESTIC_WRONG_KEY" ]; then
    echo "There already is an encrypted backup at this place. To use it, this server needs its key."
    OFFSITE_KEY="$OFFSITE/key.new"
    read -r -s -p "Key (not shown while you type): " given || true
    echo
    printf '%s\n' "${given//[[:space:]]/}" >"$OFFSITE_KEY"
    code=0
    log="$(run_restic -- cat config 2>&1 >/dev/null)" || code=$?
    if [ "$code" != 0 ]; then
      rm -f "$OFFSITE/key.new"
      fail "This key does not open the backup. Nothing was changed."
    fi
    offsite_same_instances
  elif [ "$code" = "$RESTIC_NO_REPOSITORY" ]; then
    run_restic -- init --quiet || fail "The second place could not be set up (message above)."
    [ "$OFFSITE_KEY" = "$OFFSITE/key" ] || created=1
  elif [ "$code" != 0 ]; then
    printf '%s\n' "$log" >&2
    [[ "$target" != sftp:* ]] || echo "Is the line from $OFFSITE/ssh/id_ed25519.pub allowed there?" >&2
    fail "The second place cannot be reached. Nothing was changed."
  fi
  if [ "$OFFSITE_KEY" != "$OFFSITE/key" ]; then
    [ ! -f "$OFFSITE/key" ] || mv "$OFFSITE/key" "$OFFSITE/key.before-$(date +%F-%H%M%S)"
    mv "$OFFSITE_KEY" "$OFFSITE/key"
  fi
  mv "$new" "$OFFSITE/offsite.env"
  OFFSITE_ENV="$OFFSITE/offsite.env" OFFSITE_KEY="$OFFSITE/key"
  info "Second place: $target"
  [ "$created" = 0 ] || offsite_show_key
  offsite_timers
  offsite_backup || fail "The second place is set up, but the first backup failed."
  offsite_test || fail "The second place is set up, but the first restore test failed."
  [ "$created" = 0 ] || info "Done. Keep the key shown above outside this server."
}

# --- Way back onto a new server ---

set_env_value() {
  local file="$1" name="$2" value="$3"
  { grep -v "^$name=" "$file" || true; printf '%s=%s\n' "$name" "$value"; } >"$file.new" && mv "$file.new" "$file"
}

offsite_fetch() {
  local name="$1" snapshot="$2" address="$3" dir dump
  dir="$(instance_dir "$name")"
  dump="$dir/sicherungen/belegbaum-$name-offsite.dump"
  run_restic -v "$dir:/restored" -- restore "$snapshot:/belegbaum" --quiet --host "$name" --target /restored || return 1
  # The files belong to root in the container; the caller may be somebody else. data/ stays with the application
  docker run --rm --network none -v "$dir:/restored" "$PG_IMAGE" sh -c \
    "cd /restored && chown $(id -u):$(id -g) . ./*.env database.dump && chmod 700 . && chmod 600 ./*.env database.dump" || return 1
  if [ "$(env_value "$dir/backup.env" NAME)" != "$name" ]; then
    warn "This backup belongs to the instance \"$(env_value "$dir/backup.env" NAME)\"."
    return 1
  fi
  mkdir -p "$dir/pgdata" "$dir/data" "$dir/sicherungen" || return 1
  mv "$dir/database.dump" "$dump" || return 1
  set_env_value "$dir/instanz.env" INSTANZ_DIR "$dir" || return 1
  set_env_value "$dir/instanz.env" BELEGBAUM_IMAGE "$IMAGE" || return 1
  [ -z "$address" ] || set_env_value "$dir/instanz.env" BELEGBAUM_PUBLIC_URL "https://$address" || return 1
  if [ -f "$dir/systemmail.env" ]; then
    if [ -f "$BELEGBAUM_HOME/systemmail.env" ]; then rm -f "$dir/systemmail.env"; else mv "$dir/systemmail.env" "$BELEGBAUM_HOME/systemmail.env"; fi
  fi
  instance_compose "$name" up -d --wait db >/dev/null || return 1
  offsite_wait_db instance_compose "$name" exec -T db || return 1
  (set_up_role "$name") || return 1
  offsite_load "$(env_value "$dir/instanz.env" PGUSER_APP)" instance_compose "$name" exec -T db <"$dump"
}

# Removes what a failed restore has created
offsite_discard() {
  local name="$1" dir
  dir="$(instance_dir "$name")"
  [ -f "$dir/$RESTORE_MARKER" ] || return 0
  [ ! -f "$dir/instanz.env" ] || instance_compose "$name" down --volumes >/dev/null 2>&1 || true
  # The marker goes last, so that another attempt can clean up after this one
  docker run --rm --network none -v "$dir:/restored" "$PG_IMAGE" sh -c "find /restored -mindepth 1 -maxdepth 1 ! -name $RESTORE_MARKER -exec rm -rf {} +" || true
  rm -f "$dir/$RESTORE_MARKER"
  rmdir "$dir" || true
}

offsite_restore() {
  local name="${1:-}" snapshot=latest address="" dir
  check_name "$name"; shift
  while [ $# -gt 0 ]; do
    [ -n "${2:-}" ] || fail "The option $1 needs a value."
    case "$1" in
      --snapshot) snapshot="$2" ;;
      --address) address="$2"; check_address "$address" ;;
      *) fail "Unknown option: $1" ;;
    esac
    shift 2
  done
  [[ "$snapshot" =~ ^(latest|[0-9a-f]{8,64})$ ]] || fail "--snapshot expects an ID from: belegbaum-host offsite list $name"
  dir="$(instance_dir "$name")"
  lock_databases
  offsite_discard "$name"
  [ ! -e "$dir" ] || fail "There already is an instance \"$name\" ($dir). This command never overwrites one."
  docker image inspect "$IMAGE" >/dev/null 2>&1 || cmd_build
  docker ps --format '{{.Names}}' | grep -qx belegbaum-proxy || fail "The proxy is not running yet: belegbaum-host proxy <mail>"
  mkdir -p "$dir"
  echo "belegbaum-host offsite restore was cut off; repeat it." >"$dir/$RESTORE_MARKER"
  OFFSITE_RESTORING="$name"
  info "Fetching $name from the second place …"
  if ! offsite_fetch "$name" "$snapshot" "$address"; then
    fail "$name could not be restored (message above). The backup is unchanged; you can try again."
  fi
  address="$(env_value "$dir/instanz.env" BELEGBAUM_PUBLIC_URL)"
  OFFSITE_RESTORING=""
  rm -f "$dir/$RESTORE_MARKER"
  write_site "$name" "${address#https://}"
  reload_proxy
  if ! instance_maintenance "$name" check-restored; then
    warn "The data of $name is restored, but the check has findings. The instance is not started; the backup is unchanged."
    warn "Start it anyway: belegbaum-host start $name. Other backups: belegbaum-host offsite list $name"
    return 1
  fi
  info "Starting $name …"
  instance_compose "$name" up -d --wait || fail "$name is restored but does not start. Log: belegbaum-host logs $name"
  connect_proxy "$name"
  info "$name is running with the data of $(env_value "$dir/backup.env" CREATED) (UTC)."
  echo "  Address: $address (its DNS entry has to point to this server)"
  echo "  All accounts and passwords are those of the backup. If the old server still exists, stop the instance there,"
  echo "  otherwise both send recurring invoices and reminders."
}

offsite_status() {
  local name
  echo "Second place: $(env_value "$OFFSITE_ENV" OFFSITE_TARGET)"
  for name in $(offsite_names); do
    echo "== $name"
    offsite_status_line "Backup" "$name" BACKUP
    offsite_status_line "Restore test" "$name" TEST
  done
}

offsite_status_line() {
  local ok failed
  ok="$(offsite_state "$2" "$3_OK")"
  failed="$(offsite_state "$2" "$3_FAILED")"
  printf '  %-13s last success: %s%s\n' "$1" "${ok:-none}" "${failed:+, FAILED on $failed ($(offsite_state "$2" "$3_REASON"))}"
}

offsite_forget() {
  local name="${1:-}" answer
  check_name "$name"
  echo "This deletes ALL backups of $name at the second place. The instance itself is not touched."
  read -r -p "Type the name to confirm: " answer || true
  [ "$answer" = "$name" ] || fail "Cancelled."
  run_restic -- forget --quiet --host "$name" --unsafe-allow-remove-all --prune
  info "Backups of $name deleted at the second place."
}

offsite_off() {
  local name
  if [ -f "$SYSTEMD_DIR/belegbaum-offsite-backup.timer" ]; then
    systemctl disable --now belegbaum-offsite-backup.timer belegbaum-offsite-test.timer
    rm -f "$SYSTEMD_DIR"/belegbaum-offsite-{backup,test}.{service,timer}
    systemctl daemon-reload
  fi
  for name in $(offsite_names); do
    docker run --rm --network none -v "$(instance_dir "$name")/data:/data" "$PG_IMAGE" rm -f /data/backups/offsite-status.json
    rm -f "$OFFSITE/state/$name"
  done
  info "Switched off. The backups at the second place, the key and the settings in $OFFSITE stay."
}

cmd_offsite() {
  local action="${1:-help}"
  shift || true
  case "$action" in
    help | -h | --help) offsite_usage; return ;;
    setup | backup | test | restore | forget | off | status | list | key) require_tools ;;
    *) offsite_usage; exit 2 ;;
  esac
  [ "$action" = setup ] || offsite_required
  umask 077
  case "$action" in backup | test | restore | forget | off) offsite_lock ;; esac
  case "$action" in setup | backup | test | restore) trap offsite_cleanup EXIT ;; esac
  case "$action" in
    setup) offsite_setup "$@" ;;
    backup) offsite_backup "$@" ;;
    test) offsite_test "$@" ;;
    restore) offsite_restore "$@" ;;
    forget) offsite_forget "$@" ;;
    off) offsite_off ;;
    status) offsite_status ;;
    list)
      [ -z "${1:-}" ] || check_name "$1"
      run_restic -- snapshots --compact ${1:+--host "$1"} ;;
    key) offsite_show_key ;;
  esac
}
