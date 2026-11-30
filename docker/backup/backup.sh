#!/usr/bin/env bash
# Mercer Landmark IT Hub backups (PLAN.md §5.9, decision 9). Runs in the `backup` service
# (the Postgres image, so pg_dump/pg_basebackup match the server version).
#
#   backup.sh daemon     run every night at $BACKUP_AT (default 01:30, in $TZ)
#   backup.sh once       one full run now (also used by the restore rehearsal)
#   backup.sh prune      apply retention only
#
# Layout under /backups (the host's ${ITHUB_ROOT}/backups, which Veeam also backs up):
#   db/ithub-<stamp>.dump (+ .sha256)   pg_dump -Fc                    keep 14
#   base/<stamp>/                       pg_basebackup (tar, gzip)       keep 7 days (at least 1)
#   wal/                                archived by Postgres itself     older than the oldest base: removed
#   files/<stamp>/                      hard-linked snapshot of files   keep 14
# Each run records its result in system_state (backup.last_run, and backup.last_success when
# everything worked); /api/health/deep alarms when the last success is over 26 hours old.
set -Eeuo pipefail

BACKUPS=${BACKUPS_DIR:-/backups}
FILES_SRC=${FILES_SRC:-/data/files}
KEEP_DUMPS=${KEEP_DUMPS:-14}
KEEP_BASE_DAYS=${KEEP_BASE_DAYS:-7}
KEEP_FILE_SNAPSHOTS=${KEEP_FILE_SNAPSHOTS:-14}
BACKUP_AT=${BACKUP_AT:-01:30}
export PGHOST=${PGHOST:-postgres} PGUSER=${PGUSER:-ithub} PGDATABASE=${PGDATABASE:-ithub}
if [[ -z "${PGPASSWORD:-}" && -r /run/secrets/db_password ]]; then
  PGPASSWORD=$(cat /run/secrets/db_password)
  export PGPASSWORD
fi

log() { printf '%s backup: %s\n' "$(date -Iseconds)" "$*"; }

# ── status in system_state (the app reads it; values are JSON)
record() { # key json
  psql -X -q -v ON_ERROR_STOP=1 -v k="$1" -v v="$2" <<'SQL'
INSERT INTO system_state (key, value, created_at, updated_at)
VALUES (:'k', :'v'::jsonb, now(), now())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
SQL
}

