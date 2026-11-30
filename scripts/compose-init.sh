#!/usr/bin/env bash
# Prepares the host folders and secret files the Compose stack expects. Safe to re-run:
# existing secrets are never overwritten.
#   sudo ITHUB_ROOT=/srv/ithub scripts/compose-init.sh
set -euo pipefail
ROOT="${ITHUB_ROOT:-/srv/ithub}"

mkdir -p "$ROOT"/data/{postgres,redis,files,caddy} "$ROOT"/backups/{base,db,wal,files} "$ROOT"/secrets
chown -R 1000:1000 "$ROOT/data/files"   # web/worker run as uid 1000 (node)
chown -R 999:999 "$ROOT/backups/wal"    # postgres (uid 999) archives WAL here
chmod 700 "$ROOT/secrets"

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
    echo "created EMPTY secret $1 (fill it in: see docs/deploy/secrets.md)"
  fi
}

gen db_password
gen auth_secret
gen app_encryption_key
placeholder entra_client_secret
placeholder cloudflare_api_token
placeholder bookstack_token_id
placeholder bookstack_token_secret

chmod 400 "$ROOT"/secrets/*
# Docker secrets are bind-mounted with the file's ownership; the app containers run as uid 1000,
# postgres as 999. Group-readable by a shared group keeps the files out of reach of other users.
chgrp -R 1000 "$ROOT/secrets" 2>/dev/null || true
chmod 440 "$ROOT"/secrets/*
echo "ready: $ROOT"
