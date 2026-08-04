#!/usr/bin/env bash
# Formal ParkourForge VPS release. The active tree is an atomic symlink to a
# content-addressed, tracked-only release containing its pinned runtime links.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/remote-command.sh
source "$ROOT/scripts/remote-command.sh"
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
PHASE_FINALIZER=$DEPLOY_LOCK/vps-deploy-finalizer.sh
PHASE_FINALIZER_TEMPLATE=/etc/systemd/system/pfdeploy-finalizer@.service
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
LAST_GUARDED_FINALIZER_RECEIPT=""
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
  local original_status=$?
  local final_status=$original_status
  # EXIT trap return codes do not replace the script status in Bash. Disable
  # recursion and explicitly exit below so a failed quiesce/unlock can never be
  # reported as a successful production release.
  trap - EXIT
  rm -f "$COOKIE_JAR" "$LOGIN_BODY"
  if [ "$LOCK_ACQUIRED" = "1" ]; then
    local cleanup_quiesce_status=0
    quiesce_remote_phases 1 || cleanup_quiesce_status=$?
    if [ "$cleanup_quiesce_status" -ne 0 ]; then
      RECOVERY_REQUIRED=1
      mark_recovery "exit-cleanup-quiescence-unproven" >/dev/null 2>&1 || true
      request_fail_closed_finalizer >/dev/null 2>&1 || true
      # Never remove the token, stable phase helpers, stage, or release while a
      # mutation cgroup required intervention or could not be proven dead.
      echo "CRITICAL: deployment cleanup could not prove phase quiescence; the lock is retained and fail-closed recovery was requested." >&2
      [ "$final_status" -ne 0 ] || final_status=1
      exit "$final_status"
    fi
  fi
  if [ "$LOCK_ACQUIRED" = "1" ] \
    && { [ "$RECOVERY_REQUIRED" = "1" ] || [ "$EXTERNAL_RECOVERY_REQUIRED" = "1" ]; }; then
    RECOVERY_REQUIRED=1
    mark_recovery "exit-cleanup-recovery-retained" >/dev/null 2>&1 || true
    if [ "$EXTERNAL_RECOVERY_REQUIRED" = "1" ]; then
      request_fail_closed_finalizer >/dev/null 2>&1 || true
    fi
    echo "CRITICAL: deployment recovery state is retained; automatic lock/artifact cleanup is forbidden." >&2
    [ "$final_status" -ne 0 ] || final_status=1
    exit "$final_status"
  fi
  if [ "$LOCK_ACQUIRED" = "1" ] && [ "$RECOVERY_REQUIRED" != "1" ]; then
    local artifact_cleanup_status=0
    ssh -o ConnectTimeout=5 -i "$SSH_KEY" "$HOST" bash -s -- "$STAGE" "$RELEASE" "$SHA" "$CURRENT_LINK" "$DEPLOY_LOCK" "$RELEASE_OWNER" "$LOCK_TOKEN" <<'REMOTE_CLEAN_ARTIFACTS' >/dev/null 2>&1 || artifact_cleanup_status=$?
set -euo pipefail
stage="$1"; release="$2"; sha="$3"; current="$4"; lock="$5"; release_owner="$6"; token="$7"
exec 9>"$lock/mutex"
flock -x -w 30 9
if [ "$(cat "$lock/token" 2>/dev/null)" != "$token" ] \
  || [ -e "$lock/transaction-active" ] \
  || [ -e "$lock/recovery-required" ] \
  || [ -e "$lock/write-gate" ] \
  || [ -e "$lock/activation-committed" ]; then
  exit 1
fi
rm -rf -- "$stage"
if [ -d "$release" ] && [ "$(readlink -f "$current" 2>/dev/null)" != "$release" ]; then
  manifest_sha=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sha",""))' "$release/.release-manifest.json" 2>/dev/null || true)
  recorded_owner=$(cat "$release/.deploy-owner" 2>/dev/null || true)
  if [ "$manifest_sha" = "$sha" ] && [ "$recorded_owner" = "$release_owner" ]; then
    rm -rf -- "$release"
  fi
fi
if [ -e "$stage" ] || [ -L "$stage" ]; then exit 1; fi
if [ -d "$release" ] && [ "$(readlink -f "$current" 2>/dev/null)" != "$release" ]; then
  [ "$(cat "$release/.deploy-owner" 2>/dev/null || true)" != "$release_owner" ]
fi
REMOTE_CLEAN_ARTIFACTS
    if [ "$artifact_cleanup_status" -ne 0 ]; then
      echo "WARNING: inactive stage/release cleanup is incomplete; the safety lock will still be handled, but disk cleanup may require follow-up." >&2
    fi
  fi
  if [ "$LOCK_ACQUIRED" = "1" ] && [ "$RECOVERY_REQUIRED" != "1" ]; then
    local unlock_status=0
    ssh -o ConnectTimeout=5 -i "$SSH_KEY" "$HOST" bash -s -- "$DEPLOY_LOCK" "$LOCK_TOKEN" <<'REMOTE_UNLOCK' >/dev/null 2>&1 || unlock_status=$?
set -euo pipefail
lock="$1"
token="$2"
exec 9>"$lock/mutex"
flock -x -w 30 9
if [ -e "$lock/transaction-active" ] \
  || [ -e "$lock/recovery-required" ] \
  || [ -e "$lock/write-gate" ] \
  || [ -e "$lock/activation-committed" ] \
  || [ "$(cat "$lock/token" 2>/dev/null)" != "$token" ] \
  || [ ! -f "$lock/submissions-closed" ] \
  || [ -L "$lock/submissions-closed" ] \
  || [ "$(cat "$lock/submissions-closed" 2>/dev/null)" != "token=$token" ]; then
  exit 1
fi
rm -f "$lock/active"/phase-*.success \
  "$lock/active"/phase-*.success.* \
  "$lock/active"/phase-*.finalized \
  "$lock/active"/phase-*.finalized.* \
  "$lock/active"/finalizer-*.env \
  "$lock/active"/finalizer-*.env.* \
  "$lock/active"/allow-submission-*.permit \
  "$lock/active"/allow-submission-*.permit.* \
  "$lock/active/vps-deploy-phase.sh" \
  "$lock/active/parkourforge-deploy-guard.conf" \
  "$lock/active/parkourforge-deploy-guard.sh" \
  "$lock/active/count_render_processes.py"
