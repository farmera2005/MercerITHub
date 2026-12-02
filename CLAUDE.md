# CLAUDE.md

Mercer Landmark IT Hub: a self-hosted IT documentation wiki (BookStack-style) plus an ITIL 4 service desk, with Claude answering from the docs and recommending fixes on tickets.

## Read first

- `docs/SPEC.md`: the original requirements. Don't edit it.
- `docs/DECISIONS.md`: answers and approved deviations. **Wins over the spec.** Add new decisions here.
- `PLAN.md`: stack, repo layout, key designs, the full Prisma schema and the current phase checklist.

## How we work

- Build one phase at a time, in checklist order (`PLAN.md` §7 for Phase 1, §10 for Phase 2, §12 for Phase 3). Before calling a phase done: run all tests, run `docker compose up`, and check every acceptance criterion. Don't start the next phase until the owner confirms.
- Ask the owner about open items (listed at the bottom of `DECISIONS.md`) before the phase that needs them. Ask one question at a time.
- Commit on the session's development branch and push. Don't open pull requests unless asked.

## Conventions (from the spec)

- Validate every input with zod. Share schemas between the UI, the API and OpenAPI (`features/*/schemas.ts`).
- All permission checks go through one helper: `can(actor, action, resource)` in `src/server/authz`. Never check roles inline, in components, routes or services.
- Every create, update or delete writes an audit event **in the same transaction**: use `mutate(actor, async (tx) => …)` and call `audit(tx, …)` inside it. A path that turns out to write nothing calls `unchanged()` instead.
- Feature folders: `src/features/docs`, `src/features/tickets`, `src/features/ai`, `src/features/integrations` (plus `src/features/admin`). Next.js routes in `src/app` stay thin and call feature services.
- Vitest for unit tests, Playwright for main flows. Keep the seed script (`pnpm db:seed`) producing realistic demo data (sites, docs, tickets).
- Settings are made in the browser (setup wizard, Admin); the installer asks nothing (decision 25). New settings go in `src/server/settings.ts`, not `.env`.
- No secrets in the repo: `.env.example` only. Production secrets come from Docker secrets (`/run/secrets/*`). Secrets an admin enters in the app (the setup wizard) go through `src/server/stored-secrets.ts`: encrypted with the app key, never logged or audited, and a Docker secret file of the same name wins (decision 24).

## Project rules (from the plan)

- **Server-only code** lives in `src/server` and `src/features/*/service`. Import `server-only` there. Client components never import Prisma or services.
- **Search and AI use the same permission filter** as the UI: join `resolved_permissions` on `principal_key = ANY(actor.principalKeys)`. Any change to overrides, role defaults, shelf membership or moves must recompute it in the same transaction.
- **Sensitive pages** are never chunked, embedded or sent to any AI API, and that includes content included from them. They are keyword-searchable for permitted users.
- **Content** is stored as ProseMirror JSON, plus sanitized HTML and plain text rendered on the server. Every block keeps a stable `id`, which is its `#anchor`. Never trust client HTML: render it from JSON, then run it through DOMPurify.
- **Database:**
  - Tables and columns are snake_case (`@map` / `@@map`). IDs are UUID v7.
  - Declare GIN and BRIN indexes in Prisma; put hand-written SQL (triggers, CHECK constraints, partial indexes, views) in `prisma/sql/` and append it to the migration.
  - Embeddings live in the `vec` Postgres schema, outside Prisma.
  - `pnpm db:check-drift` must report no changes.
- **API:** declare each endpoint with `defineEndpoint()` in `src/features/<feature>/endpoints.ts`, and implement the route under `src/app/api/v1` with `handle(endpoint, fn)`. `handle()` covers auth, the CSRF origin check, zod validation and problem+json errors. Add every endpoint list to `src/server/openapi.ts`, which serves `/api/v1/openapi.json`.
- **Files** go through the `Storage` interface. They're served only by the permission-checked `/api/files/[id]` route, and only after ClamAV marks them `CLEAN`.
- **Logging:** use the pino logger (`src/server/logger.ts`), never `console.*` in app code. Never log secrets, tokens or page/ticket bodies.
- **AI calls** (Phase 3+) go through the provider wrapper in `src/features/ai`. Models are Admin settings, never hard-coded. Ticket and email text is untrusted data in prompts.

## Next.js 16

This is Next.js 16.4. Its APIs differ from older versions: `proxy.ts` replaces middleware, request APIs (`params`, `cookies()`, `headers()`) are async, and route handlers get `params` as a Promise. Read the bundled docs in `node_modules/next/dist/docs/` before using an unfamiliar API (see `AGENTS.md`). Cache Components are **off** on purpose (decision #17), because the nonce-based CSP needs dynamic rendering.

## Commands

| Command | Use |
|---------|-----|
| `pnpm dev` | Dev server (needs Postgres and Redis; see README) |
| `pnpm lint` / `pnpm format` / `pnpm typecheck` | Static checks (CI runs all three) |
| `pnpm test` | All Vitest tests (`--project unit` or `--project db` to narrow) |
| `pnpm db:migrate` | Create and apply a migration in dev (append any `prisma/sql/*.sql` to it) |
| `pnpm db:deploy` | Apply migrations (CI, containers) |
| `pnpm db:check-drift` | Must print "No schema drift." |
| `pnpm build` | Production build |

Database tests are named `*.db.test.ts`. They run one file at a time against `<db>_test`, which is recreated on every run. Call `resetDb()` from `tests/db.ts` in `beforeEach`.