# WAL segment name for a timeline and LSN ("0/2000028"), with 16 MB segments.
wal_file_for() {
  local tli=$1 lsn=$2 hi lo
  hi=$((16#${lsn%%/*}))
  lo=$((16#${lsn##*/}))
  printf '%08X%08X%08X' "$tli" "$hi" $((lo / 16777216))
}

prune() {
  log "pruning (dumps: $KEEP_DUMPS, base: ${KEEP_BASE_DAYS}d, file snapshots: $KEEP_FILE_SNAPSHOTS)"
  # dumps: newest N
  mapfile -t dumps < <(ls -1 "$BACKUPS"/db/ithub-*.dump 2>/dev/null | sort -r)
  for f in "${dumps[@]:$KEEP_DUMPS}"; do rm -f -- "$f" "$f.sha256"; done
  # base backups: younger than N days, but always the newest
  mapfile -t bases < <(ls -1d "$BACKUPS"/base/2* 2>/dev/null | sort -r)
  for b in "${bases[@]:1}"; do
    if [[ -n $(find "$b" -maxdepth 0 -mtime +"$((KEEP_BASE_DAYS - 1))") ]]; then rm -rf -- "$b"; fi
  done
  # WAL: everything before the oldest base backup that's left
  mapfile -t bases < <(ls -1d "$BACKUPS"/base/2* 2>/dev/null | sort)
  if [[ ${#bases[@]} -gt 0 && -s "${bases[0]}/start-wal" ]]; then
    pg_archivecleanup "$BACKUPS/wal" "$(cat "${bases[0]}/start-wal")"
  fi
  # file snapshots: newest N
  mapfile -t snaps < <(ls -1d "$BACKUPS"/files/2* 2>/dev/null | sort -r)
  for s in "${snaps[@]:$KEEP_FILE_SNAPSHOTS}"; do rm -rf -- "$s"; done
}

# Hard-linked snapshot: unchanged files share disk with the previous snapshot. Stored files
# are never modified in place (new key per upload), so "present in both" means "the same".
snapshot_files() {
  local dest=$1 prev
  prev=$(ls -1d "$BACKUPS"/files/2* 2>/dev/null | sort | tail -n 1 || true)
  mkdir -p "$dest.partial"
  if [[ -n $prev ]]; then
    cp -al "$prev/." "$dest.partial/"
    # drop what's gone from the source (deleted or quarantined files)
    (cd "$dest.partial" && find . -type f -print0) | while IFS= read -r -d '' f; do
      [[ -e "$FILES_SRC/$f" ]] || rm -f -- "$dest.partial/$f"
    done
  fi
  # add what's new (explicitly, rather than cp -n, whose exit status differs between coreutils releases)
  if [[ -d $FILES_SRC ]]; then
    (cd "$FILES_SRC" && find . -type f -print0) | while IFS= read -r -d '' f; do
      if [[ ! -e "$dest.partial/$f" ]]; then
        mkdir -p "$(dirname "$dest.partial/$f")"
        cp -a "$FILES_SRC/$f" "$dest.partial/$f"
      fi
    done
  else
    log "no files folder at $FILES_SRC; snapshot is empty"
  fi
  mv "$dest.partial" "$dest"
}

# The backup steps. Run as a separate bash process so `set -e` stops at the first failure
# (errexit doesn't apply inside a function called from an if/|| in the same shell).
steps() {
  local stamp=$1 dump base files range tli lsn
  dump="$BACKUPS/db/ithub-$stamp.dump"
  base="$BACKUPS/base/$stamp"
  files="$BACKUPS/files/$stamp"
  echo "database dump" > "$BACKUPS/.step"
  log "pg_dump → $dump"
  pg_dump -Fc -Z 6 -f "$dump.partial"
  mv "$dump.partial" "$dump"
  (cd "$BACKUPS/db" && sha256sum "$(basename "$dump")" > "$(basename "$dump").sha256")

  echo "base backup" > "$BACKUPS/.step"
  log "pg_basebackup → $base"
  pg_basebackup -D "$base.partial" -Ft -z -X stream -c fast -l "ithub-$stamp" --no-password
  range=$(grep -o '"Timeline": *[0-9]*, *"Start-LSN": *"[0-9A-F/]*"' "$base.partial/backup_manifest" | head -n 1)
  tli=$(sed -E 's/.*"Timeline": *([0-9]+).*/\1/' <<<"$range")
  lsn=$(sed -E 's/.*"Start-LSN": *"([0-9A-F/]+)".*/\1/' <<<"$range")
  wal_file_for "$tli" "$lsn" > "$base.partial/start-wal"
  mv "$base.partial" "$base"

  echo "file snapshot" > "$BACKUPS/.step"
  log "files → $files"
  snapshot_files "$files"

  echo "retention" > "$BACKUPS/.step"
  prune
  rm -f "$BACKUPS/.step"
}

run_once() {
  local stamp started status="ok" error="" duration sizes json
  stamp=$(date +%Y%m%d-%H%M%S)
  started=$(date +%s)
  mkdir -p "$BACKUPS"/{db,base,files,wal}
  if ! bash "${BASH_SOURCE[0]}" _steps "$stamp"; then
    status="failed"
    error="failed during: $(cat "$BACKUPS/.step" 2>/dev/null || echo unknown) (see the backup container's log)"
    rm -rf -- "$BACKUPS/db/ithub-$stamp.dump.partial" "$BACKUPS/base/$stamp.partial" "$BACKUPS/files/$stamp.partial"
  fi
  duration=$(( $(date +%s) - started ))
  sizes=$(printf '{"dumpBytes":%s,"baseBytes":%s,"fileCount":%s}' \
    "$(stat -c %s "$BACKUPS/db/ithub-$stamp.dump" 2>/dev/null || echo 0)" \
    "$( (du -sb "$BACKUPS/base/$stamp" 2>/dev/null || echo 0) | cut -f1)" \
    "$( (find "$BACKUPS/files/$stamp" -type f 2>/dev/null || true) | wc -l)")
  json=$(printf '{"at":"%s","stamp":"%s","status":"%s","error":"%s","durationS":%s,"sizes":%s}' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$stamp" "$status" "$error" "$duration" "$sizes")
  record backup.last_run "$json" || log "couldn't record status"
  if [[ $status == ok ]]; then
    record backup.last_success "$json" || log "couldn't record status"
    log "done in ${duration}s"
  else
    log "FAILED: $error"
    return 1
  fi
}

seconds_until() { # HH:MM in $TZ
  local now target
  now=$(date +%s)
  target=$(date -d "today $1" +%s)
  (( target <= now )) && target=$(date -d "tomorrow $1" +%s)
  echo $(( target - now ))
}

case "${1:-daemon}" in
  _steps) steps "$2" ;;
  once) run_once ;;
  prune) prune ;;
  daemon)
    log "scheduled daily at $BACKUP_AT (${TZ:-UTC})"
    while true; do
      sleep "$(seconds_until "$BACKUP_AT")"
      run_once || true
    done
    ;;
  *)
    echo "usage: backup.sh [daemon|once|prune]" >&2
    exit 2
    ;;
esac
