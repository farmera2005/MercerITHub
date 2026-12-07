# PLAN: Mercer Landmark IT Hub

**Status:** section 1 items A–I approved 2026-11-30 (see `docs/DECISIONS.md` #16). Waiting for overall approval of this plan.
**Inputs:** [`docs/SPEC.md`](docs/SPEC.md) (requirements) and [`docs/DECISIONS.md`](docs/DECISIONS.md) (answers; these win over the spec).
**Covers:** the items to approve, the stack, repo layout, runtime layout, key Phase 1 designs, the full Prisma schema (all phases), and the Phase 1 checklist. Later phases get their own checklists when they start.

---

## 1. Changes from the spec (approved)

Already agreed in `DECISIONS.md`: Better Auth instead of Auth.js, files in a folder on disk instead of MinIO, building on the VM instead of pulling from a registry. These are new in this plan:

| # | Item | Proposal | Why |
|---|------|----------|-----|
| A | Node version | **Node 24 LTS** instead of Node 22 | Node 22 reaches end of life on 2027-04-30, five months from now. Node 24 is supported until April 2028, and Next.js 16 and Prisma 7 support it. |
| B | PDF export | A **Gotenberg** container (headless Chromium behind an internal HTTP API) | Keeps the roughly 400 MB browser out of the web and worker images. Reused for the Phase 5 offline DR export. |
| C | Point-in-time recovery | Add a nightly **`pg_basebackup`** alongside the spec's `pg_dump` | Recovering to a point in time needs a physical base backup plus the WAL archive. A `pg_dump` can't be replayed with WAL. Keep the `pg_dump` too, as an easy logical restore. |
| D | Where embeddings live | A separate Postgres schema, `vec` | Prisma has no HNSW index type and drops unknown indexes on every migration. I tested this against Postgres 18, and it ignores tables in another schema. |
| E | PostgreSQL version | **18** with pgvector 0.8 (spec: "16+") | Current major version with the longest support. Tested with the schema below. |
| F | Repo shape | **One package** (not a monorepo); web and worker are two build targets of the same code | The worker reuses the `features/*` services directly. Less tooling for a small team to maintain. |
| G | Pulled into Phase 1 | Basic health endpoints (`/api/health`, `/api/health/deep` for DB, Redis, ClamAV, Gotenberg, disk and last backup) and an Admin Jobs page (queues, failed-job retry) | Compose health checks, the BookStack import and backups need them now. Graph and AI checks join `/deep` in later phases. |
| H | Dev/test sign-in | A small local OIDC server (`oidc-provider`) that issues Entra-shaped tokens with app roles. Used only in the `dev` Compose profile and in tests, and never included in the production image. | I can't reach your tenant from the build environment. You do one real Entra sign-in to sign off acceptance criterion 1. |
| I | CI | A GitHub Actions workflow that runs lint, typecheck, unit tests and Playwright on every push (no image publishing) | Catches breakage before you `git pull` on the VM. |

## 2. Stack (versions checked on npm, 2026-11-30)

| Area | Choice |
|------|--------|
| Runtime | Node 24 LTS, pnpm (version pinned with corepack), TypeScript strict. TypeScript is pinned to the newest line Next.js 16 officially supports. TS 7, the new native compiler, gets adopted once Next.js and Prisma support it. |
| Web | Next.js 16.4 (App Router, `proxy.ts`), React 19.3, Tailwind CSS 4.3, shadcn/ui |
| Data | PostgreSQL 18 + pgvector 0.8, Prisma 7.10 with `@prisma/adapter-pg`. Prisma 8 is still in RC, so it isn't adopted. |
| Auth | Better Auth 1.7: generic OIDC (Entra discovery URL), username + TOTP plugins for break-glass, database sessions |
| Validation and API | zod 4.6; `zod-openapi` 6 generates `/api/v1/openapi.json` from the same schemas |
| Jobs | BullMQ 6.7 + ioredis 6 + Redis 8 (AOF persistence) |
| Editor | Tiptap 3.35 (`@tiptap/markdown`, `@tiptap/extension-unique-id`, tables, task lists, details), lowlight 3 for code highlighting, Mermaid 12 |
| UI extras | dnd-kit for drag-and-drop sorting; jsdiff 9 for revision diffs |
| Security | DOMPurify 3.5 + jsdom (server-side sanitizing), argon2id, nonce-based CSP |
| Logging | pino 10 (JSON), with a request id on every log line |
| Tests | Vitest 5.1 (unit and service tests against a real Postgres), Playwright 1.65 (end-to-end flows) |
| Containers | Caddy 2 (official image, decision 26), ClamAV (`clamav/clamav`), Gotenberg 8 |
| Later phases | `@anthropic-ai/sdk` 1.9 (P3; pinned), Voyage AI's REST embeddings endpoint called with `fetch` (P3; one endpoint didn't justify another package), Microsoft Teams SDK `@microsoft/teams.apps` 2.x (P4) |

## 3. Repo layout

```
.
├── CLAUDE.md                       # conventions for future sessions (written after approval)
├── PLAN.md                         # this file
├── README.md                       # quick start (dev) + links to docs/
├── docs/
│   ├── SPEC.md  DECISIONS.md
│   ├── deploy/                     # install.md (VM, LUKS, Docker, firewall allowlist, certificates),
│   │                               # entra-app-registration.md, secrets.md
│   └── ops/                        # backup.md, restore.md (+ checklist), upgrade.md (+ rollback), runbook.md
├── compose.yaml                    # production stack
├── compose.dev.yaml                # dev overrides: ports, OIDC stand-in, BookStack fixture
├── docker/
│   ├── app.Dockerfile              # multi-stage; targets: web, worker, migrate
│   ├── caddy/                      # Caddyfile (first config; the app writes the live one)
│   ├── postgres/                   # postgresql.conf overrides (WAL archiving), init.sql
│   ├── backup/                     # Dockerfile + backup.sh, prune.sh, restore.sh (supercronic schedule)
│   └── dev/                        # oidc stand-in, BookStack fixture seeding
├── prisma/
│   ├── schema.prisma               # section 6 of this plan
│   ├── migrations/                 # Prisma migrations; raw SQL appended where noted
│   └── sql/                        # source of the hand-written SQL (triggers, checks, views), copied into migrations
├── prisma.config.ts
├── scripts/                        # seed.ts, seed-perf.ts, bench-search.ts, breakglass.ts, check-drift.sh
├── tests/
│   ├── e2e/                        # Playwright specs
│   └── fixtures/bookstack/         # content loaded into the test BookStack
├── .github/workflows/ci.yml
└── src/
    ├── proxy.ts                    # CSP nonce, auth gate, request id
    ├── app/                        # Next.js routes only; thin
    │   ├── (auth)/                 # sign-in, break-glass
    │   ├── (app)/                  # home, shelves/, books/[book]/..., search/, favorites/, reviews/, admin/...
    │   └── api/
    │       ├── auth/[...all]/      # Better Auth handler
    │       ├── health/  health/deep/
    │       ├── files/[id]/         # permission-checked file download
    │       └── v1/                 # REST API (route handlers call feature services)
    ├── features/
    │   ├── docs/                   # shelves, books, chapters, pages, revisions, review, templates,
    │   │   │                       # tags, favorites, feedback, includes, export, search
    │   │   ├── schemas.ts          # zod: shared by UI forms, API and OpenAPI
    │   │   ├── service/            # server-only business logic (one file per aggregate)
    │   │   ├── editor/             # Tiptap extensions shared by client editor and server renderer
    │   │   ├── render/             # PM JSON -> sanitized HTML/text/blocks; markdown <-> PM
    │   │   ├── search/             # SQL builders, ranking, snippets
    │   │   └── components/         # React components for docs screens
    │   ├── tickets/                # [P2]
    │   ├── ai/                     # [P3]
    │   ├── integrations/
    │   │   ├── bookstack/          # [P1] API client, HTML converter, link rewriter, importer
    │   │   └── entra/              # [P1] Graph client (users, groups), sync
    │   └── admin/                  # settings, users & groups, audit viewer, jobs, recycle bin
    ├── server/                     # cross-cutting, server-only
    │   ├── db.ts                   # Prisma client + tx helper
    │   ├── auth.ts                 # Better Auth config, session -> Actor
    │   ├── authz/                  # can(), principal keys, permission resolver
    │   ├── audit.ts                # audit(tx, event): the only way to write audit events
    │   ├── mutate.ts               # mutate(actor, fn): transaction + audit context
    │   ├── api.ts                  # route-handler wrapper: auth, CSRF, zod, errors, request id
    │   ├── storage.ts              # Storage interface + disk driver
    │   ├── clamav.ts  gotenberg.ts  queue.ts  settings.ts  logger.ts  crypto.ts
    │   └── openapi.ts
    ├── worker/
    │   ├── index.ts                # starts BullMQ workers + schedulers; graceful shutdown
    │   └── jobs/                   # scan-file, bookstack-import, entra-sync, export, purge-recycle-bin,
    │                               # purge-audit, stale-docs, resolve-permissions
    ├── components/ui/              # shadcn/ui
    ├── lib/                        # isomorphic helpers (slugs, dates, formatting)
    └── generated/prisma/           # Prisma client output (git-ignored)
```

Unit tests sit next to the code (`*.test.ts`). Service tests run against a throwaway Postgres database, not mocks.

## 4. Runtime layout

### 4.1 Compose services (production)

