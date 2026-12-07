# Mercer Landmark IT Hub

Self-hosted IT documentation wiki (BookStack-style) and ITIL 4 service desk, with Claude answering questions from the docs and recommending fixes on tickets.

- Requirements: [`docs/SPEC.md`](docs/SPEC.md) · Decisions: [`docs/DECISIONS.md`](docs/DECISIONS.md) · Plan: [`PLAN.md`](PLAN.md)
- Conventions for contributors (and Claude): [`CLAUDE.md`](CLAUDE.md)

## Install with Docker

All you need is Docker (Engine with the Compose plugin, or Docker Desktop) and this repository.

**Try it on your computer** (demo content, made-up test users; no Microsoft setup needed):

```bash
./install.sh --trial
```

Then open http://localhost:3000. Remove it again with `./install.sh --trial-remove`. To update it to the latest code:

```bash
git pull
./install.sh --trial
```

**Install on the server** (Linux VM; the guide covers the VM, disk encryption and firewall first):

```bash
sudo ./install.sh
```

It asks nothing: it builds, starts, checks and backs up everything, then prints the address to open (`http://<server>/`, no HTTPS needed yet). **Open it straight away:** the first visitor creates the admin account (a password and an authenticator app). Then the **setup wizard** walks through the address and HTTPS, Microsoft sign-in, sites, settings and the BookStack import; all of it stays editable under Admin. Full guide: [`docs/deploy/install.md`](docs/deploy/install.md). To reach IT Hub from anywhere without the VPN, set up a Cloudflare Tunnel, with Cloudflare Access in front, from Admin → Remote access ([`docs/deploy/cloudflare-tunnel.md`](docs/deploy/cloudflare-tunnel.md)). Then IT Hub's Microsoft Teams app (the bot, the tab, approvals and channel posts) is set up from Admin → Teams ([`docs/deploy/teams.md`](docs/deploy/teams.md)).

