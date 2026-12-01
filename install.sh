#!/usr/bin/env bash
# Mercer Landmark IT Hub — installer for Docker.
#
#   sudo ./install.sh            Install on this server, or update it (re-run after `git pull`).
#                                Asks nothing: checks the machine, builds, starts and prints the
#                                address to open. Everything else is set up in the browser.
#   sudo ./install.sh --yes      The same (kept for scripts that pass it).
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
NO_BUILD=false
ROOT_ARG=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --trial) MODE=trial ;;
    --trial-remove) MODE=trial-remove ;;
    --check) MODE=check ;;
    -y | --yes) ;; # nothing to answer any more; kept for scripts that pass it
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


# ── .env
ENV_FILE=.env
KNOWN_KEYS="APP_VERSION ITHUB_ROOT HTTP_PORT HTTPS_PORT EXTRA_CA_FILE"
# Settings older installers kept in .env; they're set in the browser now (decision 25).
RETIRED_KEYS="APP_HOST APP_URL TLS_MODE ACME_EMAIL ENTRA_TENANT_ID ENTRA_CLIENT_ID BREAKGLASS_ENABLED BREAKGLASS_ALLOWED_CIDRS"
env_get() { # value from the environment, else from .env (inline "# comments" removed)
  local key=$1 v
  v=$(printenv "$key" 2>/dev/null || true)
  if [[ -z $v && -f $ENV_FILE ]]; then
    v=$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/' || true)
  fi
  printf '%s' "$v"
}
is_known() { case " $KNOWN_KEYS " in *" $1 "*) return 0 ;; esac; return 1; }
is_retired() { case " $RETIRED_KEYS " in *" $1 "*) return 0 ;; esac; return 1; }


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

# The CA a TLS-inspecting firewall signs with, from what it presents for host $1. Such a firewall
# sends its own CA along with the certificate it makes up for each site; if it sends only that
# certificate, the CA may be downloadable from the "CA Issuers" address in it. Prints PEM, or nothing.
presented_ca() {
  local out n uri tmp
  out=$(timeout 20 openssl s_client -connect "$1:443" -servername "$1" -showcerts </dev/null 2>/dev/null || true)
  n=$(grep -c -- "-----BEGIN CERTIFICATE-----" <<<"$out" || true)
  if (( n >= 2 )); then # the top of the chain it sent
    awk '/-----BEGIN CERTIFICATE-----/{c=""; on=1} on{c=c $0 "\n"} /-----END CERTIFICATE-----/{on=0; last=c} END{printf "%s", last}' <<<"$out"
    return
  fi
  uri=$(awk '/-----BEGIN CERTIFICATE-----/,/-----END CERTIFICATE-----/' <<<"$out" |
    openssl x509 -noout -ext authorityInfoAccess 2>/dev/null | sed -n 's/.*CA Issuers - URI:\(http[^ ,]*\).*/\1/p' | head -n 1)
  [[ -n $uri ]] || return 0
  tmp=$(mktemp)
  curl -fsS --max-time 15 -o "$tmp" "$uri" 2>/dev/null &&
    { openssl x509 -inform DER -in "$tmp" 2>/dev/null || openssl x509 -in "$tmp" 2>/dev/null; }
  rm -f "$tmp"
}

