#!/usr/bin/env bash
# Fails if the migrated database differs from prisma/schema.prisma, i.e. a schema change
# has no migration, or Prisma would try to drop hand-written SQL objects.
set -euo pipefail
out="$(pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script 2>/dev/null)"
if ! grep -q "This is an empty migration" <<<"$out"; then
  echo "Schema drift detected. Prisma would run:" >&2
  echo "$out" >&2
  exit 1
fi
echo "No schema drift."
