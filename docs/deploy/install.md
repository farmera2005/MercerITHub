# Installing Mercer Landmark IT Hub

This guide sets up the production stack on the HQ Linux VM. It assumes Ubuntu Server 24.04 LTS; any current Linux with Docker Engine works the same way.

Related: [secrets.md](secrets.md) · [entra-app-registration.md](entra-app-registration.md) · [../ops/upgrade.md](../ops/upgrade.md) · [../ops/backup.md](../ops/backup.md)

**In short:** prepare the VM (sections 1 to 4), clone the code, run `sudo ./install.sh` (it asks nothing), then open the address it prints and [finish in the browser](#7-finish-in-the-browser). To look around first, run `./install.sh --trial` on any computer with Docker ([Trying it first](#trying-it-first)).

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

**Inbound:** TCP 443 (and 80, which redirects) from the internal networks/VPN to the VM. Nothing else is published. Remote access from the internet goes through a Cloudflare Tunnel, which needs no inbound rule (decision 44, [cloudflare-tunnel.md](cloudflare-tunnel.md)).

**Outbound from the VM (HTTPS 443 unless noted):**

| Purpose | Hosts |
|---------|-------|
| Source code (`git pull`) | `github.com`, `codeload.github.com` |
| Images (Caddy, Postgres, Redis, ClamAV, Gotenberg, Node, cloudflared) | `registry-1.docker.io`, `auth.docker.io`, `production.cloudflare.docker.com` |
| npm packages (image builds) | `registry.npmjs.org` |
| Prisma engines (image builds) | `binaries.prisma.sh` |
| Virus definitions | `database.clamav.net` |
| Microsoft Entra ID / Graph | `login.microsoftonline.com`, `graph.microsoft.com` |
| AI (Phase 3) | `api.anthropic.com`, `api.voyageai.com` |
| NinjaOne tickets, while bringing them over (decision 45) | Your NinjaOne address, such as `app.ninjarmm.com`, `us2.ninjarmm.com`, `eu.ninjarmm.com` or `ca.ninjarmm.com` ([ninjaone.md](ninjaone.md)) |
| Remote access (Cloudflare Tunnel), if used | TCP and UDP **7844** to Cloudflare (`region1.v2.argotunnel.com`, `region2.v2.argotunnel.com`), without SSL inspection. Optional: HTTPS to `api.cloudflare.com` (without it the connector logs an error but works). |
| Teams, if used (Phase 4) | `login.botframework.com`, `smba.trafficmanager.net`, with `login.microsoftonline.com` above ([teams.md](teams.md)) |

Caddy comes ready-made from Docker Hub (the official `caddy:2` image); only IT Hub's own images are built on the VM, from npm and Prisma downloads.

**SSL inspection.** IT Hub doesn't install or trust a firewall's certificate anywhere: there's no certificate step in the install (decision 26). If the FortiGate inspects HTTPS from the VM, exempt the hosts above from inspection for it (in the SSL/SSH inspection profile, or with a policy for the VM that uses certificate inspection only). Otherwise an image build stops with "certificate signed by unknown authority" or `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`, and Microsoft sign-in reports that "the certificate isn't trusted".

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

It asks nothing (decision 25) and handles no certificates (decision 26). It checks the machine (Docker and Compose versions, memory, free disk, ports 80 and 443) and that image builds can download packages from `registry.npmjs.org` ([If the build can't download packages](#if-the-build-cant-download-packages)), then:

1. Writes a short `.env` (where the data lives and the version) and generates the internal secrets in `/srv/ithub/secrets`.
2. Builds the images: 5 to 15 minutes the first time.
3. Starts the stack, waits until the database is migrated and the app and worker are healthy, and checks IT Hub answers through Caddy on port 80.
4. Takes the first backup.
5. Prints the address to open: `http://<this server's IP>/`.

**Open the address straight away.** On a new install, the first person to open it creates the admin account.

**Run it again** after `git pull` to update, or to repair: nothing is lost. Settings older versions kept in `.env` (address, certificates, Entra IDs, break-glass) are taken out of it, since they're set in the browser now, and so is `EXTRA_CA_FILE`, which isn't used any more; the old file is kept as `.env.bak-<date>`. Options: `--root DIR` puts data somewhere other than `/srv/ithub`; `--no-build` reuses images already built; `--check` only checks the machine.

### If the build can't download packages

The image build downloads pnpm and the npm packages from `registry.npmjs.org`, from inside Docker's own network. Before building, the installer tries that from a container:

- **A container can't connect, but the server can:** the installer builds on the server's network instead, and says so. This is usually a firewall rule on the server for Docker's traffic, or one of Docker's `172.x` networks overlapping one of yours. Nothing to do, though you can fix the cause.
- **The server can't connect either** (a timeout, `UND_ERR_CONNECT_TIMEOUT`, or "refused"): allow outbound HTTPS from the VM to `registry.npmjs.org` on the FortiGate, with the other hosts in [section 4](#4-firewall-fortigate-rules). If the FortiGate allows it by an FQDN address object, check that the object resolves: `registry.npmjs.org` sits behind Cloudflare, and its addresses change. If the VM must use a web proxy, add `BUILD_HTTPS_PROXY=http://<proxy>:<port>` to `.env`.
- **A certificate error** (`SELF_SIGNED_CERT_IN_CHAIN`, `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`): the FortiGate is inspecting the connection. Exempt the hosts in section 4 from SSL inspection for the VM.
- **A DNS error** (`ENOTFOUND`): check the DNS servers in `/etc/resolv.conf`.

Then run `sudo ./install.sh` again; it picks up where it stopped. pnpm itself is downloaded once and kept with the images, and a build that fails is retried once, so a single dropped connection doesn't stop an update. To build on the server's network every time, add `BUILD_NETWORK=host` to `.env`.

### What the installer does, by hand

For reference:

```bash
sudo scripts/compose-init.sh                     # folders, ownership, internal secrets, Caddy's first config
sudo docker compose build
sudo docker compose up -d
sudo docker compose ps                           # services "healthy" / "running"; migrate "exited (0)"
sudo docker compose run --rm backup once
```

## 7. Finish in the browser

### First visit: the admin account

Open `http://<this server's IP>/`. A brand-new install shows **Welcome to IT Hub**: choose a username and password, then add the account to an authenticator app (scan the QR code) and keep the backup codes in the password vault (copy or download them). Then sign in with the password and the authenticator's code. This is the emergency (break-glass) admin account (decision 8); if the phone is lost, **Use a backup code** on its sign-in page works instead of the code, once per code. Its sign-in works only from the address you created it from, to start with; the wizard lets you add others.

This page only exists until that account (or any admin) has signed in. If someone created an account but never signed in with it, the next visitor can start over.

### The setup wizard

After signing in, the setup wizard opens, and keeps opening for admins until someone finishes it:

| Step | What you do |
|---|---|
| Address and HTTPS | The name people will use (create its record on the internal DNS servers), and where the HTTPS certificate comes from: see [Certificates](#certificates). IT Hub works over plain HTTP until then, and keeps answering by IP address until the wizard is finished, so nobody is locked out while DNS or the certificate isn't ready. **Check HTTPS** connects as a browser would and says which certificate it got. |
| Active Directory | Optional: network-account sign-in over LDAPS, roles from AD groups, and the directory from AD ([active-directory.md](active-directory.md)). |
| Microsoft sign-in | **Set it up for me**: sign in once with a Microsoft admin account and IT Hub registers the app, its roles, permissions, consent and secret itself ([entra-app-registration.md](entra-app-registration.md)). Or register it by hand (the page lists each step, with the redirect URI and role names to copy), then enter the tenant ID, client ID and secret. Entra only accepts an `https://` redirect URI, so do the address step first (or turn on remote access: Microsoft sign-in then happens at the internet address, see [cloudflare-tunnel.md](cloudflare-tunnel.md#microsoft-sign-in)). **Save and check** tests each part with Microsoft and says exactly what's wrong, such as a wrong secret or missing admin consent. **Test a Microsoft sign-in** waits while you sign in as an Admin in a private window. |
| Email | Optional: the help desk mailbox and how IT Hub gets into it: an Admin signs in to it on Microsoft's page (recommended), app access scoped with Exchange PowerShell, or IMAP/SMTP for a mailbox outside Microsoft 365 ([entra-app-registration.md](entra-app-registration.md), section 9). It stays off until you switch over from NinjaOne. |
| AI | Optional: the Anthropic and Voyage AI keys, a check, and the switch. See [ai.md](ai.md) for what is and isn't sent, the masking and the budget. |
| Sites | Your sites, their division, and the Entra office locations that mean each one. People are matched straight away; office locations the directory sync found without a site are listed to pick from. |
| Settings and alerts | Upload size, page review interval, the "due soon" window, where the break-glass account may sign in from, who to email about its use. |
| BookStack import | Optional: the old BookStack's address and an API token. Start with a dry run. |
| Finish | A summary. Finishing makes plain HTTP by IP address redirect to the HTTPS address. Once an Admin has signed in with Microsoft, you can turn the break-glass account off here, or keep it for emergencies. |

Any step can be skipped. Everything stays editable afterwards under Admin (Address and HTTPS, Microsoft sign-in, Sites, Settings), and Admin → Setup wizard reopens it. Secrets typed in (the Entra client secret, a certificate's private key) are stored encrypted in the database (decision 24).

### Certificates

| Choice | When | You provide |
|---|---|---|
| **Your own certificate** | You have an internal CA or a purchased certificate. | The certificate (PEM, full chain) and its private key, pasted in. They're checked against each other and the address. Paste a new one before it expires. |
| **Caddy's own CA** | No internal CA, or a test install. Nothing outside the network is involved. | Nothing. Install Caddy's root certificate on the PCs, for example by Group Policy: it's at `http://<address>/ithub-root-ca.crt`. |
| **No HTTPS** | To start with. | Nothing, but Microsoft sign-in won't work. |

## 8. After installing

- **DNS:** create the A record for the address on the internal DNS servers, pointing at the VM.
- **Active Directory sign-in (decision 34):** network-account sign-in over LDAPS, roles from AD groups, and the directory from AD. Set it up in the wizard's Active Directory step or Admin → Active Directory ([active-directory.md](active-directory.md)). "Sign in with Microsoft" stays available as an option.
- **Remote access (decision 44):** to reach IT Hub from anywhere without the VPN, set up a Cloudflare Tunnel, with Cloudflare Access in front, from Admin → Remote access ([cloudflare-tunnel.md](cloudflare-tunnel.md)). Off until you turn it on.
- **Microsoft sign-in:** if you skipped it in the wizard, finish it under Admin → Microsoft sign-in ([entra-app-registration.md](entra-app-registration.md) has the full registration guide). Until then the sign-in page says Microsoft sign-in isn't set up, and admins use the break-glass account.
- **Break-glass (decision 8):** sign-in is only offered to the addresses in Admin → Settings. Every attempt is audited and logged at `warn` level as `auth.breakglass.*`; alert on those in SolarWinds. Replace the credentials with `sudo docker compose run --rm migrate node dist/scripts/breakglass.mjs rotate breakglass`, and turn the account off with `disable`. Once Microsoft sign-in works, the wizard's last step can turn the account off, or keep it for emergencies.
- **Break-glass alert emails:** list who hears about every break-glass sign-in in Admin → Settings. The emails go out once email is on (below).
- **AI (Phase 3):** Ask the docs, ticket triage and suggestions, KB drafts and the evaluation. Set up in the wizard's AI step or Admin → AI ([ai.md](ai.md)); it stays off until the keys pass the check and an Admin turns it on. Run the evaluation once your questions are reviewed (Reports → AI evaluation).
- **NinjaOne tickets (decision 45):** bring the ticket history over, then keep pulling new and changed tickets until the switch-over, from Admin → NinjaOne ([ninjaone.md](ninjaone.md)).
- **Email:** the help desk mailbox is set up in the wizard's Email step or Admin → Email ([entra-app-registration.md](entra-app-registration.md), section 9). It stays off until you switch over from NinjaOne (next section).
- **Backups:** nightly at 01:30 into `/srv/ithub/backups`. Rehearse a restore with `scripts/restore-rehearsal.sh` ([backup.md](../ops/backup.md), [restore.md](../ops/restore.md)).
- **Updates:** see [Updating](#updating) below.

### Switching the help desk over from NinjaOne

IT Hub and NinjaOne must never read the help desk mailbox at the same time: every email would become two tickets (decision 28). IT Hub reads only mail that arrives after email is turned on, so nothing is taken twice and there's no backlog to sort.

1. **Before:** Exchange is set up and **Check the mailbox** passes (Admin → Email). Agents have signed in to IT Hub once, and the Service Desk team in Admin → Assignment groups has its members and a team lead.
2. **Pilot (optional):** point IT Hub at a separate test mailbox first, turn email on, and send it a few emails. Each should become a ticket, and the replies should thread. Then turn email off and enter the real mailbox.
3. **Stop NinjaOne:** in NinjaOne, turn off the email pickup for the help desk mailbox, and any forwarding rule that sends its mail to NinjaOne.
4. **Turn email on:** Admin → Email: tick that NinjaOne no longer reads the mailbox, then **Turn email on**. From now on, IT Hub reads the mailbox every minute and files each message it takes into the "IT Hub" folder. It sends replies and notifications from the mailbox.
5. **Check:** send an email to the help desk mailbox from your own account. It becomes a ticket within 2 minutes, you get a "We've received …" email, and a reply to that email lands on the same ticket. The `email` line of `https://<address>/api/health/deep` shows when the mailbox was last read.
6. **Open NinjaOne tickets:** if you brought NinjaOne's tickets over and keep pulling (Admin → NinjaOne, [ninjaone.md](ninjaone.md)), finish them in IT Hub; the ones still worked in NinjaOne keep coming over until you turn pulling off. Otherwise finish them in NinjaOne. If someone replies to an old NinjaOne email, it now becomes a new IT Hub ticket.

To go back, turn email off in Admin → Email and turn NinjaOne's pickup on again.

### If "Sign in with Microsoft" doesn't work

When the button shows "The server can't reach Microsoft right now", the app can't fetch Entra's sign-in metadata. Admin → Microsoft sign-in → **Check** says why; so does the `entra` line of `https://<address>/api/health/deep`, and the installer:

| Reason | Fix |
|---|---|
| The certificate isn't trusted | The firewall inspects HTTPS to Microsoft. Exempt `login.microsoftonline.com` and `graph.microsoft.com` from SSL inspection for the VM: IT Hub trusts only public certificate authorities (decision 26). |
| Can't connect, or no answer | Allow outbound HTTPS from the VM to `login.microsoftonline.com` (and `graph.microsoft.com`) on the FortiGate. |
| The name doesn't resolve | Fix DNS on the VM (`/etc/resolv.conf`); containers use the same servers. |
| HTTP 400 | The tenant ID is wrong: correct it under Admin → Microsoft sign-in. |

The app retries on every sign-in, so once the network is fixed the button works without a restart.

If the sign-in page says "Open IT Hub at its own address", it was opened by IP address or another name: sign-in only works at the address set in Admin → Address and HTTPS.

### Updating

To get the latest version, pull the code and run the installer again:

```bash
cd /srv/ithub/app
sudo docker compose run --rm backup once     # a backup first, in case you need to go back
sudo git pull
sudo ./install.sh
```

It asks nothing and keeps every setting and stored secret. It rebuilds the images for the new code (5 to 15 minutes; the current version keeps serving meanwhile), applies database changes, restarts, and checks health. Each build is tagged with its commit (for example `ithub-web:476c07b`), and `.env` records it in `APP_VERSION`.

The installer updates the database first, and replaces the web app and worker only once that worked. If the database update fails, the installer shows its log and the previous version keeps running. Fix the cause (or send the log to whoever supports IT Hub), then run the installer again.

To go back to the previous version, for example after an update that broke something:

```bash
sudo docker images ithub-web --format '{{.Tag}}  {{.CreatedSince}}'   # the versions built here, newest first
sudo env APP_VERSION=<previous tag> docker compose up -d
```

Database changes only add tables and columns, so an earlier version runs on the updated database. The next `sudo ./install.sh` goes back to the version the clone is on.

If `git pull` says "You are not currently on a branch", the clone is pinned to a release tag: update with `scripts/upgrade.sh <tag>` instead ([upgrade.md](../ops/upgrade.md)), or go back to following the branch with `sudo git checkout <branch>` first.

## 9. Monitoring (SolarWinds)

Add an HTTP(S) monitor on `https://<address>/api/health/deep`: alert when the status code is 503 or the body's `status` is `down`. That includes the `entra` check (when it's down, nobody can sign in with Microsoft), the `ad` check once Active Directory sign-in is on (the service account can't reach a domain controller) and, once email is on, the `email` check (the mailbox wasn't read in the last 5 minutes). Container logs are JSON on stdout (`docker compose logs -f web worker`).

## Trying it first

On any computer with Docker (Docker Desktop on Windows or macOS works too), `./install.sh --trial` starts a self-contained copy with demo content (docs and tickets) and two stand-ins:
- one for Microsoft sign-in, which lists made-up users (Knowledge Manager, Agent, Admin, Requester);
- one for the help desk mailbox `helpdesk@ithub.test`. Turn email on in Admin → Email, then put mail in with `curl -X POST localhost:4500/_test/deliver -d '{"from":{"address":"requester@ithub.test"},"subject":"Printer jammed","text":"Floor 2"}'`; see what IT Hub sent at `http://localhost:4500/_test/sent`. Open http://localhost:3000 in a browser on the same computer: sign-in only works at that address. It uses its own folder (`.data/trial`) and Compose project (`ithub-trial`), so it never touches a real install. To update it, run `git pull` and then `./install.sh --trial` again; remove it with `./install.sh --trial-remove`.