# Makes sure the image builds (and the app) can use HTTPS; sets EXTRA_CA_FILE when the firewall
# inspects TLS. Asks nothing: it takes the firewall's own CA from what the firewall presents, or
# this server's certificate store if that trusts the firewall. $1: where to keep a CA it finds.
check_build_tls() {
  local result failing current bundle h pem ca_pem="" fingerprints=""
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

  # 1. The firewall's own CA, from what it presents: one CA for every inspected host, and it has
  #    to make them all work before it's trusted.
  for h in $failing; do
    pem=$(presented_ca "$h")
    [[ -n $pem ]] || continue
    fingerprints+="$(openssl x509 -noout -fingerprint -sha256 <<<"$pem" 2>/dev/null)"$'\n'
    ca_pem=$pem
  done
  if [[ -n $ca_pem && $(sort -u <<<"$fingerprints" | grep -c .) == 1 ]]; then
    mkdir -p "$1"
    local file="$1/firewall-ca.pem"
    printf '%s' "$ca_pem" > "$file"
    chmod 644 "$file"
    if tls_all_ok "$(container_tls_check "$file" 2>/dev/null)"; then
      export EXTRA_CA_FILE=$file
      ok "using the firewall's certificate authority for the image builds and the app:"
      note "    $(openssl x509 -noout -subject <<<"$ca_pem" | sed 's/^subject= *//')"
      note "    $(openssl x509 -noout -fingerprint -sha256 <<<"$ca_pem" | sed 's/^.*Fingerprint=/SHA-256 /') (saved in $file)"
      return
    fi
    rm -f "$file"
  fi

  # 2. This server's certificate store, if IT installed the firewall's CA on it.
  for bundle in /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt; do
    [[ -s $bundle && $bundle != "$current" ]] || continue
    if tls_all_ok "$(container_tls_check "$bundle" 2>/dev/null)"; then
      export EXTRA_CA_FILE=$bundle
      ok "this server already trusts the firewall's CA, so the builds and the app use its certificate store ($bundle)"
      return
    fi
  done

  die "the firewall inspects HTTPS, and its certificate authority couldn't be found: it isn't sent with the
  certificates it makes, and this server doesn't trust it. Export it from the firewall (FortiGate: System →
  Certificates → the CA used for SSL inspection, as PEM), then run: sudo EXTRA_CA_FILE=/path/to/ca.pem ./install.sh"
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
  [[ $NO_BUILD == true ]] || check_build_tls "$REPO/.data"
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

