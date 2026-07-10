#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
TEMPLATE="$SCRIPT_DIR/parkourforge-vps.conf.template"
SERVER_NAME=""
CERT_FULLCHAIN=""
CERT_KEY=""
SITE_NAME="parkourforge"
APPLY=0

usage() {
  echo "Usage: $0 --server-name HOST --cert-fullchain PATH --cert-key PATH [--site-name NAME] [--apply]" >&2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --server-name) SERVER_NAME=${2:-}; shift 2 ;;
    --cert-fullchain) CERT_FULLCHAIN=${2:-}; shift 2 ;;
    --cert-key) CERT_KEY=${2:-}; shift 2 ;;
    --site-name) SITE_NAME=${2:-}; shift 2 ;;
    --apply) APPLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

case "$SERVER_NAME" in
  ""|*[!A-Za-z0-9.-]*) echo "Invalid --server-name" >&2; exit 2 ;;
esac
case "$SITE_NAME" in
  ""|*[!A-Za-z0-9._-]*) echo "Invalid --site-name" >&2; exit 2 ;;
esac
for cert_path in "$CERT_FULLCHAIN" "$CERT_KEY"; do
  case "$cert_path" in
    /*) ;;
    *) echo "Certificate paths must be absolute." >&2; exit 2 ;;
  esac
  [ -f "$cert_path" ] || { echo "Missing certificate file: $cert_path" >&2; exit 2; }
done
[ -f "$TEMPLATE" ] || { echo "Missing template: $TEMPLATE" >&2; exit 2; }

if [ "$APPLY" -ne 1 ]; then
  echo "Inputs validated. No files changed. Re-run with --apply to install for $SERVER_NAME."
  exit 0
fi
[ "$(id -u)" -eq 0 ] || { echo "--apply must run as root." >&2; exit 2; }

AVAILABLE="/etc/nginx/sites-available/$SITE_NAME"
ENABLED="/etc/nginx/sites-enabled/$SITE_NAME"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p /etc/nginx/parkourforge-backups
BACKUP_DIR=$(mktemp -d "/etc/nginx/parkourforge-backups/$STAMP.XXXXXX")
RENDERED=$(mktemp)
MUTATION_STARTED=0
COMMITTED=0
ROLLBACK_RUNNING=0

rollback() {
  [ "$ROLLBACK_RUNNING" -eq 0 ] || return 0
  ROLLBACK_RUNNING=1
  failed=0

  rm -f "$ENABLED" || failed=1
  rm -f "$AVAILABLE" || failed=1
  if [ -e "$BACKUP_DIR/available-$SITE_NAME" ] || [ -L "$BACKUP_DIR/available-$SITE_NAME" ]; then
    cp -a "$BACKUP_DIR/available-$SITE_NAME" "$AVAILABLE" || failed=1
  fi
  for saved in "$BACKUP_DIR"/enabled-*; do
    [ -e "$saved" ] || [ -L "$saved" ] || continue
    destination="/etc/nginx/sites-enabled/${saved##*/enabled-}"
    rm -f "$destination" || failed=1
    mv "$saved" "$destination" || failed=1
  done

  if ! nginx -t; then
    echo "CRITICAL: nginx rollback configuration is invalid; inspect $BACKUP_DIR." >&2
    failed=1
  elif ! systemctl reload nginx; then
    echo "CRITICAL: nginx rollback reload failed; inspect $BACKUP_DIR." >&2
    failed=1
  fi
  return "$failed"
}

on_exit() {
  status=$?
  trap - EXIT INT TERM HUP
  if [ "$MUTATION_STARTED" -eq 1 ] && [ "$COMMITTED" -ne 1 ]; then
    echo "nginx installation did not commit; restoring the previous configuration." >&2
    if ! rollback; then
      printf 'nginx rollback incomplete at %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        > "$BACKUP_DIR/RECOVERY_REQUIRED"
      echo "PARKOURFORGE_NGINX_RECOVERY_REQUIRED=$BACKUP_DIR" >&2
      status=70
    fi
  fi
  rm -f "$RENDERED"
  exit "$status"
}

trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

sed \
  -e "s|__SERVER_NAME__|$SERVER_NAME|g" \
  -e "s|__CERT_FULLCHAIN__|$CERT_FULLCHAIN|g" \
  -e "s|__CERT_KEY__|$CERT_KEY|g" \
  "$TEMPLATE" > "$RENDERED"

if [ -e "$AVAILABLE" ] || [ -L "$AVAILABLE" ]; then
  cp -a "$AVAILABLE" "$BACKUP_DIR/available-$SITE_NAME"
fi

# Copy every entry that will be replaced before arming the transaction. A
# signal can therefore arrive between any later removals without losing an
# enabled symlink that had not yet been backed up.
for entry in /etc/nginx/sites-enabled/*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  if [ "$entry" = "$ENABLED" ] \
    || grep -q "default_server" "$entry" 2>/dev/null \
    || grep -Fq "server_name $SERVER_NAME" "$entry" 2>/dev/null; then
    cp -a "$entry" "$BACKUP_DIR/enabled-$(basename "$entry")"
  fi
done

MUTATION_STARTED=1
for saved in "$BACKUP_DIR"/enabled-*; do
  [ -e "$saved" ] || [ -L "$saved" ] || continue
  rm -f "/etc/nginx/sites-enabled/${saved##*/enabled-}"
done
install -m 0644 "$RENDERED" "$AVAILABLE"
ln -s "$AVAILABLE" "$ENABLED"

if ! nginx -t; then
  echo "nginx validation failed; automatic rollback will run." >&2
  exit 1
fi

if ! systemctl reload nginx; then
  echo "nginx reload failed; automatic rollback will run." >&2
  exit 1
fi

COMMITTED=1
echo "PARKOURFORGE_NGINX_BACKUP_DIR=$BACKUP_DIR"
echo "Installed $AVAILABLE and committed the nginx reload."
