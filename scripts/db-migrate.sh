#!/usr/bin/env bash
# `pnpm db:migrate --name <name>`: create + apply a migration in dev, then regenerate the client.
# Remember to append any hand-written SQL from prisma/sql/ to the new migration if needed.
set -euo pipefail
pnpm exec prisma migrate dev "$@"
pnpm exec prisma generate
