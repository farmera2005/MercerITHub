# Decisions

Answers to clarifying questions and open items from `docs/SPEC.md`. When this file and the spec disagree, this file wins. Newest decisions go at the bottom of each section.

## Phase 1 (decided 2026-11-30)

| # | Topic | Decision | Consequences |
|---|-------|----------|--------------|
| 1 | Current docs | BookStack is running today, on a version **older than v23**. | Build the BookStack REST API import. Add a fallback that fetches images and attachments straight from page HTML when API endpoints are missing. The import warns about anything it can't fetch. |
| 1a | BookStack after cutover | **Retire BookStack, no redirects.** | No redirect table for old BookStack URLs. Still store the source IDs so the import can be re-run during the transition. |
| 2 | Entra roles | Use **Entra app roles** on the app registration (Agent, Approver, KnowledgeManager, Admin), assigned to security groups in Entra. | Roles come from the `roles` claim in the ID token. No group-overage handling and no group-to-role mapping UI for roles. |
| 2a | Who can sign in | **All tenant members.** Guests (B2B) are blocked. A member with no app role is a Requester. | "Assignment required" stays off on the enterprise app. Sign-in rejects tokens whose issuer tenant is not ours and accounts whose user type is Guest. |
| 3 | Hostname | A name under the **public domain, resolved only by internal DNS** (LAN/VPN). | The exact hostname is one setting (`APP_URL`); docs use a placeholder until it's provided. |
| 3a | TLS | **Let's Encrypt using a DNS challenge through Cloudflare.** | Custom Caddy image built with the `caddy-dns/cloudflare` plugin. A Cloudflare API token scoped to Zone:DNS:Edit on that zone only, provided as a Docker secret. Outbound access to Let's Encrypt and the Cloudflare API is required. |
| 4 | Product name | **Mercer Landmark IT Hub.** | Display name is a setting (`APP_NAME`). Code, package and container names use `ithub`. |
| 5 | Review workflow | **Every edit to a published page needs Knowledge Manager review.** The current published version stays live until a KM approves. | A page tracks its live (published) revision separately from a pending revision. An Agent's save on a published page creates an "In review" revision. AI-drafted KB articles always go through review. |
| 5a | KM self-edits | **Knowledge Managers and Admins publish their own edits directly.** | They skip review on their own edits. The publish is audited like any other. |
| 6 | Permission override targets | **Roles or Entra security groups.** Individual users can't be targeted. | Membership of groups used in overrides is synced from Graph at sign-in and nightly. This needs the `GroupMember.Read.All` application permission. Admins register which Entra groups the app knows about. |
| 7 | Phase 1 scope | **The whole documentation module is in Phase 1.** | Includes: page includes, drag-and-drop sorting, Mermaid, attachments (MinIO + ClamAV), favorites/recent, owner/review date + stale-docs report, "Was this helpful?", and PDF/Markdown/HTML export + print view. Two things wait for Phase 2: owner reminder emails (need mail) and page↔ticket links (need tickets). The Markdown/HTML zip import stays in Phase 5. |
| 8 | Break-glass admin | **Password + TOTP, limited by IP.** Disabled unless `BREAKGLASS_ENABLED=true`. Accepted only from `BREAKGLASS_ALLOWED_CIDRS`. | Every login, successful or failed, writes an audit event and a structured log line SolarWinds can alert on. An alert email is added in Phase 2; the recipient is a setting. |
| 9 | Backups | **A folder on the VM: `/srv/ithub/backups`.** Keep 14 nightly dumps and 7 days of WAL locally. | Veeam backs up the VM and handles long-term retention. The files (MinIO) volume is included in the nightly backup. |
| 9a | Encryption at rest | **LUKS inside the VM** for the data and backup disks. | The deployment guide covers LUKS setup with Docker data and backups under `/srv/ithub`. Proposed unlock method, to confirm before go-live: Clevis + TPM2 (needs a vTPM on the VM) so unattended reboots work, with a recovery passphrase in the password vault. |
| 10 | Image delivery and upgrades | **Build on the VM.** No registry. | Upgrade = `git fetch && git checkout <tag> && docker compose build && docker compose up -d`, with migrations run automatically by a one-shot migrate service. Images are tagged by version, so rollback = check out the previous tag and `up -d`; a DB restore is needed only if the migration wasn't backward-compatible. This replaces the spec's `docker compose pull && up -d`. |
| 10a | Outbound access | **Allowed through the FortiGate.** | Outbound allowlist, documented in the deployment guide: GitHub, Docker Hub, the npm registry, Let's Encrypt, the Cloudflare API, ClamAV definitions (database.clamav.net), Entra/Graph, the Claude API and Voyage AI. Microsoft Teams hosts are added in Phase 4. |
| 11 | Sites | **Managed in Admin Settings.** | Admins maintain sites (name, division, and the Entra office-location strings that map to each site). Only the demo seed creates placeholder sites; production starts empty. |
| 12 | Smaller defaults | **All accepted.** | (a) Concurrent editing shows a warning only; there is no live co-editing. (b) Permissions from multiple roles are combined. (c) Requesters see only Employee Help unless an override grants more. (d) A 30-day recycle bin for docs and tickets, restorable by Admins. (e) Audit events are purged after 1 year. (f) Includes respect permissions: a viewer who can't see the source page gets a placeholder, and a section included from a Sensitive page is never sent to AI. |

## Still open (ask before the phase that needs them)

- **Phase 2:** the current help desk tool or inbox, and whether its tickets can be exported; the help desk mailbox address; the break-glass alert recipient; business hours, time zone (assumed America/New_York), holidays and harvest dates; confirmation of the SLA targets.
- **Phase 3:** Anthropic and Voyage AI data-retention terms; the monthly AI budget cap; who supplies the evaluation set (50 question-to-page pairs and 30 historical tickets with known fixes).
- **Phase 4:** members of the change approval group; which changes are pre-approved Standard changes; how the Teams bot endpoint is published (FortiGate, Azure Relay or Cloudflare Tunnel).
