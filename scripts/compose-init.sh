#!/usr/bin/env bash
# Prepares the host folders and secret files the Compose stack expects. Safe to re-run:
# existing secrets are never overwritten. install.sh runs this for you.
#   sudo ITHUB_ROOT=/srv/ithub scripts/compose-init.sh
set -euo pipefail
ROOT="${ITHUB_ROOT:-/srv/ithub}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

mkdir -p "$ROOT"/data/{postgres,redis,files,caddy,caddy-config,tunnel} "$ROOT"/backups/{base,db,wal,files} "$ROOT"/secrets
# Caddy's config: the app rewrites it from Admin → Address and HTTPS. Until then, plain HTTP.
[[ -f "$ROOT/data/caddy-config/Caddyfile" ]] || cp "$REPO/docker/caddy/Caddyfile" "$ROOT/data/caddy-config/Caddyfile"
if [[ $EUID -eq 0 ]]; then
  # web, worker and the tunnel connector run as uid 1000 (node)
  chown -R 1000:1000 "$ROOT/data/files" "$ROOT/data/caddy-config" "$ROOT/data/tunnel"
  chmod 700 "$ROOT/data/caddy-config" "$ROOT/data/tunnel"   # the TLS key and the tunnel token, if any
  chown -R 999:999 "$ROOT/backups/wal"    # postgres (uid 999) archives WAL here
  chmod 700 "$ROOT/secrets"
else
  # Not root (a trial on a workstation): containers can't be given ownership, so open the
  # folders they write to. Fine for a trial; production runs this as root.
  chmod 777 "$ROOT/data/files" "$ROOT/backups/wal" "$ROOT/data/caddy-config" "$ROOT/data/tunnel"
  chmod 666 "$ROOT/data/caddy-config/Caddyfile"
fi

gen() { # gen <name> — random 32-byte base64 secret, only if missing
  local f="$ROOT/secrets/$1"
  if [[ ! -s "$f" ]]; then
    openssl rand -base64 32 | tr -d '\n' > "$f"
    echo "created secret $1"
  fi
}
placeholder() { # placeholder <name> — empty file; fill in before use
  local f="$ROOT/secrets/$1"
  if [[ ! -e "$f" ]]; then
    : > "$f"
    [[ -n ${QUIET_PLACEHOLDERS:-} ]] || echo "created EMPTY secret $1 (fill it in: see docs/deploy/secrets.md)"
  fi
}

gen db_password
gen auth_secret
gen app_encryption_key
placeholder entra_client_secret
placeholder bookstack_token_id
placeholder bookstack_token_secret

# Docker secrets are bind-mounted with the file's ownership; the app containers run as uid 1000,
# postgres as 999. Group-readable by a shared group keeps the files out of reach of other users.
if [[ $EUID -eq 0 ]]; then
  chgrp -R 1000 "$ROOT/secrets"
  chmod 440 "$ROOT"/secrets/*
else
  chmod 444 "$ROOT"/secrets/*
fi
echo "ready: $ROOT"
