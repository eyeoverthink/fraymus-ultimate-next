#!/usr/bin/env bash
# Installs Fraymus Ultimate Next on this Linux machine, or brings an installed one up to date.
#
#   sudo deploy/install.sh                       # install, or re-run to update; never deletes data
#   sudo deploy/install.sh --import nomad.sql    # also bring over an old Fraymus Ultimate box
#   sudo deploy/install.sh --home /srv/fraymus   # keep everything under another folder
#   sudo deploy/install.sh --lan                 # also reach it from phones and laptops on this network (HTTPS)
#
# What the original's install_nomad.sh did differently, and why this one does not:
#   - It deleted the MySQL folder on a re-run. This script deletes nothing, ever: it only makes
#     folders that are missing and writes files that are missing. Your data, keys, chats and the
#     machine profile you edited stay as they are on every run.
#   - It piped Docker's unpinned install script into a shell. This one does not install Docker;
#     it stops and says how, if Docker is missing.
#   - It left debug on. The images run with NODE_ENV=production and nothing here turns debug on.
#   - Everything it builds is pinned: base images by digest in the Dockerfile, npm packages by
#     package-lock.json.
#
# Bringing over an old box: dump its database first, on the old box:
#   docker exec nomad_mysql sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" nomad' > nomad.sql
# The import brings its app list, settings, chat history and links; you install its apps from the
# new box afterwards. Importing the same dump again changes nothing.

set -euo pipefail

FRAYMUS_HOME="${FRAYMUS_HOME:-/opt/fraymus}"
IMPORT=""
OLD_STORAGE=""
START=1
LAN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --home) FRAYMUS_HOME="$2"; shift 2 ;;
    --import) IMPORT="$2"; shift 2 ;;
    --old-storage) OLD_STORAGE="$2"; shift 2 ;;
    --no-start) START=0; shift ;;
    --lan) LAN=1; shift ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
stop() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$REPO_DIR/deploy/compose.yml"

# ── Checks before anything is written ──────────────────────────────────────────────────────────
case "$FRAYMUS_HOME" in
  /*) ;;
  *) stop "--home must be an absolute path, not \"$FRAYMUS_HOME\"." ;;
esac
FRAYMUS_HOME="${FRAYMUS_HOME%/}"
case "$FRAYMUS_HOME" in
  ""|/|/etc|/etc/*|/proc|/proc/*|/sys|/sys/*|/dev|/dev/*|/boot|/boot/*|/usr|/usr/*|/bin|/sbin|/lib|/lib64)
    stop "$FRAYMUS_HOME is a system folder; pick a folder of its own, such as /opt/fraymus." ;;
esac
[ "$(uname -s)" = "Linux" ] || stop "This installer is for Linux. On a Mac or Windows, run it inside a Linux VM or WSL2."
command -v docker >/dev/null 2>&1 || stop "Docker is not installed. Install Docker Engine from your distribution or https://docs.docker.com/engine/install/, then run this again."
docker compose version >/dev/null 2>&1 || stop "The Docker compose plugin is missing. Install docker-compose-plugin, then run this again."
docker info >/dev/null 2>&1 || stop "Docker is installed but not running, or this user may not use it. Start Docker, or run this with sudo."
if [ -n "$IMPORT" ] && [ ! -f "$IMPORT" ]; then stop "The dump $IMPORT does not exist."; fi
if [ -d "$FRAYMUS_HOME/core/keys/receipts.pub" ]; then
  stop "$FRAYMUS_HOME/core/keys/receipts.pub is a folder (an earlier start made it before the core could write its key). Move it aside yourself, then run this again; this script never deletes anything."
fi

export FRAYMUS_HOME
compose() { docker compose -f "$COMPOSE_FILE" "$@"; }
is_root=0
[ "$(id -u)" = "0" ] && is_root=1

# ── Folders: made when missing, left alone when present ────────────────────────────────────────
for d in "$FRAYMUS_HOME" "$FRAYMUS_HOME/config" "$FRAYMUS_HOME/storage" "$FRAYMUS_HOME/core" "$FRAYMUS_HOME/installer"; do
  if [ ! -d "$d" ]; then
    mkdir -p "$d"
    say "Made $d"
  fi
done
# The core runs as the image's node user (1000) and the installer state is private.
if [ "$is_root" = 1 ]; then
  [ "$(stat -c %u "$FRAYMUS_HOME/core")" = "1000" ] || chown 1000:1000 "$FRAYMUS_HOME/core"
  chmod 0700 "$FRAYMUS_HOME/core" "$FRAYMUS_HOME/installer"
else
  say "Not running as root: leaving the owners of $FRAYMUS_HOME/core and installer as they are."
fi

# ── The machine profile: written once, then yours ──────────────────────────────────────────────
PROFILE="$FRAYMUS_HOME/config/machine.json"
if [ ! -e "$PROFILE" ]; then
  cat > "$PROFILE.new" <<EOF
{
  "schema": "fraymus-machine/1",
  "name": "$(hostname | tr -cd 'A-Za-z0-9 ._-' | cut -c1-60)",
  "paths": { "data": "$FRAYMUS_HOME/core", "storage": "$FRAYMUS_HOME/storage" },
  "gpu": { "use": "auto", "amdHsaOverride": null },
  "ollama": { "contextLength": 8192, "flashAttention": true, "kvCacheType": "q8_0", "keepAlive": "15m" },
  "context": { "cap": null, "overrides": {}, "cpuRamShare": 0.5 }
}
EOF
  mv "$PROFILE.new" "$PROFILE"
  chmod 0644 "$PROFILE"
  say "Wrote the machine profile $PROFILE (edit it for your GPU and context sizes)."
else
  say "Kept your machine profile $PROFILE."
fi

# ── The local network (step 16): written once with --lan, then yours ─────────────────────────
LAN_ENV="$FRAYMUS_HOME/config/lan.env"
if [ "$LAN" = 1 ] && [ ! -e "$LAN_ENV" ]; then
  NAME="$(hostname -s 2>/dev/null || hostname)"
  NAME="$(printf '%s' "$NAME" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9-' '-' | sed 's/^-*//; s/-*$//' | cut -c1-40)"
  [ -n "$NAME" ] || NAME="fraymus"
  printf '# The box on the local network (deploy/install.sh --lan). Delete this file to turn it off.\nFRAYMUS_LAN=1\nFRAYMUS_LAN_NAMES=%s.local\n' "$NAME" > "$LAN_ENV.new"
  mv "$LAN_ENV.new" "$LAN_ENV"
  chmod 0644 "$LAN_ENV"
  say "Wrote $LAN_ENV: the box answers phones and laptops on this network as https://$NAME.local:8443."
