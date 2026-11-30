# Restore

How to get IT Hub's data back from the backups described in [backup.md](backup.md). There are two ways:

- **Logical restore:** the database as of a nightly dump. Use it after data loss or corruption when last night is recent enough, or to move to a new server.
- **Point-in-time restore (PITR):** the database as of a chosen moment, for example just before a bad import or a mistaken bulk delete.

In both cases, restore the files from the snapshot of the same night.

Practise first: `scripts/restore-rehearsal.sh` restores the newest backups into scratch containers and checks them, without touching the running stack (see [Rehearsal](#rehearsal)).

## Before you start

1. **Decide the target.** Pick a nightly dump (logical) or a time (PITR). For PITR, read the audit log (Admin → Audit) to find when the problem started, then choose a time just before it.
2. **Stop writes:** `docker compose stop web worker`. Until you start them again, users get an error page; tell them first.
3. **Keep the current state** in case you need something from it later:

   ```bash
   docker compose run --rm backup once        # if the database still runs
   sudo cp -a /srv/ithub/data/postgres /srv/ithub/data/postgres.before-restore
   ```

All commands run from the IT Hub folder on the VM (where `compose.yaml` is), as a user who can run Docker.

## Logical restore (from a nightly dump)

1. Choose the dump and check it:

   ```bash
   ls -1 /srv/ithub/backups/db/
   cd /srv/ithub/backups/db && sha256sum -c ithub-20261130-013000.dump.sha256 && cd -
   ```

2. Recreate the database and load the dump:

   ```bash
   docker compose exec -T postgres dropdb -U ithub --force ithub
   docker compose exec -T postgres createdb -U ithub ithub
   docker compose exec -T postgres pg_restore -U ithub -d ithub --no-owner --exit-on-error \
     < /srv/ithub/backups/db/ithub-20261130-013000.dump
   ```

3. Restore the files from the same night (next section), then start the app: `docker compose up -d`. The `migrate` service applies any newer migrations first.

## Files

Files live in `/srv/ithub/data/files`. Each nightly snapshot is a complete copy of that folder:

```bash
sudo rsync -a --delete /srv/ithub/backups/files/20261130-013000/ /srv/ithub/data/files/
sudo chown -R 1000:1000 /srv/ithub/data/files
```

Uploads made after that snapshot are lost. Their pages show them as missing; ask the uploaders to add them again. The rehearsal script checks every file against the checksum recorded in the database.

## Point-in-time restore

This replaces the Postgres data folder with a base backup and replays archived WAL up to the target time.

1. Choose the newest base backup taken **before** the target time:

   ```bash
   ls -1 /srv/ithub/backups/base/
   ```

2. Stop Postgres and set the old data folder aside:

   ```bash
   docker compose stop postgres
   sudo mv /srv/ithub/data/postgres /srv/ithub/data/postgres.old
   ```

3. Unpack the base backup where Postgres 18 keeps its data (`/var/lib/postgresql/18/docker` in the container, which is `data/postgres/18/docker` on the host):

   ```bash
   B=/srv/ithub/backups/base/20261129-013000
   D=/srv/ithub/data/postgres/18/docker
   sudo mkdir -p "$D"
   sudo tar -xzf "$B/base.tar.gz" -C "$D"
   sudo tar -xzf "$B/pg_wal.tar.gz" -C "$D/pg_wal"
   ```

4. Tell Postgres to recover to the target time, then promote:

   ```bash
   sudo touch "$D/recovery.signal"
   sudo tee -a "$D/postgresql.auto.conf" <<'EOF'
   restore_command = 'cp /backups/wal/%f %p'
   recovery_target_time = '2026-11-30 14:05:00 America/New_York'
   recovery_target_action = 'promote'
   EOF
   sudo chown -R 999:999 /srv/ithub/data/postgres
   sudo chmod 700 "$D"
   ```

   Leave `recovery_target_time` out to replay everything that was archived (the latest possible state).

5. Start Postgres alone and watch it recover:

   ```bash
   docker compose up -d postgres
   docker compose logs -f postgres   # wait for "database system is ready to accept connections"
   docker compose exec postgres psql -U ithub -d ithub -c "SELECT pg_is_in_recovery()"   # f
   ```

6. Remove the recovery settings you appended in step 4 from `postgresql.auto.conf`. Postgres has already deleted `recovery.signal`. Then take a fresh backup, because the timeline changed:

   ```bash
   docker compose run --rm backup once
   ```

7. Restore files from the snapshot taken before the target time (see [Files](#files)), then start everything: `docker compose up -d`.

If recovery stops early with "requested recovery stop point is before consistent recovery point", choose an older base backup.

## After any restore: checklist

- [ ] `curl -s https://<host>/api/health/deep` shows everything `ok`. The backup check turns `ok` after the fresh backup above.
- [ ] Sign in with Entra ID. Open a few pages, including one with images, and download an attachment.
- [ ] Search finds recently edited pages. If anything looks stale, run "verify permissions" from Admin → Jobs; it rebuilds permissions if needed.
- [ ] Admin → Audit shows events up to the restore point, and nothing after it.
- [ ] Note the restore in the change log: what happened, the target, and who did it.
- [ ] When everything checks out, delete `data/postgres.old` / `data/postgres.before-restore`.

## Rehearsal

`scripts/restore-rehearsal.sh` does steps 1 to 4 of both restores against scratch containers, so it's safe on the live server:

1. Takes a fresh backup.
2. Restores the newest dump into one scratch Postgres.
3. Restores the newest base backup plus WAL into another.
4. Compares row counts in every table with the live database, and checks every stored file in the newest snapshot against its recorded SHA-256.

```bash
scripts/restore-rehearsal.sh            # production (ITHUB_ROOT=/srv/ithub)
ITHUB_ROOT=./.data/compose \
COMPOSE_ARGS="-f compose.yaml -f compose.dev.yaml --env-file compose.dev.env" \
  scripts/restore-rehearsal.sh          # dev stack
```

Run it after any change to the backup setup, and every quarter. The full restore onto a clean host is tested in Phase 5.
