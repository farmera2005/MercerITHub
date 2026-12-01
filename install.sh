#!/usr/bin/env bash
# Mercer Landmark IT Hub — installer for Docker.
#
#   sudo ./install.sh            Install on this server, or change its settings later (re-run it).
#                                Asks a few questions, then builds, starts and checks everything.
#   sudo ./install.sh --yes      Unattended: no questions. Settings come from .env and/or the
#                                environment (APP_HOST=…, TLS_MODE=…); secret values from
#                                CLOUDFLARE_API_TOKEN, ENTRA_CLIENT_SECRET, TLS_CERT_FILE, TLS_KEY_FILE.
#   ./install.sh --trial         Try it on this computer: demo content, test users, no Entra or
#                                Cloudflare needed. Opens on http://localhost:3000.
#   ./install.sh --trial-remove  Stop the trial and delete its data.
#   ./install.sh --check         Only check whether this machine is ready.
#
# Options: --root DIR (where data, backups and secrets live; default /srv/ithub), --no-build.
# Full guide: docs/deploy/install.md
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
REPO=$(pwd)

MODE=install
ASSUME_YES=false
NO_BUILD=false
ROOT_ARG=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --trial) MODE=trial ;;
    --trial-remove) MODE=trial-remove ;;
    --check) MODE=check ;;
    -y | --yes) ASSUME_YES=true ;;
    --no-build) NO_BUILD=true ;;
    --root) ROOT_ARG="${2:?--root needs a folder}"; shift ;;
    --root=*) ROOT_ARG="${1#--root=}" ;;
    -h | --help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see ./install.sh --help)" >&2; exit 2 ;;
  esac
  shift
done

# ── output
if [[ -t 1 ]]; then B=$'\033[1m' G=$'\033[32m' Y=$'\033[33m' R=$'\033[31m' D=$'\033[2m' N=$'\033[0m'; else B="" G="" Y="" R="" D="" N=""; fi
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
ok() { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
note() { printf '  %s%s%s\n' "$D" "$*" "$N"; }
die() { printf '\n%sCan'"'"'t continue:%s %s\n' "$R" "$N" "$*" >&2; exit 1; }
trap 'die "a command failed (line $LINENO). Fix the problem above, then run the installer again; it picks up where it left off."' ERR

# ── questions (bash 3.2 compatible, so --trial also runs on macOS)
can_ask() { [[ $ASSUME_YES == false && -t 0 ]]; }
ask() { # ask VAR "Question" "default" [required]
  local var=$1 q=$2 def=${3:-} req=${4:-} ans
  if ! can_ask; then
    [[ -z $def && -n $req ]] && die "$q: no value (set it in .env or the environment, or run without --yes)"
    printf -v "$var" '%s' "$def"
    return
  fi
  while true; do
    if [[ -n $def ]]; then read -r -p "  $q [$def]: " ans || true; else read -r -p "  $q: " ans || true; fi
    ans=${ans:-$def}
    if [[ -n $ans || -z $req ]]; then printf -v "$var" '%s' "$ans"; return; fi
    echo "    This one is needed."
  done
}
ask_secret() { # ask_secret VAR "Question" has_current(true/false) [required]
  local var=$1 q=$2 has=$3 req=${4:-} ans
  if ! can_ask; then printf -v "$var" '%s' ""; return; fi
  while true; do
    if [[ $has == true ]]; then read -r -s -p "  $q [press Enter to keep the current one]: " ans || true
    else read -r -s -p "  $q: " ans || true; fi
    echo
    if [[ -n $ans || $has == true || -z $req ]]; then printf -v "$var" '%s' "$ans"; return; fi
    echo "    This one is needed."
  done
}
confirm() { # confirm "Question" default(y/n)
  local def=${2:-y} ans
  can_ask || { [[ $def == y ]]; return; }
  read -r -p "  $1 [$( [[ $def == y ]] && echo Y/n || echo y/N )]: " ans || true
  ans=${ans:-$def}
  [[ $ans == [yY]* ]]
}

# ── .env
ENV_FILE=.env
KNOWN_KEYS="APP_VERSION APP_NAME APP_HOST APP_URL TLS_MODE ACME_EMAIL ITHUB_ROOT ENTRA_TENANT_ID ENTRA_CLIENT_ID BREAKGLASS_ENABLED BREAKGLASS_ALLOWED_CIDRS BUSINESS_TIMEZONE LOG_LEVEL HTTP_PORT HTTPS_PORT BACKUP_AT EXTRA_CA_FILE"
env_get() { # value from the environment, else from .env (inline "# comments" removed)
  local key=$1 v
  v=$(printenv "$key" 2>/dev/null || true)
  if [[ -z $v && -f $ENV_FILE ]]; then
    v=$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/' || true)
  fi
  printf '%s' "$v"
}
is_known() { case " $KNOWN_KEYS " in *" $1 "*) return 0 ;; esac; return 1; }

