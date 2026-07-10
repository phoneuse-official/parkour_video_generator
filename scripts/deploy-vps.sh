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
DEPLOY_LOCK=/opt/parkourforge-deploy-lock
DEPLOY_AUTHORIZATION=/run/parkourforge-deploy-authorized
PHASE_HELPER=$DEPLOY_LOCK/active/vps-deploy-phase.sh
PHASE_FINALIZER=$DEPLOY_LOCK/active/vps-deploy-finalizer.sh
PHASE_GUARD_CONF=$DEPLOY_LOCK/active/parkourforge-deploy-guard.conf
PHASE_GUARD_SCRIPT=$DEPLOY_LOCK/active/parkourforge-deploy-guard.sh
PHASE_COUNTER=$DEPLOY_LOCK/active/count_render_processes.py
LOCK_TOKEN="$(openssl rand -hex 16)"
# Keep deployment transaction units outside the parkourforge-*.service
# namespace: the permanent dash-prefix guard intentionally applies to every
# production service but must never block its own supervised recovery cgroups.
PHASE_UNIT_PREFIX="pfdeploy-$LOCK_TOKEN"
RELEASE_OWNER="$(openssl rand -hex 16)"
LOCK_ACQUIRED=0
RECOVERY_REQUIRED=0
EXTERNAL_RECOVERY_REQUIRED=0
ROLLBACK_RUNNING=0
DB_ROLLBACK_ALLOWED=1
LAST_LOCAL_SNAPSHOT=""
LAST_REMOTE_SNAPSHOT=""
PREACTIVATION_REMOTE_SNAPSHOT=""
PREACTIVATION_MARKER_STATE="unknown"
REMIX_AUTO_SYNC_MARKER=/data/parkourforge/generated/history/remix-artifacts-sync.enabled
LAST_GUARDED_PHASE_RECEIPT=""
LAST_GUARDED_PHASE_NAME=""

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
  if [ "$LOCK_ACQUIRED" = "1" ]; then
    cleanup_quiesce_status=0
    quiesce_remote_phases 1 || cleanup_quiesce_status=$?
    if [ "$cleanup_quiesce_status" -ne 0 ]; then
      RECOVERY_REQUIRED=1
      mark_recovery "exit-cleanup-quiescence-unproven" >/dev/null 2>&1 || true
      # Never remove the token, stable phase helpers, stage, or release while a
      # mutation cgroup required intervention or could not be proven dead.
      return
    fi
  fi
  if [ "$LOCK_ACQUIRED" = "1" ] && [ "$RECOVERY_REQUIRED" != "1" ]; then
    ssh -o ConnectTimeout=5 -i "$SSH_KEY" "$HOST" bash -s -- "$STAGE" "$RELEASE" "$SHA" "$CURRENT_LINK" "$DEPLOY_LOCK" "$RELEASE_OWNER" <<'REMOTE_CLEAN_ARTIFACTS' >/dev/null 2>&1 || true
set -u
stage="$1"; release="$2"; sha="$3"; current="$4"; lock="$5"; release_owner="$6"
exec 9>"$lock/mutex" || exit 0
flock -x 9 || exit 0
[ ! -e "$lock/transaction-active" ] \
  && [ ! -e "$lock/recovery-required" ] \
  && [ ! -e "$lock/write-gate" ] \
  && [ ! -e "$lock/activation-committed" ] || exit 0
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
exec 9>"$lock/mutex" || exit 0
flock -x 9 || exit 0
[ ! -e "$lock/transaction-active" ] \
  && [ ! -e "$lock/recovery-required" ] \
  && [ ! -e "$lock/write-gate" ] \
  && [ ! -e "$lock/activation-committed" ] \
  && [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ] || exit 0
rm -f "$lock/active"/phase-*.success \
  "$lock/active/vps-deploy-phase.sh" \
  "$lock/active/vps-deploy-finalizer.sh" \
  "$lock/active/parkourforge-deploy-guard.conf" \
  "$lock/active/parkourforge-deploy-guard.sh" \
  "$lock/active/count_render_processes.py"
rm -f "$lock/token" "$lock/owner" "$lock/recovery-manifest.json" "$lock/activation-committed"
rmdir "$lock/active" 2>/dev/null || exit 1
REMOTE_UNLOCK
  fi
}
trap cleanup_local EXIT

remote() {
  ssh -i "$SSH_KEY" "$HOST" "$@"
}

run_remote_phase() {
  local phase="$1"
  local release_root="$2"
  shift 2
  [[ "$phase" =~ ^[a-z0-9-]+$ ]] || { echo "Unsafe remote phase name: $phase" >&2; return 2; }
  local unit="$PHASE_UNIT_PREFIX-$phase.service"
  remote bash -s -- "$unit" "$PHASE_HELPER" "$phase" "$@" <<'REMOTE_RUN_PHASE'
set -euo pipefail
unit="$1"; script="$2"; phase="$3"; shift 3
[ -x "$script" ] || { echo "Remote phase script is missing: $script" >&2; exit 2; }
exec systemd-run --quiet --wait --collect --pipe \
  --unit="$unit" \
  --property=Type=exec \
  --property=KillMode=control-group \
  --property=TimeoutStopSec=180 \
  -- "$script" "$phase" "$@"
REMOTE_RUN_PHASE
}

