# Installing Mercer Landmark IT Hub

This guide sets up the production stack on the HQ Linux VM. It assumes Ubuntu Server 24.04 LTS; any current Linux with Docker Engine works the same way.

Related: [secrets.md](secrets.md) · [entra-app-registration.md](entra-app-registration.md) · [../ops/upgrade.md](../ops/upgrade.md) · [../ops/backup.md](../ops/backup.md)

**In short:** prepare the VM (sections 1 to 4), clone the code, run `sudo ./install.sh`, then finish in the browser with the [setup wizard](#7-finish-in-the-browser-setup-wizard). To look around first, run `./install.sh --trial` on any computer with Docker ([Trying it first](#trying-it-first)).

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

If the FortiGate inspects TLS, image builds (the app and Caddy) and the running app (to reach Microsoft for sign-in) need its CA. The installer tests HTTPS from a container, the way the builds see it, to each host above. If certificates fail and this VM already trusts the firewall's CA (it's in the system certificate store), it uses that store; otherwise it asks for the CA certificate (PEM). It's stored as `EXTRA_CA_FILE` in `.env`, passed to builds as a secret and to the app containers as `NODE_EXTRA_CA_CERTS`, never baked into images. `./install.sh --check` runs the same test.

## 5. Get the code

The repository is private. Use a read-only deploy key or a fine-grained token with read access to this repository only.

```bash
sudo git clone https://github.com/farmera2005/MercerITHub.git /srv/ithub/app
cd /srv/ithub/app
```

The clone follows the repository's default branch, so later updates are a `git pull` ([Updating](#updating)). Once releases are tagged, you can pin one instead with `sudo git checkout <tag>` and move between tags with `scripts/upgrade.sh` ([upgrade.md](../ops/upgrade.md)).

## 6. Run the installer

```bash
cd /srv/ithub/app
sudo ./install.sh
```

It checks the machine first (Docker and Compose versions, memory, free disk, ports 80 and 443), then asks:

