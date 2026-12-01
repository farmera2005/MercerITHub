# Upgrading and rolling back

The VM builds its own images (decision 10). There are two ways to move to a new version: follow the branch with `git pull`, or move between release tags (`v0.2.0`, …) with `scripts/upgrade.sh`.

## Update to the latest code (git pull)

For a clone that follows a branch (the default after [installing](../deploy/install.md#5-get-the-code)):

```bash
cd /srv/ithub/app
sudo docker compose run --rm backup once     # a backup first, in case you need to go back
sudo git pull
sudo ./install.sh --yes
```

The installer keeps the settings in `.env` and the stored secrets, rebuilds the images (tagged with the commit, e.g. `ithub-web:476c07b`), restarts, and checks health and HTTPS. To go back, check out the previous commit and run `sudo ./install.sh --yes --no-build` (its images are still on the VM); restore the backup only if the newer version changed the database in a way the older one can't read (see [Roll back](#roll-back)).

## Upgrade to a release tag

```bash
cd /srv/ithub/app
sudo scripts/upgrade.sh v0.2.0
```

The script:

1. Takes a **pre-upgrade database dump** to `/srv/ithub/backups/db/pre-upgrade-<from>-to-<to>-<time>.dump`.
2. Checks out the tag.
3. Builds the new images. The current version keeps serving while this runs.
4. Runs `docker compose up -d`. The `migrate` container applies database migrations and the bootstrap before `web` and `worker` start.
5. Waits for `/api/health` and prints the result.

Afterwards, set `APP_VERSION=v0.2.0` in `.env` so a plain `docker compose up -d` keeps the new version. `sudo ./install.sh --yes --no-build` does that for you: it records the checked-out version and changes nothing else.

## Roll back

Migrations are written to be backward-compatible (expand first, contract in a later release), so the previous version runs against the upgraded database:

```bash
sudo scripts/upgrade.sh v0.1.0 --skip-build     # images for v0.1.0 are still on the VM
```

Only if a release's notes say its migration is **not** backward-compatible, restore the pre-upgrade dump before rolling back. See [restore.md](restore.md) (§7.12) for that procedure.

## Housekeeping

Old image tags take disk space. Keep the last two releases:

```bash
docker image ls 'ithub-*'
docker image rm ithub-web:v0.0.9 ithub-worker:v0.0.9 ithub-migrate:v0.0.9 ithub-caddy:v0.0.9
docker builder prune --filter until=720h
```
