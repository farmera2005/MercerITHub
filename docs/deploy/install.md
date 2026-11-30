# Installing Mercer Landmark IT Hub

This guide sets up the production stack on the HQ Linux VM. It assumes Ubuntu Server 24.04 LTS; any current Linux with Docker Engine works the same way.

Related: [secrets.md](secrets.md) · [entra-app-registration.md](entra-app-registration.md) (§7.3) · [../ops/upgrade.md](../ops/upgrade.md) · [../ops/backup.md](../ops/backup.md) (§7.12)

## 1. The VM

| Item | Value |
|------|-------|
| CPU / RAM | 4 vCPU, 16 GB RAM (spec starting point) |
| Disks | OS disk (40 GB), **data disk** (200 GB) for `/srv/ithub` |
| vTPM | Enable a virtual TPM 2.0 if the hypervisor supports it (used to unlock the data disk at boot) |
| Network | Static IP on the server VLAN; internal DNS record for the app hostname |

## 2. Encrypt the data disk (LUKS)

Decision 9a: encryption at rest happens inside the VM. Everything the app stores (database, files, backups, secrets) lives on the data disk under `/srv/ithub`.

```bash
sudo apt-get install -y cryptsetup
# Replace /dev/sdb with the data disk. THIS ERASES IT.
sudo cryptsetup luksFormat --type luks2 /dev/sdb          # set the recovery passphrase; store it in the password vault
sudo cryptsetup open /dev/sdb ithub-data
sudo mkfs.ext4 -L ithub-data /dev/mapper/ithub-data
sudo mkdir -p /srv/ithub
```

Unlock automatically at boot with the vTPM, keeping the passphrase as the recovery method (decision 9a; confirm before go-live):

```bash
sudo systemd-cryptenroll --tpm2-device=auto --tpm2-pcrs=7 /dev/sdb
echo "ithub-data UUID=$(sudo blkid -s UUID -o value /dev/sdb) none tpm2-device=auto,nofail" | sudo tee -a /etc/crypttab
echo "/dev/mapper/ithub-data /srv/ithub ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab
# Docker must not start before /srv/ithub is mounted:
sudo mkdir -p /etc/systemd/system/docker.service.d
printf '[Unit]\nRequiresMountsFor=/srv/ithub\n' | sudo tee /etc/systemd/system/docker.service.d/ithub-mount.conf
sudo systemctl daemon-reload && sudo reboot
# After the reboot: findmnt /srv/ithub
```

Without a vTPM, leave out `systemd-cryptenroll` and use `none luks,nofail` in `/etc/crypttab`. Someone then types the passphrase after each reboot (`sudo systemctl start systemd-cryptsetup@ithub-data && sudo mount /srv/ithub && sudo systemctl start docker`).

## 3. Docker Engine

Install Docker Engine and the Compose plugin from Docker's apt repository (docs.docker.com/engine/install/ubuntu), then:

```bash
sudo systemctl enable --now docker
docker compose version     # needs Compose v2.24 or later
```

## 4. Firewall (FortiGate) rules

**Inbound:** TCP 443 (and 80, which redirects) from the internal networks/VPN to the VM. Phase 4 adds the Teams bot path; nothing else is published.

**Outbound from the VM (HTTPS 443 unless noted):**

| Purpose | Hosts |
|---------|-------|
| Source code (`git pull`) | `github.com`, `codeload.github.com` |
| Base images | `registry-1.docker.io`, `auth.docker.io`, `production.cloudflare.docker.com` |
| npm packages (image builds) | `registry.npmjs.org` |
| Prisma engines (image builds) | `binaries.prisma.sh` |
| Caddy build (Cloudflare plugin) | `proxy.golang.org`, `sum.golang.org`, `storage.googleapis.com` |
| TLS certificates | `acme-v02.api.letsencrypt.org`, `api.cloudflare.com`; DNS (UDP/TCP 53) to `1.1.1.1`, `1.0.0.1` |
| Virus definitions | `database.clamav.net` |
| Microsoft Entra ID / Graph | `login.microsoftonline.com`, `graph.microsoft.com` |
| AI (Phase 3) | `api.anthropic.com`, `api.voyageai.com` |
| Teams (Phase 4) | added in Phase 4 |

If the FortiGate inspects TLS, image builds need its CA: save it as a PEM file and set `EXTRA_CA_FILE=/path/to/ca.pem` in `.env` (it's passed to the build as a secret, never baked into images).

## 5. Get the code

The repository is private. Use a read-only deploy key or a fine-grained token with read access to this repository only.

```bash
sudo git clone https://github.com/farmera2005/MercerITHub.git /srv/ithub/app
cd /srv/ithub/app
sudo git checkout <release tag>
```

## 6. Folders and secrets

```bash
cd /srv/ithub/app
sudo scripts/compose-init.sh            # creates /srv/ithub/{data,backups,secrets}; generates internal secrets
```

Then fill in the empty secret files listed in [secrets.md](secrets.md) (at least `cloudflare_api_token`, and `entra_client_secret` once the app registration exists).

## 7. Configure

```bash
sudo cp compose.env.example .env
sudo nano .env     # APP_VERSION, APP_HOST, APP_URL, ACME_EMAIL, ENTRA_TENANT_ID, ENTRA_CLIENT_ID
```

`APP_HOST` is the internal DNS name (public domain, internal DNS only). Create its DNS A record on the internal DNS servers pointing at the VM.

## 8. Build and start

```bash
sudo docker compose build          # 5-10 minutes the first time
sudo docker compose up -d
sudo docker compose ps             # all services "healthy" / "running"; migrate "exited (0)"
curl -s https://$APP_HOST/api/health/deep | jq   # from a machine on the LAN
```

`/api/health/deep` reports `degraded` for "backup" until the first nightly backup has run. Run one straight away with `docker compose run --rm backup once`, then rehearse a restore with `scripts/restore-rehearsal.sh` (see [backup.md](../ops/backup.md) and [restore.md](../ops/restore.md)).

## 9. Break-glass admin (optional, decision 8)

```bash
sudo docker compose run --rm migrate node dist/scripts/breakglass.mjs create breakglass
```

This prints the password, the TOTP secret and the backup codes **once**. Store them in the password vault, and enrol the TOTP secret in an authenticator app kept with the vault. Break-glass sign-in also needs `BREAKGLASS_ENABLED=true` and the admin workstation's IP in `BREAKGLASS_ALLOWED_CIDRS` (in `.env`, then `docker compose up -d`). Every attempt is audited and logged at `warn` level as `auth.breakglass.*`; alert on those in SolarWinds. Use `rotate` to replace the credentials and `disable` to turn the account off.

## 10. Monitoring (SolarWinds)

Add an HTTP(S) monitor on `https://<APP_HOST>/api/health/deep`: alert when the status code is 503 or the body's `status` is `down`. Container logs are JSON on stdout (`docker compose logs -f web worker`).
