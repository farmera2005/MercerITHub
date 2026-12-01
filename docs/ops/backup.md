# Backups

How IT Hub's data is backed up, where it goes, and how to check it's working. Restoring is in [restore.md](restore.md).

## What's backed up, and how often

The `backup` service runs every night at 01:30 (`BACKUP_AT`, in the business time zone). Postgres also archives its WAL continuously. Everything lands in `${ITHUB_ROOT}/backups` (normally `/srv/ithub/backups`) on the encrypted data disk:

| Folder | What | How | Kept |
|---|---|---|---|
| `db/` | Logical dump, `ithub-<date>-<time>.dump`, plus a `.sha256` | `pg_dump -Fc` | 14 newest |
| `base/<stamp>/` | Physical base backup: `base.tar.gz`, `pg_wal.tar.gz`, `backup_manifest`, `start-wal` | `pg_basebackup -Ft -z -X stream` | 7 days (always at least the newest) |
| `wal/` | Every WAL segment since the oldest kept base backup | Postgres `archive_command`, at least every 5 minutes (`archive_timeout`) | Older segments are removed with `pg_archivecleanup` |
| `files/<stamp>/` | Snapshot of uploaded files and exports (`data/files`) | Hard-linked copy: unchanged files share disk with the previous snapshot | 14 newest |

Veeam backs up the whole VM, including this folder, and handles long-term retention (decision 9).

Together they allow two kinds of restore:

- **Logical:** the database as it was at 01:30 on any of the last 14 nights. Simple and portable.
- **Point-in-time:** the database at any moment in the last 7 days (to within the 5-minute archive interval).

Files are restored from the snapshot of the same night.

## Checking it's working

- **Health:** `/api/health/deep` reports `backup: down` when the last successful run is more than 26 hours old. SolarWinds alerts on it.
- **Status:** each run writes `backup.last_run` (and `backup.last_success` when everything worked) to the `system_state` table, with the time, duration, sizes and any error:

  ```bash
  docker compose exec postgres psql -U ithub -d ithub -c "SELECT key, value FROM system_state WHERE key LIKE 'backup.%'"
  ```

- **Logs:** `docker compose logs backup`. A failed run names the step that failed.
- **Disk:** the deep health check also warns when the data disk drops under 15% free. A base backup is roughly the size of the database (compressed); file snapshots only add the files that changed.

## Running a backup now

```bash
docker compose run --rm backup once
```

Run this before risky maintenance, and before updating with `git pull` ([upgrade.md](upgrade.md)). `scripts/upgrade.sh` also takes its own `pre-upgrade-*.dump` before every upgrade.

## Changing the schedule or retention

Set these in `.env` (or in the `backup` service's `environment`), then `docker compose up -d backup`:

| Variable | Default |
|---|---|
| `BACKUP_AT` | `01:30` |
| `KEEP_DUMPS` | `14` |
| `KEEP_BASE_DAYS` | `7` |
| `KEEP_FILE_SNAPSHOTS` | `14` |

Point-in-time recovery reaches back as far as the oldest kept base backup.

## How it works

- `docker/backup/backup.sh` runs in the Postgres image, so `pg_dump` and `pg_basebackup` always match the server version.
- It connects as `ithub` with the `db_password` secret. `docker/postgres/pg_hba.conf` allows replication connections for `pg_basebackup`. Postgres isn't published outside the compose network.
- Each step writes to a `.partial` name and renames it when complete, so a half-written backup is never mistaken for a good one.
- The script never touches the running database's files. WAL archiving is done by Postgres itself (`archive_command` in `compose.yaml`).