run_guarded_remote_phase() {
  local phase="$1"
  local release_root="$2"
  shift 2
  [[ "$phase" =~ ^[a-z0-9-]+$ ]] || { echo "Unsafe guarded phase name: $phase" >&2; return 2; }
  local attempt
  attempt="$(openssl rand -hex 8)"
  local unit="$PHASE_UNIT_PREFIX-$phase-$attempt.service"
  local receipt="$DEPLOY_LOCK/active/phase-$phase-$attempt.success"
  LAST_GUARDED_PHASE_NAME="$phase"
  LAST_GUARDED_PHASE_RECEIPT="$receipt"
  local phase_status=0
  remote bash -s -- \
    "$unit" "$PHASE_HELPER" \
    "$PHASE_FINALIZER" "$phase" \
    "$DEPLOY_LOCK" "$LOCK_TOKEN" "$receipt" "$UNIT_BACKUP" \
    "$DEPLOY_AUTHORIZATION" "$PHASE_GUARD_CONF" "$PHASE_GUARD_SCRIPT" \
    "$@" <<'REMOTE_RUN_GUARDED_PHASE' || phase_status=$?
set -euo pipefail
unit="$1"; script="$2"; finalizer="$3"; phase="$4"
lock="$5"; token="$6"; receipt="$7"; backup="$8"; authorization="$9"; guard_source="${10}"; guard_script="${11}"
shift 11
[ -x "$script" ] || { echo "Remote phase script is missing: $script" >&2; exit 2; }
[ -x "$finalizer" ] || { echo "Remote phase finalizer is missing: $finalizer" >&2; exit 2; }
case "$receipt" in "$lock"/active/phase-*.success) ;; *) exit 2 ;; esac
rm -f "$receipt"
exec systemd-run --quiet --wait --collect --pipe \
  --unit="$unit" \
  --property=Type=exec \
  --property=KillMode=control-group \
  --property=TimeoutStopSec=180 \
  --property=RuntimeMaxSec=900 \
  --property="ExecStopPost=$finalizer" \
  --setenv="PARKOURFORGE_PHASE_LOCK=$lock" \
  --setenv="PARKOURFORGE_PHASE_TOKEN=$token" \
  --setenv="PARKOURFORGE_PHASE_NAME=$phase" \
  --setenv="PARKOURFORGE_PHASE_RECEIPT=$receipt" \
  --setenv="PARKOURFORGE_PHASE_UNIT_BACKUP=$backup" \
  --setenv="PARKOURFORGE_PHASE_AUTHORIZATION=$authorization" \
  --setenv="PARKOURFORGE_PHASE_GUARD_SOURCE=$guard_source" \
  --setenv="PARKOURFORGE_PHASE_GUARD_SCRIPT=$guard_script" \
  -- "$script" "$phase" "$@"
REMOTE_RUN_GUARDED_PHASE
  if [ "$phase_status" -ne 0 ]; then
    local quiesce_status=0
    quiesce_remote_phases 1 || quiesce_status=$?
    if { [ "$quiesce_status" -eq 0 ] || [ "$quiesce_status" -eq 3 ]; } \
      && phase_receipt_succeeded "$phase" "$receipt"; then
      return 0
    fi
    return "$phase_status"
  fi
}

phase_receipt_succeeded() {
  local phase="$1"
  local receipt="$2"
  remote bash -s -- "$DEPLOY_LOCK" "$LOCK_TOKEN" "$phase" "$receipt" <<'REMOTE_PHASE_RECEIPT'
set -euo pipefail
lock="$1"; token="$2"; phase="$3"; receipt="$4"
case "$phase" in ""|*[!a-z0-9-]*) exit 2 ;; esac
case "$receipt" in "$lock"/active/phase-"$phase"-*.success) ;; *) exit 2 ;; esac
[ -f "$receipt" ] && [ ! -L "$receipt" ]
[ "$(cat "$receipt")" = "$(printf 'token=%s\nphase=%s\n' "$token" "$phase")" ]
REMOTE_PHASE_RECEIPT
}

mark_recovery() {
  local reason="$1"
  remote bash -s -- "$DEPLOY_LOCK" "$LOCK_TOKEN" "$SHA" "$reason" <<'REMOTE_MARK_RECOVERY'
set -euo pipefail
lock="$1"; token="$2"; sha="$3"; reason="$4"
exec 9>"$lock/mutex"
flock -x 9
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
umask 077
for name in write-gate recovery-required; do
  temporary="$lock/.${name}.$$"
  printf 'token=%s sha=%s state=%s at=%s\n' "$token" "$sha" "$reason" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$temporary"
  chmod 0600 "$temporary"
  mv -f "$temporary" "$lock/$name"
done
python3 - "$lock" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
REMOTE_MARK_RECOVERY
}