rmdir "$lock/active"
rm -f "$lock/submissions-closed" "$lock"/.submissions-closed.*
rm -f "$lock/token" "$lock/owner" "$lock/recovery-manifest.json" "$lock/activation-committed"
python3 - "$lock" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
REMOTE_UNLOCK
    if ssh -o ConnectTimeout=5 -i "$SSH_KEY" "$HOST" bash -s -- \
      "$DEPLOY_LOCK" <<'REMOTE_UNLOCK_VERIFY' >/dev/null 2>&1; then
set -euo pipefail
lock="$1"
[ ! -e "$lock/active" ]
[ ! -e "$lock/token" ]
[ ! -e "$lock/owner" ]
[ ! -e "$lock/submissions-closed" ]
REMOTE_UNLOCK_VERIFY
      unlock_status=0
    else
      unlock_status=1
    fi
    if [ "$unlock_status" -ne 0 ]; then
      echo "CRITICAL: deployment finished but remote lock cleanup is unverified; manual lock inspection is required." >&2
      [ "$final_status" -ne 0 ] || final_status=1
    fi
  fi
  exit "$final_status"
}
trap cleanup_local EXIT

remote() {
  [ "$#" -gt 0 ] || return 2
  local remote_command
  if [ "$#" -eq 1 ]; then
    # Existing callers deliberately pass a complete remote shell program.
    remote_command="$1"
  else
    # ssh concatenates remote argv into one shell command. Quote each argument
    # first so empty values, spaces and metacharacters retain their boundaries.
    remote_command="$(parkourforge_quote_remote_command "$@")"
  fi
  ssh -i "$SSH_KEY" "$HOST" "$remote_command"
}

request_fail_closed_finalizer() {
  local phase=cleanup-failure
  local attempt
  attempt="$(openssl rand -hex 8)"
  local instance="$LOCK_TOKEN-$phase-$attempt"
  local unit="pfdeploy-finalizer@$instance.service"
  local environment_file="$DEPLOY_LOCK/active/finalizer-$instance.env"
  local receipt="$DEPLOY_LOCK/active/phase-$phase-$attempt.success"
  local finalizer_receipt="$DEPLOY_LOCK/active/phase-$phase-$attempt.finalized"
  remote bash -s -- \
    "$DEPLOY_LOCK" "$LOCK_TOKEN" "$phase" "$instance" "$unit" \
    "$environment_file" "$receipt" "$finalizer_receipt" "$PHASE_FINALIZER" \
    "$UNIT_BACKUP" "$DEPLOY_AUTHORIZATION" "$PHASE_GUARD_CONF" "$PHASE_GUARD_SCRIPT" \
    <<'REMOTE_REQUEST_FAIL_CLOSED_FINALIZER'
set -euo pipefail
lock="$1"; token="$2"; phase="$3"; instance="$4"; unit="$5"
environment_file="$6"; receipt="$7"; finalizer_receipt="$8"; finalizer="$9"
backup="${10}"; authorization="${11}"; guard_source="${12}"; guard_script="${13}"
[[ "$token" =~ ^[a-f0-9]{32}$ ]]
[[ "$instance" =~ ^${token}-${phase}-[a-f0-9]{16}$ ]]
[ "$unit" = "pfdeploy-finalizer@$instance.service" ]
[ "$environment_file" = "$lock/active/finalizer-$instance.env" ]
[ -x "$finalizer" ]
systemctl cat "$unit" >/dev/null
exec 9>"$lock/mutex"
flock -x -w 30 9
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
closed="$lock/submissions-closed"
if [ -e "$closed" ]; then
  if [ ! -f "$closed" ] || [ -L "$closed" ]; then exit 1; fi
  [ "$(cat "$closed")" = "token=$token" ]
else
  closed_tmp="$lock/.submissions-closed.$$"
  umask 077
  printf 'token=%s\n' "$token" > "$closed_tmp"
  chmod 0600 "$closed_tmp"
  mv -f "$closed_tmp" "$closed"
fi
shopt -s nullglob
permits=(
  "$lock/active"/allow-submission-*.permit
  "$lock/active"/allow-submission-*.permit.*
)
if [ "${#permits[@]}" -gt 0 ]; then
  rm -f -- "${permits[@]}"
fi
temporary="$environment_file.$$"
umask 077
{
  printf 'PARKOURFORGE_PHASE_LOCK=%s\n' "$lock"
  printf 'PARKOURFORGE_PHASE_TOKEN=%s\n' "$token"
  printf 'PARKOURFORGE_PHASE_NAME=%s\n' "$phase"
  printf 'PARKOURFORGE_PHASE_RECEIPT=%s\n' "$receipt"
  printf 'PARKOURFORGE_PHASE_FINALIZER_RECEIPT=%s\n' "$finalizer_receipt"
  printf 'PARKOURFORGE_PHASE_UNIT_BACKUP=%s\n' "$backup"
  printf 'PARKOURFORGE_PHASE_AUTHORIZATION=%s\n' "$authorization"
  printf 'PARKOURFORGE_PHASE_GUARD_SOURCE=%s\n' "$guard_source"
  printf 'PARKOURFORGE_PHASE_GUARD_SCRIPT=%s\n' "$guard_script"
} > "$temporary"
chmod 0600 "$temporary"
mv -f "$temporary" "$environment_file"
python3 - "$lock" "$lock/active" <<'PY'
import os, sys
for path in sys.argv[1:]:
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
PY
systemctl start --no-block "$unit"
REMOTE_REQUEST_FAIL_CLOSED_FINALIZER
}