| Service | Image | Notes |
|---------|-------|-------|
| `caddy` | `caddy:2` (official, not built; decision 26) | The only service with published ports (443, plus 80 to redirect). TLS from your own certificate or Caddy's own CA, set in Admin → Address and HTTPS (decisions 25 and 26). With remote access on (decision 44), a listener on :8080 for the Cloudflare Tunnel, not published, that checks each request's Cloudflare Access token with IT Hub. In Phase 4, `/api/teams/messages` becomes the only path that skips Access. |
| `web` | built: `app.Dockerfile` target `web` | Next.js standalone server. Non-root, read-only root filesystem. |
| `worker` | built: target `worker` | BullMQ workers and scheduled jobs. |
| `migrate` | built: target `migrate` | One-shot `prisma migrate deploy`. `web` and `worker` wait until it completes successfully. |
| `postgres` | `pgvector/pgvector:pg18` | WAL archiving to `/backups/wal`. Not published. |
| `redis` | `redis:8-alpine` | AOF on. Not published. |
| `clamav` | `clamav/clamav:stable` | clamd on the internal network. freshclam updates definitions. |
| `gotenberg` | `gotenberg/gotenberg:8` | HTML to PDF. Internal only. |
| `tunnel` | built: target `tunnel` (cloudflared from Cloudflare's image, and a small supervisor) | The Cloudflare Tunnel connector (decision 44). Idle until IT Hub writes a tunnel token (Admin → Remote access). On its own network with Caddy only; connects out to Cloudflare. |
| `backup` | built: Postgres 18 client tools + supercronic | 01:30 `pg_basebackup`, 02:00 `pg_dump -Fc`, 02:30 files snapshot (rsync with hard links), then pruning. Writes status to `system_state`. |

Dev profile adds: `oidc` (the Entra stand-in), `bookstack` + `bookstack-db` (a pre-v23 BookStack seeded with fixture content), and published ports for local debugging.

### 4.2 Host layout (on the LUKS-encrypted data disk)

```
/srv/ithub/
├── app/                 # git checkout (tags); docker compose runs here
├── data/{postgres,redis,files,caddy,clamav}
├── backups/{base,db,wal,files}   # Veeam picks these up with the VM
└── secrets/             # files mounted as Docker secrets (root-only, 0400)
```

Docker secrets: `db_password`, `auth_secret`, `app_encryption_key` (AES-256-GCM for webhook secrets and TOTP), `entra_client_secret`, `bookstack_token_id`, `bookstack_token_secret`, plus later-phase secrets (Graph mail, Anthropic, Voyage, Teams bot). `.env.example` lists every non-secret setting.

### 4.3 Upgrade and rollback (build on the VM)

`git fetch --tags && git checkout vX.Y.Z && docker compose build && docker compose up -d`. The `migrate` container applies migrations before `web` and `worker` start. Images are tagged `ithub-*:vX.Y.Z`, so rolling back means checking out the previous tag and running `docker compose up -d`. Migrations are written to be backward-compatible (expand, then contract) so the previous version keeps working against the new schema. `docs/ops/upgrade.md` covers the rare migration that isn't (restore from the pre-upgrade dump, which the upgrade script takes automatically).

## 5. Key designs (Phase 1)

### 5.1 Sign-in, users and roles

- **Entra (OIDC):** Better Auth's generic OIDC plugin pointed at the tenant's discovery URL (single-tenant). Using discovery, rather than a hard-coded Microsoft provider, is what lets dev and tests swap in the stand-in.
- **Token checks on sign-in:**
  - `tid` must equal our tenant.
  - The `acct` optional claim must be 0, which blocks guests. The registration guide adds `acct` as an optional claim.
  - `roles` maps to `User.roles`.
- **No roles means Requester.** Every signed-in member is a Requester, so they see Employee Help.
- **Profile sync:** on sign-in from token claims (name, email, `oid`). The nightly Graph sync (`User.Read.All`, `GroupMember.Read.All`, application permissions) fills job title, department, office location, the office-location-to-site mapping, manager and membership of registered groups. If Graph isn't configured yet, sign-in still works on token claims alone.
- **Sessions:** database sessions, an 8-hour idle timeout, cookies `Secure` + `HttpOnly` + `SameSite=Lax`. Entra tokens are stored encrypted (Better Auth `encryptOAuthTokens`) or not stored at all.
- **Break-glass:**
  - Username plugin + TOTP plugin (password hashed with Better Auth's scrypt). Only works when `BREAKGLASS_ENABLED=true` and the client IP (taken from Caddy's `X-Forwarded-For`, trusted only from the Caddy container) is in `BREAKGLASS_ALLOWED_CIDRS`.
  - Created and rotated with `scripts/breakglass.ts`, which prints the TOTP enrolment URI once.
  - Every attempt writes an audit event and a `warn`-level `auth.breakglass.*` log line for SolarWinds. Email alerts are added in Phase 2.
- **`Actor`:** every request resolves to `{ userId, roles (with REQUESTER), groupIds, principalKeys, kind }`. `can()` only ever sees an `Actor`.

### 5.2 Permissions

- **One entry point:** `can(actor, action, resource)`, where action is `view | create | update | delete | publish | review | manage` and resource is an entity reference, or a system resource like `admin.settings`.
  - System permissions (admin, review, manage templates and tags) come from a single role matrix in `server/authz/matrix.ts`.
  - Docs permissions come from `resolved_permissions`.
  - Nothing else in the codebase checks roles.
- **Resolution rules,** applied per principal (each role, and each Entra group used in any override):
  1. If the entity has overrides, its permission is exactly the grants listed for that principal. No grant means no access.
  2. Otherwise it inherits from its parent: page → chapter (if any) → book.
  3. A **book** without overrides gets the **OR across its shelves** (decision 14). A book on no shelf uses the role defaults.
  4. A **shelf** without overrides uses the role defaults (`role_doc_permissions`).
- **Combining principals:** a user's permission is the OR across all of their principals (`role:*`, including `role:REQUESTER`, plus `group:*`).
- **The `resolved_permissions` table:**
  - Recomputed inside the same transaction as any change to overrides, role defaults, shelf membership or moves.
  - Each recompute resolves the whole tree in memory and writes only the rows that differ. Recomputes are serialised with a transaction-scoped advisory lock, so concurrent changes (two people creating pages in one book) each see the other's committed rows. With 2,000 pages a page create, including the recompute, takes about 50 ms.
  - A nightly job recomputes everything and alerts if anything differs.
- **One filter everywhere:** the UI, search, exports, includes and (Phase 3) AI all join `resolved_permissions` on `principal_key = ANY(actor.principalKeys)`.
- **Defaults:**
  - Requester: no global view. The seed adds an override on Employee Help granting `role:REQUESTER` view.
  - Agent: view, create, update.
  - Approver: none beyond Requester.
  - Knowledge Manager and Admin: everything.
  - Admins can change all of these defaults.
- **Who sets the Sensitive flag:** anyone who can edit the page can mark it Sensitive. Only Knowledge Managers and Admins can clear the flag. Viewing a Sensitive page writes a `page.view_sensitive` audit event.

### 5.3 Revisions and review (decision 5)

| Actor | Page never published | Page already published |
|-------|----------------------|------------------------|
| Agent clicks **Save** | Revision `DRAFT`; the page stays `DRAFT` | Revision `IN_REVIEW`, set as the page's pending revision. The live version is unchanged. |
| Agent clicks **Submit for review** | Revision `IN_REVIEW`; the page moves to `IN_REVIEW` | (Save already submits) |
| Knowledge Manager or Admin clicks **Save** / **Publish** | Revision `PUBLISHED`, which goes live | Revision `PUBLISHED`, which goes live |
| KM approves | The pending revision becomes `PUBLISHED`; search index rebuilt; page owner's review date reset | Same |
| KM rejects (comment required) | Revision `REJECTED`; the author sees it in My Drafts & Reviews | Same; the live version is unchanged |

- **One open review per page.** A second Agent's save is based on the pending revision, and the older pending revision becomes `SUPERSEDED` (it stays in history).
- **Restore** copies an old revision into a new revision under the same rules.
- **Diff:** any two revisions, side by side. Blocks are aligned by stable anchor, with a word-level diff inside changed blocks, so moved or edited paragraphs line up instead of showing as one big change.
- **Autosave** writes `page_drafts` every 10 seconds; it's not a revision.
- **Editing warning:** each open editor sends a heartbeat to Redis (30-second TTL). Others opening the editor see "Alex is editing (since 10:42)".

### 5.4 Content format and editor

- **Storage:** ProseMirror JSON is the source of truth. Each revision also stores sanitized HTML and plain text. Every block node gets a stable short `id` (UniqueID extension) that survives edits. It's the `#anchor` for deep links, search results, includes and (later) AI citations.
- **Custom nodes:**
  - `callout` (info, warning or danger)
  - `details` (collapsible)
  - `mermaid` (code block, rendered client-side with Mermaid `securityLevel: 'strict'`)
  - `include` (page id + anchor)
  - `attachmentLink`
- **Markdown mode:** `@tiptap/markdown`, with live preview, using these extensions:
  - `:::info` / `:::warning` / `:::danger` for callouts
  - `<details><summary>` for collapsible sections
  - fenced ```` ```mermaid ```` blocks
  - `{{include:<pageId>#<anchor>}}`
  - Anchors survive a round trip via `{#id}` attributes on headings and paragraphs.
  - Round-trip tests cover every node type.
- **Includes:**
  - Resolved when the page is rendered.
  - A section is the heading with that anchor down to the next heading of the same or higher level, or a single block if the anchor isn't a heading.
  - Includes are permission-checked against the viewer (placeholder if denied), limited to 3 levels deep, and protected against cycles.
  - Content included from a Sensitive page is marked so it's never chunked for AI.
- **Templates:** five built-in templates (runbook, how-to, vendor profile, system overview, known error) are seeded. Knowledge Managers can edit them and add more.
- **HTML sanitizing:** all stored HTML is rendered server-side from the JSON, then passed through DOMPurify with an allowlist. Imported HTML is sanitized before it's converted.

### 5.5 Keyword search (target: under 300 ms on 2,000 pages)

- **Index:** `page_blocks` holds one row per block of each page's live revision, rewritten in the publish transaction. A trigger maintains `tsv` = headings (weight B) + text (weight C). `pages.title_tsv` holds the title (weight A). Both have GIN indexes. Sensitive pages are indexed here (they're keyword-searchable by permitted users).
- **Query:**
  1. Parse the input with `websearch_to_tsquery('english', q)`.
  2. Find matching blocks and pages, filtered by `resolved_permissions`.
  3. Rank as `ts_rank_cd` on the block plus a boost for a title match.
  4. Return the best block per page, with a `ts_headline` snippet.
  5. Each link goes to `/books/{book}/page/{slug}#{anchor}`.
- **Filters:** shelf, book, tag (name, or name and value), type (page, chapter, book) and updated-after date.
- **UI:** a quick search box (Ctrl+K) plus a full results page.
- **Proof of the target:**
  - `scripts/seed-perf.ts` generates 2,000 realistic pages (about 30 blocks each).
  - `scripts/bench-search.ts` runs 200 mixed queries as an Agent and as a group-restricted user, and reports p50/p95/max server time. It fails if p95 is 300 ms or more.

### 5.6 Files

- **Storage:** the `Storage` interface has a disk driver: `FILES_ROOT/<yyyy>/<mm>/<uuid>`. Uploads are streamed with size limits (an Admin setting; default 50 MB per file).
- **Scanning:** every upload starts as `PENDING`. The worker streams it to clamd (`INSTREAM`), and only files marked `CLEAN` are ever served. Infected files are quarantined (moved, not deleted) and audited.
- **Serving:** `/api/files/[id]` checks `can(view)` on the parent page or ticket and sets these headers:
  - `Content-Disposition`
  - `X-Content-Type-Options: nosniff`
  - CSP `sandbox`

  SVGs are always downloaded, never shown inline.

### 5.7 BookStack import (pre-v23)

1. **Fetch:** walk the API: shelves, books, chapters and pages, with tags from each item's detail call. Fetch page content from `GET /api/pages/{id}/export/html`, which embeds images as base64 data URIs and works on older versions. Use page `markdown` when the page was written in Markdown. Download attachments through `/api/attachments/{id}`. Use the image-gallery API only if it's available.
2. **Convert:** sanitize, then convert to ProseMirror JSON.
   - `bkmrk-*` ids are kept as anchors, so old `#bkmrk-...` fragments still work inside the new app.
   - `<p class="callout info|warning|danger">` becomes a callout.
   - `<details>` stays collapsible.
   - Code blocks keep their language.
   - `{{@123#bkmrk-x}}` becomes an `include` node in Markdown pages. Pre-v23 BookStack expands includes before returning WYSIWYG pages, so those keep a copy of the included text (decision 21).
   - Embedded images are written to storage as attachments.
3. **Rewrite links** in a second pass, once every page exists: `/books/{slug}/page/{slug}`, `/books/{slug}/chapter/...`, `/link/{id}` and absolute URLs on the old host all point at the new pages and anchors. Links that can't be resolved are listed in the import report.
4. **Re-run safely:** `external_refs` (system `bookstack`) maps every source id. A re-run updates changed items (a new revision only when the content hash changed) and skips unchanged ones. Items deleted in BookStack are reported, not deleted.
5. **Attribution:** content is imported as published v1 by the system user "BookStack Import". The original author and timestamps are kept in revision metadata.
6. **Report:** shown on Admin → Imports, with a dry-run option. Run from the Admin UI or with `pnpm import:bookstack`. BookStack entity permissions aren't available through the API before v23, so the report lists that permissions must be set in the new app. The seed's shelf permissions are the starting point.

### 5.8 Audit, API and security plumbing

- **Writes go through `mutate`.** Every create, update or delete goes through `mutate(actor, async (tx) => …)`. Services must call `audit(tx, { action, entityType, entityId, before, after })` inside it, and a unit test fails any service mutation that skips the audit.
- **Audit content and retention:** `before`/`after` hold changed fields only, with large content replaced by revision ids. A nightly job purges events older than one year.
- **Route handlers** use `apiRoute({ input: zodSchema, output, auth })`. The wrapper resolves the Actor (session or API token), checks CSRF on unsafe methods, parses input, maps errors to RFC 9457 problem+json and logs with the request id. The OpenAPI document is built from the same registrations.
- **CSRF on unsafe methods:** the `Origin` header must equal `APP_URL`, cookies are `SameSite=Lax`, and requests made with a bearer token are exempt.
- **CSP:** a per-request nonce set in `proxy.ts`, `default-src 'self'`, no inline scripts, `frame-ancestors 'self'`. Phase 4 adds the Teams domains for the personal tab.

### 5.9 Backups (decision 9)

- **Schedule:**
  - Nightly `pg_basebackup` (tar, compressed) to `/srv/ithub/backups/base`.
  - Continuous WAL archive to `backups/wal`.
  - `pg_dump -Fc` to `backups/db`.
  - A file snapshot to `backups/files`.
- **Retention:** 14 dumps, 7 days of base backups and WAL, 14 file snapshots.
- **Status:** each run records size, duration and result in `system_state`. `/api/health/deep` reports a failure if the last good backup is more than 26 hours old, which SolarWinds can alert on.
- **Restore:** `docs/ops/restore.md` documents both restores (logical, and point-in-time). Phase 1 includes a rehearsal on a scratch stack. The full clean-host test is Phase 5.

## 6. Prisma schema (all phases)

The schema below is complete for all five phases. It passed `prisma validate` on Prisma 7.10.1. The hand-written SQL layered on it was tested against PostgreSQL 18 + pgvector: CHECK constraints, a partial unique index, triggers, and the `vec` schema with an HNSW index. After those were applied, `prisma migrate diff` proposed no drops. Phase 1 migrates only the models tagged `[P1]`.

```prisma
// prisma/schema.prisma — Mercer Landmark IT Hub
//
// Conventions
// - UUID v7 primary keys (time-ordered, index friendly).
// - Prisma fields are camelCase; tables and columns are snake_case via @@map/@map,
//   so raw SQL, reporting views and Tableau see clean names.
// - Every model has created_at / updated_at (timestamptz). Content and tickets soft-delete
//   with deleted_at; a worker job purges rows 30 days after deletion.
// - GIN (tsvector) and BRIN indexes are declared here so Prisma keeps them.
// - Raw SQL in migrations, for what Prisma can't express: extensions (vector, pg_trgm,
//   unaccent), tsvector triggers, partial unique indexes, CHECK constraints, per-type
//   ticket number sequences and (Phase 5) read-only reporting views. All of these were
//   checked: `prisma migrate diff` does not try to drop them.
// - Embeddings live in a separate Postgres schema `vec` (tables vec.doc_chunk_embeddings and
//   vec.ticket_embeddings, vector(1024) + HNSW cosine index), created by raw SQL. Prisma has
//   no HNSW index type and would drop the index on every migration if it lived in `public`;
//   it ignores the `vec` schema entirely (verified).
// - Phase tags [P1]..[P5] show when a model is first used. Phase 1 migrates the P1 models;
//   each later phase adds its models in its own migration.

generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}

// ─────────────────────────────────────────────── Enums

enum Role {
  REQUESTER // implicit for every signed-in user; never needs to be stored
  AGENT
  APPROVER
  KNOWLEDGE_MANAGER
  ADMIN
}

enum UserKind {
  ENTRA
  BREAK_GLASS
  SYSTEM // importer, integrations, scheduled jobs
}

enum EntityType {
  SHELF
  BOOK
  CHAPTER
  PAGE
}

enum PrincipalType {
  ROLE
  GROUP
}

enum GroupSource {
  ENTRA
  MANUAL
}

enum PageStatus {
  DRAFT // never published
  IN_REVIEW // never published; first version waiting for a Knowledge Manager
  PUBLISHED // has a live revision (may also have a pending one)
}

enum RevisionState {
  DRAFT
  IN_REVIEW
  PUBLISHED // is or was the live version
  REJECTED
  SUPERSEDED // replaced by a newer submission before review
}

enum EditorMode {
  WYSIWYG
  MARKDOWN
}

enum TemplateKind {
  RUNBOOK
  HOW_TO
  VENDOR_PROFILE
  SYSTEM_OVERVIEW
  KNOWN_ERROR
  CUSTOM
}

enum PageLinkKind {
  LINK
  INCLUDE
}

enum BlockKind {
  HEADING
  PARAGRAPH
  LIST_ITEM
  TABLE
  CODE
  CALLOUT
  QUOTE
  OTHER
}

enum AttachmentKind {
  IMAGE
  FILE
  EXPORT // generated PDF/HTML/Markdown exports; expire
}

enum ScanStatus {
  PENDING
  CLEAN
  INFECTED
  ERROR
}

enum AuditActorType {
  USER
  SYSTEM
  API_TOKEN
}

enum ImportKind {
  BOOKSTACK
  MARKDOWN_ZIP
  TICKET_CSV
  TICKET_JSON
}

enum JobStatus {
  QUEUED
  RUNNING
  SUCCEEDED
  FAILED
  CANCELLED
}

enum TicketType {
  INCIDENT
  SERVICE_REQUEST
  PROBLEM
  CHANGE
}

// One enum for all record types; allowed transitions per type live in
// features/tickets/state-machines.ts and are unit tested.
enum TicketStatus {
  NEW
  ASSIGNED
  IN_PROGRESS
  PENDING
  RESOLVED
  CLOSED
  AWAITING_APPROVAL
  APPROVED
  FULFILLING
  FULFILLED
  REJECTED
  INVESTIGATING
  KNOWN_ERROR
  DRAFT
  ASSESSMENT
  SCHEDULED
  IMPLEMENTING
  REVIEW
  FAILED
  BACKED_OUT
  CANCELLED
}

enum PendingReason {
  USER
  VENDOR
  CHANGE
}

enum Channel {
  PORTAL
  EMAIL
  TEAMS
  PHONE
  WALK_UP
  SOLARWINDS
  API
  IMPORT
}

enum Level {
  HIGH
  MEDIUM
  LOW
}

enum Priority {
  P1
  P2
  P3
  P4
  P5
}

enum CommentVisibility {
  PUBLIC
  INTERNAL
}

enum TicketLinkKind {
  RELATED
  CAUSED_BY // incident -> problem, incident -> change
  DUPLICATE_OF
}

enum ParticipantRole {
  CC
  WATCHER
}

enum ApprovalStatus {
  PENDING
  APPROVED
  REJECTED
  SKIPPED
  CANCELLED
}

enum ApproverSource {
  MANAGER
  NAMED_USER
  GROUP // e.g. CAB-lite: any member may decide
}

enum DecisionChannel {
  PORTAL
  EMAIL
  TEAMS
}

enum FormFieldType {
  TEXT
  TEXTAREA
  SELECT
  MULTI_SELECT
  CHECKBOX
  USER
  DATE
  SITE
  ATTACHMENT
}

enum ChangeType {
  STANDARD
  NORMAL
  EMERGENCY
}

enum RiskLevel {
  LOW
  MEDIUM
  HIGH
}

enum ChangeOutcome {
  SUCCESSFUL
  FAILED
  BACKED_OUT
}

enum TeamsCardKind {
  TICKET // the requester's ticket card in their chat with the bot
  APPROVAL // an approval card sent to an approver
  IT_CHANNEL // a P1/P2 post in the IT channel
  MAJOR_INCIDENT // the major-incident post in the announcements channel
}

enum SlaKind {
  RESPONSE
  RESOLUTION
}

enum SlaEventKind {
  STARTED
  PAUSED
  RESUMED
  WARNING
  BREACHED
  MET
  RECALCULATED
  CANCELLED
}

enum NotificationChannel {
  EMAIL
  TEAMS
  IN_APP
}

enum EmailDirection {
  INBOUND
  OUTBOUND
}

enum EmailStatus {
  NEW_TICKET
  THREADED
  IGNORED_AUTO_REPLY
  IGNORED_BOUNCE
  IGNORED_LOOP
  REVIEW_QUEUE
  SENT
  FAILED
}

enum DeflectionOutcome {
  SOLVED
  TICKET_OPENED
  ABANDONED
}

enum AiFeature {
  ASK
  TRIAGE
  DUPLICATES
  SUMMARY
  RECOMMENDATION
  DRAFT_REPLY
  KB_DRAFT
  DIGEST
  TEAMS_INTAKE
  EMBEDDING
}

enum AiProvider {
  ANTHROPIC
  VOYAGE
}

enum AiCallStatus {
  OK
  ERROR
  REFUSAL
  BUDGET_BLOCKED
}

enum SuggestionStatus {
  PENDING
  ACCEPTED
  PARTIALLY_ACCEPTED
  DISMISSED
  USED
}

enum Feedback {
  HELPFUL
  NOT_HELPFUL
}

enum AlertState {
  ACTIVE
  RESET
}

// ─────────────────────────────────────────────── Identity & access [P1]
// User/Session/Account/Verification/TwoFactor field names follow Better Auth's schema.

model User {
  id               String    @id @default(uuid(7)) @db.Uuid
  name             String
  email            String    @unique // stored lower-case
  emailVerified    Boolean   @default(false) @map("email_verified")
  image            String?
  username         String?   @unique // break-glass only
  displayUsername  String?   @map("display_username")
  twoFactorEnabled Boolean   @default(false) @map("two_factor_enabled")
  kind             UserKind  @default(ENTRA)
  entraObjectId    String?   @unique @map("entra_object_id") @db.Uuid
  roles            Role[]    @default([]) // Entra app roles from the last sign-in or sync
  isActive         Boolean   @default(true) @map("is_active")
  jobTitle         String?   @map("job_title")
  department       String?
  officeLocation   String?   @map("office_location")
  phone            String?
  siteId           String?   @map("site_id") @db.Uuid
  managerId        String?   @map("manager_id") @db.Uuid
  lastLoginAt      DateTime? @map("last_login_at") @db.Timestamptz(3)
  lastSyncedAt     DateTime? @map("last_synced_at") @db.Timestamptz(3)
  teamsUsedAt      DateTime? @map("teams_used_at") @db.Timestamptz(3) // first used the bot or the tab [P4]
  createdAt        DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt        DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  site          Site?  @relation(fields: [siteId], references: [id])
  manager       User?  @relation("UserManager", fields: [managerId], references: [id])
  directReports User[] @relation("UserManager")

  sessions          Session[]
  accounts          Account[]
  twoFactors        TwoFactor[]
  groupMembers      GroupMember[]
  ledGroups         Group[]        @relation("GroupLead")
  ownedPages        Page[]         @relation("PageOwner")
  revisionsAuthored PageRevision[] @relation("RevisionAuthor")
  revisionsReviewed PageRevision[] @relation("RevisionReviewer")
  pageDrafts        PageDraft[]
  favorites         Favorite[]
  pageViews         PageView[]
  pageFeedback      PageFeedback[]
  attachments       Attachment[]
  auditEvents       AuditEvent[]
  apiTokens         ApiToken[]     @relation("ApiTokenCreator")
  serviceTokens     ApiToken[]     @relation("ApiTokenServiceUser")
  importJobs        ImportJob[]
  ownedServices     Service[]      @relation("ServiceOwner")

  ticketsRequested    Ticket[]                 @relation("TicketRequester")
  ticketsOnBehalf     Ticket[]                 @relation("TicketOnBehalfOf")
  ticketsAssigned     Ticket[]                 @relation("TicketAssignee")
  ticketsCreated      Ticket[]                 @relation("TicketCreator")
  ticketsResolved     Ticket[]                 @relation("TicketResolver")
  ticketComments      TicketComment[]
  ticketParticipants  TicketParticipant[]
  ticketTasksAssigned TicketTask[]             @relation("TaskAssignee")
  ticketTasksDone     TicketTask[]             @relation("TaskDoneBy")
  timeEntries         TimeEntry[]
  cannedResponses     CannedResponse[]
  savedFilters        SavedFilter[]
  approvals           Approval[]               @relation("ApprovalApprover")
  approvalsDecided    Approval[]               @relation("ApprovalDecider")
  approvalSteps       CatalogApprovalStep[]
  notifications       Notification[]
  notificationPrefs   NotificationPreference[]
  deflections         Deflection[]
  askQuestions        AskQuestion[]
  aiCalls             AiCallLog[]
  aiSuggestionsActed  AiSuggestion[]           @relation("SuggestionActor")
  teamsConversations  TeamsConversationRef[]

  @@index([managerId])
  @@index([siteId])
  @@map("users")
}

model Session {
  id        String   @id @default(uuid(7)) @db.Uuid
  token     String   @unique
  userId    String   @map("user_id") @db.Uuid
  expiresAt DateTime @map("expires_at") @db.Timestamptz(3)
  ipAddress String?  @map("ip_address")
  userAgent String?  @map("user_agent")
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("sessions")
}

model Account {
  id                    String    @id @default(uuid(7)) @db.Uuid
  userId                String    @map("user_id") @db.Uuid
  providerId            String    @map("provider_id") // "entra" | "credential"
  accountId             String    @map("account_id") // Entra oid, or user id for credential
  accessToken           String?   @map("access_token") // encrypted by Better Auth
  refreshToken          String?   @map("refresh_token")
  idToken               String?   @map("id_token")
  accessTokenExpiresAt  DateTime? @map("access_token_expires_at") @db.Timestamptz(3)
  refreshTokenExpiresAt DateTime? @map("refresh_token_expires_at") @db.Timestamptz(3)
  scope                 String?
  password              String? // argon2id hash; break-glass only
  createdAt             DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt             DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([providerId, accountId])
  @@index([userId])
  @@map("accounts")
}

model Verification {
  id         String   @id @default(uuid(7)) @db.Uuid
  identifier String
  value      String
  expiresAt  DateTime @map("expires_at") @db.Timestamptz(3)
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@index([identifier])
  @@map("verifications")
}

model TwoFactor {
  id          String   @id @default(uuid(7)) @db.Uuid
  userId      String   @map("user_id") @db.Uuid
  secret      String // encrypted
  backupCodes String   @map("backup_codes") // encrypted
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("two_factors")
}

// Entra security groups registered in Admin (for permission overrides) and IT
// assignment groups (for tickets). One row can be both.
model Group {
  id                String      @id @default(uuid(7)) @db.Uuid
  name              String
  description       String?
  source            GroupSource @default(MANUAL)
  entraObjectId     String?     @unique @map("entra_object_id") @db.Uuid
  isAssignmentGroup Boolean     @default(false) @map("is_assignment_group")
  email             String? // team mailbox for notifications
  teamLeadId        String?     @map("team_lead_id") @db.Uuid
  isActive          Boolean     @default(true) @map("is_active")
  lastSyncedAt      DateTime?   @map("last_synced_at") @db.Timestamptz(3)
  createdAt         DateTime    @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime    @updatedAt @map("updated_at") @db.Timestamptz(3)

  teamLead             User?                 @relation("GroupLead", fields: [teamLeadId], references: [id])
  members              GroupMember[]
  permissionOverrides  PermissionOverride[]
  ownedServices        Service[]
  defaultForCategories Category[]
  defaultForCatalog    CatalogItem[]
  tickets              Ticket[]
  tasks                TicketTask[]
  taskTemplates        CatalogTaskTemplate[]
  cannedResponses      CannedResponse[]
  approvalSteps        CatalogApprovalStep[]
  approvals            Approval[]

  @@map("groups")
}

model GroupMember {
  groupId   String      @map("group_id") @db.Uuid
  userId    String      @map("user_id") @db.Uuid
  source    GroupSource @default(MANUAL)
  createdAt DateTime    @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime    @updatedAt @map("updated_at") @db.Timestamptz(3)

  group Group @relation(fields: [groupId], references: [id], onDelete: Cascade)
  user  User  @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@id([groupId, userId])
  @@index([userId])
  @@map("group_members")
}

// Global docs permissions per role (Admin-editable). Overrides refine these per entity.
model RoleDocPermission {
  role      Role     @id
  canView   Boolean  @default(false) @map("can_view")
  canCreate Boolean  @default(false) @map("can_create")
  canUpdate Boolean  @default(false) @map("can_update")
  canDelete Boolean  @default(false) @map("can_delete")
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("role_doc_permissions")
}

// A grant on one shelf/book/chapter/page for a role or an Entra group.
// When an entity has any overrides, only its listed grants apply there (no role defaults).
// Exactly one of shelfId/bookId/chapterId/pageId is set (CHECK constraint in SQL).
model PermissionOverride {
  id            String        @id @default(uuid(7)) @db.Uuid
  entityType    EntityType    @map("entity_type")
  shelfId       String?       @map("shelf_id") @db.Uuid
  bookId        String?       @map("book_id") @db.Uuid
  chapterId     String?       @map("chapter_id") @db.Uuid
  pageId        String?       @map("page_id") @db.Uuid
  principalType PrincipalType @map("principal_type")
  role          Role?
  groupId       String?       @map("group_id") @db.Uuid
  canView       Boolean       @default(false) @map("can_view")
  canCreate     Boolean       @default(false) @map("can_create")
  canUpdate     Boolean       @default(false) @map("can_update")
  canDelete     Boolean       @default(false) @map("can_delete")
  createdAt     DateTime      @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime      @updatedAt @map("updated_at") @db.Timestamptz(3)

  shelf   Shelf?   @relation(fields: [shelfId], references: [id], onDelete: Cascade)
  book    Book?    @relation(fields: [bookId], references: [id], onDelete: Cascade)
  chapter Chapter? @relation(fields: [chapterId], references: [id], onDelete: Cascade)
  page    Page?    @relation(fields: [pageId], references: [id], onDelete: Cascade)
  group   Group?   @relation(fields: [groupId], references: [id], onDelete: Cascade)

  @@index([shelfId])
  @@index([bookId])
  @@index([chapterId])
  @@index([pageId])
  @@map("permission_overrides")
}

// Denormalised result of defaults + overrides + inheritance, per entity per principal.
// principalKey is "role:AGENT" or "group:<uuid>". Rebuilt in the same transaction as any
// change that affects it; search and AI join this table, so the UI, search and AI share
// one filter. Polymorphic on purpose (no FKs).
model ResolvedPermission {
  entityType   EntityType @map("entity_type")
  entityId     String     @map("entity_id") @db.Uuid
  principalKey String     @map("principal_key")
  canView      Boolean    @map("can_view")
  canCreate    Boolean    @map("can_create")
  canUpdate    Boolean    @map("can_update")
  canDelete    Boolean    @map("can_delete")
  createdAt    DateTime   @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime   @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@id([entityType, entityId, principalKey])
  @@index([principalKey, entityType])
  @@map("resolved_permissions")
}

model ApiToken {
  id            String    @id @default(uuid(7)) @db.Uuid
  name          String
  tokenPrefix   String    @unique @map("token_prefix") // first chars, shown in UI and used for lookup
  tokenHash     String    @map("token_hash") // SHA-256 of the full random token
  scopes        String[] // e.g. "tickets:write", "integrations:solarwinds"
  createdById   String    @map("created_by_id") @db.Uuid
  serviceUserId String    @map("service_user_id") @db.Uuid // SYSTEM user the token acts as
  expiresAt     DateTime? @map("expires_at") @db.Timestamptz(3)
  revokedAt     DateTime? @map("revoked_at") @db.Timestamptz(3)
  lastUsedAt    DateTime? @map("last_used_at") @db.Timestamptz(3)
  lastUsedIp    String?   @map("last_used_ip")
  createdAt     DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  createdBy   User         @relation("ApiTokenCreator", fields: [createdById], references: [id])
  serviceUser User         @relation("ApiTokenServiceUser", fields: [serviceUserId], references: [id])
  auditEvents AuditEvent[]

  @@map("api_tokens")
}

// ─────────────────────────────────────────────── Platform [P1]

model AuditEvent {
  id         String         @id @default(uuid(7)) @db.Uuid
  occurredAt DateTime       @default(now()) @map("occurred_at") @db.Timestamptz(3)
  actorType  AuditActorType @map("actor_type")
  actorId    String?        @map("actor_id") @db.Uuid
  apiTokenId String?        @map("api_token_id") @db.Uuid
  action     String // "page.update", "permission.override.create", "auth.breakglass.login"...
  entityType String         @map("entity_type")
  entityId   String?        @map("entity_id")
  summary    String?
  before     Json?
  after      Json?
  ipAddress  String?        @map("ip_address")
  userAgent  String?        @map("user_agent")
  requestId  String?        @map("request_id")
  createdAt  DateTime       @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime       @updatedAt @map("updated_at") @db.Timestamptz(3)

  actor    User?     @relation(fields: [actorId], references: [id])
  apiToken ApiToken? @relation(fields: [apiTokenId], references: [id])

  @@index([entityType, entityId])
  @@index([actorId, occurredAt])
  @@index([action, occurredAt])
  @@index([occurredAt], map: "audit_events_occurred_brin", type: Brin) // purge job deletes > 1 year
  @@map("audit_events")
}

// Admin-editable settings (branding, upload limits, AI models, budget, alert recipients...).
// Values validated by a zod schema per key. No secrets here.
model Setting {
  key         String   @id
  value       Json
  updatedById String?  @map("updated_by_id") @db.Uuid
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("settings")
}

// Secrets entered in the app (the setup wizard, Admin → Microsoft sign-in), encrypted with
// app_encryption_key (AES-256-GCM, server/crypto.ts). A Docker secret file of the same name
// takes priority (decision 24). Changes are audited without the value.
model StoredSecret {
  name           String   @id // the Docker secret name it stands in for, e.g. entra_client_secret
  valueEncrypted String   @map("value_encrypted")
  updatedById    String?  @map("updated_by_id") @db.Uuid
  createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("stored_secrets")
}

// Machine-written state: mail delta link, last backup result, last Entra sync...
model SystemState {
  key       String   @id
  value     Json
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@map("system_state")
}

// Maps IDs in other systems (BookStack, CSV/JSON imports, ADP job IDs) to ours,
// so imports and integrations update instead of duplicating.
model ExternalRef {
  id           String   @id @default(uuid(7)) @db.Uuid
  system       String // "bookstack", "adp", "csv:<import id>"...
  externalType String   @map("external_type") // "page", "book", "image", "job"...
  externalId   String   @map("external_id")
  entityType   String   @map("entity_type")
  entityId     String   @map("entity_id") @db.Uuid
  contentHash  String?  @map("content_hash") // skip unchanged items on re-run
  metadata     Json?
  createdAt    DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@unique([system, externalType, externalId])
  @@index([entityType, entityId])
  @@map("external_refs")
}

model ImportJob {
  id          String     @id @default(uuid(7)) @db.Uuid
  kind        ImportKind
  status      JobStatus  @default(QUEUED)
  dryRun      Boolean    @default(false) @map("dry_run")
  options     Json // source URL, field mapping...; never secrets
  stats       Json? // counts created/updated/skipped/failed per type
  warnings    Json? // [{ type, sourceId, message }]
  error       String?
  startedById String     @map("started_by_id") @db.Uuid
  startedAt   DateTime?  @map("started_at") @db.Timestamptz(3)
  finishedAt  DateTime?  @map("finished_at") @db.Timestamptz(3)
  createdAt   DateTime   @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime   @updatedAt @map("updated_at") @db.Timestamptz(3)

  startedBy User @relation(fields: [startedById], references: [id])

  @@map("import_jobs")
}

// ─────────────────────────────────────────────── Reference data [P1 sites/divisions, P2 rest]

model Division {
  id        String   @id @default(uuid(7)) @db.Uuid
  name      String   @unique // Grain, Agronomy, Feed, Energy, Corporate
  sortOrder Int      @default(0) @map("sort_order")
  isActive  Boolean  @default(true) @map("is_active")
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  sites           Site[]
  tickets         Ticket[]
  seasonalPeriods SeasonalPeriodDivision[]

  @@map("divisions")
}

// Managed in Admin Settings. officeLocationAliases are the Entra officeLocation strings
// that map a user to this site.
model Site {
  id                    String   @id @default(uuid(7)) @db.Uuid
  name                  String   @unique
  code                  String?  @unique
  divisionId            String?  @map("division_id") @db.Uuid
  address               String?
  officeLocationAliases String[] @map("office_location_aliases")
  calendarId            String?  @map("calendar_id") @db.Uuid // business hours override [P2]
  isActive              Boolean  @default(true) @map("is_active")
  createdAt             DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt             DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  division Division?            @relation(fields: [divisionId], references: [id])
  calendar Calendar?            @relation(fields: [calendarId], references: [id])
  users    User[]
  tickets  Ticket[]
  changes  ChangeAffectedSite[]
  alerts   SolarWindsAlert[]

  @@map("sites")
}

model Service {
  id                String   @id @default(uuid(7)) @db.Uuid
  name              String   @unique // AgVantage, Email/M365, Network/Internet, Phones, Printers...
  description       String?
  ownerGroupId      String?  @map("owner_group_id") @db.Uuid
  ownerUserId       String?  @map("owner_user_id") @db.Uuid
  isHarvestCritical Boolean  @default(false) @map("is_harvest_critical")
  isSiteSystem      Boolean  @default(false) @map("is_site_system")
  isActive          Boolean  @default(true) @map("is_active")
  sortOrder         Int      @default(0) @map("sort_order")
  createdAt         DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  ownerGroup   Group?                  @relation(fields: [ownerGroupId], references: [id])
  ownerUser    User?                   @relation("ServiceOwner", fields: [ownerUserId], references: [id])
  tickets      Ticket[]
  catalogItems CatalogItem[]
  changes      ChangeAffectedService[]
  blackouts    BlackoutWindowService[]
  alerts       SolarWindsAlert[]

  @@map("services")
}

// Category > subcategory via parentId (two levels enforced in code).
model Category {
  id             String       @id @default(uuid(7)) @db.Uuid
  name           String
  parentId       String?      @map("parent_id") @db.Uuid
  appliesTo      TicketType[] @map("applies_to")
  defaultGroupId String?      @map("default_group_id") @db.Uuid
  isActive       Boolean      @default(true) @map("is_active")
  sortOrder      Int          @default(0) @map("sort_order")
  createdAt      DateTime     @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime     @updatedAt @map("updated_at") @db.Timestamptz(3)

  parent       Category?     @relation("CategoryTree", fields: [parentId], references: [id])
  children     Category[]    @relation("CategoryTree")
  defaultGroup Group?        @relation(fields: [defaultGroupId], references: [id])
  tickets      Ticket[]      @relation("TicketCategory")
  subTickets   Ticket[]      @relation("TicketSubcategory")
  catalogItems CatalogItem[]

  @@unique([parentId, name])
  @@map("categories")
}

// ─────────────────────────────────────────────── Documentation [P1]

model Shelf {
  id          String    @id @default(uuid(7)) @db.Uuid
  slug        String    @unique
  name        String
  description String?
  coverFileId String?   @map("cover_file_id") @db.Uuid
  sortOrder   Int       @default(0) @map("sort_order")
  createdById String?   @map("created_by_id") @db.Uuid
  updatedById String?   @map("updated_by_id") @db.Uuid
  deletedAt   DateTime? @map("deleted_at") @db.Timestamptz(3)
  deletedById String?   @map("deleted_by_id") @db.Uuid
  createdAt   DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  books               ShelfBook[]
  permissionOverrides PermissionOverride[]
  taggings            Tagging[]
  favorites           Favorite[]

  @@map("shelves")
}

model Book {
  id                String    @id @default(uuid(7)) @db.Uuid
  slug              String    @unique
  name              String
  description       String?
  coverFileId       String?   @map("cover_file_id") @db.Uuid
  defaultTemplateId String?   @map("default_template_id") @db.Uuid
  createdById       String?   @map("created_by_id") @db.Uuid
  updatedById       String?   @map("updated_by_id") @db.Uuid
  deletedAt         DateTime? @map("deleted_at") @db.Timestamptz(3)
  deletedById       String?   @map("deleted_by_id") @db.Uuid
  createdAt         DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  defaultTemplate     PageTemplate?        @relation(fields: [defaultTemplateId], references: [id])
  shelves             ShelfBook[]
  chapters            Chapter[]
  pages               Page[]
  permissionOverrides PermissionOverride[]
  taggings            Tagging[]
  favorites           Favorite[]

  @@map("books")
}

model ShelfBook {
  shelfId   String   @map("shelf_id") @db.Uuid
  bookId    String   @map("book_id") @db.Uuid
  sortOrder Int      @default(0) @map("sort_order")
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  shelf Shelf @relation(fields: [shelfId], references: [id], onDelete: Cascade)
  book  Book  @relation(fields: [bookId], references: [id], onDelete: Cascade)

  @@id([shelfId, bookId])
  @@index([bookId])
  @@map("shelf_books")
}

model Chapter {
  id          String    @id @default(uuid(7)) @db.Uuid
  bookId      String    @map("book_id") @db.Uuid
  slug        String
  name        String
  description String?
  sortOrder   Int       @default(0) @map("sort_order")
  createdById String?   @map("created_by_id") @db.Uuid
  updatedById String?   @map("updated_by_id") @db.Uuid
  deletedAt   DateTime? @map("deleted_at") @db.Timestamptz(3)
  deletedById String?   @map("deleted_by_id") @db.Uuid
  createdAt   DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  book                Book                 @relation(fields: [bookId], references: [id])
  pages               Page[]
  permissionOverrides PermissionOverride[]
  taggings            Tagging[]
  favorites           Favorite[]

  @@unique([bookId, slug])
  @@map("chapters")
}

model Page {
  id                  String                   @id @default(uuid(7)) @db.Uuid
  bookId              String                   @map("book_id") @db.Uuid
  chapterId           String?                  @map("chapter_id") @db.Uuid
  slug                String
  title               String // live title (or draft title if never published)
  status              PageStatus               @default(DRAFT)
  isSensitive         Boolean                  @default(false) @map("is_sensitive") // never chunked, embedded or sent to AI
  sortOrder           Int                      @default(0) @map("sort_order")
  publishedRevisionId String?                  @unique @map("published_revision_id") @db.Uuid // live version
  pendingRevisionId   String?                  @unique @map("pending_revision_id") @db.Uuid // draft or open review
  currentVersion      Int                      @default(0) @map("current_version") // highest revision version
  ownerId             String?                  @map("owner_id") @db.Uuid
  reviewDueAt         DateTime?                @map("review_due_at") @db.Date
  lastReviewedAt      DateTime?                @map("last_reviewed_at") @db.Timestamptz(3)
  publishedAt         DateTime?                @map("published_at") @db.Timestamptz(3)
  createdById         String?                  @map("created_by_id") @db.Uuid
  updatedById         String?                  @map("updated_by_id") @db.Uuid
  deletedAt           DateTime?                @map("deleted_at") @db.Timestamptz(3)
  deletedById         String?                  @map("deleted_by_id") @db.Uuid
  createdAt           DateTime                 @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt           DateTime                 @updatedAt @map("updated_at") @db.Timestamptz(3)
  // title_tsv tsvector (weight A) — trigger-maintained, GIN-indexed (raw SQL)
  titleTsv            Unsupported("tsvector")? @map("title_tsv")

  book                Book                 @relation(fields: [bookId], references: [id])
  chapter             Chapter?             @relation(fields: [chapterId], references: [id])
  owner               User?                @relation("PageOwner", fields: [ownerId], references: [id])
  publishedRevision   PageRevision?        @relation("PagePublishedRevision", fields: [publishedRevisionId], references: [id])
  pendingRevision     PageRevision?        @relation("PagePendingRevision", fields: [pendingRevisionId], references: [id])
  revisions           PageRevision[]       @relation("PageRevisions")
  drafts              PageDraft[]
  blocks              PageBlock[]
  chunks              DocChunk[]
  linksOut            PageLink[]           @relation("PageLinkSource")
  linksIn             PageLink[]           @relation("PageLinkTarget")
  attachments         Attachment[]
  permissionOverrides PermissionOverride[]
  taggings            Tagging[]
  favorites           Favorite[]
  views               PageView[]
  feedback            PageFeedback[]
  ticketCitations     TicketPageLink[]
  knownErrorFor       ProblemDetails[]
  deflections         Deflection[]
  aiSuggestions       AiSuggestion[]
  aiCalls             AiCallLog[]

  @@unique([bookId, slug])
  @@index([chapterId])
  @@index([ownerId, reviewDueAt])
  @@index([updatedAt])
  @@index([titleTsv], map: "pages_title_tsv_idx", type: Gin)
  @@map("pages")
}

// Immutable content snapshot. Every save is a revision; restore copies an old one forward.
model PageRevision {
  id             String        @id @default(uuid(7)) @db.Uuid
  pageId         String        @map("page_id") @db.Uuid
  version        Int
  state          RevisionState
  title          String
  contentJson    Json          @map("content_json") // ProseMirror doc; every block has a stable id attr
  html           String // sanitized render
  text           String // plain text
  contentHash    String        @map("content_hash")
  editorMode     EditorMode    @default(WYSIWYG) @map("editor_mode")
  summary        String?
  authorId       String        @map("author_id") @db.Uuid
  baseRevisionId String?       @map("base_revision_id") @db.Uuid // what the author started from
  restoredFromId String?       @map("restored_from_id") @db.Uuid
  submittedAt    DateTime?     @map("submitted_at") @db.Timestamptz(3)
  reviewedById   String?       @map("reviewed_by_id") @db.Uuid
  reviewedAt     DateTime?     @map("reviewed_at") @db.Timestamptz(3)
  reviewComment  String?       @map("review_comment")
  createdAt      DateTime      @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime      @updatedAt @map("updated_at") @db.Timestamptz(3)

  page         Page           @relation("PageRevisions", fields: [pageId], references: [id])
  author       User           @relation("RevisionAuthor", fields: [authorId], references: [id])
  reviewedBy   User?          @relation("RevisionReviewer", fields: [reviewedById], references: [id])
  baseRevision PageRevision?  @relation("RevisionBase", fields: [baseRevisionId], references: [id])
  derived      PageRevision[] @relation("RevisionBase")
  restoredFrom PageRevision?  @relation("RevisionRestore", fields: [restoredFromId], references: [id])
  restoredTo   PageRevision[] @relation("RevisionRestore")
  publishedFor Page?          @relation("PagePublishedRevision")
  pendingFor   Page?          @relation("PagePendingRevision")
  blocks       PageBlock[]
  chunks       DocChunk[]
  feedback     PageFeedback[]

  @@unique([pageId, version])
  @@index([state])
  @@map("page_revisions")
}

// Autosave buffer (every 10 s while editing). Not a revision.
model PageDraft {
  id             String     @id @default(uuid(7)) @db.Uuid
  pageId         String     @map("page_id") @db.Uuid
  userId         String     @map("user_id") @db.Uuid
  title          String
  contentJson    Json       @map("content_json")
  editorMode     EditorMode @default(WYSIWYG) @map("editor_mode")
  baseRevisionId String?    @map("base_revision_id") @db.Uuid
  createdAt      DateTime   @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime   @updatedAt @map("updated_at") @db.Timestamptz(3)

  page Page @relation(fields: [pageId], references: [id], onDelete: Cascade)
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([pageId, userId])
  @@map("page_drafts")
}

// Keyword-search index: one row per block (heading, paragraph, list item...) of the
// live revision. Rebuilt in the publish transaction. Sensitive pages ARE indexed here
// (keyword search for permitted users) but never in DocChunk.
model PageBlock {
  id          String                   @id @default(uuid(7)) @db.Uuid
  pageId      String                   @map("page_id") @db.Uuid
  revisionId  String                   @map("revision_id") @db.Uuid
  anchor      String // stable block id, used as #fragment
  kind        BlockKind
  position    Int
  headingPath String                   @map("heading_path") // "Install > Prerequisites"
  text        String
  createdAt   DateTime                 @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime                 @updatedAt @map("updated_at") @db.Timestamptz(3)
  // tsv: setweight(heading_path,'B') || setweight(text,'C') — trigger-maintained, GIN-indexed
  tsv         Unsupported("tsvector")?

  page     Page         @relation(fields: [pageId], references: [id], onDelete: Cascade)
  revision PageRevision @relation(fields: [revisionId], references: [id], onDelete: Cascade)

  @@unique([pageId, anchor])
  @@index([tsv], map: "page_blocks_tsv_idx", type: Gin)
  @@map("page_blocks")
}

// Links and includes between pages (backlinks, broken-link report, include re-render).
model PageLink {
  id           String       @id @default(uuid(7)) @db.Uuid
  sourcePageId String       @map("source_page_id") @db.Uuid
  targetPageId String       @map("target_page_id") @db.Uuid
  targetAnchor String?      @map("target_anchor")
  kind         PageLinkKind
  createdAt    DateTime     @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime     @updatedAt @map("updated_at") @db.Timestamptz(3)

  source Page @relation("PageLinkSource", fields: [sourcePageId], references: [id], onDelete: Cascade)
  target Page @relation("PageLinkTarget", fields: [targetPageId], references: [id], onDelete: Cascade)

  @@unique([sourcePageId, targetPageId, targetAnchor, kind])
  @@index([targetPageId])
  @@map("page_links")
}

model PageTemplate {
  id          String       @id @default(uuid(7)) @db.Uuid
  name        String
  description String?
  kind        TemplateKind
  contentJson Json         @map("content_json")
  isBuiltIn   Boolean      @default(false) @map("is_built_in")
  isActive    Boolean      @default(true) @map("is_active")
  sortOrder   Int          @default(0) @map("sort_order")
  createdById String?      @map("created_by_id") @db.Uuid
  updatedById String?      @map("updated_by_id") @db.Uuid
  createdAt   DateTime     @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime     @updatedAt @map("updated_at") @db.Timestamptz(3)

  defaultForBooks Book[]

  @@map("page_templates")
}

// Name/value tags (e.g. system: CompuWeigh, site: Celina). value may be empty.
model Tag {
  id        String   @id @default(uuid(7)) @db.Uuid
  name      String
  value     String   @default("")
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  taggings Tagging[]

  @@unique([name, value])
  @@map("tags")
}

// Exactly one target FK is set (CHECK constraint in SQL).
model Tagging {
  id        String   @id @default(uuid(7)) @db.Uuid
  tagId     String   @map("tag_id") @db.Uuid
  shelfId   String?  @map("shelf_id") @db.Uuid
  bookId    String?  @map("book_id") @db.Uuid
  chapterId String?  @map("chapter_id") @db.Uuid
  pageId    String?  @map("page_id") @db.Uuid
  ticketId  String?  @map("ticket_id") @db.Uuid
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  tag     Tag      @relation(fields: [tagId], references: [id], onDelete: Cascade)
  shelf   Shelf?   @relation(fields: [shelfId], references: [id], onDelete: Cascade)
  book    Book?    @relation(fields: [bookId], references: [id], onDelete: Cascade)
  chapter Chapter? @relation(fields: [chapterId], references: [id], onDelete: Cascade)
  page    Page?    @relation(fields: [pageId], references: [id], onDelete: Cascade)
  ticket  Ticket?  @relation(fields: [ticketId], references: [id], onDelete: Cascade)

  @@index([tagId])
  @@index([pageId])
  @@index([bookId])
  @@index([ticketId])
  @@map("taggings")
}

// Files on disk under FILES_ROOT; storageKey is the relative path. Served only through
// a permission-checked route. Infected or unscanned files are never served.
model Attachment {
  id           String         @id @default(uuid(7)) @db.Uuid
  kind         AttachmentKind
  storageKey   String         @unique @map("storage_key")
  filename     String
  contentType  String         @map("content_type")
  sizeBytes    BigInt         @map("size_bytes")
  sha256       String
  scanStatus   ScanStatus     @default(PENDING) @map("scan_status")
  scanResult   String?        @map("scan_result")
  scannedAt    DateTime?      @map("scanned_at") @db.Timestamptz(3)
  uploadedById String?        @map("uploaded_by_id") @db.Uuid
  pageId       String?        @map("page_id") @db.Uuid
  ticketId     String?        @map("ticket_id") @db.Uuid
  commentId    String?        @map("comment_id") @db.Uuid
  expiresAt    DateTime?      @map("expires_at") @db.Timestamptz(3) // exports
  deletedAt    DateTime?      @map("deleted_at") @db.Timestamptz(3)
  createdAt    DateTime       @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime       @updatedAt @map("updated_at") @db.Timestamptz(3)

  uploadedBy User?          @relation(fields: [uploadedById], references: [id])
  page       Page?          @relation(fields: [pageId], references: [id])
  ticket     Ticket?        @relation(fields: [ticketId], references: [id])
  comment    TicketComment? @relation(fields: [commentId], references: [id])

  @@index([pageId])
  @@index([ticketId])
  @@index([sha256])
  @@map("attachments")
}

// Exactly one target FK is set (CHECK constraint in SQL).
model Favorite {
  id        String   @id @default(uuid(7)) @db.Uuid
  userId    String   @map("user_id") @db.Uuid
  shelfId   String?  @map("shelf_id") @db.Uuid
  bookId    String?  @map("book_id") @db.Uuid
  chapterId String?  @map("chapter_id") @db.Uuid
  pageId    String?  @map("page_id") @db.Uuid
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  user    User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  shelf   Shelf?   @relation(fields: [shelfId], references: [id], onDelete: Cascade)
  book    Book?    @relation(fields: [bookId], references: [id], onDelete: Cascade)
  chapter Chapter? @relation(fields: [chapterId], references: [id], onDelete: Cascade)
  page    Page?    @relation(fields: [pageId], references: [id], onDelete: Cascade)

  @@index([userId])
  @@map("favorites")
}

// Recently viewed (one row per user+page, upserted).
model PageView {
  userId       String   @map("user_id") @db.Uuid
  pageId       String   @map("page_id") @db.Uuid
  viewCount    Int      @default(1) @map("view_count")
  lastViewedAt DateTime @default(now()) @map("last_viewed_at") @db.Timestamptz(3)
  createdAt    DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
  page Page @relation(fields: [pageId], references: [id], onDelete: Cascade)

  @@id([userId, pageId])
  @@index([userId, lastViewedAt])
  @@map("page_views")
}

model PageFeedback {
  id         String   @id @default(uuid(7)) @db.Uuid
  pageId     String   @map("page_id") @db.Uuid
  revisionId String?  @map("revision_id") @db.Uuid
  userId     String   @map("user_id") @db.Uuid
  helpful    Boolean
  comment    String?
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  page     Page          @relation(fields: [pageId], references: [id], onDelete: Cascade)
  revision PageRevision? @relation(fields: [revisionId], references: [id])
  user     User          @relation(fields: [userId], references: [id])

  @@unique([pageId, userId]) // one vote per user per page; changing it updates the row
  @@map("page_feedback")
}

// ─────────────────────────────────────────────── Tickets [P2]

model Ticket {
  id                     String                   @id @default(uuid(7)) @db.Uuid
  type                   TicketType
  number                 Int // from a per-type sequence; shown as INC-001234
  title                  String
  descriptionHtml        String                   @map("description_html")
  descriptionText        String                   @map("description_text")
  status                 TicketStatus
  pendingReason          PendingReason?           @map("pending_reason")
  channel                Channel
  requesterId            String                   @map("requester_id") @db.Uuid
  onBehalfOfId           String?                  @map("on_behalf_of_id") @db.Uuid
  createdById            String?                  @map("created_by_id") @db.Uuid
  divisionId             String?                  @map("division_id") @db.Uuid
  siteId                 String?                  @map("site_id") @db.Uuid
  serviceId              String?                  @map("service_id") @db.Uuid
  categoryId             String?                  @map("category_id") @db.Uuid
  subcategoryId          String?                  @map("subcategory_id") @db.Uuid
  impact                 Level                    @default(LOW)
  impactConfirmed        Boolean                  @default(false) @map("impact_confirmed")
  urgency                Level                    @default(MEDIUM)
  priority               Priority
  seasonalBoost          Boolean                  @default(false) @map("seasonal_boost") // impact raised by a seasonal period
  assignmentGroupId      String?                  @map("assignment_group_id") @db.Uuid
  assigneeId             String?                  @map("assignee_id") @db.Uuid
  responseDueAt          DateTime?                @map("response_due_at") @db.Timestamptz(3)
  resolutionDueAt        DateTime?                @map("resolution_due_at") @db.Timestamptz(3)
  firstRespondedAt       DateTime?                @map("first_responded_at") @db.Timestamptz(3)
  resolvedAt             DateTime?                @map("resolved_at") @db.Timestamptz(3)
  resolvedById           String?                  @map("resolved_by_id") @db.Uuid
  closedAt               DateTime?                @map("closed_at") @db.Timestamptz(3)
  resolutionCode         String?                  @map("resolution_code")
  resolutionNotes        String?                  @map("resolution_notes")
  firstContactResolution Boolean                  @default(false) @map("first_contact_resolution")
  isMajorIncident        Boolean                  @default(false) @map("is_major_incident")
  reopenCount            Int                      @default(0) @map("reopen_count")
  csatScore              Int?                     @map("csat_score") // 1-5
  csatComment            String?                  @map("csat_comment")
  csatAt                 DateTime?                @map("csat_at") @db.Timestamptz(3)
  catalogItemId          String?                  @map("catalog_item_id") @db.Uuid
  formData               Json?                    @map("form_data")
  parentId               String?                  @map("parent_id") @db.Uuid
  mergedIntoId           String?                  @map("merged_into_id") @db.Uuid
  emailConversationId    String?                  @map("email_conversation_id") // Graph conversationId
  alertCount             Int                      @default(0) @map("alert_count") // SolarWinds repeats
  deletedAt              DateTime?                @map("deleted_at") @db.Timestamptz(3)
  deletedById            String?                  @map("deleted_by_id") @db.Uuid
  createdAt              DateTime                 @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt              DateTime                 @updatedAt @map("updated_at") @db.Timestamptz(3)
  // tsv (title A, description C) — trigger-maintained, GIN-indexed
  tsv                    Unsupported("tsvector")?

  requester       User         @relation("TicketRequester", fields: [requesterId], references: [id])
  onBehalfOf      User?        @relation("TicketOnBehalfOf", fields: [onBehalfOfId], references: [id])
  createdBy       User?        @relation("TicketCreator", fields: [createdById], references: [id])
  resolvedBy      User?        @relation("TicketResolver", fields: [resolvedById], references: [id])
  assignee        User?        @relation("TicketAssignee", fields: [assigneeId], references: [id])
  assignmentGroup Group?       @relation(fields: [assignmentGroupId], references: [id])
  division        Division?    @relation(fields: [divisionId], references: [id])
  site            Site?        @relation(fields: [siteId], references: [id])
  service         Service?     @relation(fields: [serviceId], references: [id])
  category        Category?    @relation("TicketCategory", fields: [categoryId], references: [id])
  subcategory     Category?    @relation("TicketSubcategory", fields: [subcategoryId], references: [id])
  catalogItem     CatalogItem? @relation(fields: [catalogItemId], references: [id])
  parent          Ticket?      @relation("TicketParent", fields: [parentId], references: [id])
  children        Ticket[]     @relation("TicketParent")
  mergedInto      Ticket?      @relation("TicketMerge", fields: [mergedIntoId], references: [id])
  mergedFrom      Ticket[]     @relation("TicketMerge")

  comments       TicketComment[]
  linksOut       TicketLink[]        @relation("TicketLinkFrom")
  linksIn        TicketLink[]        @relation("TicketLinkTo")
  pageLinks      TicketPageLink[]
  participants   TicketParticipant[]
  tasks          TicketTask[]
  timeEntries    TimeEntry[]
  approvals      Approval[]
  slas           TicketSla[]
  slaEvents      SlaEvent[]
  attachments    Attachment[]
  taggings       Tagging[]
  changeDetails  ChangeDetails?
  problemDetails ProblemDetails?
  emails         EmailMessage[]
  notifications  Notification[]
  deflection     Deflection[]
  askQuestions   AskQuestion[]
  knowledge      TicketKnowledge?
  aiSuggestions  AiSuggestion[]
  aiCalls        AiCallLog[]
  alerts         SolarWindsAlert[]

  @@unique([type, number])
  @@index([status, assignmentGroupId])
  @@index([assigneeId, status])
  @@index([requesterId])
  @@index([resolutionDueAt])
  @@index([emailConversationId])
  @@index([createdAt])
  @@index([tsv], map: "tickets_tsv_idx", type: Gin)
  @@map("tickets")
}

model TicketComment {
  id              String            @id @default(uuid(7)) @db.Uuid
  ticketId        String            @map("ticket_id") @db.Uuid
  authorId        String?           @map("author_id") @db.Uuid // null for unknown email senders
  authorEmail     String?           @map("author_email")
  visibility      CommentVisibility
  channel         Channel
  bodyHtml        String            @map("body_html") // sanitized
  bodyText        String            @map("body_text")
  isSystem        Boolean           @default(false) @map("is_system") // status changes, alert repeats...
  doNotSendToAi   Boolean           @default(false) @map("do_not_send_to_ai")
  emailMessageId  String?           @unique @map("email_message_id") // RFC 5322 Message-ID
  graphMessageId  String?           @map("graph_message_id")
  splitToTicketId String?           @map("split_to_ticket_id") @db.Uuid
  editedAt        DateTime?         @map("edited_at") @db.Timestamptz(3)
  createdAt       DateTime          @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt       DateTime          @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket      Ticket       @relation(fields: [ticketId], references: [id])
  author      User?        @relation(fields: [authorId], references: [id])
  attachments Attachment[]

  @@index([ticketId, createdAt])
  @@map("ticket_comments")
}

model TicketLink {
  id           String         @id @default(uuid(7)) @db.Uuid
  fromTicketId String         @map("from_ticket_id") @db.Uuid
  toTicketId   String         @map("to_ticket_id") @db.Uuid
  kind         TicketLinkKind
  createdById  String?        @map("created_by_id") @db.Uuid
  createdAt    DateTime       @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime       @updatedAt @map("updated_at") @db.Timestamptz(3)

  from Ticket @relation("TicketLinkFrom", fields: [fromTicketId], references: [id])
  to   Ticket @relation("TicketLinkTo", fields: [toTicketId], references: [id])

  @@unique([fromTicketId, toTicketId, kind])
  @@index([toTicketId])
  @@map("ticket_links")
}

// "cites-KB": tickets <-> pages, shown on both sides. [P2]
model TicketPageLink {
  id          String   @id @default(uuid(7)) @db.Uuid
  ticketId    String   @map("ticket_id") @db.Uuid
  pageId      String   @map("page_id") @db.Uuid
  anchor      String?
  createdById String?  @map("created_by_id") @db.Uuid
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket Ticket @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  page   Page   @relation(fields: [pageId], references: [id], onDelete: Cascade)

  @@unique([ticketId, pageId, anchor])
  @@index([pageId])
  @@map("ticket_page_links")
}

model TicketParticipant {
  id        String          @id @default(uuid(7)) @db.Uuid
  ticketId  String          @map("ticket_id") @db.Uuid
  userId    String?         @map("user_id") @db.Uuid
  email     String? // external CC
  role      ParticipantRole
  createdAt DateTime        @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime        @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket Ticket @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  user   User?  @relation(fields: [userId], references: [id])

  @@index([ticketId])
  @@map("ticket_participants")
}

// Fulfilment checklist items (requests) and implementation tasks (changes).
model TicketTask {
  id                String    @id @default(uuid(7)) @db.Uuid
  ticketId          String    @map("ticket_id") @db.Uuid
  templateId        String?   @map("template_id") @db.Uuid
  title             String
  description       String?
  sortOrder         Int       @default(0) @map("sort_order")
  assigneeId        String?   @map("assignee_id") @db.Uuid
  assignmentGroupId String?   @map("assignment_group_id") @db.Uuid
  dueAt             DateTime? @map("due_at") @db.Timestamptz(3)
  isDone            Boolean   @default(false) @map("is_done")
  doneAt            DateTime? @map("done_at") @db.Timestamptz(3)
  doneById          String?   @map("done_by_id") @db.Uuid
  createdAt         DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket          Ticket               @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  template        CatalogTaskTemplate? @relation(fields: [templateId], references: [id])
  assignee        User?                @relation("TaskAssignee", fields: [assigneeId], references: [id])
  assignmentGroup Group?               @relation(fields: [assignmentGroupId], references: [id])
  doneBy          User?                @relation("TaskDoneBy", fields: [doneById], references: [id])

  @@index([ticketId])
  @@map("ticket_tasks")
}

model TimeEntry {
  id        String   @id @default(uuid(7)) @db.Uuid
  ticketId  String   @map("ticket_id") @db.Uuid
  userId    String   @map("user_id") @db.Uuid
  minutes   Int
  note      String?
  workedOn  DateTime @map("worked_on") @db.Date
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket Ticket @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  user   User   @relation(fields: [userId], references: [id])

  @@index([ticketId])
  @@map("time_entries")
}

model CannedResponse {
  id         String   @id @default(uuid(7)) @db.Uuid
  title      String
  bodyHtml   String   @map("body_html")
  shortcut   String?
  isShared   Boolean  @default(true) @map("is_shared")
  ownerId    String?  @map("owner_id") @db.Uuid
  groupId    String?  @map("group_id") @db.Uuid
  actions    Json? // macro: [{ set: "status", value: "PENDING" }, ...]
  usageCount Int      @default(0) @map("usage_count")
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  owner User?  @relation(fields: [ownerId], references: [id])
  group Group? @relation(fields: [groupId], references: [id])

  @@map("canned_responses")
}

model SavedFilter {
  id        String   @id @default(uuid(7)) @db.Uuid
  name      String
  ownerId   String?  @map("owner_id") @db.Uuid // null = shared queue
  filter    Json // validated by the queue filter zod schema
  sortOrder Int      @default(0) @map("sort_order")
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  owner User? @relation(fields: [ownerId], references: [id], onDelete: Cascade)

  @@map("saved_filters")
}

// ─────────────────────────────────────────────── Service catalog & approvals [P2]

model CatalogItem {
  id             String   @id @default(uuid(7)) @db.Uuid
  slug           String   @unique
  name           String
  description    String?
  icon           String?
  categoryId     String?  @map("category_id") @db.Uuid
  serviceId      String?  @map("service_id") @db.Uuid
  defaultGroupId String?  @map("default_group_id") @db.Uuid
  defaultUrgency Level    @default(MEDIUM) @map("default_urgency")
  isActive       Boolean  @default(true) @map("is_active")
  sortOrder      Int      @default(0) @map("sort_order")
  createdAt      DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  category      Category?             @relation(fields: [categoryId], references: [id])
  service       Service?              @relation(fields: [serviceId], references: [id])
  defaultGroup  Group?                @relation(fields: [defaultGroupId], references: [id])
  fields        FormField[]
  approvalSteps CatalogApprovalStep[]
  taskTemplates CatalogTaskTemplate[]
  tickets       Ticket[]

  @@map("catalog_items")
}

model FormField {
  id            String        @id @default(uuid(7)) @db.Uuid
  catalogItemId String        @map("catalog_item_id") @db.Uuid
  key           String // key in Ticket.formData
  label         String
  type          FormFieldType
  required      Boolean       @default(false)
  helpText      String?       @map("help_text")
  options       Json? // select options
  validation    Json? // min/max/pattern
  showIf        Json?         @map("show_if") // conditional display
  sortOrder     Int           @default(0) @map("sort_order")
  createdAt     DateTime      @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime      @updatedAt @map("updated_at") @db.Timestamptz(3)

  catalogItem CatalogItem @relation(fields: [catalogItemId], references: [id], onDelete: Cascade)

  @@unique([catalogItemId, key])
  @@map("form_fields")
}

// Ordered approval chain for a catalog item (empty = no approval).
model CatalogApprovalStep {
  id            String         @id @default(uuid(7)) @db.Uuid
  catalogItemId String         @map("catalog_item_id") @db.Uuid
  step          Int
  source        ApproverSource
  userId        String?        @map("user_id") @db.Uuid
  groupId       String?        @map("group_id") @db.Uuid
  createdAt     DateTime       @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime       @updatedAt @map("updated_at") @db.Timestamptz(3)

  catalogItem CatalogItem @relation(fields: [catalogItemId], references: [id], onDelete: Cascade)
  user        User?       @relation(fields: [userId], references: [id])
  group       Group?      @relation(fields: [groupId], references: [id])

  @@unique([catalogItemId, step])
  @@map("catalog_approval_steps")
}

model CatalogTaskTemplate {
  id                String   @id @default(uuid(7)) @db.Uuid
  catalogItemId     String   @map("catalog_item_id") @db.Uuid
  title             String
  description       String?
  assignmentGroupId String?  @map("assignment_group_id") @db.Uuid
  condition         Json? // only create when formData matches
  sortOrder         Int      @default(0) @map("sort_order")
  createdAt         DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  catalogItem     CatalogItem  @relation(fields: [catalogItemId], references: [id], onDelete: Cascade)
  assignmentGroup Group?       @relation(fields: [assignmentGroupId], references: [id])
  tasks           TicketTask[]

  @@map("catalog_task_templates")
}

// One row per approver decision needed (requests and changes).
model Approval {
  id            String           @id @default(uuid(7)) @db.Uuid
  ticketId      String           @map("ticket_id") @db.Uuid
  step          Int
  source        ApproverSource
  approverId    String?          @map("approver_id") @db.Uuid // resolved person (manager / named)
  groupId       String?          @map("group_id") @db.Uuid // any member may decide
  status        ApprovalStatus   @default(PENDING)
  decidedById   String?          @map("decided_by_id") @db.Uuid
  decidedAt     DateTime?        @map("decided_at") @db.Timestamptz(3)
  decidedVia    DecisionChannel? @map("decided_via")
  comment       String?
  linkTokenHash String?          @unique @map("link_token_hash") // one-time email approve/reject link
  linkExpiresAt DateTime?        @map("link_expires_at") @db.Timestamptz(3)
  createdAt     DateTime         @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime         @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket    Ticket @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  approver  User?  @relation("ApprovalApprover", fields: [approverId], references: [id])
  decidedBy User?  @relation("ApprovalDecider", fields: [decidedById], references: [id])
  group     Group? @relation(fields: [groupId], references: [id])

  @@index([ticketId, step])
  @@index([approverId, status])
  @@map("approvals")
}

// ─────────────────────────────────────────────── Problems & changes [P4]

model ProblemDetails {
  ticketId         String    @id @map("ticket_id") @db.Uuid
  rootCause        String?   @map("root_cause")
  workaround       String?
  knownErrorPageId String?   @map("known_error_page_id") @db.Uuid
  knownErrorAt     DateTime? @map("known_error_at") @db.Timestamptz(3)
  createdAt        DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt        DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket         Ticket @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  knownErrorPage Page?  @relation(fields: [knownErrorPageId], references: [id])

  @@map("problem_details")
}

model ChangeDetails {
  ticketId           String         @id @map("ticket_id") @db.Uuid
  changeType         ChangeType     @map("change_type")
  standardTemplateId String?        @map("standard_template_id") @db.Uuid
  reason             String
  riskAnswers        Json?          @map("risk_answers")
  riskScore          Int?           @map("risk_score")
  riskLevel          RiskLevel?     @map("risk_level")
  impactDescription  String?        @map("impact_description")
  implementationPlan String?        @map("implementation_plan")
  testPlan           String?        @map("test_plan")
  backoutPlan        String?        @map("backout_plan")
  plannedStart       DateTime?      @map("planned_start") @db.Timestamptz(3)
  plannedEnd         DateTime?      @map("planned_end") @db.Timestamptz(3)
  actualStart        DateTime?      @map("actual_start") @db.Timestamptz(3)
  actualEnd          DateTime?      @map("actual_end") @db.Timestamptz(3)
  outcome            ChangeOutcome?
  pirRequired        Boolean        @default(false) @map("pir_required") // forced true for EMERGENCY
  pirNotes           String?        @map("pir_notes")
  pirCompletedAt     DateTime?      @map("pir_completed_at") @db.Timestamptz(3)
  createdAt          DateTime       @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt          DateTime       @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket           Ticket                  @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  standardTemplate StandardChangeTemplate? @relation(fields: [standardTemplateId], references: [id])
  services         ChangeAffectedService[]
  sites            ChangeAffectedSite[]

  @@index([plannedStart, plannedEnd])
  @@map("change_details")
}

model ChangeAffectedService {
  changeId  String   @map("change_id") @db.Uuid
  serviceId String   @map("service_id") @db.Uuid
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  change  ChangeDetails @relation(fields: [changeId], references: [ticketId], onDelete: Cascade)
  service Service       @relation(fields: [serviceId], references: [id])

  @@id([changeId, serviceId])
  @@map("change_affected_services")
}

model ChangeAffectedSite {
  changeId  String   @map("change_id") @db.Uuid
  siteId    String   @map("site_id") @db.Uuid
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  change ChangeDetails @relation(fields: [changeId], references: [ticketId], onDelete: Cascade)
  site   Site          @relation(fields: [siteId], references: [id])

  @@id([changeId, siteId])
  @@map("change_affected_sites")
}

// Pre-approved Standard changes.
model StandardChangeTemplate {
  id           String    @id @default(uuid(7)) @db.Uuid
  name         String
  description  String?
  defaults     Json // pre-filled ChangeDetails fields and tasks
  isActive     Boolean   @default(true) @map("is_active")
  approvedById String?   @map("approved_by_id") @db.Uuid
  approvedAt   DateTime? @map("approved_at") @db.Timestamptz(3)
  createdAt    DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt    DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  changes ChangeDetails[]

  @@map("standard_change_templates")
}

model BlackoutWindow {
  id        String   @id @default(uuid(7)) @db.Uuid
  name      String // e.g. "Fall harvest"
  startsAt  DateTime @map("starts_at") @db.Timestamptz(3)
  endsAt    DateTime @map("ends_at") @db.Timestamptz(3)
  blocking  Boolean  @default(false) // false = warn only
  reason    String?
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  services BlackoutWindowService[] // empty = all services

  @@index([startsAt, endsAt])
  @@map("blackout_windows")
}

model BlackoutWindowService {
  blackoutId String   @map("blackout_id") @db.Uuid
  serviceId  String   @map("service_id") @db.Uuid
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  blackout BlackoutWindow @relation(fields: [blackoutId], references: [id], onDelete: Cascade)
  service  Service        @relation(fields: [serviceId], references: [id], onDelete: Cascade)

  @@id([blackoutId, serviceId])
  @@map("blackout_window_services")
}

// ─────────────────────────────────────────────── Priority, SLAs & calendars [P2]

model PriorityRule {
  impact    Level
  urgency   Level
  priority  Priority
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  @@id([impact, urgency])
  @@map("priority_rules")
}

model SlaPolicy {
  id                String       @id @default(uuid(7)) @db.Uuid
  name              String
  priority          Priority
  ticketTypes       TicketType[] @map("ticket_types")
  responseMinutes   Int          @map("response_minutes")
  resolutionMinutes Int?         @map("resolution_minutes") // null = best effort
  calendarId        String       @map("calendar_id") @db.Uuid
  warnAtPercent     Int          @default(75) @map("warn_at_percent")
  isActive          Boolean      @default(true) @map("is_active")
  createdAt         DateTime     @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime     @updatedAt @map("updated_at") @db.Timestamptz(3)

  calendar Calendar    @relation(fields: [calendarId], references: [id])
  clocks   TicketSla[]

  @@map("sla_policies")
}

model Calendar {
  id          String   @id @default(uuid(7)) @db.Uuid
  name        String   @unique // "Business hours", "24x7", "Harvest extended"
  timezone    String   @default("America/New_York")
  is24x7      Boolean  @default(false) @map("is_24x7")
  description String?
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  hours           CalendarHours[]
  holidays        CalendarHoliday[]
  slaPolicies     SlaPolicy[]
  sites           Site[]
  seasonalPeriods SeasonalPeriod[]

  @@map("calendars")
}

model CalendarHours {
  id          String   @id @default(uuid(7)) @db.Uuid
  calendarId  String   @map("calendar_id") @db.Uuid
  weekday     Int // 0 = Sunday
  startMinute Int      @map("start_minute") // minutes after local midnight
  endMinute   Int      @map("end_minute")
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  calendar Calendar @relation(fields: [calendarId], references: [id], onDelete: Cascade)

  @@index([calendarId, weekday])
  @@map("calendar_hours")
}

model CalendarHoliday {
  id         String   @id @default(uuid(7)) @db.Uuid
  calendarId String   @map("calendar_id") @db.Uuid
  date       DateTime @db.Date
  name       String
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  calendar Calendar @relation(fields: [calendarId], references: [id], onDelete: Cascade)

  @@unique([calendarId, date])
  @@map("calendar_holidays")
}

// e.g. harvest: swap in an extended-hours calendar and raise impact for
// harvest-critical/site-system services at sites in the listed divisions.
model SeasonalPeriod {
  id                 String   @id @default(uuid(7)) @db.Uuid
  name               String
  startsOn           DateTime @map("starts_on") @db.Date
  endsOn             DateTime @map("ends_on") @db.Date
  overrideCalendarId String?  @map("override_calendar_id") @db.Uuid
  raiseImpactTo      Level?   @map("raise_impact_to")
  createdAt          DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  overrideCalendar Calendar?                @relation(fields: [overrideCalendarId], references: [id])
  divisions        SeasonalPeriodDivision[]

  @@map("seasonal_periods")
}

model SeasonalPeriodDivision {
  periodId   String   @map("period_id") @db.Uuid
  divisionId String   @map("division_id") @db.Uuid
  createdAt  DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  period   SeasonalPeriod @relation(fields: [periodId], references: [id], onDelete: Cascade)
  division Division       @relation(fields: [divisionId], references: [id], onDelete: Cascade)

  @@id([periodId, divisionId])
  @@map("seasonal_period_divisions")
}

// Live SLA clock per ticket per target.
model TicketSla {
  id            String    @id @default(uuid(7)) @db.Uuid
  ticketId      String    @map("ticket_id") @db.Uuid
  kind          SlaKind
  policyId      String    @map("policy_id") @db.Uuid
  startedAt     DateTime  @map("started_at") @db.Timestamptz(3)
  dueAt         DateTime? @map("due_at") @db.Timestamptz(3) // null while paused or best effort
  pausedAt      DateTime? @map("paused_at") @db.Timestamptz(3)
  pausedSeconds Int       @default(0) @map("paused_seconds") // business seconds spent paused
  warnedAt      DateTime? @map("warned_at") @db.Timestamptz(3)
  breachedAt    DateTime? @map("breached_at") @db.Timestamptz(3)
  metAt         DateTime? @map("met_at") @db.Timestamptz(3)
  createdAt     DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket Ticket    @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  policy SlaPolicy @relation(fields: [policyId], references: [id])

  @@unique([ticketId, kind])
  @@index([dueAt])
  @@map("ticket_slas")
}

model SlaEvent {
  id         String       @id @default(uuid(7)) @db.Uuid
  ticketId   String       @map("ticket_id") @db.Uuid
  kind       SlaKind
  event      SlaEventKind
  occurredAt DateTime     @default(now()) @map("occurred_at") @db.Timestamptz(3)
  dueAt      DateTime?    @map("due_at") @db.Timestamptz(3)
  details    Json?
  createdAt  DateTime     @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime     @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket Ticket @relation(fields: [ticketId], references: [id], onDelete: Cascade)

  @@index([ticketId, occurredAt])
  @@map("sla_events")
}

// ─────────────────────────────────────────────── Notifications & channels [P2/P4]

model Notification {
  id        String    @id @default(uuid(7)) @db.Uuid
  userId    String    @map("user_id") @db.Uuid
  event     String // "ticket.assigned", "page.review_requested"...
  title     String
  body      String?
  link      String?
  ticketId  String?   @map("ticket_id") @db.Uuid
  readAt    DateTime? @map("read_at") @db.Timestamptz(3)
  createdAt DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  user   User    @relation(fields: [userId], references: [id], onDelete: Cascade)
  ticket Ticket? @relation(fields: [ticketId], references: [id], onDelete: Cascade)

  @@index([userId, readAt])
  @@map("notifications")
}

model NotificationPreference {
  userId    String              @map("user_id") @db.Uuid
  event     String
  channel   NotificationChannel
  enabled   Boolean
  createdAt DateTime            @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt DateTime            @updatedAt @map("updated_at") @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@id([userId, event, channel])
  @@map("notification_preferences")
}

// Every mail the poller sees or the app sends: threading, loop prevention, review queue.
model EmailMessage {
  id                String         @id @default(uuid(7)) @db.Uuid
  direction         EmailDirection
  status            EmailStatus
  graphMessageId    String?        @unique @map("graph_message_id")
  internetMessageId String?        @map("internet_message_id")
  inReplyTo         String?        @map("in_reply_to")
  references        String?
  conversationId    String?        @map("conversation_id")
  fromAddress       String         @map("from_address")
  toAddresses       String[]       @map("to_addresses")
  ccAddresses       String[]       @map("cc_addresses")
  subject           String
  receivedAt        DateTime?      @map("received_at") @db.Timestamptz(3)
  ticketId          String?        @map("ticket_id") @db.Uuid
  commentId         String?        @map("comment_id") @db.Uuid
  reason            String? // why ignored / sent to review
  headers           Json?
  createdAt         DateTime       @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime       @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket Ticket? @relation(fields: [ticketId], references: [id])

  @@index([internetMessageId])
  @@index([conversationId])
  @@index([status, createdAt])
  @@map("email_messages")
}

// Bot Framework conversation references for proactive messages. [P4]
model TeamsConversationRef {
  id             String    @id @default(uuid(7)) @db.Uuid
  userId         String?   @map("user_id") @db.Uuid // personal chat
  channelKey     String?   @unique @map("channel_key") // team/channel for P1/P2 posts
  conversationId String    @map("conversation_id")
  reference      Json
  lastUsedAt     DateTime? @map("last_used_at") @db.Timestamptz(3)
  createdAt      DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  user  User?       @relation(fields: [userId], references: [id], onDelete: Cascade)
  cards TeamsCard[]

  @@index([userId])
  @@map("teams_conversation_refs")
}

// A card IT Hub posted in Teams and may update later (§13.2). [P4]
model TeamsCard {
  id             String        @id @default(uuid(7)) @db.Uuid
  kind           TeamsCardKind
  conversationId String        @map("conversation_id") @db.Uuid // the teams_conversation_refs row it was sent to
  activityId     String        @map("activity_id") // Teams' ID for the message, to update it
  ticketId       String?       @map("ticket_id") @db.Uuid
  approvalId     String?       @map("approval_id") @db.Uuid
  createdAt      DateTime      @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime      @updatedAt @map("updated_at") @db.Timestamptz(3)

  conversation TeamsConversationRef @relation(fields: [conversationId], references: [id], onDelete: Cascade)
  ticket       Ticket?              @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  approval     Approval?            @relation(fields: [approvalId], references: [id], onDelete: Cascade)

  @@index([ticketId])
  @@index([approvalId])
  @@index([conversationId])
  @@map("teams_cards")
}

// Portal "Describe your problem" outcomes (deflection metric).
model Deflection {
  id             String            @id @default(uuid(7)) @db.Uuid
  userId         String            @map("user_id") @db.Uuid
  query          String
  outcome        DeflectionOutcome
  solvedByPageId String?           @map("solved_by_page_id") @db.Uuid
  askQuestionId  String?           @map("ask_question_id") @db.Uuid
  ticketId       String?           @map("ticket_id") @db.Uuid
  createdAt      DateTime          @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime          @updatedAt @map("updated_at") @db.Timestamptz(3)

  user         User         @relation(fields: [userId], references: [id])
  solvedByPage Page?        @relation(fields: [solvedByPageId], references: [id])
  askQuestion  AskQuestion? @relation(fields: [askQuestionId], references: [id])
  ticket       Ticket?      @relation(fields: [ticketId], references: [id])

  @@index([createdAt])
  @@map("deflections")
}

// ─────────────────────────────────────────────── AI [P3]

// Retrieval chunks of published, NON-sensitive pages (300-800 tokens, split at headings).
// Vector: vec.doc_chunk_embeddings(chunk_id -> id, model, embedding vector(1024)), HNSW.
model DocChunk {
  id             String                   @id @default(uuid(7)) @db.Uuid
  pageId         String                   @map("page_id") @db.Uuid
  revisionId     String                   @map("revision_id") @db.Uuid
  anchor         String // first block anchor (citation target)
  anchors        String[] // all block anchors covered
  headingPath    String                   @map("heading_path")
  contextPrefix  String                   @map("context_prefix") // "Shelf > Book > Chapter > Page > Heading [tags]"
  text           String
  tokenCount     Int                      @map("token_count")
  contentHash    String                   @map("content_hash") // re-embed only when changed
  embeddingModel String?                  @map("embedding_model")
  embeddedAt     DateTime?                @map("embedded_at") @db.Timestamptz(3)
  createdAt      DateTime                 @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime                 @updatedAt @map("updated_at") @db.Timestamptz(3)
  tsv            Unsupported("tsvector")?

  page     Page         @relation(fields: [pageId], references: [id], onDelete: Cascade)
  revision PageRevision @relation(fields: [revisionId], references: [id], onDelete: Cascade)

  @@index([pageId])
  @@index([contentHash])
  @@index([tsv], map: "doc_chunks_tsv_idx", type: Gin)
  @@map("doc_chunks")
}

// Second corpus: resolved/closed tickets, indexed on close.
// Vector: vec.ticket_embeddings(ticket_id -> ticket_id, model, embedding vector(1024)), HNSW.
model TicketKnowledge {
  ticketId       String                   @id @map("ticket_id") @db.Uuid
  summary        String // AI summary of the problem
  resolution     String
  text           String // what was embedded
  contentHash    String                   @map("content_hash")
  embeddingModel String?                  @map("embedding_model")
  embeddedAt     DateTime?                @map("embedded_at") @db.Timestamptz(3)
  createdAt      DateTime                 @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt      DateTime                 @updatedAt @map("updated_at") @db.Timestamptz(3)
  tsv            Unsupported("tsvector")?

  ticket Ticket @relation(fields: [ticketId], references: [id], onDelete: Cascade)

  @@index([tsv], map: "ticket_knowledge_tsv_idx", type: Gin)
  @@map("ticket_knowledge")
}

// "Ask the docs" questions and answers; low-confidence ones feed the Doc gaps report.
model AskQuestion {
  id            String    @id @default(uuid(7)) @db.Uuid
  userId        String    @map("user_id") @db.Uuid
  question      String
  answer        String?
  citations     Json? // [{ n, pageId, anchor, chunkId }]
  lowConfidence Boolean   @default(false) @map("low_confidence")
  feedback      Feedback?
  ticketId      String?   @map("ticket_id") @db.Uuid // "Still need help?"
  aiCallId      String?   @map("ai_call_id") @db.Uuid
  createdAt     DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  user        User         @relation(fields: [userId], references: [id])
  ticket      Ticket?      @relation(fields: [ticketId], references: [id])
  aiCall      AiCallLog?   @relation(fields: [aiCallId], references: [id])
  deflections Deflection[]

  @@index([lowConfidence, createdAt])
  @@map("ask_questions")
}

model AiSuggestion {
  id         String           @id @default(uuid(7)) @db.Uuid
  feature    AiFeature
  ticketId   String?          @map("ticket_id") @db.Uuid
  pageId     String?          @map("page_id") @db.Uuid
  model      String
  output     Json // typed per feature by zod
  sources    Json? // [{ kind: "chunk"|"ticket", id, pageId, anchor }]
  confidence Json? // per-field scores for triage
  agentNotes String?          @map("agent_notes") // "Re-run with my notes"
  status     SuggestionStatus @default(PENDING)
  actedById  String?          @map("acted_by_id") @db.Uuid
  actedAt    DateTime?        @map("acted_at") @db.Timestamptz(3)
  feedback   Feedback?
  aiCallId   String?          @map("ai_call_id") @db.Uuid
  createdAt  DateTime         @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt  DateTime         @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket  Ticket?    @relation(fields: [ticketId], references: [id], onDelete: Cascade)
  page    Page?      @relation(fields: [pageId], references: [id], onDelete: Cascade)
  actedBy User?      @relation("SuggestionActor", fields: [actedById], references: [id])
  aiCall  AiCallLog? @relation(fields: [aiCallId], references: [id])

  @@index([ticketId, feature])
  @@map("ai_suggestions")
}

// Every AI provider call. Stores IDs of what was sent (sourceRefs), never prompt text;
// the Phase 3 test asserts no Sensitive page ever appears here.
model AiCallLog {
  id               String       @id @default(uuid(7)) @db.Uuid
  feature          AiFeature
  provider         AiProvider
  model            String
  userId           String?      @map("user_id") @db.Uuid
  ticketId         String?      @map("ticket_id") @db.Uuid
  pageId           String?      @map("page_id") @db.Uuid
  sourceRefs       Json?        @map("source_refs")
  inputTokens      Int          @default(0) @map("input_tokens")
  outputTokens     Int          @default(0) @map("output_tokens")
  cacheReadTokens  Int          @default(0) @map("cache_read_tokens")
  cacheWriteTokens Int          @default(0) @map("cache_write_tokens")
  costUsd          Decimal      @default(0) @map("cost_usd") @db.Decimal(12, 6)
  latencyMs        Int          @map("latency_ms")
  status           AiCallStatus
  stopReason       String?      @map("stop_reason")
  errorCode        String?      @map("error_code")
  requestId        String?      @map("request_id")
  createdAt        DateTime     @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt        DateTime     @updatedAt @map("updated_at") @db.Timestamptz(3)

  user        User?          @relation(fields: [userId], references: [id])
  ticket      Ticket?        @relation(fields: [ticketId], references: [id])
  page        Page?          @relation(fields: [pageId], references: [id])
  suggestions AiSuggestion[]
  questions   AskQuestion[]

  @@index([createdAt])
  @@index([feature, createdAt])
  @@map("ai_call_logs")
}

// ─────────────────────────────────────────────── Integrations [P5]

// One open incident per SolarWinds node + alert definition (partial unique index on ACTIVE).
model SolarWindsAlert {
  id            String     @id @default(uuid(7)) @db.Uuid
  nodeId        String     @map("node_id")
  alertId       String     @map("alert_id") // alert definition id
  alertObjectId String?    @map("alert_object_id")
  nodeName      String     @map("node_name")
  alertName     String     @map("alert_name")
  state         AlertState @default(ACTIVE)
  count         Int        @default(1)
  ticketId      String     @map("ticket_id") @db.Uuid
  siteId        String?    @map("site_id") @db.Uuid
  serviceId     String?    @map("service_id") @db.Uuid
  correlationId String?    @map("correlation_id") // from the AI alerting tool
  firstSeenAt   DateTime   @default(now()) @map("first_seen_at") @db.Timestamptz(3)
  lastSeenAt    DateTime   @default(now()) @map("last_seen_at") @db.Timestamptz(3)
  resetAt       DateTime?  @map("reset_at") @db.Timestamptz(3)
  lastPayload   Json       @map("last_payload")
  createdAt     DateTime   @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime   @updatedAt @map("updated_at") @db.Timestamptz(3)

  ticket  Ticket   @relation(fields: [ticketId], references: [id])
  site    Site?    @relation(fields: [siteId], references: [id])
  service Service? @relation(fields: [serviceId], references: [id])

  @@index([nodeId, alertId, state])
  @@map("solarwinds_alerts")
}

model Webhook {
  id              String   @id @default(uuid(7)) @db.Uuid
  name            String
  url             String
  events          String[] // "ticket.created", "ticket.updated", "ticket.resolved", "change.approved", "page.published"
  secretEncrypted String   @map("secret_encrypted") // AES-256-GCM with the app key; used for HMAC
  isActive        Boolean  @default(true) @map("is_active")
  createdById     String?  @map("created_by_id") @db.Uuid
  createdAt       DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt       DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  deliveries WebhookDelivery[]

  @@map("webhooks")
}

model WebhookDelivery {
  id            String    @id @default(uuid(7)) @db.Uuid
  webhookId     String    @map("webhook_id") @db.Uuid
  event         String
  payload       Json
  status        JobStatus @default(QUEUED)
  attempts      Int       @default(0)
  responseCode  Int?      @map("response_code")
  lastError     String?   @map("last_error")
  nextAttemptAt DateTime? @map("next_attempt_at") @db.Timestamptz(3)
  deliveredAt   DateTime? @map("delivered_at") @db.Timestamptz(3)
  createdAt     DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)

  webhook Webhook @relation(fields: [webhookId], references: [id], onDelete: Cascade)

  @@index([webhookId, createdAt])
  @@map("webhook_deliveries")
}
```

**How the schema grows by phase:**

- Phase 1's `prisma/schema.prisma` holds only the `[P1]` models:
  - identity and access
  - platform
  - divisions and sites
  - documentation
- Relation fields that point at later-phase models are added with those models. Examples:
  - `Page.ticketCitations` arrives in Phase 2.
  - `Tagging.ticketId` and `Attachment.ticketId` arrive in Phase 2.
  - `Site.calendarId` arrives in Phase 2.
  - `Page.chunks` arrives in Phase 3.
- Each phase then adds its models in its own migration.

## 7. Phase 1 checklist

Each item is done when its tests pass. The phase is done when every item is checked, `docker compose up` is healthy, and every acceptance criterion in section 8 has been verified.

### 7.1 Scaffold and tooling
- [x] Next.js 16 app, TypeScript strict, Tailwind 4 + shadcn/ui, ESLint + Prettier, pnpm pinned with corepack, `.nvmrc` (Node 24)
- [x] Prisma 7 + `@prisma/adapter-pg`. P1 migration plus hand-written SQL: extensions, triggers, CHECK constraints, partial indexes
- [x] `scripts/check-drift.sh`: CI fails if `prisma migrate diff` against a migrated database isn't empty
- [x] `server/` plumbing: logger (pino JSON + request id), settings service (a zod schema per key), crypto (AES-256-GCM with the app key), `mutate()` and `audit()`, the `apiRoute()` wrapper (problem+json errors), OpenAPI at `/api/v1/openapi.json`
- [x] `.env.example` with every setting documented. Secrets are read from `/run/secrets/*`, with env fallbacks for dev only.
- [x] GitHub Actions CI: install, lint, typecheck, unit tests, drift check, build, Playwright against the Compose dev stack

### 7.2 Containers and operations
- [x] `app.Dockerfile` (targets `web`, `worker`, `migrate`; non-root; standalone Next output) and the Caddy image with the Cloudflare DNS plugin. The backup image moved to §7.12.
- [x] `compose.yaml` with health checks, `depends_on: service_completed_successfully` for `migrate`, internal network, Docker secrets and bind mounts under `/srv/ithub`. `compose.dev.yaml` adds the dev profile.
- [x] `/api/health` (liveness) and `/api/health/deep` (DB, Redis, ClamAV, Gotenberg, disk space, age of the last backup, failed jobs)
- [x] Worker: BullMQ queues and schedulers, graceful shutdown, retry with backoff, dead-letter visibility
- [ ] Admin → Jobs page: queue counts, failed jobs with error, retry or remove, and the last run of each scheduled job. **Moved to §7.4**, because it needs sign-in and `can()`.
- [x] `docs/deploy/install.md`: VM sizing, LUKS on the data disk (TPM2 unlock via `systemd-cryptenroll`, plus a recovery passphrase), Docker install, FortiGate outbound allowlist, Cloudflare token scope, secrets, first start, creating break-glass
- [x] `docs/ops/upgrade.md`: upgrade and rollback. The upgrade script takes a pre-upgrade dump.

### 7.3 Sign-in and users
- [x] Better Auth with the Entra OIDC config. Checks `tid` and `acct`, maps `roles`, upserts the user, records `last_login_at`.
- [x] Sign-in page: "Sign in with Microsoft", plus a break-glass link that's visible only when it's enabled and the client IP is allowed
- [x] Break-glass: password (scrypt, Better Auth's default) + TOTP, IP allowlist, `scripts/breakglass.ts` (create, rotate, disable), audit events and a `warn` log on every attempt
- [x] Graph client + nightly `entra-sync` job (profile, manager, office location → site, registered group members). It's off until Graph credentials are configured, and the sync is exercised in tests against a fake Graph.
- [x] Admin → Users (read-only profile, roles, groups, last sign-in) and Admin → Groups (register an Entra group by Object ID, with its name looked up in Graph when configured; view members, last sync, "Sync directory now"). A Graph name-search picker is a later nicety; the service function exists.
- [x] `docs/deploy/entra-app-registration.md`: single-tenant app, redirect URI, the four app roles, the `acct` optional claim, the Graph application permissions to grant, and assigning roles to security groups
- [x] Dev OIDC stand-in with seeded test users for each role and one in a restricted group

### 7.4 Permissions and audit
- [x] `can()` + the role matrix + the resolver for overrides, inheritance and the any-shelf rule, plus the `resolved_permissions` maintenance (subtree recompute, nightly full check)
- [x] Unit tests cover:
  - every inheritance case
  - a book on two shelves
  - group overrides
  - Requester and Employee Help
  - a user with several roles
  - moves between books
- [ ] A Permissions tab on every shelf, book, chapter and page (the editor component and its service are built and tested; it is **mounted with the entity screens in §7.5**): list and edit grants (role or group × view, create, update, delete). Shows where the effective permission comes from ("inherited from shelf Network"), with a "who can see this" preview.
- [x] Admin → Role defaults editor (docs view, create, update, delete per role)
- [x] Admin → Audit log: filters (actor, action, entity, date), entry detail with the before/after diff, CSV export; nightly purge of events older than one year
- [x] Admin → Jobs page (moved here from §7.2): queue counts, failed jobs with retry/remove, scheduled jobs with next run and "Run now"
- [x] Nightly `verify-permissions` job: compares stored permissions with a full recompute, repairs and audits any drift

### 7.5 Content structure and navigation
- [x] CRUD for shelves, books, chapters and pages; a book on several shelves; slugs with history-safe renames (old slug redirects within the app)
- [x] Seed shelves: Infrastructure, Network, Applications, Security, Runbooks & DR, Vendors & Contracts, Employee Help (Requester view)
- [x] Home page: recently updated, recently viewed, favorites
- [x] Home page: my drafts and reviews; review queue count in the header for Knowledge Managers (done with §7.7)
- [x] Book page with the left sidebar tree; page view with breadcrumbs and the right sidebar TOC built from headings
- [x] Copy-link icon on hovered headings and paragraphs that scrolls to and highlights the target (done with the renderer in §7.6)
- [x] Drag-and-drop sorting within a book (keyboard and arrow buttons too); pages move between chapters by indenting. Books on a shelf are chosen and ordered on the shelf's Edit screen. Moving pages and chapters **across books** uses Move (page) and Edit → Move (chapter) instead of a multi-book drag view; permissions are recomputed and old URLs redirect.
- [x] Favorites (shelf, book, chapter, page) and recently viewed
- [x] Recycle bin: soft delete with cascade to children, Admin restore, purge after 30 days

### 7.6 Editor
- [x] Tiptap WYSIWYG covering:
  - headings, lists and tables
  - code blocks with highlighting
  - callouts (info, warning, danger) and checklists
  - collapsible sections and Mermaid
  - links, including an internal page and anchor picker
  - images (paste or drag to upload) and attachments (drag and drop): **with file storage in §7.8**
  - includes
- [x] Markdown mode with live preview; round-trip tests for every node type. Callouts and includes use `:::callout {variant="…"}` / `:::include {pageId="…" anchor="…"}`, Mermaid is a ```` ```mermaid ```` code block, and anchors are kept by matching blocks to the previous version instead of `{#id}` markers
- [x] Stable block ids on every heading and paragraph-level block; kept on edit, paste and import
- [x] Server-side render: JSON → sanitized HTML, plain text and the block list (shared by revisions, search and export)
- [x] Autosave to `page_drafts` every 10 seconds, with a "you have unsaved changes from …" restore prompt
- [x] Concurrent editing warning (Redis heartbeat)
- [x] Page templates: the five built-ins seeded; Knowledge Manager template management; "New page from template"; a default template per book
- [x] Page includes: an insert dialog (page + section picker), rendering with permission placeholders, a depth limit of 3, cycle detection, and re-rendering the including pages when the source page publishes

### 7.7 Revisions and review
- [x] Save, Submit and Publish behave per the table in section 5.3; one open review per page; supersede rules
- [x] Review queue for Knowledge Managers: diff against the live version, approve, or reject with a comment
- [x] Revision history list (version, author, time, summary, state)
- [x] Side-by-side diff of any two revisions (aligned by anchor, word-level inside blocks)
- [x] Restore creates a new revision, following the same review rules
- [x] Publishing rebuilds `page_blocks` and `page_links` in the same transaction

### 7.8 Page metadata
- [x] Name/value tags on shelves, books, chapters and pages: autocomplete, tag browser (names → values → items), tag filters
  - Tags match case-insensitively; the browser, suggestions and item lists only show tags on things the viewer can see. Search filters by tag come with §7.9.
- [x] Page owner and review date; a stale-docs report (past due, due within 30 days, grouped by owner) with CSV export. Reminder emails come in Phase 2.
  - The page's author is its first owner; owners must be IT staff (roles holding `docs.staleReport`). Pages without a review date can be included with a toggle.
- [x] Status badges (Draft, In review, Published, "Edit in review")
- [x] Sensitive flag with the rules from section 5.2, and a visible banner on Sensitive pages
- [x] "Was this helpful?" (yes or no, with an optional comment) and a feedback report
- [x] Attachments: upload limits, ClamAV scan with `PENDING`/`CLEAN`/`INFECTED` states, quarantine, the permission-checked download route
  - Images pasted or dropped into the editor upload to the page, wait for the scan, then insert; other files insert as links and are listed under Attachments.
  - Every scan outcome is audited. A `files.rescanPending` job (every 10 minutes) re-queues uploads whose scan job was lost.
  - E2E runs the real worker against `tests/fake-clamd.mjs`, which flags the EICAR marker.

### 7.9 Search
- [x] `page_blocks` and title indexing; a query builder with permission filtering; ranking; `ts_headline` snippets
  - Angle brackets are indexed as spaces (`search_text()`), so placeholders like `<hostname>` are searchable and show in snippets.
  - Snippets come back as text segments with hit flags and render as React text, never as HTML.
- [x] Quick search (Ctrl+K) and a results page with filters (shelf, book, tag, type, updated after); results link to `#anchor`
  - Filters can also be typed inline: `type:page`, `book:<slug>`, `shelf:<slug>`, `tag:name=value`, `after:2026-01-31`. Tag filters match the item or its chapter/book. Also served as `GET /api/v1/search` (scope `docs:read`).
- [x] Unit tests for the query builder, plus tests that a restricted page never appears for an unpermitted principal
- [x] `scripts/seed-perf.ts` (2,000 pages) and `scripts/bench-search.ts` (pass/fail at a p95 of 300 ms)
  - Local result: p95 49 ms (Agent) and 22 ms (group-restricted Requester) over 200 queries; every page result links to a paragraph. CI runs both in a separate `search-bench` job.

### 7.10 Export and print
- [x] Page, chapter and book export to Markdown (a zip with images for chapters and books), self-contained HTML (inlined images and styles) and PDF (through Gotenberg; book exports run as a worker job and give a download link)
  - Page and chapter exports download straight away (`/api/export/{page|chapter}/{id}?format=md|html|pdf`). Book exports (any format) are an `ExportJob` the worker builds as the requester; the file is an `EXPORT` attachment only they can download, for 7 days ("My exports").
  - Links between exported pages stay inside the export (anchors in HTML, relative paths in the zip); other app links become absolute URLs. Sensitive pages are marked, and every export is audited (`docs.export`, listing Sensitive page ids).
- [x] Print stylesheet (no sidebars; callouts and code readable in black and white)
- [x] Exports apply the same permission filter (restricted pages and includes are left out of book exports)
- Also: the recycle-bin purge (decision 12d) is now scheduled daily, and files of attachments deleted more than 30 days ago (including expired exports and pages purged from the recycle bin) are removed from disk.

### 7.11 BookStack import
- [x] API client with token auth, paging and rate limiting; feature detection for pre-v23 endpoints
- [x] HTML/Markdown → ProseMirror converter (callouts, details, code, tables, `bkmrk` anchors, includes, images); unit tests built from real BookStack HTML samples
  - Samples in `src/features/integrations/bookstack/fixtures` come from the v22.11 fixture. Includes: see decision 21.
- [x] Hierarchy, tags and attachments; link rewriting pass; `external_refs` so a re-run updates instead of duplicating; dry run; import report
  - Page shells are created first, so every link and include resolves in one conversion pass. Link attachments become a "Linked files" list on the page. BookStack's order is applied per book. Items deleted in BookStack are reported, never deleted.
- [x] Admin → Imports page (start, progress, report) and the `pnpm import:bookstack` command
  - The API token is stored encrypted on the job (`import_jobs.credentials_enc`) only while it runs; the CLI keeps it in memory.
- [x] Test fixture: a pre-v23 BookStack container seeded with these, plus an end-to-end import test:
  - 2 shelves, 3 books and chapters
  - a Markdown page and a WYSIWYG page
  - images and attachments
  - cross-page links and anchor links
  - an include, tags and callouts
  - `docker/test/bookstack` (BookStack v22.11.1 + MariaDB; `seed.mjs` creates the API token and content). `import.db.test.ts` checks the tree, every image and every internal link and anchor, and that a re-run creates no duplicates; `bookstack-import.spec.ts` drives Admin → Imports through the worker. CI runs both in the `bookstack-import` job.

### 7.12 Backups
- [x] Postgres WAL archiving settings; the backup container (base, dump, files, prune, status)
  - `backup` service (Postgres image + `docker/backup/backup.sh`): nightly at `BACKUP_AT`, or `docker compose run --rm backup once`. Steps write `.partial` names and rename when complete; status goes to `system_state` (`backup.last_run`, `backup.last_success`). `docker/postgres/pg_hba.conf` allows replication for `pg_basebackup`.
  - File snapshots are hard-linked copies (unchanged files share disk); WAL older than the oldest kept base backup is removed with `pg_archivecleanup`.
- [x] `docs/ops/backup.md`, `docs/ops/restore.md` (logical restore and point-in-time restore) and a restore checklist
- [x] A restore rehearsal in the dev stack: restore last night's dump and a point-in-time copy into scratch containers, then compare row counts and file checksums
  - `scripts/restore-rehearsal.sh`, run against the Compose stack loaded with the demo seed.

### 7.13 Seed and tests
- [x] `pnpm db:seed` loads the demo data:
  - divisions and placeholder sites
  - the 7 shelves, about 12 books and about 60 realistic pages (runbooks, how-tos, vendor profiles, system overviews, known errors)
  - tags, templates, role defaults and dev users
  - 13 books and 61 pages, plus owners and review dates (some overdue), two Sensitive pages, a book restricted to the IT-Security group, an include, an image and a file, feedback, and an edit waiting for review. `scripts/seed.db.test.ts` checks it. In a container stack (dev or test only; containers run with `NODE_ENV=production`): `docker compose run --rm worker node dist/scripts/seed.mjs --force`.
- [x] Vitest: authz, revision state machine, renderers and Markdown round-trip, sanitizer, BookStack converter, search query builder, audit enforcement
- [x] Playwright flows:
  - sign-in as each role
  - shelf visibility
  - create page from template
  - Agent edit → review → KM approve
  - diff and restore
  - search to a paragraph link
  - include
  - attachment scan
  - export
  - BookStack import
  - `tests/e2e/acceptance.spec.ts` covers criterion 1 with a group-restricted shelf (Agent, Requester and an IT-Security member).

### 7.14 First-run setup wizard (owner request, decision 24)

- [x] `stored_secrets` (encrypted with the app key; Docker secret file wins) and `server/entra.ts`: the Microsoft sign-in settings in effect, from `.env` or the wizard. Better Auth, the Graph client and the health check use them; the auth instance rebuilds when they change.
- [x] `/setup/[step]`: welcome, Microsoft sign-in (registration steps, save and check with Microsoft, live test sign-in), sites (immediate office-location mapping, unmatched locations from Entra), settings and alerts, BookStack import, finish (summary, optional break-glass off).
- [x] Admin → Microsoft sign-in, Sites, Settings: the same forms after setup. Admins are redirected to the wizard until it's finished; the demo and e2e seeds mark it finished.
- [x] Tests: `entra-setup.db.test.ts` (Microsoft's error cases), `setup.db.test.ts`, `stored-secrets.db.test.ts`, `tests/e2e/setup-wizard.spec.ts`.

### 7.15 Settings in the browser (owner request, decision 25)

- [x] The installer asks nothing; it prints `http://<server>/`.
- [x] `/welcome`: the first visitor creates the break-glass admin (password, authenticator QR, backup codes), allowed from their address; open until an admin has signed in. The demo and e2e seeds mark their installs taken.
- [x] Address and HTTPS (wizard step and Admin page): settings `site.*`, a stored certificate and key; `features/admin/caddyfile.ts` renders Caddy's config, written to `data/caddy-config` (Caddy `--watch`), also at startup (`instrumentation.ts`). Plain HTTP by IP until setup is finished. HTTPS check from inside the network.
- [x] The address the app uses (`server/site.ts`): auth base URL and trusted origins, the CSRF origin check, links in exports and CSV, OpenAPI. APP_URL in `.env` wins.
- [x] Break-glass policy (`server/breakglass-policy.ts`): on while an active account exists, from the addresses in Settings; `.env` overrides.
- [x] Tests: `caddyfile.test.ts` (and `caddy adapt` on each variant), `first-run.db.test.ts`, `site-setup.db.test.ts`, `tests/e2e/first-run.spec.ts`.

### 7.16 No certificate handling in the install (owner request, decision 26)

- [x] Caddy is the official `caddy:2` image (no Go build); Let's Encrypt through Cloudflare is gone from Address and HTTPS, settings, stored secrets and docs.
- [x] The installer, Compose files and Dockerfiles have no CA handling: no detection, upload page, `EXTRA_CA_FILE`, `extra_ca` secret or `NODE_EXTRA_CA_CERTS`. Re-running the installer drops `EXTRA_CA_FILE` from `.env`.
- [x] A certificate error reaching Microsoft says to exempt its hosts from SSL inspection.

## 8. How Phase 1 acceptance will be checked

| Criterion | How I'll verify it | What you verify |
|-----------|--------------------|-----------------|
| An agent signs in with Entra and sees only the shelves their role allows | Playwright signs in through the OIDC stand-in, which issues tokens shaped like Entra's (`tid`, `oid`, `acct`, `roles`), as an Agent, a Requester and a member of a restricted group. Each sees exactly the expected shelves; direct URLs to hidden shelves return 404. | One real sign-in against your tenant after you create the app registration from the guide |
| A BookStack export imports with hierarchy, images and internal links intact | End-to-end test against the pre-v23 BookStack fixture: compares the tree, checks every image loads, and checks every internal link and anchor resolves to the right new page. A re-run creates no duplicates. | Optionally, a dry run against your real BookStack (from the VM) |
| Two revisions diff side by side and restore correctly | Playwright: edit a page twice, diff v1 against v3, restore v1, and confirm v4's content equals v1's (with live and review state correct for Agent vs Knowledge Manager) | — |
| Keyword search returns a paragraph-level link in under 300 ms on 2,000 pages | `bench-search.ts` on the 2,000-page seed in the Compose stack: report p50/p95/max. Playwright also clicks a result and checks it lands on the anchored paragraph. | — |
| (process) Tests pass and `docker compose up` is healthy | Full test run and `docker compose up` in the build environment, with every container healthy, before I report Phase 1 done | `docker compose up` on the VM |

### Phase 1 verification (30 November 2026)

| Check | Result |
|-------|--------|
| Lint, format, typecheck, schema drift | Clean |
| Vitest (unit + database), with the BookStack fixture | 155 passed |
| Playwright (production build, Entra stand-in, worker, ClamAV stand-in, Gotenberg, BookStack fixture) | 51 passed |
| CI (`check`, `search-bench`, `bookstack-import`) | Green |
| 1. Shelves by role and group | `acceptance.spec.ts`: an Agent, a Requester and an IT-Security member each see exactly their shelves; hidden shelves are 404 |
| 2. BookStack import | `import.db.test.ts` against BookStack v22.11.1: tree, every image (scanned, loads), every internal link and anchor, no duplicates on re-run, a new revision when a page changes. `bookstack-import.spec.ts` runs it from Admin → Imports. Includes in WYSIWYG pages arrive as copies (decision 21). |
| 3. Diff and restore | `revisions.spec.ts` |
| 4. Search under 300 ms on 2,000 pages | In the Compose stack's Postgres: p95 49.8 ms (Agent) and 23.5 ms (group-restricted Requester), every page result links to its paragraph; `search.spec.ts` lands on the anchor |
| `docker compose up` | Every container up; health checks healthy; `/api/health/deep` ok apart from disk space in the build sandbox |
| Backups | Nightly job run on demand; restore rehearsal passed (dump and point-in-time copy match the live database in all 36 tables; every file checks out) |

## 9. Risks and notes

- **Tiptap Markdown fidelity.** Custom nodes need custom Markdown syntax. The round-trip tests are the guard, and if a node can't round-trip cleanly, the Markdown mode shows it as a protected block rather than losing it.
- **Pre-v23 BookStack API gaps.** The exact version isn't known yet. The client detects which endpoints exist, and the HTML export embeds images, so the import shouldn't depend on newer endpoints. Knowing the exact version (Settings > About) before the real import would still help.
- **The Entra stand-in isn't Entra.** It mirrors Entra's token shape, but your tenant's Conditional Access, consent and app-role assignment can only be confirmed by a real sign-in.
- **Phase 1 is large** (you chose the whole docs module). I'll report progress section by section (7.1 → 7.13), so you can check the app while it's being built.
- **Build-on-VM upgrades** depend on GitHub, Docker Hub and npm being reachable at upgrade time. A failed build leaves the running version untouched, because images are only swapped by `up -d` after a successful build.

## 10. Phase 2: ticketing core

Scope (spec): incidents and service requests, queues, the employee portal, quick-create, the priority matrix, SLAs with calendars, email-to-ticket, email notifications, the service catalog with forms and approvals, and canned responses. It also picks up what Phase 1 left for it: page↔ticket links, page-owner reminder emails (decision 7) and the break-glass alert email (decision 8). Answers to the open items are decisions 27 to 32.

Not in Phase 2: problems and changes, Teams (Phase 4); the AI panel, triage and AI answers in the portal (Phase 3; Phase 2 leaves their place in the UI); reports, SolarWinds, ADP and imports (Phase 5).

### 10.1 Proposals to approve

| # | Item | Proposal | Why |
|---|------|----------|-----|
| A | Mailbox access | Reuse the sign-in app registration. Add Graph `Mail.ReadWrite` and `Mail.Send`, limited to the help desk mailbox in Exchange Online (RBAC for Applications, which Microsoft recommends over the older application access policies). A new **Email** step in the setup wizard (and Admin → Email) shows the exact commands for an Exchange admin, then checks that IT Hub can read and send as that mailbox, and that it can't read another one. | One registration to look after. The check catches a permission that isn't limited to the one mailbox. |
| B | Switching over from NinjaOne | Email intake stays **off** until an Admin turns it on. It then reads only mail that arrives after that (no backlog), and files each processed message into an "IT Hub" folder in the mailbox, so what it took is visible in Outlook. To switch: stop NinjaOne's pickup of (or forwarding from) the mailbox, then turn intake on. A pilot can point IT Hub at a separate test mailbox first. | Two systems reading one mailbox would turn every email into two tickets (decision 28). |
| C | Approving by email | An approval email's buttons open the approval page in IT Hub, behind Microsoft sign-in. The decision is made with a button there, never by opening the link. | Mail scanners such as Microsoft Defender Safe Links open every link in a message. A link that approved by itself would approve every request. |
| D | Who "the manager" is | For catalog items with a manager field (new employee setup, employee departure), the person in that field. Otherwise the requester's manager in Entra (from the nightly sync). If there's neither, the catalog item's fallback approver (default: the Service Desk team lead). | A new employee isn't in Entra yet, so their manager has to come from the form. |
| E | Graph stand-in for tests | A small local server that imitates the Graph mail endpoints (delta query, messages, attachments, move, sendMail), used in development and tests only, like the Entra stand-in. One test with the real mailbox by you signs off criterion 1. | Email-to-ticket and threading get tested end to end in CI without a real mailbox. |
| F | Agent features in Phase 2 | All of the spec's agent experience except what needs a later phase: queues with saved filters, bulk actions, keyboard shortcuts, canned responses and macros, @mentions, a collision warning, optional time tracking, merging duplicates, splitting a reply into a new ticket. "Create a problem from incidents" waits for problems (Phase 4). | It's the ticketing core; leaving these out would make Phase 2 hard to use day to day. |
| G | Replies to closed tickets | Within 3 business days of Resolved, a requester's reply reopens the ticket (spec). After it's Closed, a reply opens a **new** ticket linked to the old one as Related. | A closed ticket's SLA and CSAT stay as they were; the new problem gets its own clock. |
| H | Notifications | Email (sent from the help desk mailbox) and an in-app notification center, with per-user preferences. Teams in Phase 4. | As the spec, minus the Teams parts. |
| I | What a new install starts with | Priority matrix and SLA policies from the spec; calendars "Business hours" (Mon to Fri 8:00 to 17:00 Eastern) and "24x7"; no holidays or seasons; the seven catalog items with their forms, approvals and checklists; a starter list of categories and the spec's services; one assignment group, "Service Desk". All editable in Admin. The demo seed adds realistic tickets. | Usable on day one; nothing to set up before the first ticket. |
| J | Ticket text | Descriptions and replies use the docs editor with a smaller toolbar (bold, lists, links, code, images), without Markdown mode. Stored as sanitized HTML and plain text. Pasted or emailed images become attachments, scanned by ClamAV. | Same editor and sanitizing as the docs; the schema already stores HTML and text. |

### 10.2 Key designs

**Records and status.** Incidents: New, Assigned, In progress, Pending (user, vendor or change), Resolved, Closed. Requests: New, Awaiting approval, Approved, Fulfilling, Fulfilled, Closed, or Rejected. Allowed moves per type live in `features/tickets/state-machines.ts`, unit tested. Resolving needs a resolution code and notes. A job closes Resolved tickets after 3 business days. Numbers come from per-type sequences: INC-001234, REQ-001234.

**Who sees what (`can()`).** Requesters see tickets they raised, that were raised for them, or that they're copied on. Approvers also see what's waiting for their decision. Agents and Admins see all tickets. Internal notes never reach requesters, in the portal or by email. New actions include `ticket.view`, `ticket.create`, `ticket.reply`, `ticket.note`, `ticket.update`, `ticket.assign`, `ticket.resolve`, `ticket.delete`, `approval.decide`, `catalog.manage` and `servicedesk.configure`, each covered by the authz tests.

**Priority.** `priority_rules` holds the impact × urgency matrix, edited as a 3 × 3 grid in Admin. The requester picks urgency; impact starts Low, and an agent confirms or changes it. During a seasonal period, harvest-critical or site-system services at sites in its divisions are raised to the period's impact (and the ticket shows why).

**SLA engine.**
- Business-time arithmetic is a pure module (`features/tickets/sla/business-time.ts`): add N business minutes to a time, and measure business minutes between two times, against a calendar (weekly hours, holidays, time zone). Tests cover daylight-saving changes, holidays, overnight and weekend spans, and a seasonal calendar taking over mid-clock.
- Each ticket has a response clock and a resolution clock (`ticket_slas`). P1 uses the 24x7 calendar, P2 to P5 business hours; a site can override its calendar.
- Pending pauses running clocks; resuming moves the due time later by the business time spent paused. A priority change recalculates due times from the start. Every start, pause, resume, warning, breach and recalculation is an `sla_events` row, shown as the ticket's SLA history.
- A once-a-minute sweep in the worker finds the clocks past their warning (75%) or due time; each clock stores its warning time, so it's one indexed query. (Built this way instead of a delayed job per clock plus a sweep: simpler, and no less timely.) Warnings and breaches notify the assignee, the group's team lead and the group's mailbox.
- Holidays get a repeat rule (a fixed date, or e.g. "fourth Thursday of November"); a yearly job fills in next year's dates. This adds a `rule` column to `calendar_holidays`.

**Email intake** (worker, every 60 s, when turned on).
- Graph delta query on the Inbox; each message is recorded once (`email_messages`, unique Graph id) and then moved to the "IT Hub" folder.
- Threading, in order: `[INC-001234]` in the subject; then `In-Reply-To` / `References` against the Message-IDs of mail we sent or received; then Graph's `conversationId`. No match starts a new ticket.
- Sender: a known user is the requester. Someone in the company's email domains (a setting, filled from the mailbox's domain) who isn't in IT Hub yet is looked up in Graph and added. Anyone else goes to the **review queue**, where an agent turns the email into a ticket or discards it.
- Cleaning: HTML is sanitized (DOMPurify, as for pages); quoted history and signatures are cut by rules for Outlook, Gmail and Apple Mail, with the full original one click away on the ticket; inline images and attachments are stored and scanned.
- Skipped, and recorded with the reason: auto-replies (`Auto-Submitted`, `X-Auto-Response-Suppress`, out-of-office subjects), bounces (delivery reports), mail from the help desk mailbox itself or carrying our own `X-ITHub` header, and more than 20 messages an hour from one sender (loop guard; the rest go to the review queue).
- Outgoing mail: Graph sendMail from the help desk mailbox, `[INC-001234]` in the subject and `In-Reply-To` / `References` set, so replies thread in Outlook and back into IT Hub. Every sent Message-ID is stored.
- `/api/health/deep` gains `email`: the last successful poll is under 5 minutes old (when intake is on).

**Service catalog.** Each item's form is a list of fields (text, long text, select, multi-select, checkbox, user, date, site, attachment), with required flags, help text and show-if rules; the zod schema that checks a submission is built from that list. On submit, approval steps are resolved to people (design D) and run in order; Approved creates the checklist from task templates (each can depend on a form answer) and moves the request to Fulfilling; when every task is done, the agent marks it Fulfilled. A rejection closes it as Rejected with the approver's comment.

**Portal** (`/portal`, the home page for Requesters).
- "Describe your problem": keyword search over the docs the person can see. "This solved it" records a deflection. Phase 3 puts AI answers in the same place.
- A simple form (what's wrong, urgency, site, attachments) and the catalog tiles.
- My tickets, with a status timeline and the public conversation; replying from the portal; one-click CSAT (1 to 5) when a ticket closes, also from the email.
- A banner while a major incident is open.

**Agent workspace** (`/tickets`).
- Queues: My tickets, Unassigned, Breaching soon, one per assignment group, and saved filters (personal or shared). Bulk assign, change status or priority, and merge. Keyboard shortcuts (`j`/`k` to move, `a` assign, `r` reply, `n` internal note, `?` for the list).
- Ticket page: conversation on the left, with public replies and internal notes clearly colored; properties, SLA clocks, links, tasks and approvals on the right; room for the Phase 3 AI panel.
- Canned responses insert text and can also set fields (macros). `@name` in a note notifies that agent. A collision warning shows who else has the ticket open or is replying (Redis presence, refreshed every 15 s). Optional time entries per ticket.
- Quick-create (`/tickets/new`): requester lookup (IT Hub users, then Entra), channel (phone or walk-up), and "resolved on first contact", which creates the ticket resolved.
- Ticket links: parent/child, related, duplicate of (merge), and "cites KB" page links, shown on the page too.
- Tickets are in the global search for agents (title and description, trigger-maintained `tsv`).

**Notifications.** Ticket events (created, assigned, replied, status changed, approval needed or decided, SLA warning or breach, mention) go to an outbox job. It writes in-app notifications and queues emails, according to each person's preferences (defaults: requesters get email for their tickets; agents get in-app plus email for assignments and breaches). Email templates are plain, with the ticket number, a short summary and a link.

**API.** `/api/v1/tickets` (create, list, read, reply, update) and `/api/v1/catalog`, declared with `defineEndpoint()` and in the OpenAPI document, so the Phase 5 integrations build on them. Scoped API tokens gain `tickets:read` and `tickets:write`.

**Settings in the browser.** New Admin pages: Services and categories, Assignment groups (team lead, team mailbox), Priority matrix, SLA policies, Calendars (hours, holidays, seasons), Catalog (form builder, approvals, checklists), Canned responses, Email. The setup wizard gains the **Email** step after Microsoft sign-in.

### 10.3 Checklist

#### 10.3.1 Schema and foundations
- [x] Migration with the Phase 2 models from §6 (tickets, comments, links, page links, participants, tasks, time entries, canned responses, saved filters, catalog, approvals, priority rules, SLA policies, calendars, seasons, clocks, SLA events, notifications, preferences, email messages, deflections), per-type number sequences, the tickets `tsv` trigger and CHECK constraints; `pnpm db:check-drift` clean.
- [x] Bootstrap defaults (proposal I), idempotent, for new and existing installs. (The seven catalog items arrive with §10.3.7.)
- [x] `can()` actions and requester visibility, with authz tests; state machines with tests.

#### 10.3.2 Service desk settings (Admin)
- [x] Services, categories (two levels, default group), assignment groups (team lead, mailbox, members).
- [x] Priority matrix; SLA policies; calendars with weekly hours, repeating holidays and seasonal periods.
- [x] Canned responses and macros.

#### 10.3.3 Tickets
- [x] Service: create, update, assign, reply, internal note, status moves, resolve (code and notes), close, auto-close, reopen, reply-after-close (proposal G), links, page links, attachments, merge, split, time entries, soft delete and recycle bin; every change audited.
- [x] Activity history on the ticket from the audit log (the ticket page's History panel, for agents).

#### 10.3.4 SLAs
- [x] Business-time module with tests; clocks; pause and resume; recalculation; events; the warning and breach sweep; alerts.

#### 10.3.5 Agent workspace
- [x] Queues, saved filters, bulk actions, keyboard shortcuts.
- [x] Ticket page, canned responses and macros, @mentions, collision warning, time tracking.
- [x] Quick-create with requester lookup and first-contact resolution.
- [x] Tickets in the global search (agents).

#### 10.3.6 Portal
- [x] "Describe your problem" with deflection; the simple form; catalog tiles (§10.3.7).
- [x] My tickets, status timeline, portal replies, CSAT in the portal and from the email (§10.3.9), major incident banner.

#### 10.3.7 Service catalog
- [x] Form builder and runtime validation; approval chains (design D) with the approval page and email links (proposal C); checklists from task templates. (The approval page takes the email's `?via=email` link; the email itself is sent from §10.3.9. A request waiting for approval can't be approved or rejected by a status change: only by its approver.)
- [x] The seven catalog items: new employee setup, employee departure, password/MFA reset, software request, hardware request, folder/system access, new site network setup. (Seeded once by the bootstrap; Admin → Catalog edits them.)

#### 10.3.8 Email
- [x] Graph mail client and the Graph stand-in (proposal E). (`docker/dev/graph`, `pnpm graph:dev`; also in the trial stack. `GRAPH_URL` / `ENTRA_LOGIN_URL` point the app at it in development and tests only.)
- [x] Poller: delta query, threading, sender handling, cleaning, attachments, skip rules, loop guard, filing into the "IT Hub" folder. (Every message is recorded before it is processed, so a crash part-way leaves it in the review queue rather than making a second ticket.)
- [x] Review queue; outgoing mail with threading headers. (Sent as MIME through Graph, so our own Message-ID, In-Reply-To and References go out as written. Agents' public replies are emailed now; the other notification emails come with §10.3.9. Agents can open the full original of a reply whose quoted history was cut.)
- [x] Admin → Email and the wizard's Email step (address, company domains, Exchange commands, check, intake on/off); `email` health check. (One switch covers reading and sending, so IT Hub never sends from the mailbox while NinjaOne still owns it; turning it on needs a tick that NinjaOne has let go of the mailbox.)

#### 10.3.9 Notifications
- [x] Outbox job, in-app notification center, email templates, preferences page. (Notifications and their emails are written in the event's own transaction; the worker sends the queued emails. Defaults per event in `features/tickets/notifications/events.ts`. The resolved email's star links open the ticket with the rating picked; sending it is a click there, as with approvals.)
- [x] Break-glass sign-in alert email (decision 8) and page-owner review reminders (decision 7). (Every break-glass sign-in is emailed; failed or blocked attempts at most once per 15 minutes. Owners are reminded at most weekly, daily job at 07:40.)

#### 10.3.10 API, seed, docs
- [x] Ticket and catalog endpoints with OpenAPI; token scopes. (`/api/v1/tickets`, `/api/v1/tickets/{key}`, `…/comments`, `/api/v1/catalog`, `…/{slug}/requests`; scopes `tickets:read`, `tickets:write`. Added Admin → API tokens to create and revoke them: shown once, stored hashed, each acting as its own service user.)
- [x] Demo seed: tickets of every status and channel, with SLA history, approvals and tasks. (`scripts/lib/demo-tickets.ts`, built through the services with the clock set back; a demo install from before Phase 2 gets them on the next `pnpm db:seed`.)
- [x] Docs: Exchange and Graph setup in `entra-app-registration.md`, switching over from NinjaOne in `install.md`, and a short agent and requester guide in Employee Help. (The guides are a "Using IT Hub" book the bootstrap command adds once to every install.)

### 10.4 How Phase 2 acceptance will be checked

| Criterion | How I'll verify it | What you verify |
|-----------|--------------------|-----------------|
| An email becomes a ticket within 2 minutes, and a reply threads onto it | Playwright with the Graph stand-in: an email arrives, the ticket appears within 2 minutes (60 s polling); an agent replies, the stand-in receives it with `[INC-…]` and threading headers; the requester's reply lands on the same ticket. Unit tests for threading, cleaning, skip rules and the loop guard. | One email to the real help desk mailbox (or a test mailbox) and one reply |
| Priority calculates from impact × urgency; the SLA pauses on Pending; breaches alert | Unit tests for the whole matrix and the business-time module. Database tests with a controlled clock: Pending stops the clock and resuming moves the due time by the paused business time; a breach notifies the assignee and the team lead in the app and by email. Playwright shows a paused clock on the ticket. | — |
| "New employee setup" routes to the manager for approval, then creates its task checklist | Playwright: a request with a manager chosen on the form creates an approval for that manager and an email with a link; the manager approves on the approval page; the request moves to Fulfilling with its checklist (AD account, M365 license, groups, hardware, AgVantage access). | Optionally, one request through the real flow |

**Checked 2026-12-01** (all tests: 320 unit and database, 82 end-to-end; CI green):

- **Criterion 1 (email):** `email.spec.ts` against the Graph stand-in. The email became a ticket, the agent's reply went out with `[INC-…]`, In-Reply-To and References, and the requester's Outlook-style answer landed on the same ticket with the quoted history cut. The same run in the trial stack under Docker: the email became a ticket in 16 seconds, and the "received" email and the reply were sent. Still to do on your side: one email to the real (or a test) mailbox and one reply, once Exchange is set up.
- **Criterion 2 (priority, SLA, breaches):**
  - Unit tests: the priority matrix and the business-time module.
  - Database tests: Pending pauses the clock and resuming moves the due time; a breach alerts the assignee and the team lead in the app, and emails them and the team mailbox.
  - `tickets.spec.ts`: the paused clock on the ticket.
- **Criterion 3 (catalog):** `catalog.spec.ts`. "New employee setup" went to the manager named on the form, who approved it on the approval page; the checklist (AD account, M365 license, groups, computer) was created; agents ticked it off and fulfilled it. The approval email with its link is checked in `notifications.db.test.ts`.
- **`docker compose up`:**
  - The scratch production install updated in place: migrations applied, the catalog and guides bootstrapped, `/api/health/deep` reports `email: off`.
  - `./install.sh --trial` started all 10 containers, including the mailbox stand-in, with demo docs and tickets.

### 10.5 Risks and notes

- **The Exchange scoping** is done by an Exchange admin in PowerShell. The Email step shows the exact commands and checks the result, including that another mailbox is refused.
- **Cutting quoted text and signatures** is rule-based and won't be perfect. The full original is always one click away, and the rules are unit tested against real Outlook, Gmail and Apple Mail samples.
- **NinjaOne and IT Hub must not read the mailbox at the same time** (proposal B).
- **Phase 2 is large.** I'll report section by section (10.3.1 → 10.3.10), so you can try parts as they land.

### 10.6 Reaching the mailbox without Exchange PowerShell (decision 42)

Owner's request (2026-12-02, during Phase 3's review): IT Hub should be able to log in to the mailbox directly. Admin → Email (and the wizard's Email step) offer three ways in, behind one mail client interface, so intake, sending and the checks don't change:

- **Sign in to the mailbox** (default for new installs): `/api/email/connect` sends an Admin to Microsoft's sign-in (authorization code with PKCE, a short-lived encrypted cookie for the state); the callback checks the account can open the mailbox and keeps the refresh token as the `email_refresh_token` stored secret. Graph then runs on that account's tokens: delegated `Mail.ReadWrite(.Shared)`, `Mail.Send(.Shared)`, `User.Read.All`, `offline_access`. Tokens are cached per process and the refresh token rotated (not audited). A revoked sign-in tells Admins once a day (`email.signin_expired`) and shows in Admin → Email and the health check.
- **Another mail server**: IMAP (imapflow) to read and file, SMTP (nodemailer) to send, mailparser for messages, in Graph's shapes. Message ids `imap:<UIDVALIDITY>:<UID>`; the place in the Inbox is the last UID. A copy of sent mail goes to Sent. TLS trusts the public roots plus the internal CA pasted for AD. The password is the `email_password` stored secret.
- **App access scoped by Exchange**: Phase 2's way. A data migration keeps it for installs that already had a mailbox entered.

Checklist:
- [x] Settings, stored secrets, the data migration; `createMailClient()` for intake, sending and the checks.
- [x] The sign-in: routes, token refresh and rotation, the expiry alert; the Graph stand-in signs in (code, refresh, revoke).
- [x] IMAP/SMTP client; tests against GreenMail (a CI service; locally `IMAP_TEST_HOST`).
- [x] Admin → Email: the choice, the sign-in with its Entra steps, the mail server form, per-way checks; docs (`entra-app-registration.md` §9, install.md); Playwright.

### 10.7 Setting up Microsoft sign-in automatically (decision 43)

Owner's request (2026-12-03): sign in once with a Microsoft admin account and have IT Hub do the app registration. `src/features/admin/entra-autosetup.ts`: the device code sign-in with Microsoft Graph Command Line Tools (scopes Application.ReadWrite.All, AppRoleAssignment.ReadWrite.All, DelegatedPermissionGrant.ReadWrite.All, Group.Read.All, User.Read); then, as that admin, through Graph: find the app (the configured client ID, else the one tagged `ithub-app`) or create it; merge redirect URIs, app roles (existing ids kept), optional claims and required permissions; create the service principal; grant admin consent (application permissions as role assignments on Graph, delegated ones as one tenant-wide grant); add a 24-month secret and remove the one IT Hub made before; save the tenant ID, client ID and secret; optionally assign groups to app roles. The session (device code, then the admin's token) is kept encrypted in `system_state` for the Admin who started it, and dropped when done.

- [x] The service, the Graph stand-in (device code, applications, service principals, consent, secrets, groups), database tests.
- [x] "Set it up for me" in Admin → Microsoft sign-in and the wizard step, with the manual steps folded underneath; the secret's expiry shown; Playwright; docs.

### 10.8 Remote access through a Cloudflare Tunnel (decision 44)

Owner's request (2026-12-03): the whole site, behind Cloudflare Access; the owner sets it up in Cloudflare and pastes a tunnel token. Amended the same day: IT Hub asks only for the token and the internet address (no team domain or AUD tag), and the steps follow Cloudflare's current dashboard. How it fits together:

- **Admin → Remote access** (`src/features/admin/tunnel.ts`): the steps in the order Cloudflare's dashboard needs them. 1: create the tunnel (Networking → Tunnels) and copy the Install and Run command. 2: paste it and the internet address here and turn it on, so the connector connects and Cloudflare's **Continue** works. 3: the Access application (Zero Trust → Access controls → Applications), before the route as Cloudflare recommends. 4: the published application route, Service URL `http://caddy:8080`. The token is a stored secret (`cloudflare_tunnel_token`); the rest are `tunnel.*` settings.
- **The connector** (`docker/tunnel/supervisor.mjs`, compose service `tunnel`): IT Hub writes the token to `/srv/ithub/data/tunnel/token`; the supervisor starts, restarts or stops cloudflared to match, and writes `status.json` (connected, why not), which the Admin page and the health check show. The container is on the `tunnel` network with Caddy only.
- **Caddy** (`caddyfile.ts`): with remote access on, a listener on :8080 (not published) that serves only the internet address (421 for any other hostname) and passes requests on with the visitor's address (`Cf-Connecting-Ip`) and `https`. The normal listeners answer 421 to anything carrying Cloudflare's headers.
- **Visits** (`tunnel-visits.ts`): the root layout notes page requests that came through the tunnel (at most once a minute, at once when it changes) and whether Cloudflare Access had signed the visitor in; the Admin page warns when visits arrive without Access. IT Hub doesn't verify the Access token itself (amendment above).
- **Two addresses** (`server/site.ts`): `appUrls()` returns the site's address and the internet address. Better Auth then serves both hosts (dynamic base URL), the origin check accepts both, the Microsoft redirect URIs include both ("Set it up for me" adds them), and links in emails use the internet address unless unticked.
- **Microsoft sign-in at the internet address** (owner, 2026-12-03, decision 44): `SiteSettings.microsoftUrl` is the internet address once the last tunnel visit (`tunnel.lastSeen`, now with its host) came in at it, else the office address. The sign-in page elsewhere links to `<internet>/sign-in?with=microsoft`, which starts the sign-in by itself; a Better Auth `before` hook refuses `/sign-in/social` at any other origin (`MICROSOFT_ELSEWHERE`), so the redirect URI is always the internet one. Admin → Microsoft sign-in shows that redirect URI (and the office one when it's HTTPS); "Set it up for me" works from a plain-http office address once remote access is on.

- [x] Settings, stored secret, Caddy listener, two addresses; database and unit tests (the supervisor with a stand-in cloudflared).
- [x] The connector container and compose service; checked with the real cloudflared image (bad and well-formed tokens, read-only filesystem).
- [x] Admin → Remote access, health check, Entra redirect URIs; Playwright; docs (`docs/deploy/cloudflare-tunnel.md`).
- [x] Microsoft sign-in at the internet address once a visit came through it (amendment, 2026-12-03): site settings, the sign-in page hand-off and auto-start, the Better Auth guard, Admin views, "Set it up for me"; Vitest and Playwright.
- [x] Break-glass sign-in is refused for any request from Cloudflare, whatever addresses it's allowed from.
- [x] Amendment: team domain and AUD tag removed with IT Hub's Access check; steps checked against Cloudflare's current docs (December 2026); visits show whether Access was in front.
- [x] Full stack in Docker (`install.sh`): the token reaches the connector (mode 0600) and the :8080 listener opens. From the tunnel network: the internet address gets the app, another hostname gets 421, plain http is redirected to https, Caddy's normal listener answers 421. The web container and Postgres can't be reached from that network. The health check shows the connector's error. Turning it off removes the token and the listener and stops cloudflared. The token is in no log. A real connection to Cloudflare is left for the owner's server (this sandbox has no DNS for Cloudflare).

### 10.9 NinjaOne tickets: import, then keep pulling (decision 45)

Owner's request (2026-12-07): bring NinjaOne's tickets over through its API. Answer: import, and keep pulling new and changed tickets while both systems run; one-way, nothing written back. Pulled forward from Phase 5 (decision 27).

- **NinjaOne's side** (Public API v2; checked against the types generated from NinjaOne's OpenAPI document, December 2026, as its docs site isn't reachable from the build environment): an **API Services (machine-to-machine)** app with the **Monitoring** scope and the Client Credentials grant (`POST {instance}/ws/oauth/token`, form-encoded, `scope=monitoring`). Reads used: `GET /v2/ticketing/trigger/boards`, `POST /v2/ticketing/trigger/board/{id}/run` (`pageSize`, `lastCursorId` from `metadata.lastCursorId`), `GET /v2/ticketing/ticket/{id}`, `GET /v2/ticketing/ticket/{id}/log-entry`, `GET /v2/ticketing/statuses`, `GET /v2/ticketing/app-user-contact` (`anchorNaturalId` paging). Writes would need a person signed in to NinjaOne, which this doesn't do.
- **Admin → NinjaOne** (`src/features/integrations/ninjaone`): the instance address (e.g. `https://app.ninjarmm.com`, `https://eu.ninjarmm.com`), the client ID, the client secret (stored secret `ninjaone_client_secret`), **Save and check** / **Check again** (a token, the boards with their ticket counts, the statuses; the first check picks the All tickets board), the board whose tickets come over, history (everything, or created on or after a date), **Import now** (needs `admin.imports`), and **Keep pulling** (on/off, every 5–60 minutes, after an import has finished, with the last pull's result and **Pull now**). Admin → Imports lists the NinjaOne jobs with their reports (counts, warnings).
- **One sync, two modes.** *Import* (an `ImportJob` of kind `NINJAONE`, with progress on Admin → Imports) runs the board, then fetches every ticket and its log entries and creates or updates the IT Hub ticket. *Pull* (the `ninjaonePull` job, scheduled every minute, running only when pulling is on and the interval has passed) runs the board and fetches only tickets that are new, whose board row changed, or that were open at the last pull. Both run on the `imports` queue (one at a time). The last pull's result is kept in `system_state` (`ninjaone.pull`) and shown on the page and the health check.
- **Mapping.** Subject → title; the first DESCRIPTION entry → description; COMMENT entries (and later descriptions) → comments, public or internal as in NinjaOne, by the matched author or with the NinjaOne name; system and field-change entries are skipped. Type: Incident and Problem → Incident, everything else → Service request. Status, by the built-in NinjaOne status a status falls under: New → New; Open → In progress (Assigned/Fulfilling); Waiting → Pending (on the user); Paused/on hold → Pending (vendor); Resolved → Resolved/Fulfilled; Closed → Closed. Severity → impact (Critical/Major high, Moderate medium, else low), priority → urgency (High high, Medium medium, Low low, None medium), IT Hub's matrix gives the priority. Requester and assignee by email (the assignee only if they have the Agent role); an unknown requester is added as an active person without roles (so a later Microsoft sign-in links to them); none at all → the NinjaOne system user. Channel `IMPORT`, the Service Desk group, NinjaOne's created time; resolved/closed time from the last log entry.
- **Ids and re-runs.** `external_refs` (`system = 'ninjaone'`): the ticket (with what was last applied from NinjaOne, its version and board row fingerprint) and each comment. On a re-run or pull, a field is applied only when its NinjaOne value changed since the last pull, so changes made only in IT Hub stay; comments are added once. The ticket type isn't changed after import (its number is per type). A ticket deleted in IT Hub is left deleted.
- **No side effects.** Imports write tickets directly (one transaction per ticket, with its audit event), not through `createTicket`: no notifications, no SLA clocks, no AI triage. Resolved and closed tickets are queued for AI indexing (`ticketResolved`) when AI is on. The ticket page shows "NinjaOne #1234" linking to the ticket in NinjaOne.
- **Stand-in** (`docker/dev/ninjaone/server.mjs`) for development and Playwright, with demo tickets and test controls.

- [x] Decision 45, settings, stored secret, `NINJAONE` import kind, NinjaOne system user, queue jobs and schedule.
- [x] API client (token cache, pacing, 429 and 5xx retries) and the stand-in; unit tests.
- [x] Sync: mapping, people, comments, re-runs, pull mode; unit and database tests.
- [x] Admin → NinjaOne, Imports list, ticket link, health check; Playwright.
- [x] Docs: `docs/deploy/ninjaone.md`, install.md (firewall, switch-over), PLAN.

### 10.10 Admins delete tickets (decision 12d)

Owner's request (2026-12-07): let Admins delete tickets. Decision 12(d) already set the rules: a 30-day recycle bin for docs and tickets, restorable by Admins. The service had soft delete (`tickets.delete`, Admins only); this adds the ways to reach it and the purge.

- **Deleting** (`src/features/tickets/service/recycle.ts`): `deleteTickets` puts one or up to 100 tickets in the bin (`deleted_at`, `deleted_by_id`), one `ticket.delete` audit event each. Ways in: **Delete ticket** at the bottom of the ticket page, **Delete** in the queue's bulk bar, and `DELETE /api/v1/tickets/{key}` (204). All three are for Admins only; API tokens work tickets as agents, so they can't delete. A deleted ticket is hidden everywhere (queues, the portal, search, AI, email threading: a reply to it starts a new ticket), and tickets that link to it, or had it as parent or merge target, stop showing it.
- **Admin → Recycle bin** lists deleted tickets under the docs (key, title, requester, who deleted it and when, the purge date), with **Restore** (`ticket.restore`): the ticket comes back as it was.
- **Purge.** The nightly `purgeRecycleBin` job also removes tickets deleted more than 30 days ago (`purgeTickets`): links both ways, emails, comments and everything that cascades (tasks, SLA clocks, approvals, time, notifications, AI suggestions and embeddings). Attachment rows are marked deleted, so the files job removes the files. Tickets that pointed at it lose the parent or merge target; deflection stats, Ask questions and AI usage keep their rows without the ticket. NinjaOne's reference to the ticket stays, so a purged ticket isn't brought over again.

- [x] Service, actions, API endpoint, purge; database tests.
- [x] Ticket page, bulk bar, recycle bin; Playwright.

## 11. Sign-in with Active Directory (decision 34)

Owner's request (2026-12-02), between Phase 2 and Phase 3: AD over LDAP becomes the main way to sign in; "Sign in with Microsoft" stays as an option.

### 11.1 Design

**Settings (Admin → Active Directory, and the setup wizard's step of the same name, before Microsoft sign-in).**
- Domain controllers: one or more `ldaps://dc1.corp.example:636` URLs, tried in order.
- The base DN to search.
- A service account: bind DN or UPN, plus its password, a stored secret (decision 24).
- The internal root CA certificate (PEM, pasted in).
- The AD groups that give each role (Agent, Knowledge Manager, Approver, Admin), picked by searching AD.
- On/off: off until a check passes.
- **Check** binds as the service account and counts the people it can read. It also reads the mapped groups and reports the TLS certificate's issuer and expiry.

**Signing in (`features/integrations/ad`, a Better Auth plugin in `server/auth-ldap.ts`).**
1. The sign-in page shows a form for the network account (`jsmith`, `jsmith@corp…` or the email address), "Sign in with Microsoft" below it when that's set up, and the break-glass link as today.
2. `POST /api/auth/sign-in/ldap` looks the person up with the service account: `sAMAccountName`, `userPrincipalName` or `mail`, enabled accounts only. It then binds as them with their password, over LDAPS (plain LDAP only for testing, decision 35), with no anonymous or empty-password binds. Failures are one generic message, rate limited per address, audited and logged like break-glass events.
3. It creates or updates the IT Hub person (below), with roles from the role mapping. Group membership is resolved through nested groups by following `memberOf`.
4. **No second factor needed** (Requester, Approver): a session.
5. **Agent, Knowledge Manager or Admin:**
   - With an authenticator: a 5-minute pending step (signed cookie plus a verification row) and `/sign-in/ldap/totp` for the code. Five wrong codes end it.
   - Without one: `/sign-in/ldap/enroll` shows a QR code. The first good code enables the authenticator (stored as Better Auth stores TOTP, encrypted) and signs them in.
   - There's no session before the code.
   - Admin → Users can reset a person's authenticator; the next sign-in sets it up again.

**One person, two ways in.**
- IT Hub people get `ad_object_guid` (from `objectGUID`).
- A Microsoft sign-in links to the same person by email/UPN (Better Auth account linking, as today).
- With AD on, a Microsoft sign-in takes its roles from AD (that person's groups through the mapping), not from Entra app roles. If AD can't be reached, the roles from the last sign-in or sync stay.
- `kind` stays `ENTRA`, meaning "a person from the organization's directory", so the existing queries keep working.

**Directory sync from AD** (nightly, replacing the Graph sync when AD is on).
- People, paged through the `person` objects that have an email or UPN: name, title, department, office (to a site, as today), phone, manager (a DN, resolved to a person), and enabled or disabled from `userAccountControl`.
- Roles from the mapping. Registered groups' members, nested.
- People no longer in AD, or disabled there, are deactivated and their sessions ended. Never on an empty result.
- Admin → Groups searches AD instead of Entra when AD is on; registered AD groups get `source = AD` and the group's `objectGUID`.

**Health.** `/api/health/deep` gains `ad`: the service account can bind, when AD is on.

**Tests.**
- A local AD stand-in (`docker/dev/ad`, `ldapjs`): LDAPS with a CA generated at start, AD-shaped people and nested groups, a disabled account.
- Unit tests: filter escaping, `objectGUID` formatting, role mapping, nested groups.
- Database tests: sign-in, linking, the authenticator steps, sync.
- Playwright:
  - An Admin sets up AD and maps groups.
  - A requester signs in with a password.
  - An agent enrolls an authenticator, then signs in with a code.
  - A disabled AD account is refused.

### 11.2 Checklist
- [x] Schema: `users.ad_object_guid`, `groups.ad_object_guid`, `GroupSource.AD`; settings and the `ad_bind_password` stored secret.
- [x] AD client (`ldapts`): LDAPS with the pasted CA, failover, user lookup and bind, nested groups, paged search, group search; unit tests. The AD stand-in.
- [x] Sign-in: the Better Auth plugin (password, authenticator, enrollment), the sign-in page, roles from AD for Microsoft sign-ins, audit and rate limits; Admin → Users "Reset authenticator".
- [x] Admin → Active Directory and the wizard step (connection, CA, check, role mapping, on/off); the `ad` health check.
- [x] Directory sync from AD and AD groups in Admin → Groups.
- [x] Docs (`docs/deploy/active-directory.md`: service account, the CA certificate, LDAPS, firewall), the seed's demo stand-in, Playwright, `docker compose up`.

## 12. Phase 3: the AI layer

Scope (spec): chunking and embeddings, hybrid search, Ask the docs with citations, ticket triage, the recommendations panel, draft replies, KB drafts, AI logging and the budget cap, and the evaluation script. Also from the spec's AI section: duplicate detection, thread summaries, the Doc gaps report, the weekly digest, masking and the other guardrails. Answers to the open items are decisions 37 to 39.

Not in Phase 3: Teams intake (Phase 4); problem records (Phase 4), so "Draft KB article" works on resolved tickets only, and the digest lists recurring incidents rather than "incidents without a problem record"; the NinjaOne history import (Phase 5). AI answers for employees in the portal, with "Still need help?" (decision 40: IT staff only in Phase 3; the portal keeps its keyword search).

Claude answers only from IT Hub's docs and resolved tickets, cites the exact paragraph, and never changes anything itself: every suggestion is applied by a person's click.

### 12.1 Proposals to approve

| # | Item | Proposal | Why |
|---|------|----------|-----|
| A | Providers and keys | Claude through the Anthropic API, and Voyage AI for embeddings. The two API keys are entered in a new **AI** step of the setup wizard (after Email) and in **Admin → AI**, stored encrypted like the other secrets (decision 24). AI stays off until a check passes: each key works, with one small test call each. Outbound hosts `api.anthropic.com` and `api.voyageai.com` (already in install.md §4). | Settings in the browser (decision 25); nothing reaches the providers until an Admin turns AI on. |
| B | Models | Admin settings, with the spec's defaults: **Claude Sonnet 5.5** (`claude-sonnet-5-5`) for answers, draft fixes, replies and KB drafts; **Claude Haiku 5.5** (`claude-haiku-5-5`) for triage, summaries and drafting evaluation questions; **Voyage `voyage-3.5`** at 1024 dimensions for embeddings. Sonnet requests use the API's server-side fallback, so a rare safety decline is retried once on another model (logged). Prices per model are a setting too, used for the cost log: Sonnet 5.5 $2 / $10 per million input / output tokens, Haiku 5.5 $0.10 / $0.50. | Models change; the spec makes them settings. Changing the embedding model re-embeds everything in the background. |
| C | When the ticket panel runs Claude | Triage (Haiku) runs on every new ticket. Related pages and similar resolved tickets are search, not Claude, so they're always there. **Draft a fix** and **Draft a reply** (Sonnet) are buttons: nothing is written unless an agent asks (decision 40). The fix streams in and is kept on the ticket for the other agents; "Re-run with my notes" redoes it. | The owner's answer: Claude spend only where an agent wants it. |
| D | Who gets Ask the docs | **IT staff only** in Phase 3 (decision 40): Agents, Knowledge Managers and Admins, on the search page and in quick search (Ctrl+K: "Ask"), limited to what each person can see, with answers drawing on resolved tickets too. Follow-up questions keep the conversation; each one searches again. The portal keeps its keyword search; AI answers for employees, with "Still need help?", wait for a later decision. | The owner's answer. |
| E | Citations | Each retrieved chunk goes to Claude as a document whose content is one block per paragraph, with the API's Citations feature on. Claude's citations come back as exact quoted text plus the block they came from, which IT Hub maps to the page and the paragraph's anchor, shown as numbered links. A sentence can't cite something it wasn't given. | "Cites the exact paragraph" without parsing [n] markers out of free text. |
| F | "The docs don't cover this" | An answer counts as not covered when retrieval finds nothing close enough (a threshold tuned on the evaluation set), when Claude says so (instructed to), or when the answer has no citations. Then IT Hub says the docs don't cover it, shows the closest pages anyway, and logs the question to the **Doc gaps** report. | As the spec; a guess presented as an answer is worse than no answer. |
| G | Masking and guardrails | Before any text leaves (page chunks at indexing time, ticket text, questions): passwords in "password: …" and similar patterns, private-key blocks, common API-key and token shapes, card numbers (Luhn-checked) and SSN-like numbers become `[masked password]`, etc. Ticket and email text goes in as clearly marked data, never as instructions; no feature gives Claude a tool, so it can't act; triage output must match a schema of IDs IT Hub offered. Every AI output carries an "AI-generated" label and its sources. | Decision 37 and the spec's guardrails. IT docs often hold credentials that belong on Sensitive pages; masking is the second line. |
| H | Indexing scope | Only published, non-Sensitive pages are chunked and embedded. A chunk holds the page's own content only: an included section is indexed once, in the page it comes from. Marking a page Sensitive, unpublishing or deleting it removes its chunks and embeddings in the same transaction. | Included text can't carry a Sensitive or restricted page's content to Claude under another page's permissions. |
| I | Budget cap and logging | Every call is logged (feature, user, ticket or page, model, tokens including cache, cost, latency, status, the IDs of what was sent, never the text). Month-to-date spend is checked before each call. At 80% of the cap ($500, decision 38) Admins get an email and an in-app alert, once a month; at 100% Claude calls stop until the 1st or until the cap is raised (embeddings continue, costing cents). | As the spec. |
| J | Evaluation | **Admin → AI → Evaluation** (Knowledge Managers and Admins): "Draft questions" has Claude propose questions from a chosen set of pages, worded as an employee would ask, without copying the page title; a Knowledge Manager keeps, edits or rejects each one until there are 50. The 30 past tickets are pasted or uploaded as CSV (title, description, how it was fixed, the page that covers it if any). "Run evaluation" measures: right page in the top 5 and top 1 (questions), whether Ask cites the right page, and for tickets whether the right page or fix shows in the panel. Results are kept per run, with the models and prompt versions used; `pnpm ai:eval` runs the same thing from the command line (and in the container). | Decision 39. The acceptance criterion is measured on your docs, with the real providers. |
| K | Stand-ins for development and CI | Like the Entra, Graph and AD stand-ins: a local server that answers like the Anthropic Messages API (streaming, citations, structured output, usage numbers) and one that answers like Voyage (deterministic embeddings built from the words in the text, so related text lands close). Never deployed. The test suite also records what the stand-ins received, to prove what was and wasn't sent. | Every AI path is tested end to end in CI, without keys or spend. Quality is measured on the real providers by the evaluation (J). |

### 12.2 Key designs

**Provider wrapper (`src/features/ai/provider.ts`, server-only).** The only code that calls Anthropic or Voyage. One function per call type (embed, answer stream, structured suggestion, text). Each call: checks AI is on and the feature is on; checks the budget; masks the input; builds the request from a versioned prompt (`src/features/ai/prompts/*.ts`, each with a version string); calls the SDK (`@anthropic-ai/sdk`, the `voyageai` client); logs `ai_call_logs`. Stable system prompts are cached (prompt caching), so repeated calls pay less for them. Effort is set per feature: low for triage and Ask (speed), medium for draft fixes and KB drafts.

**Indexing.**
- On publish (debounced 60 s per page), a job splits the live revision at headings into chunks of about 300 to 800 tokens, merging small sections and splitting long ones at block boundaries. Each chunk keeps its blocks' anchors, its heading path and a prefix: "Shelf > Book > Chapter > Page > Heading [tags]".
- A chunk is re-embedded only when its text hash changes. Embeddings go to Voyage in batches (input type `document`) and into `vec.doc_chunk_embeddings` (1024 dimensions, HNSW, cosine).
- When AI is first turned on, a backfill job indexes every published page, with progress shown in Admin → AI.
- Resolved and closed tickets: Haiku writes a short problem summary; the summary, the resolution, the category and the service are embedded into `vec.ticket_embeddings` (kind "resolved"). Every new ticket's title and description are embedded too (kind "new"), for duplicate detection. Replies marked "do not send to AI" are left out.

**Hybrid search.**
- Two searches run in parallel, both through the same permission filter as the rest of IT Hub (`resolved_permissions` joined on `principal_key = ANY(actor.principalKeys)`, published and not deleted): full text over chunks (`websearch_to_tsquery`, title over headings over body), and vector similarity (pgvector's iterative index scan, so a restricted user still gets a full list). They're merged with reciprocal rank fusion.
- The search page's existing filters (shelf, book, tag, type, date) apply to both. Results still show a snippet and link to the paragraph.
- Quick search stays keyword-only while typing (the Phase 1 300 ms target); Enter or the full search page uses hybrid search. With AI off, everything is keyword search as today.

**Ask the docs** (IT staff).
- A streaming route (`POST /api/ai/ask`, server-sent events), behind the same session, CSRF origin and validation checks as `handle()`. It retrieves the 8 to 12 best permitted chunks (for agents, also the best resolved tickets) and streams Claude's answer: short and step by step, with citations (proposal E).
- Each question is stored (`ask_questions`) with its citations and feedback (helpful or not).
- **Doc gaps** report (Knowledge Managers): not-covered and unhelpful questions, grouped by similarity, newest first, each with "Create a page".

**Triage** (worker, on ticket create, queued in the create transaction).
- Haiku with structured output: category, subcategory, service, site, urgency, impact and assignment group, each chosen from the IDs IT Hub offers, with a confidence score and a short reason.
- Possible duplicates: new tickets from the last 24 hours with similar embeddings, ranked higher for the same site or service, shown with their similarity.
- The panel shows each suggestion with Accept (or Accept all). Admin may turn on auto-apply for the category only, at 90% confidence or more (spec); it starts **off** (decision 40). An automatic change shows on the ticket and can be changed back.
- Target: suggestions on screen within 15 seconds of creation. Each call's latency is logged, and the usage page shows the 95th percentile.

**Thread summaries.** On tickets with long conversations (6 or more messages, or about 1,500 words), Haiku writes a one-paragraph summary at the top for agents, refreshed after new messages (debounced).

**Recommendations panel** (agents, on every ticket, where Phase 2 left room):
- Related pages and similar resolved tickets (with how they were fixed), from hybrid search over the ticket's text.
- "Draft a fix" (proposal C): numbered steps citing pages and tickets, and a line on what it's unsure of.
- "Draft a reply": a reply for the agent to edit in the reply box. Never sent automatically.
- Helpful / Not helpful, and "Used this". Using a page links it to the ticket ("cites KB").
- "Re-run with my notes": the agent adds context and the fix is redone.

**KB drafts.** "Draft KB article" on a resolved ticket (agents and Knowledge Managers): Sonnet fills the Known Error template (Symptoms, Cause, Workaround, Resolution, Applies to) from the ticket. The person picks the book each time, with the book of the most related page suggested (decision 40). It becomes a draft page there, labelled AI-generated and linked to the ticket, for Knowledge Manager review (decision 5's review flow).

**Weekly digest** (Monday morning email and in-app, to Knowledge Managers):
- Unanswered and unhelpful questions.
- Recurring incidents: 3 or more similar incidents in 30 days, found by embedding similarity.
- Often-cited pages past their review date.

**Admin → AI.**
- Keys and the check, the master switch, a switch per feature, models, prices, the budget cap, and category auto-apply.
- Usage: spend this month against the cap, by day, feature and model; tokens; latency; errors.
- Evaluation (proposal J).

**Permissions (`can()`).** New actions: `ai.ask` (Agents, Knowledge Managers, Admins), `ai.ticketPanel` (agents and Admins), `ai.kbDraft` (agents, Knowledge Managers, Admins), `ai.docGaps` and `ai.evaluation` (Knowledge Managers and Admins), `ai.configure` (Admins). Each is covered by the authz tests.

**Health.** `/api/health/deep` gains `ai`: degraded (not down) while the last calls failed or the cap is reached. It's not critical, since IT Hub works without AI.

**Schema.**
- The Phase 3 models from §6: `doc_chunks`, `ticket_knowledge`, `ask_questions`, `ai_suggestions`, `ai_call_logs`.
- The `vector` extension, and the `vec` schema with `doc_chunk_embeddings` and `ticket_embeddings` (hand-written SQL in `prisma/sql/`, appended to the migration).
- New for the evaluation: `eval_questions`, `eval_tickets`, `eval_runs` and `eval_results`.
- `ai_call_logs` gains `prompt_version` and `masked_count`.

### 12.3 Checklist

#### 12.3.1 Foundations
- [x] Migration: the Phase 3 models, the `vec` schema and HNSW indexes, the evaluation tables; `pnpm db:check-drift` clean.
- [x] Settings and stored secrets (`anthropic_api_key`, `voyage_api_key`); `can()` actions with authz tests.
- [x] Masking module, unit tested on realistic IT text (passwords, keys, card and SSN-like numbers, and look-alikes that must stay).
- [x] Provider wrapper: call log, cost from the price table, budget check, prompt versions, refusal fallback. The Anthropic and Voyage stand-ins.

#### 12.3.2 Admin → AI and the wizard step
- [x] Keys, check, switches, models, prices, budget; the wizard's AI step; the `ai` health check.

#### 12.3.3 Indexing
- [x] Chunker (headings, sizes, anchors, prefixes; no included text), unit tested.
- [x] Publish-time job (debounced), backfill with progress, re-embedding by hash, removal on Sensitive, unpublish, delete and move. (Moves, renames and tags queue a re-index; a nightly re-index catches the rest.)
- [x] Tests that a Sensitive page's text never reaches a chunk, an embedding, a call log or a stand-in request, including through an include.

#### 12.3.4 Hybrid search
- [x] Keyword and vector over chunks with the permission filter, reciprocal rank fusion, the existing filters; the search page (quick search stays keyword-only; its Enter opens the highlighted result). Benchmark on the 2,000-page set, 2026-12-02: keyword search p95 50 ms (agent) and 20 ms (group-restricted requester), still under 300 ms; hybrid retrieval (`pnpm bench:hybrid`, 5,668 chunks, database time without the provider's round trip) p95 46 ms and 14 ms, with full result lists for the restricted user and no leaks.

#### 12.3.5 Ask the docs
- [x] The streaming route, citations mapped to anchors, "not covered", feedback, follow-ups.
- [x] On the search page and quick search, for IT staff.
- [x] Doc gaps report.

#### 12.3.6 Tickets
- [x] Ticket embeddings (new and resolved, with the AI summary on resolve).
- [x] Triage with structured output, Accept and Accept all, category auto-apply; possible duplicates. In the e2e run (stand-in providers), suggestions show on the agent's ticket page within 15 seconds of the employee sending the ticket.
- [x] Thread summaries (messages marked "Don't send to AI" are left out of every prompt).

#### 12.3.7 Recommendations panel
- [x] Related pages and similar tickets; Draft a fix (on request, streamed, kept) and Draft a reply; feedback and "Used this"; re-run with notes. Drafts use the clicking agent's permissions; a reply is drafted from the public conversation only; `POST /api/v1/ai/tickets/{key}/draft` streams.

#### 12.3.8 KB drafts and the weekly digest
- [x] "Draft KB article" into the Known Error template as a draft for review (always in review, even for people who publish directly; tagged `ai-generated`; linked to the ticket).
- [x] The weekly digest (Mondays 07:35, in the app and by email, event `ai.digest`; also on /reports/digest).

#### 12.3.9 Usage and the budget cap
- [x] The usage page (Admin → AI usage: spend against the cap by day, feature and model; tokens; p50/p95 latency; errors; the docs index); the 80% alert and the 100% stop (Admins, in the app and by email, once a month each, event `ai.budget`), with every feature falling back as described: Ask, triage, drafts, summaries and KB drafts pause and say so; search, related pages and duplicate checks keep working.

#### 12.3.10 Evaluation, seed, docs and acceptance
- [x] Admin → AI → Evaluation: drafting questions, review, CSV upload of tickets, runs and results; `pnpm ai:eval` (in the container: `node dist/scripts/ai-eval.mjs`). The page is at Reports → AI evaluation (`/reports/evaluation`), with a link in the Admin menu, because Knowledge Managers don't have the Admin area. The docs reports (Stale docs, Feedback, Doc gaps, the digest, the evaluation) moved into one Reports menu in the top bar, which was getting too long.
- [x] A demo evaluation set and demo AI data in the seed (32 questions, 3 drafts to review, 9 past tickets, Doc gaps questions, two weeks of usage); the evaluation runs in CI against the stand-ins (`evaluation.db.test.ts`). On the demo set with the stand-ins, 2026-12-02: top 1 68.8%, top 5 90.6%, Ask cites the right page 81.3%, tickets 100%. A regression check only: the stand-ins don't understand language.
- [x] Docs: `docs/deploy/ai.md` (keys, hosts, what is and isn't sent, masking, cost and the cap, the evaluation), install.md and the wizard.
- [x] Playwright for each flow; full test run; `docker compose up`; acceptance (§12.4). 2026-12-02: Vitest 442 passed (5 skipped); Playwright 103 passed (2 skipped; one earlier full run had a one-off timing failure in editor.spec that passed on the rerun and in CI); CI green on 02ff14c (check, install, search-bench, bookstack-import); `install.sh` in the sandbox: AI migrations applied, web and worker healthy, `/api/health/deep` reports `ai: ok (off)`, `dist/scripts/ai-eval.mjs` runs in the container. Acceptance:
  1. Met: database tests (retrieval, indexing, Ask, the call log and what the stand-ins received) and Playwright (an agent outside IT-Security gets no citation of the restricted page; a member does).
  2. To measure on your server with the real providers once the 50 questions are reviewed (Reports → AI evaluation → Run). The demo set with the stand-ins: 90.6% in the top 5 (a regression check only).
  3. Met in Playwright: suggestions on the agent's screen within 15 seconds of the employee sending the ticket. On your server, Admin → AI usage shows triage's time from creation to suggestion (typical and 95th percentile).

### 12.4 How Phase 3 acceptance will be checked

1. **Answers cite only pages the user can see; Sensitive pages never appear in AI request logs.**
   - Database tests: retrieval for a group-restricted user never returns a restricted chunk; a Sensitive page (and a page including it) leaves no trace in chunks, embeddings, `ai_call_logs.source_refs` or the stand-ins' recorded requests.
   - Playwright: an agent outside the IT-Security group asks about a page restricted to that group and gets no citation of it, while a member of the group does.
2. **The right page is in the top 5 for at least 85% of the evaluation set.** On your server, with the real providers, once your 50 questions are reviewed (decision 39): Admin → AI → Evaluation → Run. CI runs the same evaluation on the demo set with the stand-ins, as a regression check (not the acceptance number).
3. **Triage suggestions appear within 15 seconds of ticket creation.** Playwright measures it end to end with the stand-in; on your server, the usage page shows triage's 95th-percentile time from creation to suggestion.

### 12.5 Risks and notes

- Provider details I couldn't check from this build environment (its network blocks both sites): Voyage's current models and prices, and both providers' current retention terms. The embedding model and all prices are settings; check them in Admin → AI once the keys are in, and the retention settings in both accounts (decision 37).
- The 85% target depends on the questions: easy ones copied from page titles would flatter retrieval, hard ones about undocumented things can't pass. The drafting avoids title words, and the review is where that's judged.
- Costs are estimates: about $80 a month at 600 tickets and 1,000 questions before decision 40, less now that fixes are drafted on request and only IT staff ask. The cap is $500 (decision 38), and the usage page shows the real figures from the first day.
- Prompt injection through ticket or email text: Claude has no tools, its output is validated or shown to a person, and nothing is applied without a click. The worst case is a misleading suggestion, which the label and the sources make visible.

## 13. Phase 4: Teams, problems and changes

Scope (spec): the Teams bot and personal tab, card updates and approvals in Teams, Teams notifications (chat, channel posts for P1/P2 and major incidents), problems and known errors, changes with risk, the change calendar, CAB-lite approvals and blackout windows. Also the pieces held back for this phase: "Create a problem from selected incidents" (decision 33 F), "Draft KB article" on a problem and the digest's "recurring incidents without a problem record" (§12), and the Access bypass for the bot's address (decision 44).

Not in Phase 4: AI answers for employees (decision 40 still applies: the bot and the tab suggest help articles by search); reports on problems and changes, webhooks and SolarWinds (Phase 5). Agents keep working in the browser; Teams is for employees, approvers, and agents' notifications.

Checked against: the Teams SDK for TypeScript `@microsoft/teams.apps` 2.2.1 (10 November 2026), its source, and Microsoft's announcements. Microsoft's documentation site is blocked from this build environment (as the NinjaOne docs were), so the setup steps are checked again in your tenant during the phase.

### 13.1 Proposals to approve

| # | Item | Proposal | Why |
|---|------|----------|-----|
| A | The Teams app and the bot | One Teams app named after the display name setting, with a bot and a personal tab. The bot is registered **single-tenant** (Microsoft no longer allows new multi-tenant bots, since 31 July 2025) in the **Teams Developer Portal** (Tools → Bot management; no Azure subscription), or as an Azure Bot resource if you'd rather keep it in Azure. Admin → Teams takes the bot's app ID and client secret (stored encrypted, decision 24), checks them, and builds the app package (manifest and icons) to download. A Teams admin uploads it in the Teams admin center. | Settings in the browser (decision 25). There's no Microsoft API that creates a bot registration, so this step stays manual, with exact instructions on the page. |
| B | How Teams reaches IT Hub | Through the Cloudflare Tunnel at the internet address (decision 44), so remote access must be on. Three path groups skip Cloudflare Access (Bypass policies; Admin → Teams lists them): `/api/teams/messages` (the bot; every request must carry a Bot Framework token for IT Hub's bot, checked by the SDK, and is rate limited), `/teams/` (the tab, proposal C) and `/_next/static/` (the app's compiled scripts and styles, which hold no data). | Decision 44 planned the bot's bypass. Inside Teams, Cloudflare's sign-in can't run (Microsoft's sign-in page refuses to load inside another app's frame), so the tab needs its own way in. |
| C | The personal tab | A **Teams version of the portal** under `/teams`, signed in with **Teams single sign-on**: no sign-in prompt; the person is whoever is signed in to Teams. It reuses the portal's pages: Get help (the "Describe your problem" search over Employee Help, then the form), Request something (the catalog), My tickets (timeline, replies, rating) and a ticket page. "Open in browser" goes to the full site for docs and everything else. Every `/teams` request needs a valid Teams sign-in for your tenant and IT Hub's app; it shows only what the person sees as a requester. Teams sign-on needs three things added to the Microsoft sign-in app registration (an Application ID URI with the internet address, an `access_as_user` scope, and Teams' own apps pre-authorized): "Set it up for me" (decision 43) adds them, or the docs list them. | The spec's "a personal tab embeds the portal", without opening the whole site to the internet: the tab's paths accept only a Teams sign-in from your tenant, the same check Access makes. |
| D | The bot | `/new` or plain text starts a ticket: Claude (Haiku, when AI is on) suggests the title, category and urgency on a confirmation card, under up to three matching Employee Help articles ("This solved it" counts as a deflection, as in the portal). The person edits and confirms; the ticket's channel is Teams. `/status INC-000123` and `/mytickets` answer with cards. Each ticket opened in Teams has one card in the chat, **updated in place** as it moves (status, who has it, the last reply), with Reply, and after resolving "It's fixed" / "Still not working" and the rating. IT's public replies also arrive as messages. Pasted screenshots are attached to the ticket (scanned like any file); other files are added in the tab. | As the spec, with the portal's deflection. With AI off, the title is the first line and IT triages as usual. |
| E | Who the bot can message | Teams lets a bot message a person only once the app is installed for them. Recommended: the Teams admin installs and pins the app for everyone with an **app setup policy** (Teams admin center → Setup policies → Installed apps). IT Hub records each installation as Teams reports it, so approvers get approval cards without having opened the app first. Without the policy, only people who open the app get Teams messages; everyone else keeps email. | No extra Graph permission. (The alternative, a Graph permission that lets IT Hub install the app for any user itself, is broader than needed.) |
| F | Teams notifications | Teams becomes a third channel in each person's notification preferences, next to email and in-app: **on by default for people who have used the bot or the tab** (the spec's rule), off for everyone else; email stays on for everyone (the spec's "email for all events"). Approval cards go to every approver the bot can reach, plus the email as today. Admin → Teams picks two channels from the teams the app has been added to: an **IT channel** (a card for each new P1/P2 incident, or one raised to P1/P2, updated as it moves) and an **announcements channel** for the major-incident broadcast (posted when the flag is set, updated when it's cleared). | As the spec. Two channels, because a major incident is news for everyone and a P2 isn't. |
| G | Problems (PRB) | New → Investigating → Known error → Resolved → Closed (or Cancelled). Root cause, workaround and linked incidents (incident "caused by" problem). **Create problem** from incidents selected in the queue, and from the digest's recurring incidents. Agents see the problem and its workaround on each linked incident. Moving to **Known error** creates a KB page from the Known Error template (Symptoms, Cause, Workaround, Resolution, Applies to): written by Claude when AI is on (as "Draft KB article" does), otherwise filled from the problem's fields, in a book chosen in Admin (default: a "Known errors" book for IT staff). It follows decision 5: Knowledge Managers and Admins publish directly; an agent's page goes to review. Resolving a problem offers to resolve its open incidents with a note. No SLA clocks on problems. | The spec's "Known error publishes a KB page", inside the review rule you chose. |
| H | Changes (CHG) | Draft → Assessment → Awaiting approval → Scheduled → Implementing → Review → Closed (or Rejected, Failed, Backed out, Cancelled). **Standard**: from a pre-approved template (Admin → Changes), no approval, straight to Scheduled. **Normal**: approval by the change approval group. **Emergency**: one approval from the group is enough, and a review after implementation is required before closing. Fields as the spec: reason, risk, impact, affected services and sites, implementation, test and backout plans, and the window. **Risk** comes from a five-question questionnaire (editable in Admin) scored Low, Medium or High. Approval: any one member of the group approves a Low or Medium change; **High needs two members**; one rejection rejects; nobody approves their own change. Once approved, a change with a window **moves to Scheduled** by itself. Approve or reject from the Teams card, the email link (the existing signed-in approval page) or the change page. Incidents pending on a change link to it, and their agents are told when it finishes. No SLA clocks on changes. | The spec's CAB-lite. Two approvals for High risk is a common middle ground; say if you want one for everything. |
| I | Calendar and blackout windows | **Changes → Calendar** (agents and approvers): month and week views of scheduled changes, blackout windows and seasonal periods (harvest). Saving or approving a change warns about conflicts: another change in an overlapping window on the same service or site, or a blackout window. Admin → Changes → Blackout windows: name, dates, the services they cover (or all), and **warn** or **block**; a blocking window stops a Normal or Standard change from being scheduled in it, not an Emergency one. Blackout windows start empty in a new install, like the harvest calendar (decision 31). | As the spec. Emergencies can't wait for a blackout to end. |
| J | Permissions (`can()`) | Agents (`tickets.work`) work problems and changes as they do incidents. Members of the change approval group decide changes (checked per change, like other approvals). New system actions: `changes.configure` (Admins: the approval group, risk questions, Standard templates, blackout windows, the Known errors book) and `teams.configure` (Admins). The calendar is visible to agents and approval group members. | One permission helper, as everywhere. |
| K | Stand-ins for development and CI | A Teams stand-in, like the Entra, Graph, AD and NinjaOne ones: it plays the Bot Framework service (signs tokens with its own keys, which IT Hub trusts only through the SDK's cloud settings in development and tests), a Teams client (sends messages, presses card buttons, records what the bot sent, shows cards being updated) and the Teams host page for the tab (answers its single sign-on request with a token it signs). Never deployed. Playwright runs both acceptance flows against it; before the phase is done they're also run once in your tenant. | Every Teams path tested end to end in CI without a tenant. |
| L | Outbound hosts | Added to the FortiGate allowlist (install.md §4): `login.botframework.com` (the keys that sign Bot Framework tokens) and `smba.trafficmanager.net` (where the bot sends its messages). `login.microsoftonline.com` and `graph.microsoft.com` are already allowed. Nothing inbound: Teams comes in through the tunnel. | Decision 10a said Teams hosts are added in Phase 4. |

Open items answered: the change approval group is a directory group chosen in Admin (decision 48), and there are no Standard changes to start with (decision 49). The plan was approved as proposed (decision 47).

### 13.2 Key designs

**Teams SDK in IT Hub.** `@microsoft/teams.apps` 2.2 (with `@microsoft/teams.api` and `@microsoft/teams.cards`) runs inside the web app through a small custom HTTP adapter: the SDK registers its `/api/teams/messages` route on the adapter, and a Next.js route handler passes each request to it. That route isn't a `handle()` endpoint (no session, CSRF origin check or OpenAPI entry): it speaks the Bot Framework protocol, and the SDK checks every request's token (issuer, audience = the bot's app ID, signing keys, service URL). The worker has its own SDK app instance for sending (proactive messages and card updates), on a new `teams` queue with retries and pacing (429s are retried after the delay Teams asks for). The SDK's experimental Socket Mode (an outbound connection, no public address) isn't used: the SDK marks it for development only.

**People.** A Teams activity carries the person's Entra object ID and tenant. Activities from another tenant are refused. The person is matched on `users.entra_object_id`, else by email or UPN (decision 34 a), looked up through the bot's member API; someone not yet in IT Hub is added as a requester, as Microsoft sign-in does. Guests are refused (decision 2a).

**Conversation references.** `teams_conversation_refs` (§6): one per person's chat with the bot and one per team channel, saved when the app is installed (for a person or a team), when someone messages the bot, and refreshed on each message. Uninstalling removes them. A card IT Hub may update later is recorded in a new `teams_cards` table (ticket or approval, conversation, activity ID, kind), so the worker can update it in place.

**Cards.** Built with `@microsoft/teams.cards` from one module per card (ticket, new-ticket confirmation, help articles, approval, P1/P2 post, major incident). Buttons use Universal Actions (`Action.Execute`): the bot receives the person's identity with the click, checks with `can()` that they may do it (rate, reply, decide this approval), records it (channel Teams, audited like any other change) and returns the updated card. An approval card, once decided, shows "Approved by Lee at 10:42" for everyone it was sent to.

**Notifications.** `notify()` gains the Teams channel: for each person with a chat reference and Teams on for that event, it queues a `teamsSend` job in the same transaction. The message is a short card with the ticket and two links: open it in the tab (a Teams deep link to the ticket) or in the browser. Preferences show the Teams column only once the app is set up. P1/P2 and major-incident channel posts are their own jobs, posted once and then updated.

**The tab.** `/teams/tab` is a small page that loads TeamsJS (`@microsoft/teams-js`), asks Teams for a single sign-on token, and sends it to `/teams/api/session`. IT Hub checks the token against Microsoft's signing keys (your tenant, the sign-in app as audience, the `access_as_user` scope, not a guest), finds the person as above, and sets a session cookie for `/teams` only (`Secure`, `HttpOnly`, `SameSite=None`, `Partitioned`, 8 hours). The pages under `/teams` are the portal's own components, with links kept inside `/teams`. The server actions they call accept this session; everything else in IT Hub ignores it. Pages under `/teams` send a CSP whose `frame-ancestors` lists Teams' hosts (only there; the rest of IT Hub stays `'self'`). The app package's manifest has the personal tab (with "Open in browser"), the bot (personal and team scopes, the three commands), the internet address in `validDomains`, and `webApplicationInfo` with the sign-in app's ID and Application ID URI.

**Admin → Teams.**
1. What's needed first: remote access on, Microsoft sign-in set up.
2. The bot's app ID and client secret, with **Save and check** (a Bot Framework token from Entra).
3. The messaging endpoint to paste into the bot registration, and the Cloudflare Bypass steps (proposal B).
4. Teams single sign-on for the tab: **Set it up for me**, or the manual steps.
5. **Download the app package**, with the Teams admin center steps (upload; add to the setup policy, proposal E).
6. The IT and announcements channels, from the teams the app is in.
7. Status: people and teams reached, the last message received, the last send error. A `teams` health check (degraded, not down, when sending fails).

**Problems.** `problem_details` (§6) holds the root cause, the workaround and the known-error page. The ticket page shows them for problems, with the linked incidents (add and remove). The queue's bulk bar gains **Create problem**: a new problem linked to the selected incidents, with the first one's title, for the agent to edit. "Known error" creates the page (proposal G) and links it to the problem and to its incidents (as "cites KB" links). The weekly digest's recurring incidents become "recurring incidents without a problem record", each with **Create problem**.

**Changes.** `change_details` and its service and site tables (§6). The change form: type (and template for Standard), reason, the risk questions with the resulting level, impact, services and sites, plans, window and implementer. Its approval rows use the existing approval model (`GROUP` source: any member may decide; two rows for High risk, which need two different people), so the approval page, the email link and the Teams card share one decision path. Conflict checks run on save, on approval and when the calendar loads. Status changes are audited and notify the implementer, the group and linked incidents' agents. Standard templates fill the fields and the task checklist.

**Settings** (`src/server/settings.ts`): `teams.enabled`, `teams.botAppId`, `teams.itChannel`, `teams.announcementsChannel`; `changes.approvalGroupId`, `changes.riskQuestions` (questions, answers and their points, and the Low/Medium/High thresholds), `problems.knownErrorBookId`. Stored secret: `teams_bot_client_secret`.

**Schema.** The Phase 4 models already in §6 (`problem_details`, `change_details`, `change_affected_services`, `change_affected_sites`, `standard_change_templates`, `blackout_windows`, `blackout_window_services`, `teams_conversation_refs`), plus `teams_cards` and `users.teams_used_at` (when the person first used the bot or the tab, for proposal F's default). Hand-written constraints are in `prisma/sql/0005_p4_problems_changes_teams.sql` (window order, an Emergency change always needs a review, one target per conversation reference and card, one card per ticket or approval per conversation). The state machines for problems and changes go in `state-machines.ts`, unit tested like the others: `changeMoves()` narrows the change machine by type (a Standard change goes straight to Scheduled, the others through approval, which alone decides Approved or Rejected) and sends a change that needs a review through Review; Implementing ends Closed (successful), Failed or Backed out. A change needs its window before it goes for approval, so an approved change always moves to Scheduled. Deciding an approval and seeing the calendar are `can()` checks on the resource (`approval.decide`, `changes.viewCalendar`): nobody decides an approval for a change they raised or implement, override or not.

### 13.3 Checklist

#### 13.3.1 Foundations
- [x] Migration: the Phase 4 models and `teams_cards`; `pnpm db:check-drift` clean.
- [x] Problem and change state machines with unit tests; settings, the stored secret, `can()` actions with authz tests.

#### 13.3.2 Problems
- [x] Service and ticket page: root cause, workaround, linked incidents; Create problem from the queue and from the digest.
- [x] Known error → KB page (Claude or the template; decision 5's review); resolving linked incidents.

Notes from the build:
- A problem is IT's own record (`isInternalRecord`, which covers changes too): agents raise it, the raising agent is its requester and assignee, and it gets no SLA clocks, no requester notices, no AI triage or summary panel, and **internal notes only** (the service refuses a public reply; an emailed reply to one goes to the review queue).
- The Known error page goes in the book in `problems.knownErrorBookId`. On first use IT Hub creates a "Known errors" book that only IT can see (overrides: agents view/create/update, KM and Admin everything) and saves its ID there.
- A page Claude writes is always sent to review and tagged `ai-generated`, whoever moved the problem. A page made from the template follows decision 5: KM and Admin publish directly, an agent's page goes to review. Moving to Known error again reuses the page, and an incident linked later cites it too.
- Resolving a problem needs notes ("what fixed it for good"). A box, ticked by default, resolves its open incidents with the same notes and code Fixed, and their requesters are told as usual.
- The weekly digest's recurring incidents leave out pairs a live problem already covers, and offer Create problem.

#### 13.3.3 Changes
- [x] Service and form: types, Standard templates, risk questionnaire, plans, window, services and sites.
- [x] Approvals through the group (two for High), auto-Scheduled, email link; conflicts and blackout windows; incidents pending on a change.
- [x] Changes → Calendar; Admin → Changes (approval group, risk questions, templates, blackout windows, Known errors book).

Notes from the build:
- Agents raise changes at **Changes → New change** (`/changes/new`, also linked from the new-ticket form) and edit them at `/changes/KEY/edit` while in Draft or Assessment only; after that, Withdraw to assessment unlocks it and it needs approving again. A change is an internal record like a problem: no SLA clocks, internal notes only. The raising agent is its requester; the implementer is the ticket's assignee (the form defaults to "Me").
- The window is typed in the business time zone (`NEXT_PUBLIC_BUSINESS_TIMEZONE`, default America/New_York) and stored as instants.
- Risk is the sum of the picked answers' points against the Admin's Medium/High thresholds. Every question has to be answered before a Normal or Emergency change goes for approval, along with the reason, the implementation and backout plans and the window. A Standard change skips the questions (Low) and goes straight to Scheduled with the same checks; its template's checklist becomes the change's tasks.
- Each Send for approval is a new round of approval rows for the change approval group (decision 48); a Normal High-risk change gets two rows in the round and needs two different members. Nobody in the round may be its requester or implementer, or someone who already approved in it. Withdrawing to Assessment cancels the open rows. Group members get the approval email with a link to `/approvals/ID?via=email` (the decision is made on the page). The last approval moves it to Scheduled; a rejection to Rejected, with the reason required.
- Conflicts show on the change, on its approval page and in the calendar: blackout windows over its window (one with no services ticked covers every service), and other changes awaiting approval, scheduled or implementing that share a service or site in an overlapping window. A **blocking** blackout window stops Send for approval, Schedule and the approval itself for Normal and Standard changes; Emergency changes and other changes are only warned.
- An incident can be put Pending on a change (`CHG-…`): it's linked (Related), and when the change ends (Closed, Failed or Backed out) the agents of its open waiting incidents are told ("change.finished"). Failed and Backed out need notes; a change that needs a review (every Emergency change) goes through Review, and leaving Review needs the review notes.
- **Changes** in the header (agents and the approval group) is the calendar: month and week, approved changes solid and the rest dashed, blackout windows (red blocking, amber warning) and the service desk's seasonal periods; Draft, Cancelled and Rejected changes are left off. **Admin → Changes** has the approval group (AD or Entra groups only), the risk questions, Standard changes (who approved each and when is recorded; one that's been used can't be deleted, only turned off), blackout windows and the Known errors book.
- New notification events: `change.approved`, `change.rejected` (to its requester and implementer), `change.moved` (in-app) and `change.finished` (to waiting incidents' agents). The approval-needed event now covers changes too.

#### 13.3.4 Teams foundations
- [x] The SDK in the web app and the worker, the Teams stand-in, people and conversation references, Admin → Teams, the app package, the `teams` health check.

Notes from the build:
- The Teams SDK (2.2.1) runs inside Next.js: it registers its messaging route on IT Hub's `NextAdapter`, and `POST /api/teams/messages` hands each request to it, so the SDK keeps the Bot Framework protocol and checks every token (issuer, the bot's app ID as audience, Teams' signing keys, the service address). The endpoint answers 503 while Teams is off, 429 over 1,200 requests a minute and 413 over 512 KB. It reads the settings again every 5 seconds, so turning Teams off or changing the bot takes effect there within 5 seconds.
- IT Hub gets the bot's own token itself (client credentials against the tenant's token endpoint) instead of through MSAL, so **Save and check** can say what Entra didn't like (wrong or expired secret, unknown app ID, unknown tenant) and the stand-in can issue tokens. The bot is single-tenant in Microsoft sign-in's tenant; the secret is the `teams_bot_client_secret` stored secret (a Docker secret of that name wins).
- People: matched on the Entra object ID Teams sends, else on the email or UPN from the bot's member lookup (the object ID is then linked). Someone new is added as a requester, as Microsoft sign-in would. Guests (by role, or a `#EXT#` UPN) are told no; disabled accounts are told to call IT; activities from another tenant are dropped without a reply. The first message sets `teamsUsedAt`.
- Conversation references: one per person's chat with the bot, saved on install and on every message (refreshed if Teams moves it), removed on uninstall or when a send gets 403/404; one per channel of each team the app is in, kept in step with Teams' channel events. Each change is audited.
- Sending is from the worker's `teams` queue: a 429 waits for Retry-After (up to 30 seconds, three times) before the job's own retries. The last send and the last send error, like the last activity, are log-style state (not audited) for Admin → Teams and the `teams` health check, which is degraded (never down) when the last send failed.
- **Admin → Teams** has seven sections: what's needed first (remote access and Microsoft sign-in), registering the bot, the messaging endpoint and the three Cloudflare Access bypass paths, Teams single sign-on for the tab, the app package, the IT and announcements channels, and status with **Send me a test message**.
- The app package (manifest v1.19 and two icons drawn in code) is built at `/api/teams/package` once remote access, Microsoft sign-in and the bot are set up. Its version is 1.0.N, raised whenever the manifest changes, so Teams takes a new upload as an update.
- Until the bot's conversation was built (13.3.5), it answered a message with "Hi NAME. This is IT Hub: you're connected."
- The Teams stand-in (`pnpm teams:dev`, port 4900, `docker/dev/teams`) plays the Bot Framework's keys and tokens, Teams' connector and a Teams client. IT Hub trusts it only when `TEAMS_CLOUD_URL` points at it (development and tests).

#### 13.3.5 The bot
- [x] `/new` and plain text with the help articles and the confirmation card, `/status`, `/mytickets`, the ticket card updated in place, replies, rating, screenshots.

Notes from the build:
- Commands work with or without a slash: `new …`, `status KEY` (a ticket key on its own works too), `mytickets`, `help`; greetings get the help and "thanks" a short answer. Anything else is a new ticket in the person's words, so "New starter needs a laptop" stays whole: only `new` on its own or `/new …` is the command. `status` without a key, or a key that isn't theirs, lists their open tickets (it doesn't say whether the ticket exists).
- A new ticket: "typing…", then one card: up to three pages that match (searched as the person; the whole message first, then any of its words; never sensitive pages), each with **This solved it** (a deflection, as in the portal), then the title, category (incident categories, "Parent > Child", or Not sure), urgency (High: I can't work / Medium / Low) and details to check, **Open ticket** and **Cancel**, and **Add it to KEY** for their three newest open tickets. With AI on and the new **Teams: new tickets** switch (Admin → AI, on by default), Claude's fast model suggests the title, category and urgency (the message is data in the prompt; 8 seconds at most, then the plain suggestion); the card says AI filled it in. Without it, the title is the first line and urgency Medium. Tickets from the bot are incidents with channel Teams; IT retypes a request as usual.
- Buttons are Universal Actions handled as the person through the ticket service (the same `can()` checks, audit and notifications as the portal): Open ticket, Add it to, Reply, **It's fixed** (closes a resolved ticket now: the new `confirmFixed()` and `ticket.confirm` action, requester only), **Still not working** (a reply, which reopens it), the rating, Show. A refusal (a title too short, a ticket they can't act on any more) is shown on the card, which stays as it was. A reply to a closed ticket opens a new one (proposal G), and the card becomes the new ticket's.
- Each ticket has one card in the person's chat (`teams_cards`): the card a ticket was opened from, or the latest one `status` or Show sent, whose predecessor turns into "This ticket's latest card is further down this chat". The rows are delivery bookkeeping (which message shows which ticket), not audited. Status changes, field changes, messages, ratings, deletion and restore queue `teams:ticketCard` for tickets that have a card (only while Teams is on; changes within 2 seconds share one update), and the worker redraws each card for the person whose chat it's in; a message they deleted is forgotten. IT's public replies also arrive as plain-text messages ("Alex Agent in IT replied on INC-… (title): …") in those chats, except the author's own. The Teams notification channel (13.3.7) has to leave out tickets that already have a card, or people would hear twice.
- Screenshots pasted into the chat are downloaded with the bot's token, only from the conversation's own Teams host (the token never goes elsewhere), at most five a message and 20 MB each, checked to be PNG, JPEG, GIF or WebP by their bytes, and stored as the person's upload (scanned like any file) until the ticket claims them. Other files go in the tab. Cards are plain Adaptive Card JSON (version 1.5, checked in unit tests) rather than `@microsoft/teams.cards`' builders: the same JSON, easier to test.
- The stand-in plays the Teams client's side of cards too: `/_test/press` clicks a button with the card's inputs as filled in, and IT Hub's answer replaces the card; pasted pictures come from its own attachment address. Its address (http://localhost:4900) has a small chat page for trying the bot by hand.

#### 13.3.6 The tab
- [x] Single sign-on and the `/teams` session, the `/teams` pages, the CSP, "Set it up for me" for Teams sign-on.

Notes from the build:
- The tab's own routes are under `/teams/api`, not `/api/teams`: the sign-in is `POST /teams/api/session`, and files are `POST /teams/api/files` (upload) and `GET /teams/api/files/{id}` (download, the same permission and scan checks as `/api/files`). That keeps everything the tab needs behind the one `/teams/` Cloudflare Access bypass, and outside the proxy, which buffers request bodies (10 MB at most) and would cut uploads short.
- `/teams/tab` loads TeamsJS 2.59.0 and asks Teams for the token without a prompt. A ticket key in the tab's sub-page (a deep link, 13.3.7's notifications) opens that ticket. Opened outside Teams, or refused, it says so and links to the same page in the browser.
- The token is checked with `jose` against Microsoft's keys for your tenant (`login.microsoftonline.com/{tenant}/discovery/v2.0/keys`): v2 tokens (the sign-in app's client ID as audience) and v1 tokens (Microsoft's `sts.windows.net` issuer, the Application ID URI as audience), the `access_as_user` scope, your tenant, and not a guest (`acct`, a foreign `idp`, or `#EXT#` in the name). The person is found or added as the bot does, in the bot's words when refused. The last sign-in and the last refusal (with why, never the token) are log-style records shown in Admin → Teams, section 4.
- The session is a stateless signed cookie (`ith_teams`: the user and an expiry, HMAC with a key derived from the app key; `Path=/teams`, 8 hours, `HttpOnly; Secure; SameSite=None; Partitioned`). It ends with the account, or when Teams is turned off.
- Only the proxy says a request is the tab's: it sets `x-ith-surface: teams` on `/teams` pages and their server actions, and strips it from every other page request. With it, `getActor()` reads only the tab's cookie, and acts as a **requester**, whatever roles the person has (IT staff use the browser for IT's work). Tickets and replies made in the tab have channel Teams. The proxy doesn't run on `/api`, where only the browser's session counts; a forged header there can only swap to the same person's narrower tab session.
- The pages under `/teams`: Get help (describe the problem with help articles, the catalog, open tickets), My tickets, a ticket (the requester's view, with replies, files, rating and approvals shown but decided elsewhere) and catalog requests. They're the portal's components; a small context (`PortalSurfaceProvider`) keeps their links and uploads inside `/teams`. "Open in browser" opens the same page on the full site.
- Pages under `/teams` send `frame-ancestors 'self'` plus Teams' and Microsoft 365's hosts (`teams.microsoft.com` and its subdomains, `teams.cloud.microsoft`, `*.cloud.microsoft`, `*.skype.com`, `*.office.com`, `*.microsoft365.com`), and `connect-src` adds `res.cdn.office.net`, where TeamsJS checks Teams' hosts. The rest of IT Hub stays `frame-ancestors 'self'`. The list is confirmed in your tenant (desktop, web, mobile).
- **Set it up for me** (Admin → Microsoft sign-in) now also sets up Teams sign-on once remote access is on: the Application ID URI (`api://<internet address>/<client ID>`), the `access_as_user` scope, v2 tokens, and Teams' two client apps as pre-authorized. Without remote access the step is skipped and says why.
- The Teams stand-in plays Teams' host page: `GET /tab?user=…` frames `TEAMS_TAB_URL` (default `http://localhost:3000/teams/tab`) and answers TeamsJS, single sign-on included (`&sub=KEY` for a deep link; `&token=none|wrong-scope|wrong-audience|wrong-key` for refusals), with tokens signed by keys it serves at `/login/{tenant}/discovery/v2.0/keys`.

#### 13.3.7 Notifications and approvals in Teams
- [x] The Teams channel in preferences, approval cards (changes and catalog requests), P1/P2 posts, the major-incident broadcast.

Notes from the build:
- Teams is a third channel in `notify()` and in notification settings, shown only while Teams is on. Its default is on for people who have used the bot or the tab (`users.teams_used_at`); "A request or a change needs my approval" is on for anyone the bot can reach (the app is installed for them, by a setup policy say). A person's own choice wins, and saving the default stores nothing, so the default keeps following them. Settings say when the app isn't installed for them yet.
- No double messages: a ticket that already has its card in the person's chat (13.3.5) gets no Teams notification, since the card updates in place.
- A notification is a short card: the title and a line, "Open in Teams" (a deep link to the tab, `https://teams.microsoft.com/l/entity/{bot app ID}/ithub?context={"subEntityId":"INC-…"}`, for the requester's own events) and "Open in browser". IT's events (assigned, breaches, approvals) open the browser only, since the tab is a requester's IT Hub.
- **Approval cards.** "Needs my approval" in Teams is the approval's card, not a message: the request or change (risk, window in the person's time zone, implementer), the request's or change's own words, a note box, Approve and Reject (a reject needs the note: "Say why, so they know."). Pressing one goes through `decideApproval` or the change approval service with `via: TEAMS`, the same checks as the approval page (only the bot can record Teams; the browser's action can't). The answer replaces the card; the worker then redraws every card of the ticket's approvals for the person whose chat it's in, so everyone it was sent to sees "Approved by Sam Security" and the buttons go. A High-risk change's two approvals share one card: the first approver's card says it waits for someone else in the group, the others' cards show "Approved by … (1 of 2)". The raiser and implementer never get it (they can't decide), and an old copy they press says so.
- The audit records the channel (`… approved by Sam Security via teams`), and the approval page says "Approved by Sam Security in Teams" (or "(from the email)").
- **Channel posts** (`teams_cards` kind `IT_CHANNEL` and `MAJOR_INCIDENT`): a P1 or P2 incident (new, or raised to one) is posted in the IT channel; a major incident is broadcast in the announcements channel, with "Get help from IT" (the portal). Both update in place as the incident moves: cleared ("IT no longer treats this as a major incident"), resolved ("IT has fixed this"), deleted. Nothing new is posted for a resolved or deleted incident. Posting once is a claim row made before sending (a unique index), so two jobs at once post once; a claim left by a crash is taken over after 5 minutes.
- Everything is sent by the worker (`teams:notify`, `teams:approvalCard`, `teams:ticketCard`), queued after the change commits; Teams turned off since then means nothing is sent.

#### 13.3.8 Seed, docs and acceptance
- [x] Seed: demo problems with known errors, changes across the calendar, Standard templates, a blackout window, and Teams demo data for the stand-in.
- [x] Docs: `docs/deploy/teams.md` (bot registration, the Cloudflare bypasses, Teams sign-on, the app package and setup policy, channels, firewall), install.md, the user guides.
- [x] Playwright for each flow; full test run; `docker compose up`; acceptance (§13.4), including one run in your tenant (yours to do: see below). 2026-12-07: Vitest 669 passed (8 skipped: the BookStack, IMAP and PDF export tests need their servers; the IMAP and export ones then passed against local ones, 9 tests); Playwright 146 passed (2 skipped, BookStack); typecheck, lint, Prettier and `pnpm db:check-drift` clean. The first full runs found three specs relying on what ran before them (an exact review count, Teams' people count, and the bot endpoint closing at once after the new acceptance spec turned Teams off); they now don't. `install.sh` updating the scratch install from before Phase 4: the Phase 4 migration applied, web, worker and tunnel healthy, Caddy answers on port 80, `/api/health/deep` reports `teams: ok (off)` (disk and backup down only for the sandbox's reasons: a nearly full disk, and the install stopped for six days), and the two new guides added to its existing guides book, once. Acceptance:
  1. Met in Playwright with the stand-in (`teams-acceptance.spec.ts`): Riley sends `/new` and a description, gets the help article, confirms the card (a Teams ticket); Alex picks it up and replies in the browser; the card updates in place ("With: Alex Agent") and the reply arrives; `/mytickets` and the tab list it; Alex resolves it; Riley presses It's fixed and rates it 5 from the card (Closed, CSAT 5). Then once in your tenant with a real Teams client.
  2. Met in Playwright with the stand-in (`teams-approvals.spec.ts`): Alex sends a Normal change with a window for approval; Sam (IT-Security, the approval group) gets the card and presses Approve; the change is Scheduled, the card says "Approved by Sam Security", the audit log records it as made in Teams, and the approval page shows "in Teams". Then once in your tenant.

Notes from the build:
- The demo seed (`scripts/lib/demo-itil.ts`, loaded once, also into an existing demo install) has three problems (a known error with its published page in the Known errors book, one under investigation, one resolved by a change), seven changes from last week to next month (closed, backed out, an emergency change in review, a Standard and a Normal change scheduled, one waiting for Sam's approval with an incident pending on it, a draft), three Standard templates (decision 49: demo only), a blocking month-end blackout window, IT-Security as the change approval group, and the Teams stand-in's people (Riley, Avery, Sam, Alex) and channels with the IT and announcements channels picked. Teams itself stays off: Admin → Teams with the stand-in's bot turns it on (README).
- The guides gain "IT Hub in Microsoft Teams" (everyone) and "Problems and changes (for IT)". Guides now come in sets, one marker each: an install that has the guides gets a new set in its guides book once, leaving pages with the same title alone; a guides book in the recycle bin waits for its restore, and one deleted for good stays gone.
- Acceptance 1 is `tests/e2e/teams-acceptance.spec.ts` (`/new`, the help article, the card, IT's reply and the card updating, `/mytickets` and the tab, It's fixed and the rating); acceptance 2 is `tests/e2e/teams-approvals.spec.ts`.

### 13.4 How Phase 4 acceptance will be checked

1. **An employee opens and tracks a ticket entirely in Teams.** Playwright with the stand-in: the employee sends `/new` and a description, sees help articles, confirms the card; an agent (in the browser) picks it up, replies and resolves; the employee's card updates in place, the reply arrives, `/mytickets` and the tab list the ticket, and the employee confirms the fix and rates it from the card. Then once in your tenant with a real Teams client.
2. **An approver approves a change from a Teams card, and the change moves to Scheduled.** Playwright with the stand-in: an agent submits a Normal change with a window; a member of the approval group gets the card, presses Approve; the change is Scheduled, the card shows who approved it, and the audit log records the decision as made in Teams. Then once in your tenant.

### 13.5 Risks and notes

- Microsoft's documentation site was unreachable from the build environment: the design follows the SDK's code (2.2.1) and Microsoft's announcements, and the setup steps are confirmed in your tenant before the phase is called done.
- Some people report the Developer Portal failing with "multitenant bot creation is deprecated" even for single-tenant bots. The Azure Bot resource is the fallback (the Teams channel itself is free).
- Uploading a custom app needs a Teams admin, and your Teams app policies must allow custom apps (at least for this one).
- Three path groups skip Cloudflare Access (proposal B). Everything under `/teams` needs a valid Teams sign-in; the compiled scripts are public but hold no data or secrets; the bot path accepts only Bot Framework tokens for IT Hub's bot.
- The tab's session cookie is a third-party cookie inside Teams (it's marked `Partitioned` so browsers that limit third-party cookies still keep it for the tab). Which Teams clients accept it is confirmed in your tenant (desktop, web, mobile); where one doesn't, the tab offers "Open in browser" instead.
- Teams limits how fast a bot may send. A major-incident broadcast is one channel post, not a message per person; per-person messages are paced by the worker.