quiesce_remote_phases() {
  local allow_intervention="${1:-0}"
  remote bash -s -- "$PHASE_UNIT_PREFIX" "$allow_intervention" <<'REMOTE_QUIESCE_PHASES'
set -euo pipefail
prefix="$1"; allow_intervention="$2"
[[ "$prefix" =~ ^pfdeploy-[a-f0-9]{32}$ ]]
case "$allow_intervention" in 0|1) ;; *) exit 2 ;; esac
list_output=$(systemctl list-units --all --plain --no-legend "$prefix-*.service") \
  || { echo "Cannot query deployment phase units from systemd." >&2; exit 1; }
mapfile -t units < <(
  printf '%s\n' "$list_output" \
    | awk -v prefix="$prefix-" '$1 ~ ("^" prefix "[a-z0-9-]+\\.service$") { print $1 }' \
    | sort -u
)
read_state() {
  unit="$1"
  properties=$(systemctl show "$unit" -p LoadState -p ActiveState -p MainPID) \
    || { echo "Cannot query phase unit: $unit" >&2; return 1; }
  load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
  active_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
  [ -n "$load_state" ] && [ -n "$active_state" ] && [ -n "$main_pid" ] \
    || { echo "Incomplete systemd state for $unit" >&2; return 1; }
}
intervention=0
for unit in "${units[@]}"; do
  read_state "$unit" || exit 1
  case "$active_state" in active|activating|deactivating|reloading) intervention=1 ;; esac
  systemctl stop "$unit" >/dev/null 2>&1 || true
done
for unit in "${units[@]}"; do
  read_state "$unit" || exit 1
  if [ "$load_state" != "not-found" ] \
    && [ "$active_state" != "inactive" ] && [ "$active_state" != "failed" ]; then
    systemctl kill --kill-whom=all --signal=KILL "$unit" >/dev/null 2>&1 || true
    systemctl stop "$unit" >/dev/null 2>&1 || true
  fi
done
for unit in "${units[@]}"; do
  read_state "$unit" || exit 1
  if [ "$load_state" != "not-found" ]; then
    case "$active_state" in inactive|failed) ;; *) echo "Remote phase remains $active_state: $unit" >&2; exit 1 ;; esac
  fi
  [ "$main_pid" = "0" ] || { echo "Remote phase PID remains: $unit pid=$main_pid" >&2; exit 1; }
  systemctl reset-failed "$unit" >/dev/null 2>&1 || true
done
if [ "$intervention" -ne 0 ]; then
  if [ "$allow_intervention" != "1" ]; then
    echo "A remote phase required intervention; automatic state/database restore is unsafe." >&2
  fi
  exit 3
fi
REMOTE_QUIESCE_PHASES
}

count_remote_render_processes() {
  remote python3 - < "$ROOT/scripts/count_render_processes.py"
}

record_remote_phase() {
  local phase="$1"
  remote python3 - \
    "$DEPLOY_LOCK" "$LOCK_TOKEN" "$phase" "$SHA" "$STAGE" "$RELEASE" \
    "${OLD_TARGET:-}" "$UNIT_BACKUP" "${PREACTIVATION_REMOTE_SNAPSHOT:-}" \
    "${PREACTIVATION_MARKER_STATE:-unknown}" "$PHASE_UNIT_PREFIX" <<'REMOTE_RECORD_PHASE'
import json
import os
import sys
from datetime import datetime, timezone

(
    lock,
    token,
    phase,
    sha,
    stage,
    release,
    previous_target,
    unit_backup,
    snapshot,
    marker_state,
    phase_unit_prefix,
) = sys.argv[1:]
if open(os.path.join(lock, "token"), encoding="utf-8").read().strip() != token:
    raise SystemExit("deploy lock token mismatch")
path = os.path.join(lock, "recovery-manifest.json")
try:
    with open(path, encoding="utf-8") as handle:
        manifest = json.load(handle)
except FileNotFoundError:
    manifest = {"formatVersion": 1, "createdAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")}
manifest.update({
    "sha": sha,
    "phase": phase,
    "stage": stage,
    "release": release,
    "previousTarget": previous_target or None,
    "unitBackup": unit_backup,
    "preActivationSnapshot": snapshot or None,
    "remixMarkerState": marker_state,
    "phaseUnitPrefix": phase_unit_prefix,
    "updatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
})
temporary = path + ".partial"
with open(temporary, "w", encoding="utf-8") as handle:
    json.dump(manifest, handle, sort_keys=True)
    handle.write("\n")
    handle.flush()
    os.fsync(handle.fileno())
os.chmod(temporary, 0o600)
os.replace(temporary, path)
descriptor = os.open(lock, os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
REMOTE_RECORD_PHASE
}

start_guarded_phase() {
  local phase="$1"
  [ "$phase" = "activation" ] || { echo "Unknown guarded start phase: $phase" >&2; return 2; }
  run_guarded_remote_phase start-core "$CURRENT_LINK" \
    "$DEPLOY_LOCK" "$LOCK_TOKEN" "$DEPLOY_AUTHORIZATION" "$UNIT_BACKUP"
}