GUID_RE='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

# ── machine checks
version_ge() { # version_ge 2.24.0 2.20 → true
  local a b i
  IFS=. read -r -a a <<<"$1"
  IFS=. read -r -a b <<<"$2"
  for i in 0 1 2; do
    if ((${a[i]:-0} > ${b[i]:-0})); then return 0; fi
    if ((${a[i]:-0} < ${b[i]:-0})); then return 1; fi
  done
  return 0
}
port_in_use() { # port_in_use 443 → prints what holds it
  if command -v ss >/dev/null; then ss -Hltnp "sport = :$1" 2>/dev/null | head -n 1
  elif command -v lsof >/dev/null; then lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | sed -n 2p
  fi
}
check_machine() { # check_machine <ports…>
  step "Checking this machine"
  command -v docker >/dev/null || die "Docker isn't installed. Install Docker Engine and the Compose plugin: https://docs.docker.com/engine/install/"
  docker info >/dev/null 2>&1 || die "Docker isn't running, or this user can't use it. Start Docker, or run the installer with sudo."
  ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null)"
  local cv
  cv=$(docker compose version --short 2>/dev/null | sed 's/^v//') || true
  [[ -n $cv ]] || die "The Docker Compose plugin is missing ('docker compose'). Install docker-compose-plugin."
  version_ge "$cv" 2.24 || die "Docker Compose $cv is too old; 2.24 or later is needed."
  ok "Docker Compose $cv"
  if [[ -r /proc/meminfo ]]; then
    local mem_gb=$(( $(awk '/^MemTotal/ {print $2}' /proc/meminfo) / 1024 / 1024 ))
    if ((mem_gb >= 8)); then ok "${mem_gb} GB memory"; else warn "${mem_gb} GB memory: 8 GB is the minimum, 16 GB recommended."; fi
  fi
  local where=$1; shift
  while [[ ! -d $where ]]; do where=$(dirname "$where"); done
  local free_gb=$(( $(df -Pk "$where" | awk 'NR==2 {print $4}') / 1024 / 1024 ))
  if ((free_gb >= 20)); then ok "${free_gb} GB free for data ($where)"; else warn "only ${free_gb} GB free under $where: allow at least 20 GB (data, backups, images)."; fi
  if [[ -n $(dc ps -q 2>/dev/null || true) ]]; then
    ok "IT Hub is already running here (ports $* are its own)"
    return
  fi
  local p held
  for p in "$@"; do
    held=$(port_in_use "$p" || true)
    if [[ -n $held && $held != *docker* ]]; then
      die "port $p is already used by another program:
    $held
  Stop it, or (for the main install) set HTTP_PORT / HTTPS_PORT in .env."
    fi
  done
  ok "ports $* are free"
}

# ── HTTPS from the image builds (a TLS-inspecting firewall needs its CA in them)
# Hosts the builds download from: npm packages, Prisma engines, Go modules for Caddy.
BUILD_HOSTS="registry.npmjs.org binaries.prisma.sh proxy.golang.org sum.golang.org"

# Tries each build host from a container that has only the public CAs, as the builds do (the
# server's own curl may trust a firewall CA that IT installed on it). One "host result" per line.
container_tls_check() { # container_tls_check [extra CA file]
  local args=(--rm)
  [[ ${BUILD_NETWORK:-} == host ]] && args+=(--network host)
  [[ -n ${1:-} ]] && args+=(-v "$(cd "$(dirname "$1")" && pwd)/$(basename "$1"):/extra-ca.pem:ro" -e NODE_EXTRA_CA_CERTS=/extra-ca.pem)
  # shellcheck disable=SC2086 # BUILD_HOSTS is a word list on purpose
  docker run "${args[@]}" "${DOCKERHUB_PREFIX:-docker.io/}library/node:24-bookworm-slim" node -e '
    Promise.all(process.argv.slice(1).map((h) =>
      fetch("https://" + h + "/", { method: "HEAD", signal: AbortSignal.timeout(15000) }).then(
        () => h + " ok",
        (e) => h + " " + (e.cause?.code || e.name || "error")))).then((r) => console.log(r.join("\n")));' $BUILD_HOSTS
}
tls_all_ok() { [[ -n $1 ]] && ! grep -qv ' ok$' <<<"$1"; }
cert_failures() { awk '$2 ~ /CERT|SELF_SIGNED|UNABLE_TO/ { print $1 }' <<<"$1" | xargs; }