| Question | Notes |
|---|---|
| Address | The internal DNS name, e.g. `ithub.mercerlandmark.com` (decision 3). |
| Certificates | See [Certificates](#certificates) below. Let's Encrypt through Cloudflare is the default. |
| Break-glass addresses | The admin workstations allowed to use the emergency (break-glass) admin account, e.g. `10.10.20.15/32`. You use it to sign in the first time, before Microsoft sign-in is set up. |
| Time zone | Default `America/New_York`. |

If the firewall inspects TLS, it uses this VM's certificate store when that already trusts the firewall, and otherwise asks for the firewall's CA certificate (see [§4](#4-firewall-fortigate-rules)).

Then it does the rest and reports each step:

1. Writes the settings to `.env` and the secrets to `/srv/ithub/secrets` (readable only by root and the app).
2. Builds the images: 5 to 15 minutes the first time.
3. Starts the stack and waits until the database is migrated and the app and worker are healthy.
4. Checks HTTPS through Caddy, and, once Microsoft sign-in is set up, that the app can reach Microsoft Entra ID. If it can't, it says why; see [If "Sign in with Microsoft" doesn't work](#if-sign-in-with-microsoft-doesnt-work).
5. Creates the break-glass admin if it's on, and shows its password, TOTP secret and backup codes **once**. Store them in the password vault, and enrol the TOTP secret in an authenticator app kept with the vault.
6. Takes the first backup.
7. Prints the address and how to sign in to finish setting up.

**Run it again any time** to change something, for example the certificate. Current values are the defaults, and pressing Enter at a secret keeps the stored one. Nothing is lost on a re-run: data, secrets, the break-glass account and anything you added to `.env` yourself all stay.

### Certificates

| Choice | When | You provide |
|---|---|---|
| **Let's Encrypt through Cloudflare** (`TLS_MODE=cloudflare`) | Default. The hostname is a real public domain whose DNS is on Cloudflare, resolved only internally (decision 3). | An email address for expiry notices, and a Cloudflare API token: My Profile → API Tokens → "Edit zone DNS" template, limited to the one zone. |
| **Your own certificate** (`custom`) | You have an internal CA or a purchased certificate. | The certificate (PEM, full chain) and private key files. Re-run the installer to replace them before they expire. |
| **Caddy's own CA** (`internal`) | A test install, or no Cloudflare. | Nothing. Install Caddy's root certificate (`/srv/ithub/data/caddy/caddy/pki/authorities/local/root.crt`) on PCs, for example by Group Policy, or browsers will warn. |

### Unattended install

`--yes` asks nothing. Settings come from `.env` (start from [`compose.env.example`](../../compose.env.example)) or from environment variables with the same names. Secret values come from `CLOUDFLARE_API_TOKEN` and `TLS_CERT_FILE` / `TLS_KEY_FILE` (file paths). Microsoft sign-in is normally set up in the setup wizard; an unattended install can set it instead with `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` and `ENTRA_CLIENT_SECRET`, which then take priority over the wizard:

```bash
sudo cp compose.env.example .env && sudo nano .env      # APP_HOST, TLS_MODE, ACME_EMAIL, BREAKGLASS_ALLOWED_CIDRS
sudo --preserve-env=CLOUDFLARE_API_TOKEN ./install.sh --yes
```

Read secrets into variables with `read -rs CLOUDFLARE_API_TOKEN; export CLOUDFLARE_API_TOKEN` so they don't end up in shell history.

Other options: `--root DIR` puts data somewhere other than `/srv/ithub`; `--no-build` reuses images already built; `--check` only checks the machine.

### What the installer does, by hand

For reference, or if you'd rather not use it:

```bash
sudo scripts/compose-init.sh                     # folders and ownership; generates internal secrets
                                                 # (behind a TLS-inspecting firewall: sudo EXTRA_CA_FILE=/path/ca.pem scripts/compose-init.sh)
sudo cp compose.env.example .env && sudo nano .env
# fill in the secret files you need in /srv/ithub/secrets (see secrets.md)
sudo docker compose build
sudo docker compose up -d
sudo docker compose ps                           # services "healthy" / "running"; migrate "exited (0)"
sudo docker compose run --rm migrate node dist/scripts/breakglass.mjs create breakglass
sudo docker compose run --rm backup once
```

## 7. Finish in the browser (setup wizard)

Open the address from one of the break-glass addresses, choose **Emergency access** and sign in with the break-glass account the installer showed (password and authenticator code). The setup wizard opens, and keeps opening for admins until someone finishes it:

| Step | What you do |
|---|---|
| Microsoft sign-in | Register the app in Entra ID (the page lists each step, with the redirect URI and role names to copy), then enter the tenant ID, client ID and secret. **Save and check** tests each part with Microsoft and says exactly what's wrong, such as a wrong secret or missing admin consent. **Test a Microsoft sign-in** waits while you sign in as an Admin in a private window. |
| Sites | Your sites, their division, and the Entra office locations that mean each one. People are matched straight away; office locations the directory sync found without a site are listed to pick from. |
| Settings and alerts | Upload size, page review interval, the "due soon" window, who to email about break-glass use. |
| BookStack import | Optional: the old BookStack's address and an API token. Start with a dry run. |
| Finish | A summary. Once an Admin has signed in with Microsoft, you can turn the break-glass account off here, or keep it for emergencies. |

Any step can be skipped. Everything stays editable afterwards under Admin (Microsoft sign-in, Sites, Settings), and Admin → Setup wizard reopens it. The client secret is stored encrypted in the database (decision 24); a secret file from the installer, if there is one, takes priority.

## 8. After installing

- **DNS:** create the A record for the address on the internal DNS servers, pointing at the VM.
- **Microsoft sign-in:** if you skipped it in the wizard, finish it under Admin → Microsoft sign-in ([entra-app-registration.md](entra-app-registration.md) has the full registration guide). Until then the sign-in page says Microsoft sign-in isn't set up, and admins use the break-glass account.
- **Break-glass (decision 8):** sign-in is only offered to addresses in `BREAKGLASS_ALLOWED_CIDRS`. Every attempt is audited and logged at `warn` level as `auth.breakglass.*`; alert on those in SolarWinds. Replace the credentials with `sudo docker compose run --rm migrate node dist/scripts/breakglass.mjs rotate breakglass`, and turn the account off with `disable`. Once Microsoft sign-in works, the wizard's last step can turn the account off, or keep it for emergencies.
- **Backups:** nightly at 01:30 into `/srv/ithub/backups`. Rehearse a restore with `scripts/restore-rehearsal.sh` ([backup.md](../ops/backup.md), [restore.md](../ops/restore.md)).
- **Updates:** see [Updating](#updating) below.

### If "Sign in with Microsoft" doesn't work

When the button shows "The server can't reach Microsoft right now", the app can't fetch Entra's sign-in metadata. Admin → Microsoft sign-in → **Check** says why; so does the `entra` line of `https://<address>/api/health/deep`, and the installer:

| Reason | Fix |
|---|---|
| The certificate isn't trusted | The firewall inspects TLS. Run `sudo ./install.sh` again: it finds the CA in this VM's certificate store or asks for it (or set `EXTRA_CA_FILE` in `.env` first). |
| Can't connect, or no answer | Allow outbound HTTPS from the VM to `login.microsoftonline.com` (and `graph.microsoft.com`) on the FortiGate. |
| The name doesn't resolve | Fix DNS on the VM (`/etc/resolv.conf`); containers use the same servers. |
| HTTP 400 | The tenant ID is wrong: correct it under Admin → Microsoft sign-in. |

The app retries on every sign-in, so once the network is fixed the button works without a restart. A new firewall CA needs the installer re-run (it restarts the app).

If the sign-in page says "Open IT Hub at its own address", it was opened by IP address or another name: sign-in only works at the address set during install (`APP_URL`).

### Updating

To get the latest version, pull the code and run the installer again:

```bash
cd /srv/ithub/app
sudo docker compose run --rm backup once     # a backup first, in case you need to go back
sudo git pull
sudo ./install.sh --yes
```

`--yes` keeps every setting in `.env` and every stored secret, so it asks nothing. It rebuilds the images for the new code (5 to 15 minutes; the current version keeps serving meanwhile), applies database changes, restarts, and checks health and HTTPS. Each build is tagged with its commit (for example `ithub-web:476c07b`), and `.env` records it in `APP_VERSION`.

If `git pull` says "You are not currently on a branch", the clone is pinned to a release tag: update with `scripts/upgrade.sh <tag>` instead ([upgrade.md](../ops/upgrade.md)), or go back to following the branch with `sudo git checkout <branch>` first.

## 9. Monitoring (SolarWinds)

Add an HTTP(S) monitor on `https://<APP_HOST>/api/health/deep`: alert when the status code is 503 or the body's `status` is `down`. That includes the `entra` check: when it's down, nobody can sign in with Microsoft. Container logs are JSON on stdout (`docker compose logs -f web worker`).

## Trying it first

On any computer with Docker (Docker Desktop on Windows or macOS works too), `./install.sh --trial` starts a self-contained copy with demo content and a stand-in for Microsoft sign-in that lists made-up users (Knowledge Manager, Agent, Admin, Requester). Open http://localhost:3000 in a browser on the same computer: sign-in only works at that address. It uses its own folder (`.data/trial`) and Compose project (`ithub-trial`), so it never touches a real install. To update it, run `git pull` and then `./install.sh --trial` again; remove it with `./install.sh --trial-remove`.