create_verified_backup() {
  local phase="$1"
  local helper="$2"
  local helper_root remote_json remote_snapshot local_snapshot
  echo "Creating verified SQLite backup ($phase)..."
  helper_root="${helper%/scripts/backup_sqlite.py}"
  [ "$helper_root" != "$helper" ] || { echo "Unexpected backup helper path: $helper" >&2; return 1; }
  remote_json="$(run_remote_phase "backup-$phase" "$helper_root" "$helper")"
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
  LAST_REMOTE_SNAPSHOT="$remote_snapshot"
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
if [ -L "$lock" ] || { [ -e "$lock" ] && [ ! -d "$lock" ]; }; then
  echo "invalid-state-root"
  exit 74
fi
install -d -m 0755 "$lock"
if ! mkdir "$lock/active" 2>/dev/null; then
  echo "held:$(tr '\n' ' ' < "$lock/owner" 2>/dev/null || echo unknown)"
  exit 73
fi
printf '%s\n' "$token" > "$lock/token"
printf 'sha=%s client=%s pid=%s acquired=%s\n' "$sha" "$client_host" "$client_pid" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$lock/owner"
touch "$lock/mutex"
chmod 0755 "$lock"
chmod 0700 "$lock/active"
chmod 0600 "$lock/token" "$lock/owner" "$lock/mutex"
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
ACTIVE_RENDER_PROCESSES="$(count_remote_render_processes)"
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
remote bash -s -- "$STAGE" "$DEPLOY_LOCK/active" <<'REMOTE_INSTALL_PHASE_HELPERS'
set -euo pipefail
stage="$1"; active="$2"
[ -d "$active" ] && [ ! -L "$active" ]
install_atomic() {
  source="$1"; destination="$2"; mode="$3"
  temporary="$active/.${destination##*/}.$$"
  install -m "$mode" "$source" "$temporary"
  mv -f "$temporary" "$destination"
}
install_atomic "$stage/scripts/vps-deploy-phase.sh" "$active/vps-deploy-phase.sh" 0755
install_atomic "$stage/scripts/vps-deploy-finalizer.sh" "$active/vps-deploy-finalizer.sh" 0755
install_atomic "$stage/deploy/systemd/parkourforge-deploy-guard.conf" "$active/parkourforge-deploy-guard.conf" 0644
install_atomic "$stage/deploy/systemd/parkourforge-deploy-guard.sh" "$active/parkourforge-deploy-guard.sh" 0755
install_atomic "$stage/scripts/count_render_processes.py" "$active/count_render_processes.py" 0755
python3 - "$active" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
REMOTE_INSTALL_PHASE_HELPERS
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

prepare_runtime_state() {
  run_guarded_remote_phase prepare-runtime "$STAGE" "$STAGE"
}

# The dependency install and Next build run against tracked input only.  None
# of the production environment, SQLite/runtime directories, or render output
# is exposed to staging until every writer has stopped and the exact rollback
# snapshot exists.
remote bash -s -- "$STAGE" <<'REMOTE_ASSERT_BUILD_ISOLATED'
set -euo pipefail
stage="$1"
for path in \
  "$stage/.env.local" \
  "$stage/apps/web/.local" \
  "$stage/apps/web/public/generated" \
  "$stage/output" \
  "$stage/services/projectX/runtime" \
  "$stage/services/video-worker/.runtime"; do
  if [ -e "$path" ] || [ -L "$path" ]; then
    echo "Build isolation violated by production-state path: $path" >&2
    exit 1
  fi
done
REMOTE_ASSERT_BUILD_ISOLATED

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
list_extra_units() {
  file_rows=$(systemctl list-unit-files --type=service --all --no-legend --no-pager) \
    || { echo "Cannot enumerate installed extra workers" >&2; return 1; }
  loaded_rows=$(systemctl list-units --all --type=service --no-legend --no-pager) \
    || { echo "Cannot enumerate loaded extra workers" >&2; return 1; }
  printf '%s\n%s\n' "$file_rows" "$loaded_rows" \
    | awk '$1 ~ /^parkourforge-video-worker-extra-[A-Za-z0-9_.@-]+\.service$/ { print $1 }' \
    | sort -u
}
list_extra_units > "$backup/extra-units.txt"
units="parkourforge-web.service parkourforge-production-worker.service parkourforge-video-worker.service parkourforge-projectx.service parkourforge-render-scheduler.service parkourforge-render-scheduler.timer parkourforge-sqlite-backup.service parkourforge-sqlite-backup.timer parkourforge-cleanup.service parkourforge-cleanup.timer"
while IFS= read -r extra; do
  [ -n "$extra" ] && units="$units $extra"
done < "$backup/extra-units.txt"
: > "$backup/unit-states.tsv"
for unit in $units; do
  properties=$(systemctl show "$unit" -p LoadState -p ActiveState -p MainPID -p UnitFileState) \
    || { echo "Cannot capture unit state: $unit" >&2; exit 1; }
  load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
  active=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
  enabled=$(printf '%s\n' "$properties" | awk -F= '$1 == "UnitFileState" { print $2 }')
  [ -n "$load_state" ] && [ -n "$active" ] \
    || { echo "Incomplete unit state: $unit" >&2; exit 1; }
  case "$unit" in
    *.service) [[ "$main_pid" =~ ^[0-9]+$ ]] || { echo "Missing service PID state: $unit" >&2; exit 1; } ;;
    *.timer) main_pid=0 ;;
    *) exit 1 ;;
  esac
  if [ "$load_state" = not-found ]; then
    [ "$active" = inactive ] && [ "$main_pid" = 0 ] \
      || { echo "Invalid explicit not-found state: $unit" >&2; exit 1; }
    enabled=not-found
  else
    [ -n "$enabled" ] || { echo "Missing UnitFileState: $unit" >&2; exit 1; }
  fi
  case "$unit" in
    parkourforge-render-scheduler.service|parkourforge-sqlite-backup.service|parkourforge-cleanup.service)
      # These are transient oneshots. Their timers are the durable activity
      # state; replaying a momentarily active oneshot would create a new write.
      active=inactive
      ;;
  esac
  printf '%s\t%s\t%s\n' "$unit" "$enabled" "$active" >> "$backup/unit-states.tsv"