run_install() {
  [[ $(uname -s) == Linux ]] || warn "the production stack is meant for a Linux server; use --trial to try it here."
  [[ $EUID -eq 0 ]] || die "run it with sudo (it creates $ROOT and sets file ownership): sudo ./install.sh"

  if [[ -f $ENV_FILE ]] && grep -qE '^DATABASE_URL=' "$ENV_FILE" && ! grep -qE '^(ITHUB_ROOT|APP_HOST)=' "$ENV_FILE"; then
    die "this folder's .env is for local development (pnpm dev). The Docker install keeps a few values in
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
  check_build_tls "$ROOT"

  # Everything else is set up in the browser (decision 25). .env keeps where the data lives, the
  # version and the firewall CA; settings that moved to the browser are taken out of it.
  step "Writing .env"
  local extra="" key line retired=""
  if [[ -f $ENV_FILE ]]; then
    cp -p "$ENV_FILE" "$ENV_FILE.bak-$(date +%Y%m%d-%H%M%S)"
    while IFS= read -r line || [[ -n $line ]]; do
      [[ $line =~ ^[[:space:]]*# || -z ${line// } ]] && continue
      key=${line%%=*}
      if is_known "$key"; then continue; fi
      if is_retired "$key"; then [[ -n ${line#*=} ]] && retired+=" $key"; continue; fi
      extra+="$line"$'\n'
    done < "$ENV_FILE"
  fi
  local version
  version=$(git describe --tags --always --dirty 2>/dev/null || true)
  {
    echo "# IT Hub install (written by install.sh). Settings are made in the browser: Admin."
    echo "APP_VERSION=${version:-$(env_get APP_VERSION | grep . || echo local)}"
    echo "ITHUB_ROOT=$ROOT"
    local k v
    for k in HTTP_PORT HTTPS_PORT EXTRA_CA_FILE; do
      v=$(env_get "$k"); [[ -n $v ]] && echo "$k=$v"
    done
    [[ -n $extra ]] && { echo "# Your own additions"; printf '%s' "$extra"; }
  } > "$ENV_FILE.new"
  mv "$ENV_FILE.new" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
  ok ".env written"
  [[ -n $retired ]] && note "Removed from .env, now set in the browser (Admin):$retired"

  local ca_before
  ca_before=$(cksum < .data/build-ca.pem 2>/dev/null || true)
  EXTRA_CA_FILE=$(env_get EXTRA_CA_FILE) ITHUB_ROOT=$ROOT QUIET_PLACEHOLDERS=1 bash scripts/compose-init.sh | sed 's/^/  /'
  # The app reads the firewall CA when it starts, like a secret.
  [[ $(cksum < .data/build-ca.pem) != "$ca_before" ]] && SECRETS_CHANGED=true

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

  step "Checking IT Hub through Caddy"
  local code="" i
  for i in $(seq 1 24); do
    code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 --noproxy '*' "http://127.0.0.1:$http_port/api/health" 2>/dev/null || true)
    [[ $code == 200 ]] && break
    sleep 5
  done
  if [[ $code == 200 ]]; then ok "IT Hub answers on port $http_port"
  else
    warn "IT Hub isn't answering through Caddy yet. Caddy's log:"
    dc logs --tail 15 caddy | sed 's/^/    /' || true
  fi

  # Microsoft sign-in, once it's set up in the browser: can the app reach Entra ID?
  local result signin_problem=""
  result=$(entra_health)
  case $result in
    ok\|not\ set\ up*) ;;
    ok\|*) ok "the app reaches Microsoft Entra ID, so Microsoft sign-in can start" ;;
    down\|*)
      signin_problem=${result#*|}
      warn "Microsoft sign-in can't start: $signin_problem" ;;
  esac

  if [[ -z $(dc exec -T postgres psql -U ithub -d ithub -Atc "SELECT 1 FROM system_state WHERE key = 'backup.last_success'" 2>/dev/null) ]]; then
    step "Taking the first backup"
    dc run --rm -T backup once | tail -n 1 | sed 's/^/  /'
  fi

  local address url
  address=$(hostname -I 2>/dev/null | awk '{print $1}')
  address=${address:-"<this server>"}
  [[ $http_port != 80 ]] && address="$address:$http_port"
  url=$(dc exec -T postgres psql -U ithub -d ithub -Atc "SELECT CASE WHEN h.value #>> '{}' = '' THEN '' WHEN coalesce(t.value #>> '{}', 'none') = 'none' THEN 'http://' || (h.value #>> '{}') ELSE 'https://' || (h.value #>> '{}') END FROM settings h LEFT JOIN settings t ON t.key = 'site.tls' WHERE h.key = 'site.host'" 2>/dev/null || true)

  if [[ $(curl -sS -o /dev/null -w '%{redirect_url}' --max-time 10 --noproxy '*' "http://127.0.0.1:$http_port/sign-in" 2>/dev/null) == */welcome ]]; then
    cat <<EOF

${G}${B}IT Hub is running.${N} Finish setting it up in a browser, now:

    ${B}http://$address/${N}

  The first person to open it creates the admin account (a password and an authenticator app),
  so open it before anyone else does. A setup wizard then walks through the address and HTTPS,
  Microsoft sign-in, sites, settings and the BookStack import.
EOF
  else
    cat <<EOF

${G}${B}IT Hub is running${N} at ${B}${url:-http://$address/}${N}
  Settings are under Admin in the app (Address and HTTPS, Microsoft sign-in, Sites, Settings).
EOF
    [[ -n $signin_problem ]] && echo "  ${Y}Microsoft sign-in isn't working:${N} $signin_problem"
  fi
  cat <<EOF

  Also:
    - Monitoring: alert on /api/health/deep (status "down" or HTTP 503).
    - Backups run nightly into $ROOT/backups; rehearse a restore with scripts/restore-rehearsal.sh.

  Useful commands (from $(pwd)):
    docker compose ps                  status
    docker compose logs -f web worker  logs
    sudo git pull && sudo ./install.sh update to the latest version
EOF
}

case $MODE in
  check)
    ROOT=${ROOT_ARG:-$(env_get ITHUB_ROOT)}
    check_machine "${ROOT:-/srv/ithub}" 80 443
    check_build_tls "$(mktemp -d)"
    ok "ready to install: sudo ./install.sh"
    ;;
  trial) run_trial ;;
  trial-remove) remove_trial ;;
  install) run_install ;;
esac