# Makes sure the image builds (and the app) can use HTTPS; sets EXTRA_CA_FILE when the firewall
# inspects TLS: this server's own certificate store if it already trusts the firewall, else asks.
check_build_tls() {
  local result failing current bundle
  current=$(env_get EXTRA_CA_FILE)
  if [[ -n $current ]]; then
    [[ -f $current ]] || die "EXTRA_CA_FILE ($current) doesn't exist."
    result=$(container_tls_check "$current" 2>/dev/null) || { warn "couldn't test HTTPS from a container (is Docker Hub reachable?)"; return; }
    tls_all_ok "$result" && { ok "HTTPS from the image builds works (with $current)"; return; }
  else
    result=$(container_tls_check 2>/dev/null) || { warn "couldn't test HTTPS from a container (is Docker Hub reachable?)"; return; }
    tls_all_ok "$result" && { ok "HTTPS from the image builds works"; return; }
  fi
  failing=$(cert_failures "$result")
  if [[ -z $failing ]]; then
    warn "some hosts the image builds need don't answer; allow them on the firewall (docs/deploy/install.md §4):"
    grep -v ' ok$' <<<"$result" | sed 's/^/      /'
    return
  fi
  warn "HTTPS from containers to $failing fails certificate checks: the firewall inspects TLS."
  for bundle in /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt; do
    [[ -s $bundle && $bundle != "$current" ]] || continue
    if tls_all_ok "$(container_tls_check "$bundle" 2>/dev/null)"; then
      export EXTRA_CA_FILE=$bundle
      ok "this server already trusts the firewall's CA, so the builds and the app use its certificate store ($bundle)"
      return
    fi
  done
  can_ask || die "set EXTRA_CA_FILE to the firewall's CA certificate (PEM) and run the installer again."
  local ca
  ask ca "Path to the firewall's CA certificate (PEM; image builds and Microsoft sign-in need it)" "" required
  [[ -f $ca ]] || die "no file at $ca"
  result=$(container_tls_check "$ca" 2>/dev/null)
  tls_all_ok "$result" || die "with $ca, HTTPS still fails for: $(grep -v ' ok$' <<<"$result" | xargs). Is it the CA that signs the firewall's inspection certificates?"
  export EXTRA_CA_FILE=$ca
  ok "HTTPS from the image builds works with $ca"
}