done
for name in parkourforge-web parkourforge-production-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler parkourforge-sqlite-backup parkourforge-cleanup; do
  [ -e "/etc/systemd/system/$name.service" ] && cp -a "/etc/systemd/system/$name.service" "$backup/"
  [ -d "/etc/systemd/system/$name.service.d" ] && cp -a "/etc/systemd/system/$name.service.d" "$backup/"
done
while IFS= read -r extra; do
  [ -n "$extra" ] || continue
  [ -e "/etc/systemd/system/$extra" ] && cp -a "/etc/systemd/system/$extra" "$backup/"
  [ -d "/etc/systemd/system/$extra.d" ] && cp -a "/etc/systemd/system/$extra.d" "$backup/"
done < "$backup/extra-units.txt"
[ -e /etc/systemd/system/parkourforge-render-scheduler.timer ] \
  && cp -a /etc/systemd/system/parkourforge-render-scheduler.timer "$backup/"
[ -e /etc/systemd/system/parkourforge-sqlite-backup.timer ] \
  && cp -a /etc/systemd/system/parkourforge-sqlite-backup.timer "$backup/"
[ -e /etc/systemd/system/parkourforge-cleanup.timer ] \
  && cp -a /etc/systemd/system/parkourforge-cleanup.timer "$backup/"
REMOTE_BACKUP_UNITS
remote "python3 '$STAGE/scripts/verify_systemd_snapshot.py' capture --backup '$UNIT_BACKUP'"
echo "Systemd rollback backup captured at $UNIT_BACKUP"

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
ACTIVE_RENDER_PROCESSES="$(count_remote_render_processes)"
if ! [[ "$ACTIVE" =~ ^[0-9]+$ ]] || ! [[ "$ACTIVE_RENDER_PROCESSES" =~ ^[0-9]+$ ]] \
   || [ "$ACTIVE" -gt 0 ] || [ "$ACTIVE_RENDER_PROCESSES" -gt 0 ]; then
  echo "Production became busy during build (queue=$ACTIVE renders=$ACTIVE_RENDER_PROCESSES); deploy aborted before stopping services." >&2
  exit 3
fi

# The build can take long enough for either source authority to change.  Pin
# both authorities again immediately before installing the persistent guard
# and arming maintenance; the earlier identity checks are not trusted here.
git -C "$ROOT" fetch --quiet origin main
FINAL_ORIGIN_MAIN="$(git -C "$ROOT" rev-parse origin/main)"
if [ "$FINAL_ORIGIN_MAIN" != "$SHA" ]; then
  echo "origin/main moved to $FINAL_ORIGIN_MAIN during build; deploy aborted before maintenance." >&2
  exit 3
fi
VERSION_JSON="$(curl --fail --silent --show-error --max-time 20 --cookie "$COOKIE_JAR" \
  "$PRODUCTION_ORIGIN/api/health/version")"
FINAL_VERCEL_SHA="$(printf '%s' "$VERSION_JSON" | jq -r '.current.sha // empty')"
if [ "$FINAL_VERCEL_SHA" != "$SHA" ]; then
  echo "Vercel Production moved to $FINAL_VERCEL_SHA during build; deploy aborted before maintenance." >&2
  exit 3
fi

# Bootstrap one systemd dash-prefix guard in a supervised cgroup. It covers
# every current/future parkourforge-*.service while deliberately excluding the
# pfdeploy-* transaction units that must perform recovery.
run_guarded_remote_phase install-guard "$STAGE" "$STAGE" "$UNIT_BACKUP"

# Install the cross-version HTTP policy while its marker is still absent, so
# the current app remains available. The fail-closed finalizer stops all
# ParkourForge services if this bootstrap transaction is interrupted.
run_guarded_remote_phase install-nginx "$STAGE" \
  "$STAGE" "$VPS_SERVER_NAME" "$VPS_CERT_FULLCHAIN" "$VPS_CERT_KEY"

