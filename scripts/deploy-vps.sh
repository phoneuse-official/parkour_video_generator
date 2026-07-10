#!/usr/bin/env bash
# Formal ParkourForge VPS release. The active tree is an atomic symlink to a
# content-addressed, tracked-only release containing its pinned runtime links.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SSH_KEY="${PARKOURFORGE_VPS_SSH_KEY:-$HOME/.ssh/hetzner_parkour_worker}"
HOST="${PARKOURFORGE_VPS_HOST:-root@5.161.227.73}"
PRODUCTION_ORIGIN="${PARKOURFORGE_PRODUCTION_ORIGIN:-https://parkour-video-generator.vercel.app}"
CREDENTIALS_FILE="${PARKOURFORGE_OPERATOR_CREDENTIALS:-$HOME/.parkourforge/operator-credentials.env}"
RELEASES_ROOT="${PARKOURFORGE_RELEASES_ROOT:-/opt/parkourforge-releases}"
CURRENT_LINK="${PARKOURFORGE_CURRENT_LINK:-/opt/parkourforge-current}"
LOCAL_BACKUP_ROOT="${PARKOURFORGE_LOCAL_DB_BACKUP_ROOT:-$HOME/.parkourforge/backups}"
VPS_SERVER_NAME="${PARKOURFORGE_VPS_SERVER_NAME:-5.161.227.73.sslip.io}"
VPS_CERT_FULLCHAIN="${PARKOURFORGE_VPS_CERT_FULLCHAIN:-/etc/letsencrypt/live/$VPS_SERVER_NAME/fullchain.pem}"
VPS_CERT_KEY="${PARKOURFORGE_VPS_CERT_KEY:-/etc/letsencrypt/live/$VPS_SERVER_NAME/privkey.pem}"
SHA="$(git -C "$ROOT" rev-parse HEAD)"
BRANCH="$(git -C "$ROOT" branch --show-current)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
STAGE="$RELEASES_ROOT/.staging-$SHA-$STAMP"
RELEASE="$RELEASES_ROOT/$SHA"
UNIT_BACKUP="/opt/parkourforge-unit-backups/pre-$SHA-$STAMP"
COOKIE_JAR="$(mktemp)"
LOGIN_BODY="$(mktemp)"
DEPLOY_LOCK=/run/lock/parkourforge-deploy
LOCK_TOKEN="$(openssl rand -hex 16)"
RELEASE_OWNER="$(openssl rand -hex 16)"
LOCK_ACQUIRED=0
RECOVERY_REQUIRED=0
EXTERNAL_RECOVERY_REQUIRED=0
ROLLBACK_RUNNING=0
LAST_LOCAL_SNAPSHOT=""

cd "$ROOT"

# These values are interpolated into remote shell commands. Production uses a
# fixed layout, so reject surprising overrides instead of attempting to escape
# an expanded deployment surface.
if [ "$RELEASES_ROOT" != "/opt/parkourforge-releases" ] \
  || [ "$CURRENT_LINK" != "/opt/parkourforge-current" ]; then
  echo "Production release/current paths must use the managed /opt layout." >&2
  exit 2
fi
if ! [[ "$HOST" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.:-]+$ ]]; then
  echo "Invalid PARKOURFORGE_VPS_HOST." >&2
  exit 2