elif [ -e "$LAN_ENV" ]; then
  say "Kept $LAN_ENV (the box answers on the local network)."
fi
if [ -e "$LAN_ENV" ]; then
  # This machine's private addresses, found again on every run (a router can hand out a new one).
  ADDRS=""
  # Interfaces Docker and virtual machines make are not the network devices are on.
  CANDIDATES="$(ip -o -4 addr show scope global 2>/dev/null | awk '$2 !~ /^(docker|br-|veth|virbr|cni|flannel|lxc)/ { split($4, a, "/"); print a[1] }')"
  [ -n "$CANDIDATES" ] || CANDIDATES="$(hostname -I 2>/dev/null || true)"
  for ip in $CANDIDATES; do
    case "$ip" in
      10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|100.6[4-9].*|100.[7-9][0-9].*|100.1[01][0-9].*|100.12[0-7].*)
        ADDRS="${ADDRS:+$ADDRS,}$ip" ;;
    esac
  done
  export FRAYMUS_LAN_ADDRESSES="$ADDRS"
  export FRAYMUS_LAN_BIND=0.0.0.0   # publish the HTTPS port to the network; 8380 stays on this machine
  say "Addresses for the box's certificate: ${ADDRS:-none found; devices use its name}."
fi

# ── Build (pinned), import, start ──────────────────────────────────────────────────────────────
say "Building the images (pinned base images and packages)..."
compose build

if [ -n "$IMPORT" ]; then
  # The core must not run while the import writes its database.
  compose stop core >/dev/null 2>&1 || true
  set +e
  compose run --rm --no-deps -v "$(cd "$(dirname "$IMPORT")" && pwd)/$(basename "$IMPORT"):/import/nomad.sql:ro" \
    core node --disable-warning=ExperimentalWarning scripts/import-install.mts /import/nomad.sql ${OLD_STORAGE:+--storage "$OLD_STORAGE"}
  code=$?
  set -e
  case "$code" in
    0) say "Imported the old box." ;;
    3) say "That dump was imported before; nothing changed." ;;
    *) stop "The import failed (exit $code); nothing else was changed." ;;
  esac
fi

if [ "$START" = 0 ]; then
  say "Built. Start it with: FRAYMUS_HOME=$FRAYMUS_HOME docker compose -f $COMPOSE_FILE up -d"
  exit 0
fi

# The core first: it makes its receipt key, and the installer mounts the public half.
compose up -d core
for _ in $(seq 1 60); do
  [ -f "$FRAYMUS_HOME/core/keys/receipts.pub" ] && break
  sleep 1
done
[ -f "$FRAYMUS_HOME/core/keys/receipts.pub" ] || stop "The core did not write its key in 60 s. See: docker logs fraymus_core"
compose up -d installer

printf '%s installed %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)" >> "$FRAYMUS_HOME/install.log"
say "Running. Open http://127.0.0.1:8380 on this machine to make the owner account."
if [ -e "$LAN_ENV" ]; then
  say "Phones and laptops: open Devices on this machine for the box's network address and the certificate to install."
fi