# Now arm the marker. The already-loaded Nginx config observes the file on the
# next request, so external writes close atomically with this durable rename.
run_guarded_remote_phase arm-gate "$STAGE" "$DEPLOY_LOCK" "$LOCK_TOKEN" "$SHA"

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
  mark_recovery "rollback-started" || true
  record_remote_phase "rollback-started" || true
  if ! quiesce_remote_phases; then
    EXTERNAL_RECOVERY_REQUIRED=1
    remote bash -s -- "$UNIT_BACKUP" <<'REMOTE_STOP_AFTER_UNPROVEN_PHASE' || true
set +e
backup="$1"
units="parkourforge-render-scheduler.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-production-worker.service parkourforge-render-scheduler.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
while IFS= read -r extra; do [ -n "$extra" ] && units="$units $extra"; done < "$backup/extra-units.txt"
for unit in $units; do systemctl stop "$unit" >/dev/null 2>&1 || true; done
REMOTE_STOP_AFTER_UNPROVEN_PHASE
    mark_recovery "remote-phase-quiescence-unproven" || true
    echo "CRITICAL: a remote mutation phase could not be quiesced; no database or unit restore was attempted." >&2
    exit "$code"
  fi
  if [ "$EXTERNAL_RECOVERY_REQUIRED" = "1" ]; then
    remote bash -s -- "$UNIT_BACKUP" <<'REMOTE_STOP_FOR_EXTERNAL_RECOVERY' || true
set +e
backup="$1"
units="parkourforge-render-scheduler.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-production-worker.service parkourforge-render-scheduler.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
while IFS= read -r extra; do [ -n "$extra" ] && units="$units $extra"; done < "$backup/extra-units.txt"
for unit in $units; do systemctl stop "$unit" >/dev/null 2>&1 || true; done
REMOTE_STOP_FOR_EXTERNAL_RECOVERY
    mark_recovery "external-state-recovery-required" || true
    echo "CRITICAL: external state recovery is required; automatic DB/unit rollback was skipped." >&2
    exit "$code"
  fi
  echo "Release failed; restoring $OLD_TARGET and the previous systemd units." >&2
  if [ "$DB_ROLLBACK_ALLOWED" != "1" ]; then
    echo "Activation was already committed; preserving the migrated databases/current release and stopping every entrypoint for manual recovery." >&2
    remote bash -s -- "$UNIT_BACKUP" <<'REMOTE_POST_ACTIVATION_FAILURE'
set +e
backup="$1"
failed=0
units="parkourforge-render-scheduler.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-production-worker.service parkourforge-render-scheduler.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
while IFS= read -r extra; do
  [ -n "$extra" ] && units="$units $extra"
done < "$backup/extra-units.txt"
for unit in $units; do
  systemctl stop "$unit" >/dev/null 2>&1 || true
done
for unit in $units; do
  properties=$(systemctl show "$unit" -p LoadState -p ActiveState -p MainPID 2>/dev/null) || {
    echo "POST-ACTIVATION STOP UNPROVEN: cannot query $unit" >&2
    failed=1
    continue
  }
  load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
  active_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
  case "$unit" in
    *.service) [[ "$main_pid" =~ ^[0-9]+$ ]] || { failed=1; continue; } ;;
    *.timer) main_pid=0 ;;
    *) failed=1; continue ;;
  esac
  if [ "$load_state" != not-found ]; then
    case "$active_state:$main_pid" in inactive:0|failed:0) continue ;; esac
    echo "POST-ACTIVATION STOP FAILED: $unit load=$load_state active=$active_state pid=$main_pid" >&2
    failed=1
  fi
done
exit "$failed"
REMOTE_POST_ACTIVATION_FAILURE
    mark_recovery "post-activation-verification-failed" || true
    echo "CRITICAL: activation had crossed the database rollback boundary; the persistent lock and write gate are retained." >&2
    exit "$code"
  fi
  if [ "$UNITS_INSTALLED" = "1" ]; then
    rollback_phase_root="$RELEASE"
    if ! remote "test -x '$rollback_phase_root/scripts/vps-deploy-phase.sh'"; then
      rollback_phase_root="$STAGE"
    fi
    restore_status=0
    run_guarded_remote_phase rollback-restore "$rollback_phase_root" \
      "$UNIT_BACKUP" "$OLD_TARGET" "$CURRENT_LINK" "$RELEASE" "$STAGE" \
      "$PREACTIVATION_REMOTE_SNAPSHOT" "$PREACTIVATION_MARKER_STATE" "$REMIX_AUTO_SYNC_MARKER" \
      "$DEPLOY_LOCK" "$LOCK_TOKEN" || restore_status=$?

    if [ "$restore_status" -ne 0 ]; then
      # SSH may have vanished while the supervised rollback cgroup was still
      # running. Quiesce it before any human/automatic follow-up; a durable
      # success receipt is the only reason to accept a transport error.
      if phase_receipt_succeeded rollback-restore "$LAST_GUARDED_PHASE_RECEIPT"; then
        restore_status=0
      else
        quiesce_status=0
        quiesce_remote_phases 1 || quiesce_status=$?
        if { [ "$quiesce_status" -eq 0 ] || [ "$quiesce_status" -eq 3 ]; } \
          && phase_receipt_succeeded rollback-restore "$LAST_GUARDED_PHASE_RECEIPT"; then
          restore_status=0
        else
          restore_status=1
          mark_recovery "rollback-restore-incomplete" || true
        fi
      fi
    fi

    if [ "$restore_status" -eq 0 ]; then
      RECOVERY_REQUIRED=0
    else
      mark_recovery "rollback-incomplete" || true
      echo "CRITICAL: rollback is incomplete; the deploy lock and write gate are retained for manual recovery." >&2
    fi
  fi
  exit "$code"
}

