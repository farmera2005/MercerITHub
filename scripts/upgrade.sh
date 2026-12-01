#!/usr/bin/env bash
# Upgrade (or roll back) the stack to a git tag. Run from the app checkout on the VM:
#   scripts/upgrade.sh v0.2.0
# Steps: pre-upgrade database dump → checkout tag → build images → start → wait for health.
# The previous version's images stay tagged, so rolling back is: scripts/upgrade.sh <old tag>
# (add --skip-build if its images are still present).
set -euo pipefail

TAG="${1:?usage: scripts/upgrade.sh <git tag> [--skip-build]}"
SKIP_BUILD="${2:-}"
ROOT="${ITHUB_ROOT:-/srv/ithub}"
COMPOSE=(docker compose)
STAMP="$(date +%Y%m%d-%H%M%S)"
CURRENT="$(git describe --tags --always 2>/dev/null || echo unknown)"

echo "== Upgrading from ${CURRENT} to ${TAG}"

echo "== Pre-upgrade database dump"
mkdir -p "$ROOT/backups/db"
"${COMPOSE[@]}" exec -T postgres pg_dump -U ithub -d ithub -Fc > "$ROOT/backups/db/pre-upgrade-${CURRENT}-to-${TAG}-${STAMP}.dump"
echo "   saved backups/db/pre-upgrade-${CURRENT}-to-${TAG}-${STAMP}.dump"

echo "== Checking out ${TAG}"
git fetch --tags --quiet
git -c advice.detachedHead=false checkout --quiet "${TAG}"

export APP_VERSION="${TAG}"
if [[ "${SKIP_BUILD}" != "--skip-build" ]]; then
  echo "== Building images (the running version keeps serving until 'up')"
  # Refresh the build's copy of the firewall CA (EXTRA_CA_FILE in .env), if there is one.
  EXTRA_CA_FILE="$(sed -n 's/^EXTRA_CA_FILE=//p' .env 2>/dev/null | tail -n 1)" ITHUB_ROOT="$ROOT" \
    bash scripts/compose-init.sh >/dev/null
  "${COMPOSE[@]}" build
fi

echo "== Starting ${TAG} (migrations run first, in the migrate container)"
"${COMPOSE[@]}" up -d --remove-orphans

echo "== Waiting for health"
for _ in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T web node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo "== ${TAG} is up. Set APP_VERSION=${TAG} in .env so plain 'docker compose up' keeps this version."
    exit 0
  fi
  sleep 5
done
echo "!! ${TAG} did not become healthy. See: docker compose logs web worker migrate" >&2
echo "!! Roll back with: scripts/upgrade.sh ${CURRENT} --skip-build" >&2
exit 1