# Docker Compose for this install.
COMPOSE=(docker compose)
dc() { "${COMPOSE[@]}" "$@"; }
service_status() { # service_status web → "running healthy 0"
  dc ps -a --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}' 2>/dev/null |
    awk -F'|' -v s="$1" '$1 == s { print $2, ($3 == "" ? "-" : $3), $4 }'
}
wait_for_app() {
  step "Waiting for IT Hub to start"
  local deadline=$(( $(date +%s) + ${1:-600} )) st dots=false
  while true; do
    st=$(service_status migrate)
    if [[ $st == exited* && ${st##* } != 0 ]]; then
      dc logs --tail 40 migrate || true
      die "the database migration failed (log above)."
    fi
    if [[ $(service_status web) == "running healthy"* && $(service_status worker) == "running healthy"* ]]; then
      [[ $dots == true ]] && echo
      ok "database migrated, web app and worker healthy"
      return
    fi
    if (( $(date +%s) > deadline )); then
      dc ps -a || true
      dc logs --tail 30 web worker || true
      die "IT Hub didn't become healthy in time (status and logs above)."
    fi
    printf '.'
    dots=true
    sleep 5
  done
}

# Microsoft sign-in was set up in the setup wizard (stored in the database), not in .env.
entra_in_app() {
  [[ -n $(dc ps -q postgres 2>/dev/null) ]] || return 1
  [[ $(dc exec -T postgres psql -U ithub -d ithub -Atc "SELECT
        (SELECT count(*) FROM settings WHERE key IN ('entra.tenantId', 'entra.clientId') AND value <> '\"\"'::jsonb) = 2
        AND EXISTS (SELECT 1 FROM stored_secrets WHERE name = 'entra_client_secret')" 2>/dev/null) == t ]]
}

# The app's own check that it can fetch Entra's sign-in metadata: "ok|…", "down|<reason>" or
# "unknown|<why>". Microsoft sign-in can't start while it's down.
entra_health() {
  dc exec -T web node -e '
    fetch("http://127.0.0.1:3000/api/health/deep").then((r) => r.json()).then((j) => {
      const c = (j.checks || []).find((x) => x.name === "entra");
      console.log(c ? c.status + "|" + (c.detail || "") : "unknown|this version has no Entra check");
    }).catch((e) => console.log("unknown|" + e.message));' 2>/dev/null || echo "unknown|couldn't run the check"
}

# ── trial: everything on this computer, with test users and demo content
TRIAL_ROOT=./.data/trial
TRIAL_ENV=$TRIAL_ROOT/compose.env
trial_compose() { COMPOSE=(docker compose -p ithub-trial -f compose.yaml -f compose.dev.yaml --env-file "$TRIAL_ENV"); }

run_trial() {
  trial_compose
  check_machine "$REPO" 3000 4400 8443 5433
  [[ $NO_BUILD == true ]] || check_build_tls
  step "Preparing the trial in $TRIAL_ROOT"
  mkdir -p "$TRIAL_ROOT"
  {
    echo "# Trial stack (./install.sh --trial). Not for production."
    echo "APP_VERSION=trial"
    echo "APP_HOST=localhost"
    echo "APP_URL=http://localhost:3000"
    echo "ITHUB_ROOT=$TRIAL_ROOT"
    echo "LOG_LEVEL=warn"
    for k in DOCKERHUB_PREFIX BUILD_NETWORK BUILD_HTTPS_PROXY; do
      [[ -n $(printenv "$k" 2>/dev/null || true) ]] && echo "$k=$(printenv "$k")"
    done
  } > "$TRIAL_ENV"
  ITHUB_ROOT=$TRIAL_ROOT bash scripts/compose-init.sh >/dev/null
  ok "folders and test secrets ready"
  trial_compose
  if [[ $NO_BUILD == false ]]; then
    step "Building the images (5 to 15 minutes the first time)"
    dc build
  fi
  step "Starting"
  dc up -d --remove-orphans
  wait_for_app 600
  if [[ -z $(dc exec -T postgres psql -U ithub -d ithub -Atc "SELECT 1 FROM system_state WHERE key = 'seed.demo'" 2>/dev/null) ]]; then
    step "Loading demo content (13 books, about 60 pages)"
    if ! dc run --rm -T worker node dist/scripts/seed.mjs --force > "$TRIAL_ROOT/seed.log" 2>&1; then
      tail -n 40 "$TRIAL_ROOT/seed.log"
      die "loading the demo content failed (log above; all of it is in $TRIAL_ROOT/seed.log)."
    fi
    ok "demo content loaded"
  fi
  cat <<EOF

${G}${B}IT Hub is running (trial).${N}

  Open ${B}http://localhost:3000${N} and click "Sign in with Microsoft". A test sign-in page
  lists made-up users; pick one to see that role:
    Kim Knowledge (Knowledge Manager)   Alex Agent (Agent)   Ada Admin (Admin)
    Riley Requester (employee)          Sam Security (Agent in the IT-Security group)

  Stop:          docker compose -p ithub-trial stop
  Start again:   ./install.sh --trial --no-build
  Remove it:     ./install.sh --trial-remove
EOF
}

remove_trial() {
  [[ -f $TRIAL_ENV ]] || die "no trial found in $TRIAL_ROOT."
  trial_compose
  step "Removing the trial"
  dc down --volumes --remove-orphans
  # Some files belong to container users; delete them from a container.
  docker run --rm -v "$REPO/.data:/d" "${DOCKERHUB_PREFIX:-docker.io/}library/redis:8-alpine" rm -rf /d/trial 2>/dev/null ||
    rm -rf "$TRIAL_ROOT"
  ok "trial stopped and its data deleted (images stay; 'docker image prune' frees them)"
}

# ── production install
SECRETS_CHANGED=false
put_secret() { # put_secret name value
  local f="$ROOT/secrets/$1"
  [[ -s $f && $(cat "$f") == "$2" ]] && return 0
  SECRETS_CHANGED=true
  printf '%s' "$2" > "$f"
  chgrp 1000 "$f" 2>/dev/null || true
  chmod 440 "$f"
}
secret_set() { [[ -s "$ROOT/secrets/$1" ]]; }

run_install() {
  [[ $(uname -s) == Linux ]] || warn "the production stack is meant for a Linux server; use --trial to try it here."
  [[ $EUID -eq 0 ]] || die "run it with sudo (it creates $ROOT and sets file ownership): sudo ./install.sh"

  if [[ -f $ENV_FILE ]] && grep -qE '^DATABASE_URL=' "$ENV_FILE" && ! grep -qE '^APP_HOST=' "$ENV_FILE"; then
    die "this folder's .env is for local development (pnpm dev). The Docker install keeps its settings in
  .env too, so install from a separate checkout (the server's own clone), or move .env aside.
  To try IT Hub here instead: ./install.sh --trial"
  fi
  ROOT=${ROOT_ARG:-$(env_get ITHUB_ROOT)}
  ROOT=${ROOT:-/srv/ithub}
  local https_port http_port
  https_port=$(env_get HTTPS_PORT); https_port=${https_port:-443}
  http_port=$(env_get HTTP_PORT); http_port=${http_port:-80}
  check_machine "$ROOT" "$http_port" "$https_port"
  if [[ $ROOT == /srv/ithub ]] && ! findmnt -n "$ROOT" >/dev/null 2>&1; then
    warn "$ROOT isn't a separate (encrypted) disk. That's fine for a test; for production see 'Encrypt the data disk' in docs/deploy/install.md."
  fi
  check_build_tls

  step "Settings"
  if ! can_ask; then note "Using .env and the environment (--yes or no terminal)."
  elif [[ -f $ENV_FILE ]]; then note "Current values (from .env) are shown in brackets; press Enter to keep them."; fi

  ask APP_HOST "Address people will use, e.g. ithub.mercerlandmark.com" "$(env_get APP_HOST)" required
  APP_HOST=${APP_HOST#https://}; APP_HOST=${APP_HOST%%/*}
  [[ $APP_HOST =~ ^[A-Za-z0-9.-]+$ ]] || die "'$APP_HOST' isn't a host name."

  local tls_default
  tls_default=$(env_get TLS_MODE); tls_default=${tls_default:-cloudflare}
  if can_ask; then
    echo
    echo "  How should HTTPS certificates be made?"
    echo "    1) Let's Encrypt through Cloudflare DNS (recommended; needs a Cloudflare API token)"
    echo "    2) Your own certificate and key (PEM files, e.g. from your internal CA)"
    echo "    3) Caddy's own certificate authority (you install its root certificate on PCs)"
    local pick def_pick=1
    [[ $tls_default == custom ]] && def_pick=2
    [[ $tls_default == internal ]] && def_pick=3
    ask pick "Choose 1, 2 or 3" "$def_pick" required
    case $pick in 1) TLS_MODE=cloudflare ;; 2) TLS_MODE=custom ;; 3) TLS_MODE=internal ;; *) die "choose 1, 2 or 3" ;; esac
  else
    TLS_MODE=$tls_default
  fi
  [[ $TLS_MODE =~ ^(cloudflare|custom|internal)$ ]] || die "TLS_MODE must be cloudflare, custom or internal."

  mkdir -p "$ROOT"
  local cf_token="" cert_file="" key_file=""
  ACME_EMAIL=$(env_get ACME_EMAIL)
  case $TLS_MODE in
    cloudflare)
      ask ACME_EMAIL "Email for Let's Encrypt notices" "$ACME_EMAIL" required
      cf_token=$(printenv CLOUDFLARE_API_TOKEN || true)
      if [[ -z $cf_token ]]; then
        note "Cloudflare → My Profile → API Tokens → 'Edit zone DNS', limited to your zone."
        ask_secret cf_token "Cloudflare API token" "$(secret_set cloudflare_api_token && echo true || echo false)" required
      fi
      [[ -n $cf_token ]] || secret_set cloudflare_api_token || die "a Cloudflare API token is needed (CLOUDFLARE_API_TOKEN)."
      ;;
    custom)
      cert_file=$(printenv TLS_CERT_FILE || true)
      key_file=$(printenv TLS_KEY_FILE || true)
      if [[ -z $cert_file ]] && { ! secret_set tls_cert || confirm "Replace the current certificate?" n; }; then
        ask cert_file "Certificate file (PEM, with the full chain)" "" required
        ask key_file "Private key file (PEM)" "" required
      fi
      if [[ -n $cert_file ]]; then
        grep -q "BEGIN CERTIFICATE" "$cert_file" 2>/dev/null || die "$cert_file isn't a PEM certificate."
        grep -q "PRIVATE KEY" "$key_file" 2>/dev/null || die "$key_file isn't a PEM private key."
      fi
      [[ -n $cert_file ]] || secret_set tls_cert || die "a certificate is needed (TLS_CERT_FILE and TLS_KEY_FILE)."
      ;;
  esac

  # Microsoft sign-in is set up in the browser, in the setup wizard (decision 24). Values already in
  # .env, or given to an unattended install as variables, still apply and take priority there.
  ENTRA_TENANT_ID=$(env_get ENTRA_TENANT_ID)
  ENTRA_CLIENT_ID=$(env_get ENTRA_CLIENT_ID)
  for v in ENTRA_TENANT_ID ENTRA_CLIENT_ID; do
    [[ -z ${!v} || ${!v} =~ $GUID_RE ]] || die "$v must look like 00000000-0000-0000-0000-000000000000."
  done
  local entra_secret=""
  entra_secret=$(printenv ENTRA_CLIENT_SECRET || true)
  local entra_ready=false
  if [[ -n $ENTRA_TENANT_ID && -n $ENTRA_CLIENT_ID ]] && { [[ -n $entra_secret ]] || secret_set entra_client_secret; }; then
    entra_ready=true
  elif entra_in_app; then
    entra_ready=true
  fi

  BREAKGLASS_ENABLED=$(env_get BREAKGLASS_ENABLED)
  if [[ $entra_ready == false ]]; then
    BREAKGLASS_ENABLED=true
    if can_ask; then
      echo
      note "Microsoft sign-in is set up afterwards, in the browser. Until then you sign in with an"
      note "emergency (break-glass) admin account, which only works from the addresses you give here."
    fi
  elif can_ask; then
    if confirm "Keep an emergency (break-glass) admin account for when Microsoft sign-in is down?" "$([[ $BREAKGLASS_ENABLED == true ]] && echo y || echo n)"; then
      BREAKGLASS_ENABLED=true
    else
      BREAKGLASS_ENABLED=false
    fi
  fi
  BREAKGLASS_ENABLED=${BREAKGLASS_ENABLED:-false}
  BREAKGLASS_ALLOWED_CIDRS=$(env_get BREAKGLASS_ALLOWED_CIDRS)
  if [[ $BREAKGLASS_ENABLED == true ]]; then
    local cidr_default=$BREAKGLASS_ALLOWED_CIDRS
    if [[ -z $cidr_default && -n ${SSH_CLIENT:-} ]]; then cidr_default="${SSH_CLIENT%% *}/32"; fi
    ask BREAKGLASS_ALLOWED_CIDRS "Admin workstation addresses allowed to use it (comma-separated, e.g. 10.10.20.15/32)" "$cidr_default" required
    [[ $BREAKGLASS_ALLOWED_CIDRS =~ ^[0-9A-Fa-f:./,\ ]+$ ]] || die "'$BREAKGLASS_ALLOWED_CIDRS' doesn't look like addresses (CIDR, comma-separated)."
  fi

  local tz_default
  tz_default=$(env_get BUSINESS_TIMEZONE); tz_default=${tz_default:-America/New_York}
  ask BUSINESS_TIMEZONE "Time zone" "$tz_default" required
  if [[ -d /usr/share/zoneinfo && ! -f /usr/share/zoneinfo/$BUSINESS_TIMEZONE ]]; then die "unknown time zone '$BUSINESS_TIMEZONE'."; fi

  APP_URL="https://$APP_HOST"; [[ $https_port != 443 ]] && APP_URL="$APP_URL:$https_port"
  if can_ask; then
    echo
    echo "  ${B}Summary${N}"
    echo "    Address:       $APP_URL"
    echo "    Certificates:  $TLS_MODE"
    echo "    Sign-in:       $([[ $entra_ready == true ]] && echo "Microsoft (Entra ID)" || echo "break-glass first, then Microsoft via the setup wizard")$([[ $BREAKGLASS_ENABLED == true ]] && echo ", break-glass from $BREAKGLASS_ALLOWED_CIDRS")"
    echo "    Data folder:   $ROOT"
    confirm "Install with these settings?" y || die "nothing was changed."
  fi

  step "Writing settings"
  [[ -f $ENV_FILE ]] && cp "$ENV_FILE" "$ENV_FILE.bak-$(date +%Y%m%d-%H%M%S)"
  local version
  version=$(git describe --tags --always --dirty 2>/dev/null || true)
  version=${version:-$(env_get APP_VERSION)}; version=${version:-local}
  local extra
  extra=$( [[ -f $ENV_FILE ]] && grep -E '^[A-Z_][A-Z0-9_]*=' "$ENV_FILE" | while IFS= read -r line; do is_known "${line%%=*}" || echo "$line"; done || true)
  {
    echo "# IT Hub settings, written by install.sh on $(date '+%Y-%m-%d %H:%M'). Re-run ./install.sh to change"
    echo "# them; lines it doesn't manage (at the end) are kept. Secrets are files in $ROOT/secrets."
    echo "APP_VERSION=$version"
    echo "APP_HOST=$APP_HOST"
    echo "APP_URL=$APP_URL"
    echo "TLS_MODE=$TLS_MODE"
    echo "ACME_EMAIL=$ACME_EMAIL"
    echo "ITHUB_ROOT=$ROOT"
    echo "ENTRA_TENANT_ID=$ENTRA_TENANT_ID"
    echo "ENTRA_CLIENT_ID=$ENTRA_CLIENT_ID"
    echo "BREAKGLASS_ENABLED=$BREAKGLASS_ENABLED"
    echo "BREAKGLASS_ALLOWED_CIDRS=$BREAKGLASS_ALLOWED_CIDRS"
    echo "BUSINESS_TIMEZONE=$BUSINESS_TIMEZONE"
    echo "LOG_LEVEL=$(env_get LOG_LEVEL | grep . || echo info)"
    local k v
    for k in APP_NAME HTTP_PORT HTTPS_PORT BACKUP_AT EXTRA_CA_FILE; do
      v=$(env_get "$k"); [[ -n $v ]] && echo "$k=$v"
    done
    [[ -n $extra ]] && { echo "# Your own additions"; echo "$extra"; }
  } > "$ENV_FILE.new"
  mv "$ENV_FILE.new" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
  ok ".env written"

  local ca_before
  ca_before=$(cksum < .data/build-ca.pem 2>/dev/null || true)
  EXTRA_CA_FILE=$(env_get EXTRA_CA_FILE) ITHUB_ROOT=$ROOT QUIET_PLACEHOLDERS=1 bash scripts/compose-init.sh | sed 's/^/  /'
  # The app reads the firewall CA when it starts, like a secret.
  [[ $(cksum < .data/build-ca.pem) != "$ca_before" ]] && SECRETS_CHANGED=true
  [[ -n $cf_token ]] && put_secret cloudflare_api_token "$cf_token"
  [[ -n $entra_secret ]] && put_secret entra_client_secret "$entra_secret"
  if [[ -n $cert_file ]]; then
    put_secret tls_cert "$(cat "$cert_file")"
    put_secret tls_key "$(cat "$key_file")"
  fi
  ok "secrets stored in $ROOT/secrets (readable by root and the app only)"

  if [[ $NO_BUILD == false ]]; then
    step "Building the images (5 to 15 minutes the first time; later builds reuse most of it)"
    dc build
  fi

  step "Starting"
  local was_running
  was_running=$(dc ps -q web 2>/dev/null || true)
  dc up -d --remove-orphans
  if [[ -n $was_running && $SECRETS_CHANGED == true ]]; then
    # The app reads secrets when it starts; a changed secret alone doesn't make Compose restart it.
    dc up -d --force-recreate --no-deps web worker caddy
  fi
  wait_for_app 900

  step "Checking HTTPS through Caddy"
  # Straight to this machine: no proxy from the environment, and the name resolved locally.
  local curl_opts=(-sS -o /dev/null -w '%{http_code}' --max-time 10 --noproxy '*' --resolve "$APP_HOST:$https_port:127.0.0.1")
  [[ $TLS_MODE != cloudflare ]] && curl_opts+=(-k)
  local code="" i
  for i in $(seq 1 36); do
    code=$(curl "${curl_opts[@]}" "https://$APP_HOST:$https_port/api/health" 2>/dev/null || true)
    [[ $code == 200 ]] && break
    sleep 5
  done
  if [[ $code == 200 ]]; then
    ok "$APP_URL answers$([[ $TLS_MODE == cloudflare ]] && echo " with a valid Let's Encrypt certificate")"
  else
    warn "HTTPS isn't answering yet. Caddy's log:"
    dc logs --tail 15 caddy | sed 's/^/    /' || true
    [[ $TLS_MODE == cloudflare ]] && note "Usually the Cloudflare token (needs Zone → DNS → Edit on the zone) or outbound access to Let's Encrypt."
  fi

  local signin_problem=""
  if [[ $entra_ready == true ]]; then
    step "Checking Microsoft sign-in"
    local result=""
    for i in 1 2 3; do
      result=$(entra_health)
      [[ $result == ok\|* ]] && break
      sleep 5
    done
    case $result in
      ok\|*) ok "the app reaches Microsoft Entra ID, so sign-in can start" ;;
      down\|*)
        signin_problem=${result#*|}
        warn "Microsoft sign-in can't start: $signin_problem"
        note "The sign-in button can't work until this is fixed. The app retries on every sign-in, so no"
        note "restart is needed (except for a new firewall CA: run the installer again for that)." ;;
      *) warn "couldn't check Microsoft sign-in: ${result#*|}" ;;
    esac
  fi

  if [[ $BREAKGLASS_ENABLED == true ]]; then
    local have
    have=$(dc exec -T postgres psql -U ithub -d ithub -Atc "SELECT count(*) FROM users WHERE kind = 'BREAK_GLASS' AND is_active" 2>/dev/null || echo 0)
    if [[ $have == 0 ]]; then
      step "Creating the break-glass admin account"
      note "Shown ONCE: store it in the password vault and add the TOTP secret to an authenticator app."
      dc run --rm -T migrate node dist/scripts/breakglass.mjs create breakglass
    else
      ok "break-glass account already exists (rotate it: docker compose run --rm migrate node dist/scripts/breakglass.mjs rotate breakglass)"
    fi
  fi

  if [[ -z $(dc exec -T postgres psql -U ithub -d ithub -Atc "SELECT 1 FROM system_state WHERE key = 'backup.last_success'" 2>/dev/null) ]]; then
    step "Taking the first backup"
    dc run --rm -T backup once | tail -n 1 | sed 's/^/  /'
  fi

  cat <<EOF

${G}${B}IT Hub is installed: $APP_URL${N}

EOF
  [[ $TLS_MODE == internal ]] && cat <<EOF
  ${B}Certificates:${N} install Caddy's root certificate on PCs (e.g. by Group Policy), or browsers warn:
    $ROOT/data/caddy/caddy/pki/authorities/local/root.crt

EOF
  if [[ $entra_ready == true ]]; then
    cat <<EOF
  ${B}Sign in${N} with Microsoft. In the Entra app registration, the redirect URI must be:
    $APP_URL/api/auth/callback/entra
EOF
    [[ -n $signin_problem ]] && cat <<EOF
  ${Y}Not working yet:${N} $signin_problem
  Check it any time at $APP_URL/api/health/deep (the "entra" line).
EOF
  else
    cat <<EOF
  ${B}Finish setting up in the browser.${N} Open $APP_URL from an allowed address
  ($BREAKGLASS_ALLOWED_CIDRS), choose "Emergency access" and sign in with the break-glass account.
  The setup wizard opens and walks through Microsoft sign-in, sites, settings and the BookStack import.
EOF
  fi
  cat <<EOF

  Also:
    - Internal DNS: point $APP_HOST at this server.
    - Monitoring: alert on $APP_URL/api/health/deep (status "down" or HTTP 503).
    - Backups run nightly into $ROOT/backups; rehearse a restore with scripts/restore-rehearsal.sh.

  Useful commands (from $(pwd)):
    docker compose ps                  status
    docker compose logs -f web worker  logs
    sudo ./install.sh                  change settings
    scripts/upgrade.sh <tag>           upgrade to a release
EOF
}

case $MODE in
  check)
    ROOT=${ROOT_ARG:-$(env_get ITHUB_ROOT)}
    check_machine "${ROOT:-/srv/ithub}" 80 443
    check_build_tls
    ok "ready to install: sudo ./install.sh"
    ;;
  trial) run_trial ;;
  trial-remove) remove_trial ;;
  install) run_install ;;
esac