# Arm rollback traps before stopping anything. Writers are stopped first: an
# uncatchable client loss before the durable markers now leaves a safe outage,
# never an already-running direct DB writer behind a transaction marker.
trap 'rollback "$?"' ERR
trap 'rollback 130' INT
trap 'rollback 143' TERM
trap 'rollback 129' HUP

# Enter maintenance in a tracked cgroup only after the second idle proof.
run_guarded_remote_phase maintenance-stop "$STAGE" "$UNIT_BACKUP"
record_remote_phase "writers-stopped"

# Upgrade the already-durable maintenance gate to the exact database rollback
# boundary only after every writer is confirmed stopped.
run_guarded_remote_phase arm-transaction "$STAGE" "$DEPLOY_LOCK" "$LOCK_TOKEN" "$SHA"
record_remote_phase "transaction-armed-writers-stopped"

# Writers are stopped, so this is the exact pre-activation recovery point used
# for a database restore if activation or a future schema migration fails.
create_verified_backup "pre-activation" "$STAGE/scripts/backup_sqlite.py"
PREACTIVATION_LOCAL_SNAPSHOT="$LAST_LOCAL_SNAPSHOT"
PREACTIVATION_REMOTE_SNAPSHOT="$LAST_REMOTE_SNAPSHOT"
PREACTIVATION_MARKER_STATE="$(remote bash -s -- "$REMIX_AUTO_SYNC_MARKER" <<'REMOTE_MARKER_STATE'
set -euo pipefail
marker="$1"
if [ -L "$marker" ]; then
  echo "Refusing a symlinked Remix auto-sync marker: $marker" >&2
  exit 1
elif [ -f "$marker" ]; then
  printf '%s\n' present
elif [ -e "$marker" ]; then
  echo "Refusing a non-file Remix auto-sync marker: $marker" >&2
  exit 1
else
  printf '%s\n' absent
fi
REMOTE_MARKER_STATE
)"
run_guarded_remote_phase record-rollback-manifest "$STAGE" \
  "$STAGE/.release-manifest.json" "$PREACTIVATION_REMOTE_SNAPSHOT" \
  "$PREACTIVATION_MARKER_STATE" "$OLD_TARGET"
record_remote_phase "pre-activation-snapshot-verified"

# Only now expose production state to the staged release.  A failure here is
# still inside the exact four-database rollback boundary and all writers remain
# stopped behind the persistent write/boot gates.
prepare_runtime_state
record_remote_phase "runtime-state-prepared"

STATE_STATUS=0
run_guarded_remote_phase repoint-state "$STAGE" "$STAMP" || STATE_STATUS=$?
if [ "$STATE_STATUS" -ne 0 ]; then
  # Any abnormal exit is manual recovery. SIGKILL/OOM bypasses shell EXIT
  # traps and can occur between moving a legacy directory and linking its
  # external replacement.
  EXTERNAL_RECOVERY_REQUIRED=1
  false
fi
if ! remote "test -f '/opt/parkourforge-state-backups/$STAMP/REPOINT_COMPLETE' \
  && test \"\$(readlink -f /opt/parkourforge/apps/web/.local)\" = /opt/parkourforge-runtime/web-local \
  && test \"\$(readlink -f /opt/parkourforge/services/projectX/runtime)\" = /opt/parkourforge-runtime/projectx"; then
  EXTERNAL_RECOVERY_REQUIRED=1
  false
fi

# `mv -T`, manifest verification and parent-directory fsync live in one
# supervised phase. Its helper/finalizer were copied under the deploy lock, so
# moving the stage cannot invalidate ExecStopPost.
run_guarded_remote_phase finalize-release "$STAGE" "$STAGE" "$RELEASE" "$SHA"
# The edge gate was committed before maintenance. Revalidate it here without
# rewriting a known-good cross-version boundary.
remote "nginx -t"
run_guarded_remote_phase install-units "$RELEASE" "$RELEASE" "$UNIT_BACKUP"

run_guarded_remote_phase switch-current "$RELEASE" "$RELEASE" "$CURRENT_LINK"
record_remote_phase "release-switched"

# Perform every additive schema migration inside the writers-stopped rollback
# boundary, then require integrity/FK/schema-object health for all four stores.
# The live paths are explicit so neither HOME nor a future env-file default can
# create a lookalike database outside /data.
run_guarded_remote_phase schema-migrate "$CURRENT_LINK" "$CURRENT_LINK"
record_remote_phase "database-schema-migrated-and-verified"

