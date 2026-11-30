#!/usr/bin/env bash
# Restore rehearsal (PLAN.md §7.12): proves last night's backups restore, without touching the
# running stack. Steps:
#   1. take a fresh backup (backup service, "once")
#   2. logical restore: newest pg_dump → a scratch Postgres
#   3. point-in-time restore: newest base backup + archived WAL → another scratch Postgres
#   4. compare row counts (live vs both restores) and check every stored file in the newest
#      file snapshot against the sha256 recorded in the attachments table
# Exits non-zero on any difference. Scratch containers and folders are removed (--keep keeps them).
#
#   scripts/restore-rehearsal.sh                       # production: ITHUB_ROOT=/srv/ithub
#   ITHUB_ROOT=./.data/compose COMPOSE_ARGS="-f compose.yaml -f compose.dev.yaml --env-file compose.dev.env" \
#     scripts/restore-rehearsal.sh                     # dev stack
set -Eeuo pipefail

ROOT=$(realpath "${ITHUB_ROOT:-/srv/ithub}")
read -r -a COMPOSE <<<"docker compose ${COMPOSE_ARGS:-}"
IMAGE=${PG_IMAGE:-${DOCKERHUB_PREFIX:-docker.io/}pgvector/pgvector:pg18}
KEEP=false
[[ "${1:-}" == "--keep" ]] && KEEP=true
WORK=$(mktemp -d "${TMPDIR:-/tmp}/ithub-rehearsal.XXXXXX")
DB_USER=${DB_USER:-ithub}
DUMP_CT=ithub-rehearsal-dump
PITR_CT=ithub-rehearsal-pitr
# Tables that legitimately change between the live read and the backup (the backup writes its own status).
VOLATILE='^(system_state|sessions)$'

say() { printf '\n== %s\n' "$*"; }
cleanup() {
  if ! $KEEP; then
    docker rm -f "$DUMP_CT" "$PITR_CT" >/dev/null 2>&1 || true
    docker run --rm -v "$WORK:/w" "$IMAGE" rm -rf /w/pitr >/dev/null 2>&1 || true
    rm -rf "$WORK"
  else
    echo "kept: containers $DUMP_CT, $PITR_CT; folder $WORK"
  fi
}
trap cleanup EXIT

COUNT_SQL="SELECT table_name || ' ' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'
ORDER BY 1;"

wait_ready() { # container user
  for _ in $(seq 1 120); do
    if docker exec "$1" pg_isready -U "$2" -q 2>/dev/null &&
      [[ $(docker exec "$1" psql -U "$2" -d postgres -Atc 'SELECT pg_is_in_recovery()' 2>/dev/null) == f ]]; then
      return 0
    fi
    sleep 1
  done
  docker logs --tail 50 "$1"
  return 1
}

say "1. fresh backup"
"${COMPOSE[@]}" run --rm -T backup once
"${COMPOSE[@]}" exec -T postgres psql -U ithub -d ithub -Atc "$COUNT_SQL" > "$WORK/live.txt"
# Make sure everything up to now is in the WAL archive for the point-in-time restore.
"${COMPOSE[@]}" exec -T postgres psql -U ithub -d ithub -Atc "SELECT pg_switch_wal()" > /dev/null
sleep 3
DUMP=$(ls -1 "$ROOT"/backups/db/ithub-*.dump | sort | tail -n 1)
BASE=$(ls -1d "$ROOT"/backups/base/2* | sort | tail -n 1)
SNAP=$(ls -1d "$ROOT"/backups/files/2* | sort | tail -n 1)
echo "dump: $DUMP"
echo "base: $BASE"
echo "file snapshot: $SNAP"
(cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256")

say "2. logical restore (pg_restore)"
docker rm -f "$DUMP_CT" >/dev/null 2>&1 || true
docker run -d --name "$DUMP_CT" -e POSTGRES_PASSWORD=rehearsal -v "$DUMP:/restore.dump:ro" "$IMAGE" > /dev/null
wait_ready "$DUMP_CT" postgres
docker exec "$DUMP_CT" createdb -U postgres ithub
docker exec "$DUMP_CT" pg_restore -U postgres -d ithub --no-owner --exit-on-error /restore.dump
docker exec "$DUMP_CT" psql -U postgres -d ithub -Atc "$COUNT_SQL" > "$WORK/dump.txt"

say "3. point-in-time restore (base backup + WAL)"
mkdir -p "$WORK/pitr/data"
tar -xzf "$BASE/base.tar.gz" -C "$WORK/pitr/data"
tar -xzf "$BASE/pg_wal.tar.gz" -C "$WORK/pitr/data/pg_wal"
touch "$WORK/pitr/data/recovery.signal"
cat >> "$WORK/pitr/data/postgresql.auto.conf" <<'CONF'
restore_command = 'cp /wal/%f %p'
recovery_target_action = 'promote'
CONF
docker run --rm -v "$WORK/pitr:/p" "$IMAGE" sh -c 'chown -R postgres:postgres /p/data && chmod 700 /p/data'
docker rm -f "$PITR_CT" >/dev/null 2>&1 || true
docker run -d --name "$PITR_CT" -e PGDATA=/var/lib/postgresql/data \
  -v "$WORK/pitr/data:/var/lib/postgresql/data" -v "$ROOT/backups/wal:/wal:ro" \
  "$IMAGE" postgres -c archive_mode=off > /dev/null
# A copy of the production cluster: its superuser is the app's database user.
wait_ready "$PITR_CT" "$DB_USER"
docker exec "$PITR_CT" psql -U "$DB_USER" -d ithub -Atc "$COUNT_SQL" > "$WORK/pitr.txt"

say "4. compare"
fail=0
compare() { # label file
  local diff
  diff=$(join -a1 -a2 -e MISSING -o 0,1.2,2.2 "$WORK/live.txt" "$2" | awk -v re="$VOLATILE" '$2 != $3 && $1 !~ re')
  if [[ -n $diff ]]; then
    echo "$1: row counts differ (table live restored):"
    echo "$diff"
    fail=1
  else
    echo "$1: $(wc -l < "$2") tables, row counts match"
  fi
}
compare "logical restore" "$WORK/dump.txt"
compare "point-in-time restore" "$WORK/pitr.txt"

docker exec "$DUMP_CT" psql -U postgres -d ithub -AtF ' ' -c \
  "SELECT storage_key, sha256 FROM attachments WHERE deleted_at IS NULL AND scan_status IN ('CLEAN','PENDING') ORDER BY 1" \
  > "$WORK/files.txt"
total=0 bad=0
while read -r key sum; do
  total=$((total + 1))
  if [[ ! -f "$SNAP/$key" ]]; then
    echo "missing from snapshot: $key"
    bad=$((bad + 1))
  elif [[ $(sha256sum "$SNAP/$key" | cut -d' ' -f1) != "$sum" ]]; then
    echo "checksum mismatch: $key"
    bad=$((bad + 1))
  fi
done < "$WORK/files.txt"
echo "files: $total checked against the snapshot, $bad problems"
((bad == 0)) || fail=1

if ((fail)); then
  say "REHEARSAL FAILED"
  exit 1
fi
say "REHEARSAL PASSED: both restores match the live database and every file checks out"