run_remote_phase() {
  local phase="$1"
  local release_root="$2"
  shift 2
  [[ "$phase" =~ ^[a-z0-9-]+$ ]] || { echo "Unsafe remote phase name: $phase" >&2; return 2; }
  local attempt
  attempt="$(openssl rand -hex 8)"
  local unit="$PHASE_UNIT_PREFIX-$phase-$attempt.service"
  remote bash -s -- \
    "$unit" "$PHASE_HELPER" "$phase" "$DEPLOY_LOCK" "$LOCK_TOKEN" "$@" \
    <<'REMOTE_RUN_PHASE'
set -euo pipefail
unit="$1"; script="$2"; phase="$3"; lock="$4"; token="$5"; shift 5
[ -x "$script" ] || { echo "Remote phase script is missing: $script" >&2; exit 2; }
# Read-only SQLite backup phases still create remote files. Keep their
# submission serialized with reconnect cleanup; holding this descriptor through
# `--wait` is conservative and makes an SSH/client death either leave a unit
# already visible to PID 1 or no late submitter at all.
exec 9>"$lock/mutex"
flock -x -w 30 9
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
if [ -e "$lock/submissions-closed" ] || [ -L "$lock/submissions-closed" ]; then exit 1; fi
if [ -e "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then exit 1; fi
exec systemd-run --quiet --wait --collect --pipe \
  --unit="$unit" \
  --property=Type=exec \
  --property=KillMode=control-group \
  --property=TimeoutStopSec=180 \
  --property=RuntimeMaxSec=900 \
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
  local finalizer_receipt="$DEPLOY_LOCK/active/phase-$phase-$attempt.finalized"
  local finalizer_instance="$LOCK_TOKEN-$phase-$attempt"
  local finalizer_unit="pfdeploy-finalizer@$finalizer_instance.service"
  local finalizer_env="$DEPLOY_LOCK/active/finalizer-$finalizer_instance.env"
  local submission_permit="$DEPLOY_LOCK/active/allow-submission-$finalizer_instance.permit"
  LAST_GUARDED_PHASE_NAME="$phase"
  LAST_GUARDED_PHASE_RECEIPT="$receipt"
  LAST_GUARDED_FINALIZER_RECEIPT="$finalizer_receipt"
  if [ "$phase" = rollback-restore ]; then
    remote bash -s -- \
      "$DEPLOY_LOCK" "$LOCK_TOKEN" "$finalizer_instance" "$submission_permit" \
      <<'REMOTE_AUTHORIZE_ROLLBACK_SUBMISSION'
set -euo pipefail
lock="$1"; token="$2"; instance="$3"; permit="$4"
[[ "$instance" =~ ^${token}-rollback-restore-[a-f0-9]{16}$ ]] || exit 2
[ "$permit" = "$lock/active/allow-submission-$instance.permit" ] || exit 2
exec 9>"$lock/mutex"
flock -x -w 30 9
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
if [ ! -f "$lock/submissions-closed" ] || [ -L "$lock/submissions-closed" ]; then exit 1; fi
[ "$(cat "$lock/submissions-closed")" = "token=$token" ]
if [ ! -f "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then exit 1; fi
temporary="$permit.$$"
umask 077
printf 'token=%s\ninstance=%s\n' "$token" "$instance" > "$temporary"
chmod 0600 "$temporary"
mv -f "$temporary" "$permit"
python3 - "$lock/active" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
REMOTE_AUTHORIZE_ROLLBACK_SUBMISSION
  fi
  local phase_status=0
  remote bash -s -- \
    "$unit" "$PHASE_HELPER" \
    "$PHASE_FINALIZER" "$phase" \
    "$DEPLOY_LOCK" "$LOCK_TOKEN" "$receipt" "$UNIT_BACKUP" \
    "$DEPLOY_AUTHORIZATION" "$PHASE_GUARD_CONF" "$PHASE_GUARD_SCRIPT" \
    "$finalizer_instance" "$finalizer_unit" "$finalizer_env" "$finalizer_receipt" \
    "$submission_permit" \
    "$@" <<'REMOTE_RUN_GUARDED_PHASE' || phase_status=$?
set -euo pipefail
unit="$1"; script="$2"; finalizer="$3"; phase="$4"
lock="$5"; token="$6"; receipt="$7"; backup="$8"; authorization="$9"; guard_source="${10}"; guard_script="${11}"
finalizer_instance="${12}"; finalizer_unit="${13}"; finalizer_env="${14}"; finalizer_receipt="${15}"
submission_permit="${16}"
shift 16
[ -x "$script" ] || { echo "Remote phase script is missing: $script" >&2; exit 2; }
[ -x "$finalizer" ] || { echo "Remote phase finalizer is missing: $finalizer" >&2; exit 2; }
case "$token" in ""|*[!a-f0-9]*) exit 2 ;; esac
case "$phase" in ""|*[!a-z0-9-]*) exit 2 ;; esac
[[ "$finalizer_instance" =~ ^${token}-${phase}-[a-f0-9]{16}$ ]] || exit 2
attempt=${finalizer_instance##*-}
[ "$finalizer_unit" = "pfdeploy-finalizer@$finalizer_instance.service" ] || exit 2
[ "$finalizer_env" = "$lock/active/finalizer-$finalizer_instance.env" ] || exit 2
[ "$submission_permit" = "$lock/active/allow-submission-$finalizer_instance.permit" ] || exit 2
[ "$receipt" = "$lock/active/phase-$phase-$attempt.success" ] || exit 2
[ "$finalizer_receipt" = "$lock/active/phase-$phase-$attempt.finalized" ] || exit 2
if [ ! -d "$lock/active" ] || [ -L "$lock/active" ]; then exit 2; fi
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ] || exit 2
systemctl cat "$finalizer_unit" >/dev/null
exec 9>"$lock/mutex"
flock -x -w 30 9
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
if [ -e "$lock/submissions-closed" ]; then
  if [ ! -f "$lock/submissions-closed" ] || [ -L "$lock/submissions-closed" ]; then exit 1; fi
  [ "$(cat "$lock/submissions-closed")" = "token=$token" ]
  [ "$phase" = rollback-restore ]
  if [ ! -f "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then exit 1; fi
  if [ ! -f "$submission_permit" ] || [ -L "$submission_permit" ]; then exit 1; fi
  [ "$(cat "$submission_permit")" = "$(printf 'token=%s\ninstance=%s\n' "$token" "$finalizer_instance")" ]
else
  if [ -e "$submission_permit" ] || [ -L "$submission_permit" ]; then exit 1; fi
  [ "$phase" != rollback-restore ]
  if [ -e "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then exit 1; fi
fi
# Keep the deploy mutex across env publication and transient-unit registration
# so a reconnect cannot finalize an attempt that a still-live shell later
# submits to PID 1.
rm -f "$receipt" "$finalizer_receipt"
environment_tmp="$finalizer_env.$$"
umask 077
{
  printf 'PARKOURFORGE_PHASE_LOCK=%s\n' "$lock"
  printf 'PARKOURFORGE_PHASE_TOKEN=%s\n' "$token"
  printf 'PARKOURFORGE_PHASE_NAME=%s\n' "$phase"
  printf 'PARKOURFORGE_PHASE_RECEIPT=%s\n' "$receipt"
  printf 'PARKOURFORGE_PHASE_FINALIZER_RECEIPT=%s\n' "$finalizer_receipt"
  printf 'PARKOURFORGE_PHASE_UNIT_BACKUP=%s\n' "$backup"
  printf 'PARKOURFORGE_PHASE_AUTHORIZATION=%s\n' "$authorization"
  printf 'PARKOURFORGE_PHASE_GUARD_SOURCE=%s\n' "$guard_source"
  printf 'PARKOURFORGE_PHASE_GUARD_SCRIPT=%s\n' "$guard_script"
} > "$environment_tmp"
chmod 0600 "$environment_tmp"
mv -f "$environment_tmp" "$finalizer_env"
python3 - "$lock/active" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
# `--no-block` returns only after PID 1 has accepted the transient unit.
systemd-run --quiet --no-block --collect \
  --unit="$unit" \
  --property=Type=exec \
  --property=KillMode=control-group \
  --property=TimeoutStopSec=180 \
  --property=RuntimeMaxSec=900 \
  --property="OnSuccess=$finalizer_unit" \
  --property="OnFailure=$finalizer_unit" \
  --setenv="PARKOURFORGE_PHASE_LOCK=$lock" \
  --setenv="PARKOURFORGE_PHASE_TOKEN=$token" \
  --setenv="PARKOURFORGE_PHASE_NAME=$phase" \
  --setenv="PARKOURFORGE_PHASE_RECEIPT=$receipt" \
  --setenv="PARKOURFORGE_PHASE_UNIT_BACKUP=$backup" \
  --setenv="PARKOURFORGE_PHASE_AUTHORIZATION=$authorization" \
  --setenv="PARKOURFORGE_PHASE_GUARD_SOURCE=$guard_source" \
  --setenv="PARKOURFORGE_PHASE_GUARD_SCRIPT=$guard_script" \
  -- "$script" "$phase" "$@"
rm -f "$submission_permit"
python3 - "$lock/active" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
flock -u 9
REMOTE_RUN_GUARDED_PHASE
  if [ "$phase_status" -eq 0 ]; then
    if ! await_guarded_finalizer \
      "$phase" "$unit" "$finalizer_unit" "$finalizer_receipt"; then
      phase_status=1
    elif phase_receipt_succeeded "$phase" "$receipt" "$finalizer_receipt"; then
      # Normal happy-path phases never closed submission. A permitted rollback
      # did, and deliberately keeps that closure until EXIT cleanup removes the
      # transaction generation.
      return 0
    else
      phase_status=1
    fi
  fi
  if [ "$phase_status" -ne 0 ]; then
    local quiesce_status=0
    quiesce_remote_phases 1 || quiesce_status=$?
    if { [ "$quiesce_status" -eq 0 ] || [ "$quiesce_status" -eq 3 ]; } \
      && phase_receipt_succeeded "$phase" "$receipt" "$finalizer_receipt"; then
      if [ "$phase" != rollback-restore ]; then
        reopen_phase_submissions || return "$phase_status"
      fi
      return 0
    fi
    if [ "$quiesce_status" -eq 3 ]; then
      # Intervention is a monotonic controller fact. A later quiesce will see
      # the unit already dead and may return 0; never let that erase evidence
      # that an in-flight mutating cgroup was stopped/killed before dual success
      # receipts were proved.
      EXTERNAL_RECOVERY_REQUIRED=1
    fi
    return "$phase_status"
  fi
}

reopen_phase_submissions() {
  remote bash -s -- "$DEPLOY_LOCK" "$LOCK_TOKEN" <<'REMOTE_REOPEN_SUBMISSIONS'
set -euo pipefail
lock="$1"; token="$2"
exec 9>"$lock/mutex"
flock -x -w 30 9
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
if [ ! -f "$lock/submissions-closed" ] || [ -L "$lock/submissions-closed" ]; then exit 1; fi
[ "$(cat "$lock/submissions-closed")" = "token=$token" ]
if [ -e "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then exit 1; fi
shopt -s nullglob
permits=(
  "$lock/active"/allow-submission-*.permit
  "$lock/active"/allow-submission-*.permit.*
)
[ "${#permits[@]}" -eq 0 ]
rm -f "$lock/submissions-closed"
python3 - "$lock" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
REMOTE_REOPEN_SUBMISSIONS
}

await_guarded_finalizer() {
  local phase="$1"
  local phase_unit="$2"
  local unit="$3"
  local finalizer_receipt="$4"
  remote bash -s -- \
    "$DEPLOY_LOCK" "$LOCK_TOKEN" "$phase" "$phase_unit" "$unit" "$finalizer_receipt" \
    <<'REMOTE_AWAIT_FINALIZER'
set -euo pipefail
lock="$1"; token="$2"; phase="$3"; phase_unit="$4"; unit="$5"; finalizer_receipt="$6"
case "$phase" in ""|*[!a-z0-9-]*) exit 2 ;; esac
[[ "$unit" =~ ^pfdeploy-finalizer@${token}-${phase}-([a-f0-9]{16})\.service$ ]] || exit 2
attempt_id=${BASH_REMATCH[1]}
[ "$phase_unit" = "pfdeploy-$token-$phase-$attempt_id.service" ] || exit 2
[ "$finalizer_receipt" = "$lock/active/phase-$phase-$attempt_id.finalized" ] || exit 2
attempt=0
while [ "$attempt" -lt 1200 ]; do
  properties=$(timeout --kill-after=5 15 systemctl show "$unit" \
    -p LoadState -p ActiveState -p MainPID 2>/dev/null) || {
      attempt=$((attempt + 1)); sleep 1; continue
    }
  load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
  active_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
  if [ -z "$load_state" ] || [ -z "$active_state" ] || ! [[ "$main_pid" =~ ^[0-9]+$ ]]; then exit 1; fi
  if [ -f "$finalizer_receipt" ] && [ ! -L "$finalizer_receipt" ]; then
    content=$(cat "$finalizer_receipt")
    expected_success=$(printf 'token=%s\nphase=%s\noutcome=phase-success\n' "$token" "$phase")
    expected_closed=$(printf 'token=%s\nphase=%s\noutcome=fail-closed\n' "$token" "$phase")
    expected_success_size=$((${#expected_success} + 1))
    expected_closed_size=$((${#expected_closed} + 1))
    receipt_metadata=$(stat -c '%u:%a:%s' "$finalizer_receipt" 2>/dev/null \
      || stat -f '%u:%Lp:%z' "$finalizer_receipt" 2>/dev/null) || receipt_metadata=
    if { { [ "$receipt_metadata" = "0:600:$expected_success_size" ] \
          && [ "$content" = "$expected_success" ]; } \
        || { [ "$receipt_metadata" = "0:600:$expected_closed_size" ] \
          && [ "$content" = "$expected_closed" ]; }; } \
      && { [ "$load_state" = not-found ] \
        || { { [ "$active_state" = inactive ] || [ "$active_state" = failed ]; } \
          && [ "$main_pid" = 0 ]; }; }; then
      exit 0
    fi
  fi
  phase_properties=$(timeout --kill-after=5 15 systemctl show "$phase_unit" \
    -p LoadState -p ActiveState -p MainPID 2>/dev/null) || {
      attempt=$((attempt + 1)); sleep 1; continue
    }
  phase_load=$(printf '%s\n' "$phase_properties" | awk -F= '$1 == "LoadState" { print $2 }')
  phase_active=$(printf '%s\n' "$phase_properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  phase_pid=$(printf '%s\n' "$phase_properties" | awk -F= '$1 == "MainPID" { print $2 }')
  if [ -z "$phase_load" ] || [ -z "$phase_active" ] || ! [[ "$phase_pid" =~ ^[0-9]+$ ]]; then exit 1; fi
  if [ "$phase_load" = not-found ] \
    || { { [ "$phase_active" = inactive ] || [ "$phase_active" = failed ]; } \
      && [ "$phase_pid" = 0 ]; }; then
    # OnSuccess/OnFailure normally queued this already. An explicit start after
    # terminal proof closes the trigger/collect scheduling race idempotently.
    systemctl start --no-block "$unit" >/dev/null 2>&1 || true
  fi
  attempt=$((attempt + 1))
  sleep 1
done
echo "Finalizer did not reach a durable terminal receipt: $unit" >&2
exit 1
REMOTE_AWAIT_FINALIZER
}

phase_receipt_succeeded() {
  local phase="$1"
  local receipt="$2"
  local finalizer_receipt="$3"
  remote bash -s -- \
    "$DEPLOY_LOCK" "$LOCK_TOKEN" "$phase" "$receipt" "$finalizer_receipt" <<'REMOTE_PHASE_RECEIPT'
set -euo pipefail
lock="$1"; token="$2"; phase="$3"; receipt="$4"; finalizer_receipt="$5"
case "$phase" in ""|*[!a-z0-9-]*) exit 2 ;; esac
exec 9>"$lock/mutex"
flock -x -w 30 9
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
if [ -e "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then exit 1; fi
receipt_name=${receipt##*/}
[[ "$receipt_name" =~ ^phase-${phase}-([a-f0-9]{16})\.success$ ]] || exit 2
attempt_id=${BASH_REMATCH[1]}
[ "$receipt" = "$lock/active/phase-$phase-$attempt_id.success" ] || exit 2
[ "$finalizer_receipt" = "$lock/active/phase-$phase-$attempt_id.finalized" ] || exit 2
if [ ! -f "$receipt" ] || [ -L "$receipt" ]; then exit 1; fi
receipt_expected=$(printf 'token=%s\nphase=%s\n' "$token" "$phase")
receipt_expected_size=$((${#receipt_expected} + 1))
receipt_metadata=$(stat -c '%u:%a:%s' "$receipt" 2>/dev/null \
  || stat -f '%u:%Lp:%z' "$receipt" 2>/dev/null) || exit 1
[ "$receipt_metadata" = "0:600:$receipt_expected_size" ]
[ "$(cat "$receipt")" = "$receipt_expected" ]
if [ ! -f "$finalizer_receipt" ] || [ -L "$finalizer_receipt" ]; then exit 1; fi
finalizer_expected=$(printf 'token=%s\nphase=%s\noutcome=phase-success\n' "$token" "$phase")
finalizer_expected_size=$((${#finalizer_expected} + 1))
finalizer_metadata=$(stat -c '%u:%a:%s' "$finalizer_receipt" 2>/dev/null \
  || stat -f '%u:%Lp:%z' "$finalizer_receipt" 2>/dev/null) || exit 1
[ "$finalizer_metadata" = "0:600:$finalizer_expected_size" ]
[ "$(cat "$finalizer_receipt")" = "$finalizer_expected" ]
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
  remote bash -s -- \
    "$PHASE_UNIT_PREFIX" "$allow_intervention" "$DEPLOY_LOCK" "$LOCK_TOKEN" <<'REMOTE_QUIESCE_PHASES'
set -euo pipefail
prefix="$1"; allow_intervention="$2"; lock="$3"; token="$4"
[[ "$prefix" =~ ^pfdeploy-[a-f0-9]{32}$ ]]
[ "$prefix" = "pfdeploy-$token" ]
case "$allow_intervention" in 0|1) ;; *) exit 2 ;; esac
exec 9>"$lock/mutex"
flock -x -w 30 9 \
  || { echo "Cannot serialize remote phase quiescence with phase submission." >&2; exit 1; }
[ "$(cat "$lock/token" 2>/dev/null)" = "$token" ] || exit 1

# Permanently close ordinary submissions for this transaction generation before
# enumerating PID 1. A submitter already holding the mutex must first register
# its transient unit; a submitter behind us will observe this marker and abort.
# Rollback is the sole exception and requires a one-shot, instance-bound permit.
closed="$lock/submissions-closed"
if [ -e "$closed" ]; then
  if [ ! -f "$closed" ] || [ -L "$closed" ]; then
    echo "Invalid phase-submission closure marker." >&2
    exit 1
  fi
  [ "$(cat "$closed")" = "token=$token" ] \
    || { echo "Phase-submission closure token mismatch." >&2; exit 1; }
else
  closed_tmp="$lock/.submissions-closed.$$"
  umask 077
  printf 'token=%s\n' "$token" > "$closed_tmp"
  chmod 0600 "$closed_tmp"
  mv -f "$closed_tmp" "$closed"
fi
shopt -s nullglob
submission_permits=(
  "$lock/active"/allow-submission-*.permit
  "$lock/active"/allow-submission-*.permit.*
)
if [ "${#submission_permits[@]}" -gt 0 ]; then
  rm -f -- "${submission_permits[@]}"
fi
python3 - "$lock" "$lock/active" <<'PY'
import os, sys
for path in sys.argv[1:]:
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
PY
list_output=$(systemctl list-units --all --plain --no-legend "$prefix-*.service") \
  || { echo "Cannot query deployment phase units from systemd." >&2; exit 1; }
mapfile -t units < <(
  printf '%s\n' "$list_output" \
    | awk -v prefix="$prefix-" '$1 ~ ("^" prefix "[a-z0-9-]+\\.service$") { print $1 }' \
    | sort -u
)
read_state() {
  unit="$1"
  properties=$(timeout --kill-after=5 15 systemctl show "$unit" -p LoadState -p ActiveState -p MainPID) \
    || { echo "Cannot query phase unit: $unit" >&2; return 1; }
  load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
  active_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
  if [ -z "$load_state" ] || [ -z "$active_state" ] || [ -z "$main_pid" ]; then
    echo "Incomplete systemd state for $unit" >&2
    return 1
  fi
}
intervention=0
for unit in "${units[@]}"; do
  read_state "$unit" || exit 1
  if [ "$load_state" = not-found ]; then
    if [ "$active_state" != inactive ] || [ "$main_pid" != 0 ]; then
      intervention=1
    fi
  else
    case "$active_state:$main_pid" in
      inactive:0|failed:0) ;;
      *) intervention=1 ;;
    esac
  fi
  timeout --kill-after=5 210 systemctl stop "$unit" >/dev/null 2>&1 || true
done
for unit in "${units[@]}"; do
  read_state "$unit" || exit 1
  if [ "$load_state" != "not-found" ] \
    && [ "$active_state" != "inactive" ] && [ "$active_state" != "failed" ]; then
    timeout --kill-after=5 15 systemctl kill --kill-whom=all --signal=KILL "$unit" \
      >/dev/null 2>&1 || true
    timeout --kill-after=5 210 systemctl stop "$unit" >/dev/null 2>&1 || true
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
flock -u 9

# Every durable per-attempt environment file is an obligation to run one
# independent finalizer. Explicitly starting it closes the small scheduling
# race after OnSuccess/OnFailure. The mutex/closure protocol above makes an env
# record without a registered phase a cancelled submission, so its finalizer
# must fail closed. Never stop or kill these recovery units.
shopt -s nullglob
loaded_finalizer_output=$(systemctl list-units --all --plain --no-legend \
  "pfdeploy-finalizer@$token-*.service") \
  || { echo "Cannot enumerate independent deployment finalizers." >&2; exit 1; }
mapfile -t loaded_finalizers < <(
  printf '%s\n' "$loaded_finalizer_output" \
    | awk -v prefix="pfdeploy-finalizer@$token-" \
      '$1 ~ ("^" prefix) { print $1 }' \
    | sort -u
)
for loaded_finalizer in "${loaded_finalizers[@]}"; do
  [[ "$loaded_finalizer" =~ ^pfdeploy-finalizer@${token}-[a-z0-9-]+-[a-f0-9]{16}\.service$ ]] || {
    echo "Invalid token-scoped finalizer unit name: $loaded_finalizer" >&2
    exit 1
  }
  loaded_instance=${loaded_finalizer#pfdeploy-finalizer@}
  loaded_instance=${loaded_instance%.service}
  loaded_environment="$lock/active/finalizer-$loaded_instance.env"
  if [ ! -f "$loaded_environment" ] || [ -L "$loaded_environment" ]; then
    echo "Loaded deployment finalizer has no durable environment: $loaded_finalizer" >&2
    exit 1
  fi
done
finalizer_records=()
for environment_file in "$lock/active"/finalizer-"$token"-*.env; do
  if [ ! -f "$environment_file" ] || [ -L "$environment_file" ]; then exit 1; fi
  metadata=$(stat -c '%u:%a' "$environment_file" 2>/dev/null \
    || stat -f '%u:%Lp' "$environment_file") || exit 1
  [ "$metadata" = 0:600 ] || exit 1
  instance=${environment_file##*/finalizer-}
  instance=${instance%.env}
  environment_lock=$(awk -F= '$1 == "PARKOURFORGE_PHASE_LOCK" { print substr($0, index($0, "=") + 1) }' "$environment_file")
  environment_token=$(awk -F= '$1 == "PARKOURFORGE_PHASE_TOKEN" { print substr($0, index($0, "=") + 1) }' "$environment_file")
  environment_phase=$(awk -F= '$1 == "PARKOURFORGE_PHASE_NAME" { print substr($0, index($0, "=") + 1) }' "$environment_file")
  completion=$(awk -F= '$1 == "PARKOURFORGE_PHASE_FINALIZER_RECEIPT" { print substr($0, index($0, "=") + 1) }' "$environment_file")
  if [ "$environment_lock" != "$lock" ] || [ "$environment_token" != "$token" ]; then exit 1; fi
  case "$environment_phase" in ""|*[!a-z0-9-]*) exit 1 ;; esac
  [[ "$instance" =~ ^${token}-${environment_phase}-[a-f0-9]{16}$ ]] || exit 1
  attempt_id=${instance##*-}
  [ "$completion" = "$lock/active/phase-$environment_phase-$attempt_id.finalized" ] || exit 1
  finalizer_unit="pfdeploy-finalizer@$instance.service"
  finalizer_records+=("$finalizer_unit|$environment_phase|$completion")
  terminal_completion=0
  if [ -f "$completion" ] && [ ! -L "$completion" ]; then
    content=$(cat "$completion")
    expected_success=$(printf 'token=%s\nphase=%s\noutcome=phase-success\n' "$token" "$environment_phase")
    expected_closed=$(printf 'token=%s\nphase=%s\noutcome=fail-closed\n' "$token" "$environment_phase")
    expected_success_size=$((${#expected_success} + 1))
    expected_closed_size=$((${#expected_closed} + 1))
    completion_metadata=$(stat -c '%u:%a:%s' "$completion" 2>/dev/null \
      || stat -f '%u:%Lp:%z' "$completion" 2>/dev/null) || completion_metadata=
    if { [ "$completion_metadata" = "0:600:$expected_success_size" ] \
        && [ "$content" = "$expected_success" ]; } \
      || { [ "$completion_metadata" = "0:600:$expected_closed_size" ] \
        && [ "$content" = "$expected_closed" ]; }; then
      terminal_completion=1
    fi
  fi
  # A terminal receipt is the finalizer's durable one-time acknowledgement.
  # Replaying a historical fail-closed finalizer after a successful rollback
  # would re-arm recovery and stop the just-restored stack.
  if [ "$terminal_completion" -ne 1 ]; then
    systemctl start --no-block "$finalizer_unit" >/dev/null 2>&1 || exit 1
  fi
done

finalizers_complete=0
attempt=0
while [ "$attempt" -lt 1200 ]; do
  pending=0
  for record in "${finalizer_records[@]}"; do
    IFS='|' read -r finalizer_unit environment_phase completion <<< "$record"
    read_state "$finalizer_unit" || { pending=1; continue; }
    complete=0
    if [ -f "$completion" ] && [ ! -L "$completion" ]; then
      content=$(cat "$completion")
      expected_success=$(printf 'token=%s\nphase=%s\noutcome=phase-success\n' "$token" "$environment_phase")
      expected_closed=$(printf 'token=%s\nphase=%s\noutcome=fail-closed\n' "$token" "$environment_phase")
      expected_success_size=$((${#expected_success} + 1))
      expected_closed_size=$((${#expected_closed} + 1))
      completion_metadata=$(stat -c '%u:%a:%s' "$completion" 2>/dev/null \
        || stat -f '%u:%Lp:%z' "$completion" 2>/dev/null) || completion_metadata=
      if { { [ "$completion_metadata" = "0:600:$expected_success_size" ] \
            && [ "$content" = "$expected_success" ]; } \
          || { [ "$completion_metadata" = "0:600:$expected_closed_size" ] \
            && [ "$content" = "$expected_closed" ]; }; } \
        && { [ "$load_state" = not-found ] \
          || { { [ "$active_state" = inactive ] || [ "$active_state" = failed ]; } \
            && [ "$main_pid" = 0 ]; }; }; then
        complete=1
      fi
    fi
    if [ "$complete" -ne 1 ]; then
      pending=1
      if [ "$load_state" != not-found ] \
        && { [ "$active_state" = inactive ] || [ "$active_state" = failed ]; } \
        && [ "$main_pid" = 0 ]; then
        systemctl start --no-block "$finalizer_unit" >/dev/null 2>&1 || true
      fi
    fi
  done
  if [ "$pending" -eq 0 ]; then finalizers_complete=1; break; fi
  attempt=$((attempt + 1))
  sleep 1
done
[ "$finalizers_complete" -eq 1 ] || {
  echo "One or more independent deployment finalizers remain incomplete." >&2
  exit 1
}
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
for stale in \
  "$lock/token" "$lock/owner" "$lock/submissions-closed" \
  "$lock/transaction-active" "$lock/recovery-required" "$lock/write-gate" \
  "$lock/activation-committed" "$lock/recovery-manifest.json"; do
  if [ -e "$stale" ] || [ -L "$stale" ]; then
    echo "stale-state:${stale##*/}"
    exit 74
  fi
done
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
# A degraded worker job feed silently yields empty jobs -> an all-zero
# queueSummary -> a false idle proof. Fail closed instead of trusting zeros.
DEGRADED_WORKER_FEED="$(printf '%s' "$OVERVIEW_JSON" | jq -r \
  '[.health.degradedSources[]? | select(.source == "remixWorker")] | length')"
if [ "$DEGRADED_WORKER_FEED" != "0" ]; then
  echo "Worker job feed is degraded (remixWorker); an all-zero queue summary cannot prove idleness. Deploy aborted." >&2
  exit 3
fi
# Paused exclusive jobs stay deploy-visible through their lane (the exclusive
# lane folds paused into waiting, picked up by the lanes term below). Do NOT
# count queueSummary.paused here: paused remix rows are inert DB rows, and the
# operator's pause-the-queue deploy-window pattern depends on them not blocking.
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
remote bash -s -- \
  "$STAGE" "$DEPLOY_LOCK/active" "$DEPLOY_LOCK" "$PHASE_FINALIZER_TEMPLATE" \
  <<'REMOTE_INSTALL_PHASE_HELPERS'
set -euo pipefail
stage="$1"; active="$2"; lock="$3"; finalizer_template="$4"
if [ ! -d "$active" ] || [ -L "$active" ]; then exit 1; fi
install -d -m 0755 "${finalizer_template%/*}"
install_atomic() {
  source="$1"; destination="$2"; mode="$3"
  destination_dir=${destination%/*}
  temporary="$destination_dir/.${destination##*/}.$$"
  install -m "$mode" "$source" "$temporary"
  mv -f "$temporary" "$destination"
}
install_atomic "$stage/scripts/vps-deploy-phase.sh" "$active/vps-deploy-phase.sh" 0755
install_atomic "$stage/scripts/vps-deploy-finalizer.sh" "$lock/vps-deploy-finalizer.sh" 0755
install_atomic "$stage/deploy/systemd/pfdeploy-finalizer@.service" "$finalizer_template" 0644
install_atomic "$stage/deploy/systemd/parkourforge-deploy-guard.conf" "$active/parkourforge-deploy-guard.conf" 0644
install_atomic "$stage/deploy/systemd/parkourforge-deploy-guard.sh" "$active/parkourforge-deploy-guard.sh" 0755
install_atomic "$stage/scripts/count_render_processes.py" "$active/count_render_processes.py" 0755
python3 - "$active" "$lock" "${finalizer_template%/*}" <<'PY'
import os, sys
for directory in sys.argv[1:]:
    descriptor = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
PY
systemd-analyze verify "$finalizer_template"
systemctl daemon-reload
systemctl cat pfdeploy-finalizer@verification.service >/dev/null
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

if remote "test -L '$CURRENT_LINK'"; then
  OLD_TARGET="$(remote "readlink -f '$CURRENT_LINK'")"
elif remote "test -e '$CURRENT_LINK'"; then
  echo "Refusing a non-symlink current release path: $CURRENT_LINK" >&2
  exit 3
else
  # First managed release: the legacy tree is active directly and no current
  # symlink exists yet. `readlink -f` cannot distinguish this case because it
  # normalizes a missing leaf and exits successfully.
  OLD_TARGET=/opt/parkourforge
  remote "test -d '$OLD_TARGET' && test ! -L '$OLD_TARGET'" || {
    echo "Legacy release root is unavailable: $OLD_TARGET" >&2
    exit 3
  }
fi
if [ "$OLD_TARGET" != /opt/parkourforge ] \
  && ! [[ "$OLD_TARGET" =~ ^/opt/parkourforge-releases/[0-9a-f]{40}$ ]]; then
  echo "Refusing unexpected previous release target: $OLD_TARGET" >&2
  exit 3
fi
remote "test -d '$OLD_TARGET' && test ! -L '$OLD_TARGET'" || {
  echo "Previous release target is missing or unsafe: $OLD_TARGET" >&2
  exit 3
}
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
units="parkourforge-web.service parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-video-worker.service parkourforge-projectx.service parkourforge-render-scheduler.service parkourforge-render-scheduler.timer parkourforge-topic-harvester.service parkourforge-topic-harvester.timer parkourforge-sqlite-backup.service parkourforge-sqlite-backup.timer parkourforge-cleanup.service parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.service parkourforge-job-cache-reclaimer.timer"
while IFS= read -r extra; do
  if [ -n "$extra" ]; then units="$units $extra"; fi
done < "$backup/extra-units.txt"
: > "$backup/unit-states.tsv"
for unit in $units; do
  properties=$(systemctl show "$unit" -p LoadState -p ActiveState -p MainPID -p UnitFileState) \
    || { echo "Cannot capture unit state: $unit" >&2; exit 1; }
  load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
  active=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
  enabled=$(printf '%s\n' "$properties" | awk -F= '$1 == "UnitFileState" { print $2 }')
  if [ -z "$load_state" ] || [ -z "$active" ]; then
    echo "Incomplete unit state: $unit" >&2
    exit 1
  fi
  case "$unit" in
    *.service) [[ "$main_pid" =~ ^[0-9]+$ ]] || { echo "Missing service PID state: $unit" >&2; exit 1; } ;;
    *.timer) main_pid=0 ;;
    *) exit 1 ;;
  esac
  if [ "$load_state" = not-found ]; then
    if [ "$active" != inactive ] || [ "$main_pid" != 0 ]; then
      echo "Invalid explicit not-found state: $unit" >&2
      exit 1
    fi
    enabled=not-found
  else
    [ -n "$enabled" ] || { echo "Missing UnitFileState: $unit" >&2; exit 1; }
  fi
  case "$unit" in
    parkourforge-render-scheduler.service|parkourforge-topic-harvester.service|parkourforge-sqlite-backup.service|parkourforge-cleanup.service|parkourforge-job-cache-reclaimer.service)
      # These are transient oneshots. Their timers are the durable activity
      # state; replaying a momentarily active oneshot would create a new write.
      active=inactive
      ;;
  esac
  printf '%s\t%s\t%s\n' "$unit" "$enabled" "$active" >> "$backup/unit-states.tsv"
done
for name in parkourforge-web parkourforge-production-worker parkourforge-exclusive-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler parkourforge-topic-harvester parkourforge-sqlite-backup parkourforge-cleanup parkourforge-job-cache-reclaimer; do
  if [ -e "/etc/systemd/system/$name.service" ]; then cp -a "/etc/systemd/system/$name.service" "$backup/"; fi
  if [ -d "/etc/systemd/system/$name.service.d" ]; then cp -a "/etc/systemd/system/$name.service.d" "$backup/"; fi
done
while IFS= read -r extra; do
  [ -n "$extra" ] || continue
  if [ -e "/etc/systemd/system/$extra" ]; then cp -a "/etc/systemd/system/$extra" "$backup/"; fi
  if [ -d "/etc/systemd/system/$extra.d" ]; then cp -a "/etc/systemd/system/$extra.d" "$backup/"; fi
done < "$backup/extra-units.txt"
if [ -e /etc/systemd/system/parkourforge-render-scheduler.timer ]; then
  cp -a /etc/systemd/system/parkourforge-render-scheduler.timer "$backup/"
fi
if [ -e /etc/systemd/system/parkourforge-topic-harvester.timer ]; then
  cp -a /etc/systemd/system/parkourforge-topic-harvester.timer "$backup/"
fi
if [ -e /etc/systemd/system/parkourforge-sqlite-backup.timer ]; then
  cp -a /etc/systemd/system/parkourforge-sqlite-backup.timer "$backup/"
fi
if [ -e /etc/systemd/system/parkourforge-cleanup.timer ]; then
  cp -a /etc/systemd/system/parkourforge-cleanup.timer "$backup/"
fi
if [ -e /etc/systemd/system/parkourforge-job-cache-reclaimer.timer ]; then
  cp -a /etc/systemd/system/parkourforge-job-cache-reclaimer.timer "$backup/"
fi
REMOTE_BACKUP_UNITS
remote "python3 '$STAGE/scripts/verify_systemd_snapshot.py' capture --backup '$UNIT_BACKUP'"
echo "Systemd rollback backup captured at $UNIT_BACKUP"

# Re-check immediately before entering the short maintenance window. The first
# check happened before dependency install/build and is intentionally not
# trusted here.
OVERVIEW_JSON="$(curl --fail --silent --show-error --max-time 20 --cookie "$COOKIE_JAR" \
  "$PRODUCTION_ORIGIN/api/command-center/overview")"
# Same fail-closed rules as the first idle proof: no degraded worker feed,
# and paused queue jobs count as activity.
DEGRADED_WORKER_FEED="$(printf '%s' "$OVERVIEW_JSON" | jq -r \
  '[.health.degradedSources[]? | select(.source == "remixWorker")] | length')"
if [ "$DEGRADED_WORKER_FEED" != "0" ]; then
  echo "Worker job feed became degraded during build (remixWorker); deploy aborted before stopping services." >&2
  exit 3
fi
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
# pfdeploy-* transaction and pfdeploy-finalizer@ units that must perform recovery.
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
units="parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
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
units="parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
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
units="parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
while IFS= read -r extra; do
  if [ -n "$extra" ]; then units="$units $extra"; fi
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

    if [ "$EXTERNAL_RECOVERY_REQUIRED" = "1" ]; then
      restore_status=1
      mark_recovery "rollback-phase-intervention" || true
    elif [ "$restore_status" -ne 0 ]; then
      # SSH may have vanished while the supervised rollback cgroup was still
      # running. Quiesce it before any human/automatic follow-up; a durable
      # success receipt is the only reason to accept a transport error.
      if phase_receipt_succeeded rollback-restore \
        "$LAST_GUARDED_PHASE_RECEIPT" "$LAST_GUARDED_FINALIZER_RECEIPT"; then
        restore_status=0
      else
        quiesce_status=0
        quiesce_remote_phases 1 || quiesce_status=$?
        if { [ "$quiesce_status" -eq 0 ] || [ "$quiesce_status" -eq 3 ]; } \
          && phase_receipt_succeeded rollback-restore \
            "$LAST_GUARDED_PHASE_RECEIPT" "$LAST_GUARDED_FINALIZER_RECEIPT"; then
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
# supervised phase. Its helper and persistent independent finalizer were copied
# under the deploy lock, so moving the stage cannot invalidate recovery.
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
# durable mutation. The independent OnSuccess/OnFailure finalizer re-arms
# recovery and stops all services if the transition is killed before its
# token-bound success receipt is durable.
run_guarded_remote_phase activate-release "$CURRENT_LINK" "$DEPLOY_LOCK" "$LOCK_TOKEN"
record_remote_phase "activation-gate-cleared"

# EXIT cleanup removes only this generation's receipts and lock ownership under
# the shared marker mutex. It never deletes recovery markers.
trap - ERR INT TERM HUP
echo "VPS release $SHA is active, smoke passed, and pre-activation DB backup $PREACTIVATION_LOCAL_SNAPSHOT is verified (pre-build: $PREBUILD_LOCAL_SNAPSHOT)."
