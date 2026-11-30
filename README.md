# Mercer Landmark IT Hub

Self-hosted IT documentation wiki (BookStack-style) and ITIL 4 service desk, with Claude answering questions from the docs and recommending fixes on tickets.

- Requirements: [`docs/SPEC.md`](docs/SPEC.md) · Decisions: [`docs/DECISIONS.md`](docs/DECISIONS.md) · Plan: [`PLAN.md`](PLAN.md)
- Conventions for contributors (and Claude): [`CLAUDE.md`](CLAUDE.md)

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

The full Docker Compose stack (Caddy, web, worker, Postgres, Redis, ClamAV, Gotenberg, backups) arrives with Phase 1 §7.2.

## Checks

| Command | What it does |
|---------|--------------|
| `pnpm lint` | ESLint (zero warnings) |
| `pnpm typecheck` | Next.js route types + `tsc --noEmit` |
| `pnpm test` | Vitest: `unit` project, then `db` project against `<database>_test` |
| `pnpm db:check-drift` | Fails if the migrated DB and `prisma/schema.prisma` differ |
| `pnpm build` | Production build (standalone output) |