fi
if ! [[ "$PRODUCTION_ORIGIN" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
  echo "Invalid PARKOURFORGE_PRODUCTION_ORIGIN." >&2
  exit 2
fi
if ! [[ "$VPS_SERVER_NAME" =~ ^[A-Za-z0-9.-]+$ ]] \
  || ! [[ "$VPS_CERT_FULLCHAIN" =~ ^/[A-Za-z0-9._/-]+$ ]] \
  || ! [[ "$VPS_CERT_KEY" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
  echo "Invalid VPS server name or certificate path." >&2
  exit 2
fi

cleanup_local() {
  rm -f "$COOKIE_JAR" "$LOGIN_BODY"
  if [ "$LOCK_ACQUIRED" = "1" ] && [ "$RECOVERY_REQUIRED" != "1" ]; then
    ssh -o ConnectTimeout=5 -i "$SSH_KEY" "$HOST" bash -s -- "$STAGE" "$RELEASE" "$SHA" "$CURRENT_LINK" "$DEPLOY_LOCK" "$RELEASE_OWNER" <<'REMOTE_CLEAN_ARTIFACTS' >/dev/null 2>&1 || true
set -u
stage="$1"; release="$2"; sha="$3"; current="$4"; lock="$5"; release_owner="$6"
[ ! -e "$lock/transaction-active" ] && [ ! -e "$lock/recovery-required" ] || exit 0
rm -rf -- "$stage"
if [ -d "$release" ] && [ "$(readlink -f "$current" 2>/dev/null)" != "$release" ]; then
  manifest_sha=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sha",""))' "$release/.release-manifest.json" 2>/dev/null || true)
  recorded_owner=$(cat "$release/.deploy-owner" 2>/dev/null || true)
  [ "$manifest_sha" = "$sha" ] && [ "$recorded_owner" = "$release_owner" ] && rm -rf -- "$release"
fi
REMOTE_CLEAN_ARTIFACTS
  fi
  if [ "$LOCK_ACQUIRED" = "1" ] && [ "$RECOVERY_REQUIRED" != "1" ]; then
    ssh -o ConnectTimeout=5 -i "$SSH_KEY" "$HOST" bash -s -- "$DEPLOY_LOCK" "$LOCK_TOKEN" <<'REMOTE_UNLOCK' >/dev/null 2>&1 || true
set -u
lock="$1"
token="$2"
[ ! -e "$lock/transaction-active" ] && [ ! -e "$lock/recovery-required" ] \
  && [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ] && rm -rf -- "$lock"
REMOTE_UNLOCK
  fi
}
trap cleanup_local EXIT

remote() {
  ssh -i "$SSH_KEY" "$HOST" "$@"
}

create_verified_backup() {
  local phase="$1"
  local helper="$2"
  local remote_json remote_snapshot local_snapshot
  echo "Creating verified SQLite backup ($phase)..."
  remote_json="$(remote "python3 '$helper' --backup-root /opt/parkourforge-db-backups --source render-artifacts=/data/parkourforge/generated/history/render-artifacts.sqlite --source production=/data/parkourforge/generated/history/production.sqlite --source publishing=/data/parkourforge/generated/history/publishing.sqlite --source video-worker=/data/parkourforge/runtime/video-worker/codex_video.sqlite")"
  remote_snapshot="$(printf '%s' "$remote_json" | jq -r '.snapshot // empty')"
  if [ -z "$remote_snapshot" ]; then
    echo "SQLite backup ($phase) did not return a verified snapshot path." >&2
    return 1
  fi
  mkdir -p "$LOCAL_BACKUP_ROOT"
  chmod 0700 "$LOCAL_BACKUP_ROOT"
  scp -q -r -i "$SSH_KEY" "$HOST:$remote_snapshot" "$LOCAL_BACKUP_ROOT/"
  local_snapshot="$LOCAL_BACKUP_ROOT/$(basename "$remote_snapshot")"
  python3 -c 'import pathlib,sys; from scripts.backup_sqlite import _verify_snapshot; _verify_snapshot(pathlib.Path(sys.argv[1])); print("off-host backup verified:", sys.argv[1])' "$local_snapshot"
  LAST_LOCAL_SNAPSHOT="$local_snapshot"
}

if [ "$BRANCH" != "main" ]; then
  echo "Refusing VPS production deploy from '$BRANCH'; merge to main first." >&2
  exit 2
fi
if [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]; then
  echo "Refusing VPS production deploy from a revision with tracked changes." >&2
  exit 2
fi

git -C "$ROOT" fetch --quiet origin main
ORIGIN_MAIN="$(git -C "$ROOT" rev-parse origin/main)"
if [ "$SHA" != "$ORIGIN_MAIN" ]; then
  echo "HEAD $SHA does not match origin/main $ORIGIN_MAIN." >&2
  exit 2
fi

LOCK_RESULT="$(remote bash -s -- "$DEPLOY_LOCK" "$LOCK_TOKEN" "$SHA" "$(hostname)" "$$" <<'REMOTE_LOCK'
set -euo pipefail
lock="$1"; token="$2"; sha="$3"; client_host="$4"; client_pid="$5"
if ! mkdir "$lock" 2>/dev/null; then
  echo "held:$(tr '\n' ' ' < "$lock/owner" 2>/dev/null || echo unknown)"
  exit 73
fi
printf '%s\n' "$token" > "$lock/token"
printf 'sha=%s client=%s pid=%s acquired=%s\n' "$sha" "$client_host" "$client_pid" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$lock/owner"
chmod 0600 "$lock/token" "$lock/owner"
echo acquired
REMOTE_LOCK
)" || {
  echo "Another VPS deployment owns $DEPLOY_LOCK ($LOCK_RESULT). Inspect and remove it manually only after proving that deploy is dead." >&2
  exit 3
}
LOCK_ACQUIRED=1

if [ ! -f "$CREDENTIALS_FILE" ]; then
  echo "Operator credentials are required for production parity and queue checks: $CREDENTIALS_FILE" >&2
  exit 2
fi
# shellcheck disable=SC1090
source "$CREDENTIALS_FILE"
LOGIN_PAYLOAD="$(jq -cn --arg email "$OPERATOR_EMAIL" --arg password "$OPERATOR_PASSWORD" '{email:$email,password:$password}')"
LOGIN_CODE="$(printf '%s' "$LOGIN_PAYLOAD" | curl --silent --show-error --max-time 20 --output "$LOGIN_BODY" --write-out '%{http_code}' \
  --cookie-jar "$COOKIE_JAR" --header 'Content-Type: application/json' \
  --header "Origin: $PRODUCTION_ORIGIN" --data-binary @- \
  "$PRODUCTION_ORIGIN/api/auth/login")"
unset OPERATOR_PASSWORD OPERATOR_PASSWORD_HASH OPERATOR_AUTH_SECRET ARTIFACT_DOWNLOAD_SECRET LOGIN_PAYLOAD
if [ "$LOGIN_CODE" != "200" ]; then
  echo "Production operator login failed with HTTP $LOGIN_CODE." >&2
  exit 3
fi

VERSION_JSON="$(curl --fail --silent --show-error --max-time 20 --cookie "$COOKIE_JAR" \
  "$PRODUCTION_ORIGIN/api/health/version")"
VERCEL_SHA="$(printf '%s' "$VERSION_JSON" | jq -r '.current.sha // empty')"
if [ "$VERCEL_SHA" != "$SHA" ]; then
  echo "Vercel Production $VERCEL_SHA does not match release $SHA." >&2
  exit 3
fi

OVERVIEW_JSON="$(curl --fail --silent --show-error --max-time 20 --cookie "$COOKIE_JAR" \
  "$PRODUCTION_ORIGIN/api/command-center/overview")"
ACTIVE="$(printf '%s' "$OVERVIEW_JSON" | jq '[
  ((.workload.overall.running // 0) + (.workload.overall.waiting // 0)),
  ((.queueSummary.processing // 0) + (.queueSummary.queued // 0)),
  ((.scheduler.running // 0) + (.scheduler.queued // 0) + (.scheduler.paused // 0)),
  ([.workload.lanes[]? | ((.running // 0) + (.waiting // 0))] | add // 0),
  (.activeProductionJobs | length)
] | max')"
if ! [[ "$ACTIVE" =~ ^[0-9]+$ ]]; then
  echo "Could not prove the production queue is idle; deploy aborted." >&2
  exit 3
fi
if [ "$ACTIVE" -gt 0 ]; then
  echo "Production still has $ACTIVE running/waiting items. Let them drain before restart." >&2
  exit 3
fi
ACTIVE_RENDER_PROCESSES="$(remote "ps -eo args= | grep -E 'cli-render-batch|remotion([^[:alnum:]]|$).*render|(^|/)ffmpeg ' | grep -v '[g]rep -E' | wc -l")"
if ! [[ "$ACTIVE_RENDER_PROCESSES" =~ ^[0-9]+$ ]]; then
  echo "Could not inspect VPS render processes; deploy aborted." >&2
  exit 3
fi
if [ "$ACTIVE_RENDER_PROCESSES" -gt 0 ]; then
  echo "VPS still has $ACTIVE_RENDER_PROCESSES active render processes." >&2
  exit 3
fi
if remote "test -e '$RELEASE'"; then
  echo "Immutable release already exists and will not be overwritten: $RELEASE" >&2
  exit 3
fi
AVAILABLE_KB="$(remote "df -Pk /opt 2>/dev/null | awk 'NR==2 {print \$4}'")"
if ! [[ "$AVAILABLE_KB" =~ ^[0-9]+$ ]] || [ "$AVAILABLE_KB" -lt 12582912 ]; then
  echo "VPS needs at least 12 GiB free for a staged release; available KB=${AVAILABLE_KB:-unknown}." >&2
  exit 3
fi

echo "Staging tracked release $SHA..."
PARKOURFORGE_VPS_SSH_KEY="$SSH_KEY" \
PARKOURFORGE_VPS_HOST="$HOST" \
PARKOURFORGE_VPS_STAGE="$STAGE" \
  "$ROOT/scripts/sync-vps.sh"
remote bash -s -- "$STAGE" "$RELEASE_OWNER" <<'REMOTE_MARK_RELEASE_OWNER'
set -euo pipefail
stage="$1"; owner="$2"
printf '%s\n' "$owner" > "$stage/.deploy-owner"
chmod 0600 "$stage/.deploy-owner"
REMOTE_MARK_RELEASE_OWNER

# This snapshot happens before any staged release code other than the audited
# backup helper is executed, so a future build-time migration cannot move the
# recovery point forward unexpectedly.
create_verified_backup "pre-build" "$STAGE/scripts/backup_sqlite.py"
PREBUILD_LOCAL_SNAPSHOT="$LAST_LOCAL_SNAPSHOT"

remote bash -s -- "$STAGE" <<'REMOTE_PREPARE'
set -euo pipefail
stage="$1"
state_root=/opt/parkourforge-runtime
mkdir -p "$state_root" /data/parkourforge/tmp /data/parkourforge/assets
chmod 0700 "$state_root"
web_state="$state_root/web-local"
if [ ! -f "$web_state/.migration-complete" ]; then
  if [ -e "$web_state" ] || [ -L "$web_state" ]; then
    echo "Refusing automatic web-state recovery: $web_state exists without .migration-complete" >&2
    exit 1
  fi
  legacy_web=/opt/parkourforge/apps/web/.local
  [ -d "$legacy_web" ] && [ ! -L "$legacy_web" ] || {
    echo "First web-state migration requires a real legacy directory at $legacy_web" >&2
    exit 1
  }
  web_stage=$(mktemp -d "$state_root/.web-local.migrating.XXXXXX")
  chmod 0700 "$web_stage"
  cp -a "$legacy_web/." "$web_stage/"
  python3 - "$web_stage" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
checks = {"dapital-scripts-v3.json": 50, "cluely-scripts-v3-client.json": 50}
for name, minimum in checks.items():
    payload = json.loads((root / name).read_text())
    count = len(payload if isinstance(payload, list) else payload.get("scripts", []))
    if count < minimum:
        raise SystemExit(f"{name} has only {count} scripts (<{minimum})")
(root / ".migration-complete").write_text("validated\n")
PY
  mv -T "$web_stage" "$web_state"
fi
chmod 0700 "$web_state"
python3 - "$web_state" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
for name, minimum in (("dapital-scripts-v3.json", 50), ("cluely-scripts-v3-client.json", 50)):
    payload = json.loads((root / name).read_text())
    count = len(payload if isinstance(payload, list) else payload.get("scripts", []))
    if count < minimum:
        raise SystemExit(f"invalid external state: {name} count={count}")
PY

projectx_state="$state_root/projectx"
if [ ! -f "$projectx_state/.migration-complete" ]; then
  if [ -e "$projectx_state" ] || [ -L "$projectx_state" ]; then
    echo "Refusing automatic ProjectX-state recovery: $projectx_state exists without .migration-complete" >&2
    exit 1
  fi
  legacy_projectx=/opt/parkourforge/services/projectX/runtime
  [ -d "$legacy_projectx" ] && [ ! -L "$legacy_projectx" ] || {
    echo "First ProjectX-state migration requires a real legacy directory at $legacy_projectx" >&2
    exit 1
  }
  projectx_stage=$(mktemp -d "$state_root/.projectx.migrating.XXXXXX")
  chmod 0700 "$projectx_stage"
  cp -a "$legacy_projectx/." "$projectx_stage/"
  printf 'validated\n' > "$projectx_stage/.migration-complete"
  mv -T "$projectx_stage" "$projectx_state"
fi
chmod 0700 "$projectx_state"

# One-time externalization for the legacy 25GB background pool. A same-filesystem
# move preserves inodes and lets both old rollback code and new releases follow
# stable symlinks without copying the media into each release.
background_target=/data/parkourforge/assets/backgrounds
bash "$stage/scripts/migrate-vps-backgrounds.sh" --verify

rm -rf "$stage/apps/web/.local" "$stage/apps/web/public/generated" "$stage/output" "$stage/.env.local" \
  "$stage/services/projectX/runtime" "$stage/services/video-worker/.runtime"
ln -s /opt/parkourforge-runtime/web-local "$stage/apps/web/.local"
mkdir -p "$stage/apps/web/public/generated"
ln -s "$background_target" "$stage/apps/web/public/generated/backgrounds"
ln -s /opt/parkourforge-runtime/projectx "$stage/services/projectX/runtime"
ln -s /data/parkourforge/runtime/video-worker "$stage/services/video-worker/.runtime"
ln -s /data/parkourforge/output "$stage/output"
ln -s /opt/parkourforge/.env.local "$stage/.env.local"
REMOTE_PREPARE

echo "Provisioning pinned runtime and installing locked dependencies..."
remote "bash '$STAGE/scripts/provision-vps-runtime.sh' '$STAGE'"
remote "cd '$STAGE' && export PATH='$STAGE/.runtime/node-bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' && '$STAGE/.runtime/node-bin/pnpm' install --frozen-lockfile && '$STAGE/.runtime/node-bin/pnpm' --filter @parkourforge/web build"

BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
remote "python3 -c 'import json,sys; p=sys.argv[1]; json.dump({\"sha\":sys.argv[2],\"builtAt\":sys.argv[3],\"syncedAt\":sys.argv[3],\"formatVersion\":2},open(p,\"w\")); open(p,\"a\").write(\"\\n\")' '$STAGE/.release-manifest.json' '$SHA' '$BUILT_AT'"

OLD_TARGET="$(remote "readlink -f '$CURRENT_LINK' 2>/dev/null || printf '%s' /opt/parkourforge")"
remote bash -s -- "$UNIT_BACKUP" <<'REMOTE_BACKUP_UNITS'
set -euo pipefail
backup="$1"
mkdir -p "$backup"
units="parkourforge-web.service parkourforge-production-worker.service parkourforge-video-worker.service parkourforge-projectx.service parkourforge-render-scheduler.service parkourforge-render-scheduler.timer parkourforge-sqlite-backup.service parkourforge-sqlite-backup.timer parkourforge-cleanup.service parkourforge-cleanup.timer"
: > "$backup/unit-states.tsv"
for unit in $units; do
  enabled=$(systemctl is-enabled "$unit" 2>/dev/null || true)
  active=$(systemctl is-active "$unit" 2>/dev/null || true)
  printf '%s\t%s\t%s\n' "$unit" "${enabled:-not-found}" "${active:-inactive}" >> "$backup/unit-states.tsv"
done
for name in parkourforge-web parkourforge-production-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler parkourforge-sqlite-backup parkourforge-cleanup; do
  [ -e "/etc/systemd/system/$name.service" ] && cp -a "/etc/systemd/system/$name.service" "$backup/"
  [ -d "/etc/systemd/system/$name.service.d" ] && cp -a "/etc/systemd/system/$name.service.d" "$backup/"
done
[ -e /etc/systemd/system/parkourforge-render-scheduler.timer ] \
  && cp -a /etc/systemd/system/parkourforge-render-scheduler.timer "$backup/"
[ -e /etc/systemd/system/parkourforge-sqlite-backup.timer ] \
  && cp -a /etc/systemd/system/parkourforge-sqlite-backup.timer "$backup/"
[ -e /etc/systemd/system/parkourforge-cleanup.timer ] \
  && cp -a /etc/systemd/system/parkourforge-cleanup.timer "$backup/"
REMOTE_BACKUP_UNITS

# Re-check immediately before entering the short maintenance window. The first
# check happened before dependency install/build and is intentionally not
# trusted here.
OVERVIEW_JSON="$(curl --fail --silent --show-error --max-time 20 --cookie "$COOKIE_JAR" \
  "$PRODUCTION_ORIGIN/api/command-center/overview")"
ACTIVE="$(printf '%s' "$OVERVIEW_JSON" | jq '[
  ((.workload.overall.running // 0) + (.workload.overall.waiting // 0)),
  ((.queueSummary.processing // 0) + (.queueSummary.queued // 0)),
  ((.scheduler.running // 0) + (.scheduler.queued // 0) + (.scheduler.paused // 0)),
  ([.workload.lanes[]? | ((.running // 0) + (.waiting // 0))] | add // 0),
  (.activeProductionJobs | length)
] | max')"
ACTIVE_RENDER_PROCESSES="$(remote "ps -eo args= | grep -E 'cli-render-batch|remotion([^[:alnum:]]|$).*render|(^|/)ffmpeg ' | grep -v '[g]rep -E' | wc -l")"
if ! [[ "$ACTIVE" =~ ^[0-9]+$ ]] || ! [[ "$ACTIVE_RENDER_PROCESSES" =~ ^[0-9]+$ ]] \
   || [ "$ACTIVE" -gt 0 ] || [ "$ACTIVE_RENDER_PROCESSES" -gt 0 ]; then
  echo "Production became busy during build (queue=$ACTIVE renders=$ACTIVE_RENDER_PROCESSES); deploy aborted before stopping services." >&2
  exit 3
fi

UNITS_INSTALLED=1
rollback() {
  local code="${1:-1}"
  if [ "$ROLLBACK_RUNNING" = "1" ]; then
    return
  fi
  ROLLBACK_RUNNING=1
  trap - ERR INT TERM HUP
  set +e
  RECOVERY_REQUIRED=1
  remote "printf '%s\n' 'rollback started for $SHA at $(date -u +%Y-%m-%dT%H:%M:%SZ)' > '$DEPLOY_LOCK/recovery-required'" || true
  echo "Release failed; restoring $OLD_TARGET and the previous systemd units." >&2
  if [ "$UNITS_INSTALLED" = "1" ]; then
remote bash -s -- "$UNIT_BACKUP" "$OLD_TARGET" "$CURRENT_LINK" "$RELEASE" <<'REMOTE_RESTORE_UNITS'
set +e
backup="$1"
old_target="$2"
current_link="$3"
release="$4"
failed=0
stop_and_confirm() {
  unit="$1"
  systemctl stop "$unit" >/dev/null 2>&1 || true
  if systemctl is-active --quiet "$unit"; then
    echo "ROLLBACK STOP FAILED $unit remains active; refusing to replace its definition." >&2
    return 1
  fi
  return 0
}
# Stop timers before their service definitions can change, then stop the
# managed services. This prevents a newly enabled timer from ever observing a
# restored legacy unit during daemon-reload and avoids mixed-version workers.
for unit in parkourforge-render-scheduler.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer; do
  stop_and_confirm "$unit" || exit 1
done
for unit in parkourforge-production-worker.service parkourforge-render-scheduler.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service; do
  stop_and_confirm "$unit" || exit 1
done
# Only after every new process is confirmed stopped may path resolution move
# back to the old source/runtime tree.
current_target=$(readlink -f "$current_link" 2>/dev/null || true)
if [ "$current_target" = "$release" ]; then
  ln -sfn "$old_target" "$current_link.rollback" || exit 1
  mv -Tf "$current_link.rollback" "$current_link" || exit 1
elif [ "$current_target" != "$old_target" ]; then
  echo "ROLLBACK REFUSED: current points to unexpected '$current_target' (old='$old_target', release='$release')" >&2
  exit 1
fi
while IFS="$(printf '\t')" read -r unit _enabled _active; do
  systemctl disable "$unit" >/dev/null 2>&1 || true
done < "$backup/unit-states.tsv"
for name in parkourforge-web parkourforge-production-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler parkourforge-sqlite-backup parkourforge-cleanup; do
  rm -f "/etc/systemd/system/$name.service"
  rm -rf "/etc/systemd/system/$name.service.d"
done
rm -f /etc/systemd/system/parkourforge-render-scheduler.timer
rm -f /etc/systemd/system/parkourforge-sqlite-backup.timer
rm -f /etc/systemd/system/parkourforge-cleanup.timer
for saved in "$backup"/parkourforge-*; do
  [ -e "$saved" ] || [ -L "$saved" ] || continue
  cp -a "$saved" /etc/systemd/system/ || failed=1
done
systemctl daemon-reload || failed=1
# Restore enablement separately from activity. No timer can fire until all old
# definitions are back and daemon-reload has completed.
while IFS="$(printf '\t')" read -r unit enabled active; do
  [ -n "$unit" ] || continue
  systemctl unmask "$unit" >/dev/null 2>&1 || true
  case "$enabled" in
    enabled|enabled-runtime|linked|linked-runtime) systemctl enable "$unit" >/dev/null 2>&1 || failed=1 ;;
    masked|masked-runtime) systemctl mask "$unit" >/dev/null 2>&1 || failed=1 ;;
  esac
done < "$backup/unit-states.tsv"
# Start dependency providers first, consumers second, and timers last.
for unit in parkourforge-video-worker.service parkourforge-projectx.service parkourforge-web.service parkourforge-production-worker.service parkourforge-render-scheduler.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-render-scheduler.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer; do
  active=$(awk -F '\t' -v target="$unit" '$1 == target { print $3 }' "$backup/unit-states.tsv")
  case "$active" in active|activating) systemctl start "$unit" >/dev/null 2>&1 || failed=1 ;; esac
done
# Fail loudly if rollback did not reproduce the captured enabled/active state.
while IFS="$(printf '\t')" read -r unit expected_enabled expected_active; do
  actual_enabled=$(systemctl is-enabled "$unit" 2>/dev/null || true)
  actual_active=$(systemctl is-active "$unit" 2>/dev/null || true)
  case "$expected_enabled" in
    enabled|enabled-runtime|linked|linked-runtime)
      case "$actual_enabled" in enabled|enabled-runtime|linked|linked-runtime) ;; *) echo "ROLLBACK STATE MISMATCH $unit enabled=$actual_enabled expected=$expected_enabled" >&2; failed=1 ;; esac
      ;;
    masked|masked-runtime)
      case "$actual_enabled" in masked|masked-runtime) ;; *) echo "ROLLBACK STATE MISMATCH $unit enabled=$actual_enabled expected=$expected_enabled" >&2; failed=1 ;; esac
      ;;
    not-found)
      [ "$actual_enabled" = "not-found" ] || { echo "ROLLBACK STATE MISMATCH $unit exists unexpectedly ($actual_enabled)" >&2; failed=1; }
      ;;
    *)
      case "$actual_enabled" in enabled|enabled-runtime|linked|linked-runtime|masked|masked-runtime) echo "ROLLBACK STATE MISMATCH $unit enabled=$actual_enabled expected=$expected_enabled" >&2; failed=1 ;; esac
      ;;
  esac
  case "$expected_active" in
    active|activating) [ "$actual_active" = "active" ] || { echo "ROLLBACK STATE MISMATCH $unit active=$actual_active expected=$expected_active" >&2; failed=1; } ;;
    *) [ "$actual_active" != "active" ] || { echo "ROLLBACK STATE MISMATCH $unit unexpectedly active" >&2; failed=1; } ;;
  esac
done < "$backup/unit-states.tsv"
exit "$failed"
REMOTE_RESTORE_UNITS
    restore_status=$?
    if [ "$restore_status" -ne 0 ] || [ "$EXTERNAL_RECOVERY_REQUIRED" = "1" ]; then
      remote "printf '%s\n' 'rollback incomplete for $SHA at $(date -u +%Y-%m-%dT%H:%M:%SZ); inspect $CURRENT_LINK, nginx/state recovery markers, and systemd states before manually removing this lock' > '$DEPLOY_LOCK/recovery-required'" || true
      echo "CRITICAL: rollback is incomplete; the deploy lock is intentionally retained for manual recovery." >&2
    else
      remote "rm -f '$DEPLOY_LOCK/recovery-required' '$DEPLOY_LOCK/transaction-active'" || restore_status=1
      if [ "$restore_status" -eq 0 ]; then
        RECOVERY_REQUIRED=0
      else
        echo "CRITICAL: rollback succeeded but its persistent transaction marker could not be cleared; the lock is retained." >&2
      fi
    fi
  fi
  exit "$code"
}

# Once this persistent marker exists, EXIT cleanup refuses to unlock or delete
# release artifacts unless smoke succeeds or a fully verified rollback clears
# it. This also covers SIGKILL and local-client loss, which shell traps cannot.
remote bash -s -- "$DEPLOY_LOCK" "$LOCK_TOKEN" "$SHA" <<'REMOTE_ARM_TRANSACTION'
set -euo pipefail
lock="$1"; token="$2"; sha="$3"
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
printf 'sha=%s armed=%s\n' "$sha" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$lock/transaction-active"
chmod 0600 "$lock/transaction-active"
REMOTE_ARM_TRANSACTION
trap 'rollback "$?"' ERR
trap 'rollback 130' INT
trap 'rollback 143' TERM
trap 'rollback 129' HUP

# Enter maintenance only after the second idle proof. Stop consumers and all
# public entrypoints before changing current, then make legacy rollback paths
# share the same external runtime state.
remote bash -s <<'REMOTE_MAINTENANCE'
set -euo pipefail
stop_and_confirm() {
  unit="$1"
  systemctl stop "$unit" >/dev/null 2>&1 || true
  ! systemctl is-active --quiet "$unit" || { echo "$unit did not stop" >&2; exit 1; }
}
for unit in parkourforge-render-scheduler.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer; do stop_and_confirm "$unit"; done
for unit in parkourforge-production-worker.service parkourforge-render-scheduler.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service parkourforge-sqlite-backup.service parkourforge-cleanup.service; do stop_and_confirm "$unit"; done
render_procs=$(ps -eo args= | grep -E 'cli-render-batch|remotion([^[:alnum:]]|$).*render|(^|/)ffmpeg ' | grep -v '[g]rep -E' | wc -l)
[ "$render_procs" -eq 0 ] || { echo "$render_procs render processes remain after maintenance stop" >&2; exit 1; }
REMOTE_MAINTENANCE

# Writers are stopped, so this is the exact pre-activation recovery point used
# for a database restore if activation or a future schema migration fails.
create_verified_backup "pre-activation" "$STAGE/scripts/backup_sqlite.py"
PREACTIVATION_LOCAL_SNAPSHOT="$LAST_LOCAL_SNAPSHOT"

STATE_STATUS=0
remote bash -s -- "$STAMP" <<'REMOTE_REPOINT_STATE' || STATE_STATUS=$?
set -Eeuo pipefail
stamp="$1"
backup_root="/opt/parkourforge-state-backups/$stamp"
mkdir -p "${backup_root%/*}"
mkdir "$backup_root"
STATE_COMMITTED=0
STATE_ROLLBACK_RUNNING=0

restore_one() {
  legacy="$1"; label="$2"
  saved="$backup_root/$label"
  [ -d "$saved" ] || return 0
  rm -f "$legacy.next"
  if [ -L "$legacy" ]; then
    rm -f "$legacy"
  elif [ -e "$legacy" ]; then
    echo "STATE ROLLBACK REFUSED: unexpected path exists at $legacy" >&2
    return 1
  fi
  mv "$saved" "$legacy"
}

rollback_state() {
  [ "$STATE_ROLLBACK_RUNNING" -eq 0 ] || return 0
  STATE_ROLLBACK_RUNNING=1
  failed=0
  restore_one /opt/parkourforge/services/projectX/runtime projectx-runtime || failed=1
  restore_one /opt/parkourforge/apps/web/.local web-local || failed=1
  return "$failed"
}

state_exit() {
  status=$?
  trap - EXIT INT TERM HUP
  if [ "$STATE_COMMITTED" -ne 1 ] && ! rollback_state; then
    printf 'state rollback incomplete at %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$backup_root/RECOVERY_REQUIRED"
    echo "PARKOURFORGE_STATE_RECOVERY_REQUIRED=$backup_root" >&2
    status=70
  fi
  exit "$status"
}
trap state_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

repoint_state() {
  legacy="$1"; target="$2"; label="$3"
  if [ -L "$legacy" ]; then
    [ "$(readlink -f "$legacy")" = "$target" ] || { echo "$legacy points to the wrong state root" >&2; exit 1; }
    return
  fi
  [ -d "$legacy" ] || { echo "legacy state path missing: $legacy" >&2; exit 1; }
  rsync -a --safe-links "$legacy/" "$target/"
  mv "$legacy" "$backup_root/$label"
  ln -s "$target" "$legacy.next"
  mv -Tf "$legacy.next" "$legacy"
}
repoint_state /opt/parkourforge/apps/web/.local /opt/parkourforge-runtime/web-local web-local
repoint_state /opt/parkourforge/services/projectX/runtime /opt/parkourforge-runtime/projectx projectx-runtime
STATE_COMMITTED=1
REMOTE_REPOINT_STATE
if [ "$STATE_STATUS" -ne 0 ]; then
  if [ "$STATE_STATUS" -eq 70 ] || [ "$STATE_STATUS" -eq 255 ]; then
    EXTERNAL_RECOVERY_REQUIRED=1
  fi
  false
fi

# `-T` refuses the race where another target appears and mv would otherwise
# nest this stage under it.
remote "mv -T -- '$STAGE' '$RELEASE'"
remote python3 - "$RELEASE/.release-manifest.json" "$SHA" <<'REMOTE_VERIFY_MANIFEST'
import json, sys
actual = json.load(open(sys.argv[1])).get("sha")
if actual != sys.argv[2]:
    raise SystemExit(f"release manifest mismatch: {actual} != {sys.argv[2]}")
REMOTE_VERIFY_MANIFEST
# Edge security is a deliberate non-rollback boundary. The previous app has
# already been verified compatible with this fail-closed nginx policy.
NGINX_STATUS=0
NGINX_OUTPUT="$(remote "'$RELEASE/deploy/nginx/install-parkourforge-nginx.sh' --server-name '$VPS_SERVER_NAME' --cert-fullchain '$VPS_CERT_FULLCHAIN' --cert-key '$VPS_CERT_KEY' --apply" 2>&1)" || NGINX_STATUS=$?
printf '%s\n' "$NGINX_OUTPUT"
if [ "$NGINX_STATUS" -ne 0 ]; then
  if [ "$NGINX_STATUS" -eq 70 ] || [ "$NGINX_STATUS" -eq 255 ]; then
    EXTERNAL_RECOVERY_REQUIRED=1
  fi
  false
fi
remote bash -s -- "$RELEASE" <<'REMOTE_INSTALL_UNITS'
set -euo pipefail
release="$1"
for name in parkourforge-web parkourforge-production-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler parkourforge-sqlite-backup parkourforge-cleanup; do
  rm -rf "/etc/systemd/system/$name.service.d"
  install -m 0644 "$release/deploy/systemd/$name.service" "/etc/systemd/system/$name.service"
done
install -m 0644 "$release/deploy/systemd/parkourforge-render-scheduler.timer" /etc/systemd/system/parkourforge-render-scheduler.timer
install -m 0644 "$release/deploy/systemd/parkourforge-sqlite-backup.timer" /etc/systemd/system/parkourforge-sqlite-backup.timer
install -m 0644 "$release/deploy/systemd/parkourforge-cleanup.timer" /etc/systemd/system/parkourforge-cleanup.timer
systemctl daemon-reload
systemctl enable parkourforge-web parkourforge-production-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer
REMOTE_INSTALL_UNITS

remote "ln -sfn '$RELEASE' '$CURRENT_LINK.next' && mv -Tf '$CURRENT_LINK.next' '$CURRENT_LINK'"

restart_and_verify() {
  unit="$1"
  remote "systemctl restart '$unit'; for attempt in \$(seq 1 30); do if systemctl is-active --quiet '$unit'; then sleep 2; systemctl is-active --quiet '$unit' && exit 0; fi; sleep 1; done; systemctl status '$unit' --no-pager -l; exit 1"
}
restart_and_verify parkourforge-video-worker
restart_and_verify parkourforge-projectx
restart_and_verify parkourforge-web
restart_and_verify parkourforge-production-worker
restart_and_verify parkourforge-render-scheduler.timer
restart_and_verify parkourforge-sqlite-backup.timer
restart_and_verify parkourforge-cleanup.timer
remote "PARKOURFORGE_ROOT='$CURRENT_LINK' PARKOURFORGE_ENV=/opt/parkourforge/.env.local bash '$CURRENT_LINK/scripts/vps-smoke.sh'"

# Keep the active release, its captured predecessor, and enough recent valid
# releases for three total. Invalid names/manifests and any symlink are never
# deleted automatically.
if ! remote python3 - "$RELEASES_ROOT" "$CURRENT_LINK" "$OLD_TARGET" <<'REMOTE_PRUNE_RELEASES'
import json
import os
import pathlib
import re
import shutil
import sys

root = pathlib.Path(sys.argv[1]).resolve()
current = pathlib.Path(os.path.realpath(sys.argv[2]))
previous = pathlib.Path(sys.argv[3]).resolve()
sha_re = re.compile(r"^[0-9a-f]{40}$")
candidates = []
for entry in root.iterdir():
    if entry.is_symlink() or not entry.is_dir() or not sha_re.fullmatch(entry.name):
        continue
    try:
        manifest = json.loads((entry / ".release-manifest.json").read_text())
    except Exception:
        continue
    if manifest.get("sha") != entry.name:
        continue
    candidates.append(entry)
candidates.sort(key=lambda item: item.stat().st_mtime_ns, reverse=True)

valid = set(candidates)
keep = {path for path in (current, previous) if path in valid}
for entry in candidates:
    if len(keep) >= 3:
        break
    keep.add(entry)
removed = []
for entry in candidates:
    if entry in keep:
        continue
    shutil.rmtree(entry)
    removed.append(entry.name)
print(json.dumps({"kept": sorted(path.name for path in keep), "removed": removed}))
REMOTE_PRUNE_RELEASES
then
  echo "WARNING: inactive immutable-release retention failed; active smoke remains valid." >&2
fi

remote bash -s -- "$DEPLOY_LOCK" "$LOCK_TOKEN" <<'REMOTE_COMMIT_TRANSACTION'
set -euo pipefail
lock="$1"; token="$2"
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
rm -f "$lock/recovery-required" "$lock/transaction-active"
REMOTE_COMMIT_TRANSACTION
trap - ERR INT TERM HUP
echo "VPS release $SHA is active, smoke passed, and pre-activation DB backup $PREACTIVATION_LOCAL_SNAPSHOT is verified (pre-build: $PREBUILD_LOCAL_SNAPSHOT)."