# Phase 1 proves the migrated schema and public/read-only seams while every
# consumer and timer remains stopped. The write gate and boot guard remain
# armed, and a failure can still restore the exact pre-activation snapshot.
start_guarded_phase activation
run_guarded_remote_phase check-production-worker "$CURRENT_LINK" "$CURRENT_LINK"
record_remote_phase "production-worker-check-passed"
run_guarded_remote_phase smoke-activation "$CURRENT_LINK" \
  "$CURRENT_LINK" /opt/parkourforge/.env.local
record_remote_phase "activation-smoke-passed"

# Recheck both source authorities at the final gated boundary. A mismatch now
# is a forward-recovery event: keep this verified release/database gated and
# stopped rather than opening a stale VPS SHA or restoring across uncertainty.
FINAL_IDENTITY_FAILED=0
git -C "$ROOT" fetch --quiet origin main || FINAL_IDENTITY_FAILED=1
FINAL_ORIGIN_MAIN="$(git -C "$ROOT" rev-parse origin/main 2>/dev/null || true)"
VERSION_JSON="$(curl --fail --silent --show-error --max-time 20 --cookie "$COOKIE_JAR" \
  "$PRODUCTION_ORIGIN/api/health/version")" || FINAL_IDENTITY_FAILED=1
FINAL_VERCEL_SHA="$(printf '%s' "${VERSION_JSON:-}" | jq -r '.current.sha // empty' 2>/dev/null || true)"
if [ "$FINAL_IDENTITY_FAILED" -ne 0 ] \
  || [ "$FINAL_ORIGIN_MAIN" != "$SHA" ] \
  || [ "$FINAL_VERCEL_SHA" != "$SHA" ]; then
  echo "Final gated identity mismatch (origin=$FINAL_ORIGIN_MAIN vercel=$FINAL_VERCEL_SHA target=$SHA)." >&2
  DB_ROLLBACK_ALLOWED=0
  false
fi
record_remote_phase "final-authorities-verified"

# This is the explicit database rollback boundary. From here onward the current
# release and migrated database are preserved on failure. Replace the rollback
# markers with activation-committed, which remains an authoritative Nginx/app/
# boot gate while a live PID-bound lease starts writers for the final smoke.
DB_ROLLBACK_ALLOWED=0
run_guarded_remote_phase commit-activation "$CURRENT_LINK" "$DEPLOY_LOCK" "$LOCK_TOKEN" "$SHA"
record_remote_phase "activation-committed"

# Start writers only inside this supervised verification cgroup. It runs the
# writers-active full smoke and stops them again before writing success, so a
# killed local controller cannot leave background state mutation behind while
# the activation gate waits for the final authority check.
run_guarded_remote_phase verify-full "$CURRENT_LINK" \
  "$CURRENT_LINK" /opt/parkourforge/.env.local "$DEPLOY_LOCK"
record_remote_phase "full-smoke-passed-writers-stopped"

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

# Full smoke can take long enough for unprotected main/Vercel to advance. This
# final check is deliberately adjacent to marker cleanup; failure re-arms the
# cross-version gate and stops all units via the post-activation path.
FINAL_IDENTITY_FAILED=0
git -C "$ROOT" fetch --quiet origin main || FINAL_IDENTITY_FAILED=1
COMMIT_ORIGIN_MAIN="$(git -C "$ROOT" rev-parse origin/main 2>/dev/null || true)"
VERSION_JSON="$(curl --fail --silent --show-error --max-time 20 --cookie "$COOKIE_JAR" \
  "$PRODUCTION_ORIGIN/api/health/version")" || FINAL_IDENTITY_FAILED=1
COMMIT_VERCEL_SHA="$(printf '%s' "${VERSION_JSON:-}" | jq -r '.current.sha // empty' 2>/dev/null || true)"
if [ "$FINAL_IDENTITY_FAILED" -ne 0 ] \
  || [ "$COMMIT_ORIGIN_MAIN" != "$SHA" ] \
  || [ "$COMMIT_VERCEL_SHA" != "$SHA" ]; then
  echo "Final commit identity mismatch (origin=$COMMIT_ORIGIN_MAIN vercel=$COMMIT_VERCEL_SHA target=$SHA)." >&2
  false
fi
record_remote_phase "commit-authorities-verified"

# This is the only successful public-open transition. It restarts and verifies
# the already-smoked writers, then removes activation-committed as its final
# durable mutation. ExecStopPost re-arms recovery and stops all services if the
# transition is killed before its token-bound success receipt is durable.
run_guarded_remote_phase activate-release "$CURRENT_LINK" "$DEPLOY_LOCK" "$LOCK_TOKEN"
record_remote_phase "activation-gate-cleared"

# EXIT cleanup removes only this generation's receipts and lock ownership under
# the shared marker mutex. It never deletes recovery markers.
trap - ERR INT TERM HUP
echo "VPS release $SHA is active, smoke passed, and pre-activation DB backup $PREACTIVATION_LOCAL_SNAPSHOT is verified (pre-build: $PREBUILD_LOCAL_SNAPSHOT)."