To update the server to the latest code (details in [Updating](docs/deploy/install.md#updating)):

```bash
sudo git pull
sudo ./install.sh --yes
```

## Development quick start

Requires Node 24, pnpm (via `corepack enable`) and Docker.

```bash
corepack enable
pnpm install
cp .env.example .env
docker run -d --name ithub-devdb -e POSTGRES_USER=ithub -e POSTGRES_PASSWORD=ithub -e POSTGRES_DB=ithub -p 5432:5432 pgvector/pgvector:pg18
docker run -d --name ithub-devredis -p 6379:6379 redis:8-alpine
pnpm db:deploy
pnpm dev
```

Run the background worker in a second terminal with `pnpm worker:dev`.

**Signing in locally.** Start the Entra ID stand-in with `pnpm oidc:dev`, and add these to `.env`:

```bash
ENTRA_TENANT_ID=11111111-2222-4333-8444-555555555555
ENTRA_CLIENT_ID=ithub-dev
ENTRA_CLIENT_SECRET=ithub-dev-secret
OIDC_DISCOVERY_URL=http://localhost:4400/.well-known/openid-configuration
ENTRA_GRAPH_DISABLED=true
```

Then "Sign in with Microsoft" shows a list of test users, one per role plus a guest and an outsider (see `docker/dev/oidc/users.mjs`). For a break-glass admin, run `pnpm breakglass create breakglass`.

**Email locally.** Start the Graph mail stand-in with `pnpm graph:dev` (help desk mailbox `helpdesk@ithub.test`), and add these to `.env`:

```bash
GRAPH_URL=http://localhost:4500
ENTRA_LOGIN_URL=http://localhost:4500
EMAIL_POLL_SECONDS=10
```

Then set the mailbox in Admin → Email, click **Sign in to the mailbox** (the stand-in signs in as the mailbox straight away; `POST localhost:4500/_test/revoke` makes the sign-in expire), and turn email on. Send a test email into the mailbox with `curl -X POST localhost:4500/_test/deliver -d '{"from":{"address":"requester@ithub.test"},"subject":"Printer jammed","text":"Floor 2"}'`; what IT Hub sends is at `localhost:4500/_test/sent`.

To try a plain mail server (IMAP and SMTP) instead, run GreenMail and choose **Another mail server** in Admin → Email: IMAP `localhost` port 3143, SMTP `localhost` port 3025, security None, username `helpdesk@ithub.test`, password `mail-secret`. `IMAP_TEST_HOST=localhost` runs its tests (`src/features/tickets/email/imap.db.test.ts`).

```bash
docker run -d --name ithub-devmail -p 3025:3025 -p 3143:3143 -p 3993:3993 -p 3080:8080 -e GREENMAIL_OPTS="-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=helpdesk:mail-secret@ithub.test,riley:riley-secret@ithub.test -Dgreenmail.users.login=email" greenmail/standalone:2.1.5
```

**Active Directory locally.** Start the AD stand-in with `pnpm ad:dev` (it needs the `openssl` command). In Admin → Active Directory, enter:

- **Domain controllers:** `ldaps://localhost:4636` (or `ldap://localhost:4638` to try plain LDAP)
- **Base DN:** `DC=ithub,DC=test`
- **Service account:** `CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test`, password `svc-password`
- **Internal root CA certificate:** the output of `curl localhost:4637/ca.pem` (it changes each time the stand-in starts)

Map IT Admins to Admin and IT Staff to Agent, then turn network sign-in on. Everyone in `docker/dev/oidc/users.mjs` signs in with their account name (`agent`, `requester`, …) and `ithub-test-password`; `former` is disabled. See `docs/deploy/active-directory.md` for a real domain.

### Full stack in Docker (as in production)

`./install.sh --trial` does this for you. By hand:

```bash
ITHUB_ROOT=./.data/compose scripts/compose-init.sh
docker compose -f compose.yaml -f compose.dev.yaml --env-file compose.dev.env up -d --build
curl -s http://localhost:3000/api/health/deep
```

The dev overlay serves the app on http://localhost:3000 and https://localhost:8443 (Caddy's internal CA). Production setup: [`docs/deploy/install.md`](docs/deploy/install.md).

## Checks

| Command | What it does |
|---------|--------------|
| `pnpm lint` | ESLint (zero warnings) |
| `pnpm typecheck` | Next.js route types + `tsc --noEmit` |
| `pnpm test` | Vitest: `unit` project, then `db` project against `<database>_test` |
| `pnpm db:check-drift` | Fails if the migrated DB and `prisma/schema.prisma` differ |
| `pnpm build` | Production build (standalone output) |
| `pnpm test:e2e` | Playwright against the build, the Entra, AD, Graph, AI, NinjaOne and Teams stand-ins, the worker and a fake ClamAV (`PW_CHROMIUM_PATH` to use a local Chromium; PDF tests need Gotenberg on port 3100) |
| `pnpm seed:perf && pnpm bench:search` | 2,000-page database (`<db>_perf`) and the search benchmark (fails if p95 ≥ 300 ms) |
| `pnpm bench:hybrid` | Hybrid (keyword + vector) retrieval over the same database, as an agent and a group-restricted requester |

## Other commands

| Command | What it does |
|---------|--------------|
| `pnpm db:seed` | Demo data: sites, dev users, 13 books / ~60 pages with owners, tags, files and a pending review, demo tickets, and an AI evaluation set (once per database) |
| `pnpm ai:dev` | The AI stand-in (Anthropic and Voyage AI on port 4700): set `AI_ANTHROPIC_URL` and `AI_VOYAGE_URL` to `http://localhost:4700` and enter any keys in Admin → AI |
| `pnpm ninjaone:dev` | The NinjaOne stand-in (port 4800, five demo tickets): in Admin → NinjaOne enter `http://localhost:4800`, client ID `ithub-ninjaone` and secret `ninjaone-dev-secret` ([docs/deploy/ninjaone.md](docs/deploy/ninjaone.md)) |
| `pnpm teams:dev` | The Teams stand-in (port 4900): the Bot Framework, Teams' connector and a Teams client driven by `/_test/*` calls. Set `TEAMS_CLOUD_URL=http://localhost:4900`, then in Admin → Teams enter the bot app ID `b0b0b0b0-0000-4000-8000-000000000001` and secret `teams-dev-secret`; Microsoft sign-in's tenant must be the Entra stand-in's. Open http://localhost:4900 to chat with the bot as one of the stand-in's people (Install the app first; the worker must run for card updates), or `http://localhost:4900/tab?user=requester@ithub.test` for the tab. The demo seed already has the app installed for Riley, Avery, Sam and Alex, and the IT and announcements channels picked, so approval cards and P1 posts show up there once Teams is on |
| `pnpm ai:eval [--no-ask] [--min-top5 0.85]` | The AI evaluation from the command line, the same as Reports → AI evaluation → Run ([docs/deploy/ai.md](docs/deploy/ai.md)) |
| `pnpm import:bookstack --url … [--dry-run]` | BookStack import from the command line (token in `BOOKSTACK_TOKEN_ID` / `BOOKSTACK_TOKEN_SECRET`); the same as Admin → Imports |
| `scripts/restore-rehearsal.sh` | Restores the newest backups into scratch containers and compares them with the live database ([docs/ops/restore.md](docs/ops/restore.md)) |

To test the BookStack import locally, start the pre-v23 fixture and seed it, then run the import tests with `BOOKSTACK_URL` set:

```bash
docker compose -f docker/test/bookstack/compose.yaml up -d --wait
node docker/test/bookstack/seed.mjs
BOOKSTACK_URL=http://localhost:6875 pnpm vitest run --project db src/features/integrations/bookstack
```
