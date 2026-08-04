#!/usr/bin/env bash
# Remote mutation phases for deploy-vps.sh. Each invocation runs as a uniquely
# named transient systemd service so an SSH 255/client loss cannot leave an
# untracked process racing automatic rollback.
set -Eeuo pipefail

phase=${1:-}
[ -n "$phase" ] || { echo "missing phase" >&2; exit 2; }
shift

mark_phase_success() {
  receipt=${PARKOURFORGE_PHASE_RECEIPT:-}
  token=${PARKOURFORGE_PHASE_TOKEN:-}
  expected_phase=${PARKOURFORGE_PHASE_NAME:-}
  [ -n "$receipt" ] || return 0
  [ "$expected_phase" = "$phase" ] || { echo "phase receipt name mismatch" >&2; return 1; }
  lock=${PARKOURFORGE_PHASE_LOCK:-}
  case "$token" in ""|*[!a-f0-9]*) return 1 ;; esac
  case "$phase" in ""|*[!a-z0-9-]*) return 1 ;; esac
  case "$receipt" in "$lock"/active/phase-*.success) ;; *) return 1 ;; esac
  [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ] || return 1
  temporary="$receipt.$$"
  umask 077
  printf 'token=%s\nphase=%s\n' "$token" "$phase" > "$temporary"
  chmod 0600 "$temporary"
  mv -f "$temporary" "$receipt"
  python3 - "$(dirname "$receipt")" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
}

atomic_marker() {
  lock="$1"; name="$2"; token="$3"; sha="$4"; state="$5"
  temporary="$lock/.${name}.$$"
  umask 077
  printf 'token=%s sha=%s state=%s at=%s\n' \
    "$token" "$sha" "$state" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$temporary"
  chmod 0600 "$temporary"
  mv -f "$temporary" "$lock/$name"
}

fsync_directory() {
  python3 - "$1" <<'PY'
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
}

read_systemd_unit_state() {
  state_unit="$1"
  state_properties=$(systemctl show "$state_unit" \
    -p LoadState -p ActiveState -p MainPID -p UnitFileState) \
    || { echo "systemd state query failed: $state_unit" >&2; return 1; }
  STATE_LOAD=$(printf '%s\n' "$state_properties" | awk -F= '$1 == "LoadState" { print $2 }')
  STATE_ACTIVE=$(printf '%s\n' "$state_properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  STATE_PID=$(printf '%s\n' "$state_properties" | awk -F= '$1 == "MainPID" { print $2 }')
  STATE_ENABLED=$(printf '%s\n' "$state_properties" | awk -F= '$1 == "UnitFileState" { print $2 }')
  if [ -z "$STATE_LOAD" ] || [ -z "$STATE_ACTIVE" ]; then
    echo "incomplete systemd state: $state_unit" >&2
    return 1
  fi
  case "$state_unit" in
    *.service) [[ "$STATE_PID" =~ ^[0-9]+$ ]] || { echo "missing service PID state: $state_unit" >&2; return 1; } ;;
    *.timer) STATE_PID=0 ;;
    *) return 1 ;;
  esac
}

require_unit_stopped() {
  stopped_unit="$1"; allow_missing="${2:-0}"
  read_systemd_unit_state "$stopped_unit" || return 1
  if [ "$STATE_LOAD" = not-found ]; then
    [ "$allow_missing" = 1 ] || { echo "required unit not found: $stopped_unit" >&2; return 1; }
    return 0
  fi
  case "$STATE_ACTIVE:$STATE_PID" in inactive:0|failed:0) return 0 ;; esac
  echo "unit is not explicitly stopped: $stopped_unit load=$STATE_LOAD active=$STATE_ACTIVE pid=$STATE_PID" >&2
  return 1
}

validate_exclusive_production_workbook() {
  local release_root="$1" company_id="$2" workbook="$3" inventory_mode="${4:-production}"
  local node="$release_root/.runtime/node-bin/node"
  local checker="$release_root/apps/web/scripts/check-exclusive-production-inventory.ts"
  local env_file=/opt/parkourforge/.env.local
  local counts total producible excluded
  [ -x "$node" ] || { echo "Pinned Node is missing for Exclusive inventory validation: $node" >&2; return 1; }
  [ -f "$checker" ] || { echo "Exclusive inventory validator is missing: $checker" >&2; return 1; }
  [ -f "$workbook" ] || { echo "Exclusive workbook is missing: $workbook" >&2; return 1; }
  [ -f "$env_file" ] || { echo "Production env is missing for Exclusive inventory validation: $env_file" >&2; return 1; }
  counts=$(
    cd "$release_root/apps/web" || exit 1
    "$node" --env-file="$env_file" --conditions=react-server --import tsx "$checker" \
      "--company=$company_id" "--workbook=$workbook" --format=tsv
  )
  IFS="$(printf '\t')" read -r total producible excluded <<EOF
$counts
EOF
  [[ "$total" =~ ^[0-9]+$ ]] || { echo "Invalid Exclusive inventory total for $company_id: $counts" >&2; return 1; }
  [[ "$producible" =~ ^[0-9]+$ ]] || { echo "Invalid Exclusive producible count for $company_id: $counts" >&2; return 1; }
  [[ "$excluded" =~ ^[0-9]+$ ]] || { echo "Invalid Exclusive excluded count for $company_id: $counts" >&2; return 1; }
  [ $((producible + excluded)) -eq "$total" ] || {
    echo "Exclusive inventory accounting mismatch for $company_id: $counts" >&2
    return 1
  }
  if [ "$producible" -eq 0 ]; then
    case "$inventory_mode" in
      supply-only)
        echo "$company_id production inventory: explicit supply-only state; $excluded historical/invalid rows retained ($total total)."
        ;;
      historical)
        echo "$company_id historical inventory: 0 producible; $excluded retained rows ($total total)."
        ;;
      *)
        echo "Exclusive inventory for $company_id has 0 producible rows without an explicit supply-only declaration." >&2
        return 1
        ;;
    esac
  else
    echo "$company_id production inventory: $producible producible contracts; $excluded historical/invalid rows retained ($total total)."
  fi
}

prepare_runtime() {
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
    if [ ! -d "$legacy_web" ] || [ -L "$legacy_web" ]; then
      echo "First web-state migration requires a real legacy directory at $legacy_web" >&2
      exit 1
    fi
    web_stage=$(mktemp -d "$state_root/.web-local.migrating.XXXXXX")
    chmod 0700 "$web_stage"
    cp -a "$legacy_web/." "$web_stage/"
    validate_exclusive_production_workbook "$stage" dapital "$web_stage/dapital-scripts-v3.json" historical
    validate_exclusive_production_workbook "$stage" cluely "$web_stage/cluely-scripts-v3-client.json" historical
    printf 'validated\n' > "$web_stage/.migration-complete"
    mv -T "$web_stage" "$web_state"
  fi
  chmod 0700 "$web_state"
  validate_exclusive_production_workbook "$stage" dapital "$web_state/dapital-scripts-v3.json" historical
  validate_exclusive_production_workbook "$stage" cluely "$web_state/cluely-scripts-v3-client.json" historical
  workbook_root=/data/parkourforge/script-workbooks
  mkdir -p "$workbook_root"
  chmod 0700 "$workbook_root"
  seed_master_workbook() {
    source_workbook="$1"; target_workbook="$2"
    if [ -L "$target_workbook" ] || { [ -e "$target_workbook" ] && [ ! -f "$target_workbook" ]; }; then
      echo "Refusing unsafe Exclusive master workbook target: $target_workbook" >&2
      exit 1
    fi
    if [ ! -f "$target_workbook" ]; then
      target_tmp="$target_workbook.$$.tmp"
      install -m 0600 "$source_workbook" "$target_tmp"
      mv -f "$target_tmp" "$target_workbook"
    fi
  }
  seed_master_workbook "$web_state/dapital-scripts-v3.json" "$workbook_root/dapital-master-v1.json"
  seed_master_workbook "$web_state/cluely-scripts-v3-client.json" "$workbook_root/cluely-master-v1.json"
  validate_exclusive_production_workbook "$stage" dapital /data/parkourforge/script-workbooks/dapital-master-v1.json supply-only
  validate_exclusive_production_workbook "$stage" cluely /data/parkourforge/script-workbooks/cluely-master-v1.json supply-only

  projectx_state="$state_root/projectx"
  if [ ! -f "$projectx_state/.migration-complete" ]; then
    if [ -e "$projectx_state" ] || [ -L "$projectx_state" ]; then
      echo "Refusing automatic ProjectX-state recovery: $projectx_state exists without .migration-complete" >&2
      exit 1
    fi
    legacy_projectx=/opt/parkourforge/services/projectX/runtime
    if [ ! -d "$legacy_projectx" ] || [ -L "$legacy_projectx" ]; then
      echo "First ProjectX-state migration requires a real legacy directory at $legacy_projectx" >&2
      exit 1
    fi
    projectx_stage=$(mktemp -d "$state_root/.projectx.migrating.XXXXXX")
    chmod 0700 "$projectx_stage"
    cp -a "$legacy_projectx/." "$projectx_stage/"
    printf 'validated\n' > "$projectx_stage/.migration-complete"
    mv -T "$projectx_stage" "$projectx_state"
  fi
  chmod 0700 "$projectx_state"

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

  # Music and sfx are gitignored (.gitignore excludes *.mp3), so a tracked-only
  # release ships without them. Compositions reference a fixed music track, and
  # since 1f9cb06 the media-integrity check hashes every referenced asset, so a
  # release missing them fails every render with ENOENT. Seed them from the
  # persistent store each deploy. cp -n never clobbers a tracked asset, and
  # copying (rather than symlinking the directory) keeps every media file a
  # regular file for the integrity check.
  media_store=/data/parkourforge/assets-media
  for media_dir in music sfx; do
    if [ -d "$media_store/$media_dir" ]; then
      mkdir -p "$stage/apps/web/public/assets/$media_dir"
      cp -rn "$media_store/$media_dir/." "$stage/apps/web/public/assets/$media_dir/" 2>/dev/null || true
      echo "seeded $media_dir: $(find "$stage/apps/web/public/assets/$media_dir" -type f | wc -l) files"
    else
      echo "WARNING: $media_store/$media_dir is missing; renders that reference it will fail" >&2
    fi
  done
}

repoint_state() {
  stamp="$1"
  backup_root="/opt/parkourforge-state-backups/$stamp"
  mkdir -p "${backup_root%/*}"
  mkdir "$backup_root"
  state_committed=0
  state_rollback_running=0

  restore_one() {
    legacy="$1"; label="$2"; saved="$backup_root/$label"
    [ -d "$saved" ] || return 0
    rm -f "$legacy.next"
    if [ -L "$legacy" ]; then rm -f "$legacy"
    elif [ -e "$legacy" ]; then
      echo "STATE ROLLBACK REFUSED: unexpected path exists at $legacy" >&2
      return 1
    fi
    mv "$saved" "$legacy"
  }
  rollback_state() {
    [ "$state_rollback_running" -eq 0 ] || return 0
    state_rollback_running=1
    failed=0
    restore_one /opt/parkourforge/services/projectX/runtime projectx-runtime || failed=1
    restore_one /opt/parkourforge/apps/web/.local web-local || failed=1
    return "$failed"
  }
  state_exit() {
    status=$?
    trap - EXIT INT TERM HUP
    if [ "$state_committed" -ne 1 ] && ! rollback_state; then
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

  repoint_one() {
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
  repoint_one /opt/parkourforge/apps/web/.local /opt/parkourforge-runtime/web-local web-local
  repoint_one /opt/parkourforge/services/projectX/runtime /opt/parkourforge-runtime/projectx projectx-runtime
  [ "$(readlink -f /opt/parkourforge/apps/web/.local)" = "/opt/parkourforge-runtime/web-local" ]
  [ "$(readlink -f /opt/parkourforge/services/projectX/runtime)" = "/opt/parkourforge-runtime/projectx" ]
  receipt="$backup_root/REPOINT_COMPLETE"
  printf 'web=%s\nprojectx=%s\n' \
    /opt/parkourforge-runtime/web-local /opt/parkourforge-runtime/projectx > "$receipt.partial"
  chmod 0600 "$receipt.partial"
  mv -f "$receipt.partial" "$receipt"
  fsync_directory "$backup_root"
  state_committed=1
}

install_persistent_guard() {
  stage="$1"; backup="$2"
  guard_script="$stage/deploy/systemd/parkourforge-deploy-guard.sh"
  guard_conf="$stage/deploy/systemd/parkourforge-deploy-guard.conf"
  if [ ! -f "$guard_script" ] || [ ! -f "$guard_conf" ]; then return 1; fi
  install -d -m 0755 /usr/local/libexec /etc/systemd/system/parkourforge-.service.d
  script_tmp=/usr/local/libexec/.parkourforge-deploy-guard.$$
  conf_tmp=/etc/systemd/system/parkourforge-.service.d/.90-parkourforge-deploy-guard.conf.$$
  install -m 0755 "$guard_script" "$script_tmp"
  install -m 0644 "$guard_conf" "$conf_tmp"
  mv -f "$script_tmp" /usr/local/libexec/parkourforge-deploy-guard
  mv -f "$conf_tmp" /etc/systemd/system/parkourforge-.service.d/90-parkourforge-deploy-guard.conf

  # Remove an earlier per-unit implementation only after the prefix guard is
  # durable. The prefix hierarchy also covers future scale-out workers.
  units="parkourforge-web.service parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-video-worker.service parkourforge-projectx.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service"
  while IFS= read -r extra; do [ -n "$extra" ] && units="$units $extra"; done < "$backup/extra-units.txt"
  for unit in $units; do
    rm -f "/etc/systemd/system/$unit.d/90-parkourforge-deploy-guard.conf"
  done
  fsync_directory /usr/local/libexec
  fsync_directory /etc/systemd/system/parkourforge-.service.d
  systemctl daemon-reload
  for unit in $units; do
    expected_enabled=$(awk -F '\t' -v target="$unit" '$1 == target { print $2 }' "$backup/unit-states.tsv")
    [ -n "$expected_enabled" ] || { echo "missing captured guard state: $unit" >&2; exit 1; }
    if [ "$expected_enabled" = not-found ]; then
      load_state=$(systemctl show "$unit" -p LoadState --value) \
        || { echo "cannot verify missing guarded unit: $unit" >&2; exit 1; }
      [ "$load_state" = not-found ] || { echo "guard snapshot drift for $unit" >&2; exit 1; }
      continue
    fi
    systemctl cat "$unit" >/dev/null
    systemctl show "$unit" -p ExecCondition --value | grep -Fq /usr/local/libexec/parkourforge-deploy-guard
  done
}

install_nginx_gate() {
  stage="$1"; server_name="$2"; cert_fullchain="$3"; cert_key="$4"
  "$stage/deploy/nginx/install-parkourforge-nginx.sh" \
    --server-name "$server_name" \
    --cert-fullchain "$cert_fullchain" \
    --cert-key "$cert_key" \
    --apply
}

arm_gate() {
  lock="$1"; token="$2"; sha="$3"
  exec 9>"$lock/mutex"
  flock -x 9
  [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
  if [ -e "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then return 1; fi
  atomic_marker "$lock" write-gate "$token" "$sha" maintenance-pending
  fsync_directory "$lock"
}

arm_transaction() {
  lock="$1"; token="$2"; sha="$3"
  exec 9>"$lock/mutex"
  flock -x 9
  [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
  grep -Fq "token=$token " "$lock/write-gate"
  if [ -e "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then return 1; fi
  atomic_marker "$lock" transaction-active "$token" "$sha" writers-stopped
  atomic_marker "$lock" write-gate "$token" "$sha" transaction-active
  fsync_directory "$lock"
}

record_rollback_manifest() {
  manifest_path="$1"; snapshot="$2"; marker_state="$3"; previous_target="$4"
  case "$marker_state" in present|absent) ;; *) exit 1 ;; esac
  python3 - "$manifest_path" "$snapshot" "$marker_state" "$previous_target" <<'PY'
import json
import os
import sys
from datetime import datetime, timezone

manifest_path, snapshot, marker_state, previous_target = sys.argv[1:]
with open(manifest_path, encoding="utf-8") as handle:
    manifest = json.load(handle)
manifest["rollback"] = {
    "preActivationSnapshot": snapshot,
    "remixMarkerState": marker_state,
    "previousTarget": previous_target,
    "capturedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
}
temporary = manifest_path + ".rollback-state.partial"
with open(temporary, "w", encoding="utf-8") as handle:
    json.dump(manifest, handle, sort_keys=True)
    handle.write("\n")
    handle.flush()
    os.fsync(handle.fileno())
os.chmod(temporary, 0o600)
os.replace(temporary, manifest_path)
descriptor = os.open(os.path.dirname(manifest_path), os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
}

finalize_release() {
  stage="$1"; release="$2"; sha="$3"
  if [ -e "$release" ] || [ -L "$release" ]; then return 1; fi
  actual=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sha", ""))' "$stage/.release-manifest.json")
  [ "$actual" = "$sha" ]
  mv -T -- "$stage" "$release"
  actual=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sha", ""))' "$release/.release-manifest.json")
  [ "$actual" = "$sha" ]
  fsync_directory "$(dirname "$release")"
}

switch_current() {
  release="$1"; current="$2"
  if [ ! -d "$release" ] || [ -L "$release" ]; then return 1; fi
  ln -sfn "$release" "$current.next"
  mv -Tf "$current.next" "$current"
  [ "$(readlink -f "$current")" = "$release" ]
  fsync_directory "$(dirname "$current")"
}

commit_activation() {
  lock="$1"; token="$2"; sha="$3"
  exec 9>"$lock/mutex"
  flock -x 9
  [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
  if [ -e "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then return 1; fi
  grep -Fq "token=$token " "$lock/transaction-active"
  grep -Fq "token=$token " "$lock/write-gate"
  atomic_marker "$lock" activation-committed "$token" "$sha" precommit-smoke-passed
  # Persist the replacement gate before unlinking either predecessor. A power
  # loss may leave extra gates, but can never leave no gate.
  fsync_directory "$lock"
  # Never remove recovery-required here. A concurrently armed recovery marker
  # remains authoritative even if this generation removes its own gates.
  rm -f "$lock/transaction-active" "$lock/write-gate"
  fsync_directory "$lock"
}

finalize_activation() {
  lock="$1"; token="$2"
  exec 9>"$lock/mutex"
  flock -x 9
  [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
  for marker in recovery-required transaction-active write-gate; do
    if [ -e "$lock/$marker" ] || [ -L "$lock/$marker" ]; then return 1; fi
  done
  grep -Fq "token=$token " "$lock/activation-committed"
  rm -f "$lock/activation-committed"
  fsync_directory "$lock"
}

install_units() {
  release="$1"; backup="$2"
  for name in parkourforge-web parkourforge-production-worker parkourforge-exclusive-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler parkourforge-topic-harvester parkourforge-sqlite-backup parkourforge-cleanup parkourforge-job-cache-reclaimer; do
    dropin_dir="/etc/systemd/system/$name.service.d"
    if [ -d "$dropin_dir" ] && [ ! -L "$dropin_dir" ]; then
      find "$dropin_dir" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
    elif [ -e "$dropin_dir" ] || [ -L "$dropin_dir" ]; then
      echo "Unsafe unit drop-in path: $dropin_dir" >&2
      exit 1
    fi
    install -m 0644 "$release/deploy/systemd/$name.service" "/etc/systemd/system/$name.service"
  done
  install -m 0644 "$release/deploy/systemd/parkourforge-render-scheduler.timer" /etc/systemd/system/parkourforge-render-scheduler.timer
  install -m 0644 "$release/deploy/systemd/parkourforge-topic-harvester.timer" /etc/systemd/system/parkourforge-topic-harvester.timer
  install -m 0644 "$release/deploy/systemd/parkourforge-sqlite-backup.timer" /etc/systemd/system/parkourforge-sqlite-backup.timer
  install -m 0644 "$release/deploy/systemd/parkourforge-cleanup.timer" /etc/systemd/system/parkourforge-cleanup.timer
  install -m 0644 "$release/deploy/systemd/parkourforge-job-cache-reclaimer.timer" /etc/systemd/system/parkourforge-job-cache-reclaimer.timer
  install -m 0755 "$release/deploy/systemd/parkourforge-deploy-guard.sh" /usr/local/libexec/parkourforge-deploy-guard
  prefix_guard=/etc/systemd/system/parkourforge-.service.d/90-parkourforge-deploy-guard.conf
  [ -f "$prefix_guard" ] || { echo "Persistent prefix guard vanished before unit install" >&2; exit 1; }
  install -m 0755 "$release/deploy/systemd/parkourforge-deploy-guard.sh" /usr/local/libexec/parkourforge-deploy-guard
  systemctl daemon-reload
  systemctl enable parkourforge-web parkourforge-production-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer
  # The exclusive queue worker ships flag-gated (CODEX_EXCLUSIVE_WORKERS in
  # /opt/parkourforge/.env.local). Preserve the operator's enablement instead
  # of force-enabling a lane the flag may hold off: the unit file is always
  # installed above, but it only stays enabled if it was enabled before.
  exclusive_expected_enabled=$(awk -F '\t' -v target="parkourforge-exclusive-worker.service" '$1 == target { print $2 }' "$backup/unit-states.tsv" 2>/dev/null || true)
  case "$exclusive_expected_enabled" in
    enabled|enabled-runtime) systemctl enable parkourforge-exclusive-worker.service ;;
  esac
  guarded="parkourforge-web.service parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-video-worker.service parkourforge-projectx.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service"
  while IFS= read -r extra; do [ -n "$extra" ] && guarded="$guarded $extra"; done < "$backup/extra-units.txt"
  for unit in $guarded; do
    systemctl cat "$unit" >/dev/null
    systemctl show "$unit" -p ExecCondition --value | grep -Fq /usr/local/libexec/parkourforge-deploy-guard
  done
}

schema_migrate() {
  current="$1"
  cd "$current"
  export GENERATED_DIR=/data/parkourforge/generated
  export RENDER_ARTIFACT_DB_PATH=/data/parkourforge/generated/history/render-artifacts.sqlite
  export PRODUCTION_DB_PATH=/data/parkourforge/generated/history/production.sqlite
  export PUBLISHING_DB_PATH=/data/parkourforge/generated/history/publishing.sqlite
  export VIDEO_WORKER_RUNTIME_DIR=/data/parkourforge/runtime/video-worker
  export VIDEO_WORKER_DB_PATH=/data/parkourforge/runtime/video-worker/codex_video.sqlite
  export PARKOURFORGE_SCHEMA_VIDEO_WORKER_ROOT="$current/services/video-worker"
  export PARKOURFORGE_PYTHON_BIN="$current/.runtime/python/bin/python"
  "$current/.runtime/node-bin/pnpm" --filter @parkourforge/web db:schema:migrate
}

check_production_worker() {
  current="$1"
  cd "$current"
  export GENERATED_DIR=/data/parkourforge/generated
  export PRODUCTION_DB_PATH=/data/parkourforge/generated/history/production.sqlite
  "$current/.runtime/node-bin/pnpm" production:worker -- --check
}

run_smoke() {
  current="$1"; env_file="$2"; smoke_phase="$3"
  case "$smoke_phase" in activation|full) ;; *) exit 2 ;; esac
  PARKOURFORGE_DEPLOY_SMOKE=1 \
    PARKOURFORGE_SMOKE_PHASE="$smoke_phase" \
    PARKOURFORGE_ROOT="$current" \
    PARKOURFORGE_ENV="$env_file" \
    bash "$current/scripts/vps-smoke.sh"
}

maintenance_stop() {
  backup="$1"
  stop_and_confirm() {
    unit="$1"
    expected_enabled=$(awk -F '\t' -v target="$unit" '$1 == target { print $2 }' "$backup/unit-states.tsv")
    [ -n "$expected_enabled" ] || { echo "missing captured unit state: $unit" >&2; exit 1; }
    allow_missing=0
    if [ "$expected_enabled" = not-found ]; then allow_missing=1; fi
    systemctl stop "$unit" >/dev/null 2>&1 || true
    require_unit_stopped "$unit" "$allow_missing" || { echo "$unit did not stop" >&2; exit 1; }
  }
  for unit in parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer; do stop_and_confirm "$unit"; done
  for unit in parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service; do stop_and_confirm "$unit"; done
  while IFS= read -r extra; do [ -n "$extra" ] && stop_and_confirm "$extra"; done < "$backup/extra-units.txt"
  render_procs=$(python3 "$(dirname "$0")/count_render_processes.py")
  [ "$render_procs" -eq 0 ] || { echo "$render_procs render processes remain after maintenance stop" >&2; exit 1; }
}

start_core() {
  lock="$1"; token="$2"; authorization="$3"; backup="$4"
  [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
  boot_id=$(cat /proc/sys/kernel/random/boot_id)
  stat_line=$(cat "/proc/$$/stat"); stat_tail=${stat_line##*) }
  set -- $stat_tail; [ "$#" -ge 20 ]; shift 19; shell_start="$1"
  authorization_tmp="$authorization.$$"
  cleanup_authorization() { rm -f "$authorization" "$authorization_tmp"; }
  trap cleanup_authorization EXIT
  trap 'cleanup_authorization; exit 130' INT
  trap 'cleanup_authorization; exit 143' TERM
  trap 'cleanup_authorization; exit 129' HUP
  umask 077
  printf 'pid=%s\nstart=%s\nboot=%s\ntoken=%s\n' "$$" "$shell_start" "$boot_id" "$token" > "$authorization_tmp"
  chmod 0600 "$authorization_tmp"
  mv -f "$authorization_tmp" "$authorization"
  restart_and_verify() {
    unit="$1"
    systemctl reset-failed "$unit" >/dev/null 2>&1 || true
    systemctl restart "$unit"
    attempt=0
    while [ "$attempt" -lt 30 ]; do
      if systemctl is-active --quiet "$unit"; then sleep 2; systemctl is-active --quiet "$unit" && return 0; fi
      attempt=$((attempt + 1)); sleep 1
    done
    systemctl status "$unit" --no-pager -l >&2 || true
    return 1
  }
  restart_and_verify parkourforge-video-worker.service
  restart_and_verify parkourforge-projectx.service
  while IFS= read -r extra; do
    [ -n "$extra" ] || continue
    active=$(awk -F '\t' -v target="$extra" '$1 == target { print $3 }' "$backup/unit-states.tsv")
    case "$active" in active|activating) restart_and_verify "$extra" ;; esac
  done < "$backup/extra-units.txt"
  restart_and_verify parkourforge-web.service
}

start_writers() {
  lock="$1"
  for marker in transaction-active recovery-required write-gate; do
    if [ -e "$lock/$marker" ] || [ -L "$lock/$marker" ]; then
      echo "Refusing to start a direct DB writer while $marker exists." >&2
      exit 1
    fi
  done
  token=${PARKOURFORGE_PHASE_TOKEN:-}
  authorization=${PARKOURFORGE_PHASE_AUTHORIZATION:-/run/parkourforge-deploy-authorized}
  [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ]
  grep -Fq "token=$token " "$lock/activation-committed"
  boot_id=$(cat /proc/sys/kernel/random/boot_id)
  stat_line=$(cat "/proc/$$/stat"); stat_tail=${stat_line##*) }
  set -- $stat_tail; [ "$#" -ge 20 ]; shift 19; shell_start="$1"
  authorization_tmp="$authorization.$$"
  cleanup_authorization() { rm -f "$authorization" "$authorization_tmp"; }
  trap cleanup_authorization EXIT
  trap 'cleanup_authorization; exit 130' INT
  trap 'cleanup_authorization; exit 143' TERM
  trap 'cleanup_authorization; exit 129' HUP
  umask 077
  printf 'pid=%s\nstart=%s\nboot=%s\ntoken=%s\n' \
    "$$" "$shell_start" "$boot_id" "$token" > "$authorization_tmp"
  chmod 0600 "$authorization_tmp"
  mv -f "$authorization_tmp" "$authorization"
  systemctl reset-failed parkourforge-production-worker.service >/dev/null 2>&1 || true
  systemctl restart parkourforge-production-worker.service
  attempt=0
  while [ "$attempt" -lt 30 ]; do
    if systemctl is-active --quiet parkourforge-production-worker.service; then
      sleep 2
      systemctl is-active --quiet parkourforge-production-worker.service && break
    fi
    attempt=$((attempt + 1)); sleep 1
  done
  systemctl is-active --quiet parkourforge-production-worker.service
  systemctl start parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer
  systemctl is-active --quiet parkourforge-render-scheduler.timer
  systemctl is-active --quiet parkourforge-topic-harvester.timer
  systemctl is-active --quiet parkourforge-sqlite-backup.timer
  systemctl is-active --quiet parkourforge-cleanup.timer
  systemctl is-active --quiet parkourforge-job-cache-reclaimer.timer
  # Retire the unversioned operator janitor that caused the 07-29 and 08-01
  # master-input losses. The tracked timer above is now the sole work-dir
  # reclaimer and consults job_dir_reclaim_verdict for every candidate.
  systemctl stop pf-janitor.service >/dev/null 2>&1 || true
  if systemctl is-active --quiet pf-janitor.service; then
    echo "Unsafe external pf-janitor remained active after replacement." >&2
    exit 1
  fi
  # Flag-gated exclusive queue claimer: only start it where the operator has
  # enabled it. With CODEX_EXCLUSIVE_WORKERS unset/0 the process exits cleanly
  # and the unit goes inactive without failing — only a 'failed' unit (crash
  # loop under Restart=on-failure) blocks the writer start.
  exclusive_unit=parkourforge-exclusive-worker.service
  exclusive_enabled=$(systemctl is-enabled "$exclusive_unit" 2>/dev/null || true)
  case "$exclusive_enabled" in
    enabled|enabled-runtime)
      systemctl reset-failed "$exclusive_unit" >/dev/null 2>&1 || true
      systemctl start "$exclusive_unit"
      sleep 2
      if systemctl is-failed --quiet "$exclusive_unit"; then
        systemctl status "$exclusive_unit" --no-pager -l >&2 || true
        echo "parkourforge-exclusive-worker entered a failed state after start." >&2
        exit 1
      fi
      ;;
  esac
}

stop_writers() {
  failed=0
  for unit in \
    parkourforge-render-scheduler.timer \
    parkourforge-topic-harvester.timer \
    parkourforge-sqlite-backup.timer \
    parkourforge-cleanup.timer \
    parkourforge-job-cache-reclaimer.timer \
    parkourforge-production-worker.service \
    parkourforge-render-scheduler.service \
    parkourforge-topic-harvester.service \
    parkourforge-sqlite-backup.service \
    parkourforge-cleanup.service \
    parkourforge-job-cache-reclaimer.service; do
    systemctl stop "$unit" >/dev/null 2>&1 || true
  done
  for unit in \
    parkourforge-render-scheduler.timer \
    parkourforge-topic-harvester.timer \
    parkourforge-sqlite-backup.timer \
    parkourforge-cleanup.timer \
    parkourforge-job-cache-reclaimer.timer \
    parkourforge-production-worker.service \
    parkourforge-render-scheduler.service \
    parkourforge-topic-harvester.service \
    parkourforge-sqlite-backup.service \
    parkourforge-cleanup.service \
    parkourforge-job-cache-reclaimer.service; do
    require_unit_stopped "$unit" 0 || failed=1
  done
  # The flag-gated exclusive queue claimer is a writer too. allow-missing: a
  # rollback can land on a tree that predates the unit.
  systemctl stop parkourforge-exclusive-worker.service >/dev/null 2>&1 || true
  require_unit_stopped parkourforge-exclusive-worker.service 1 || failed=1
  [ "$failed" -eq 0 ]
}

verify_full_with_temporary_writers() {
  current="$1"; env_file="$2"; lock="$3"
  start_writers "$lock"
  run_smoke "$current" "$env_file" full
  # Exercise the installed daily unit once after the immutable current link is
  # live. A Persistent timer catch-up can occur before that link exists and be
  # skipped by ConditionPathExists, which otherwise leaves the timer enabled
  # but unproven until the following day.
  systemctl reset-failed parkourforge-sqlite-backup.service >/dev/null 2>&1 || true
  if ! systemctl start --wait parkourforge-sqlite-backup.service; then
    systemctl status parkourforge-sqlite-backup.service --no-pager -l >&2 || true
    echo "Installed SQLite backup unit failed to start." >&2
    exit 1
  fi
  backup_result=$(systemctl show parkourforge-sqlite-backup.service -p Result --value)
  [ "$backup_result" = success ] || {
    systemctl status parkourforge-sqlite-backup.service --no-pager -l >&2 || true
    echo "Installed SQLite backup unit did not complete successfully." >&2
    exit 1
  }
  stop_writers
  cleanup_authorization
}

activate_release() {
  lock="$1"; token="$2"
  start_writers "$lock"
  # Writers have passed the earlier full smoke and are stable again. Public
  # traffic opens only as this supervised phase's final durable mutation.
  finalize_activation "$lock" "$token"
}

restore_previous_release_link() {
  local current_link="$1" old_target="$2" release="$3" legacy_target="$4"
  local current_target rollback_link
  if [ ! -d "$old_target" ] || [ -L "$old_target" ]; then
    echo "ROLLBACK REFUSED: previous release target is missing or unsafe: '$old_target'" >&2
    return 1
  fi
  if [ -L "$current_link" ]; then
    current_target=$(readlink -f "$current_link" 2>/dev/null || true)
    if [ -z "$current_target" ] || [ ! -d "$current_target" ] || [ -L "$current_target" ]; then
      echo "ROLLBACK REFUSED: current link is broken or unsafe" >&2
      return 1
    fi
  elif [ -e "$current_link" ]; then
    echo "ROLLBACK REFUSED: current path is not a symlink" >&2
    return 1
  else
    # Before the first managed release there is no current symlink; the legacy
    # tree remains active directly and no link needs to be created.
    [ "$old_target" = "$legacy_target" ] || {
      echo "ROLLBACK REFUSED: current link is missing for non-legacy target '$old_target'" >&2
      return 1
    }
    return 0
  fi

  if [ "$current_target" = "$release" ]; then
    rollback_link="$current_link.rollback"
    if [ -e "$rollback_link" ] || [ -L "$rollback_link" ]; then
      echo "ROLLBACK REFUSED: rollback link staging path already exists" >&2
      return 1
    fi
    ln -s "$old_target" "$rollback_link"
    python3 - "$rollback_link" "$current_link" <<'PY'
import os, sys
source, destination = sys.argv[1:]
os.replace(source, destination)
descriptor = os.open(os.path.dirname(destination), os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
    if [ ! -L "$current_link" ] \
      || [ "$(readlink -f "$current_link" 2>/dev/null || true)" != "$old_target" ]; then
      echo "ROLLBACK REFUSED: restored current link does not resolve to '$old_target'" >&2
      return 1
    fi
  elif [ "$current_target" != "$old_target" ]; then
    echo "ROLLBACK REFUSED: current points to unexpected '$current_target'" >&2
    return 1
  fi
}

self_test_release_link() {
  local root legacy release other current
  root=$(mktemp -d)
  root=$(cd "$root" && pwd -P)
  SELF_TEST_RELEASE_LINK_ROOT="$root"
  trap 'rm -rf "$SELF_TEST_RELEASE_LINK_ROOT"' EXIT
  legacy="$root/legacy"
  release="$root/releases/$(printf 'a%.0s' {1..40})"
  other="$root/releases/$(printf 'b%.0s' {1..40})"
  current="$root/current"
  mkdir -p "$legacy" "$release" "$other"

  restore_previous_release_link "$current" "$legacy" "$release" "$legacy"
  [ ! -e "$current" ]
  [ ! -L "$current" ]

  ln -s "$release" "$current"
  mkdir "$current.rollback"
  if restore_previous_release_link "$current" "$legacy" "$release" "$legacy" 2>/dev/null; then return 1; fi
  [ "$(readlink -f "$current")" = "$release" ]
  rmdir "$current.rollback"
  restore_previous_release_link "$current" "$legacy" "$release" "$legacy"
  [ -L "$current" ]
  [ "$(readlink -f "$current")" = "$legacy" ]

  rm -f "$current"; ln -s "$other" "$current"
  if restore_previous_release_link "$current" "$legacy" "$release" "$legacy" 2>/dev/null; then return 1; fi
  rm -f "$current"; touch "$current"
  if restore_previous_release_link "$current" "$legacy" "$release" "$legacy" 2>/dev/null; then return 1; fi
  rm -f "$current"; mkdir "$current"
  if restore_previous_release_link "$current" "$legacy" "$release" "$legacy" 2>/dev/null; then return 1; fi
  rmdir "$current"; ln -s "$root/missing" "$current"
  if restore_previous_release_link "$current" "$legacy" "$release" "$legacy" 2>/dev/null; then return 1; fi
  rm -f "$current"; ln -s "$current" "$current"
  if restore_previous_release_link "$current" "$legacy" "$release" "$legacy" 2>/dev/null; then return 1; fi
  rm -f "$current"
  if restore_previous_release_link "$current" "$other" "$release" "$legacy" 2>/dev/null; then return 1; fi
  printf '%s\n' "release link self-test passed (missing/switch/stale/regular/broken/self-loop/unexpected)"
}

rollback_restore() {
  backup="$1"
  old_target="$2"
  current_link="$3"
  release="$4"
  stage="$5"
  preactivation_snapshot="$6"
  preactivation_marker_state="$7"
  remix_marker="$8"
  lock="$9"
  lock_token="${10}"
  failed=0

  [ "$(cat "$lock/token" 2>/dev/null)" = "$lock_token" ]
  if [ ! -f "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then return 1; fi
  grep -Fq "token=$lock_token " "$lock/recovery-required"

  timers="parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer"
  rollback_services="parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
  while IFS= read -r extra; do
    case "$extra" in parkourforge-*.service) rollback_services="$rollback_services $extra" ;; esac
  done < "$backup/extra-units.txt"

  stop_and_confirm() {
    unit="$1"
    systemctl stop "$unit" >/dev/null 2>&1 || true
    if ! require_unit_stopped "$unit" 1; then
      systemctl kill --kill-whom=all --signal=KILL "$unit" >/dev/null 2>&1 || true
      systemctl stop "$unit" >/dev/null 2>&1 || true
    fi
    require_unit_stopped "$unit" 1 || {
      echo "ROLLBACK STOP FAILED: $unit remains active" >&2
      return 1
    }
  }
  for unit in $timers $rollback_services; do stop_and_confirm "$unit"; done

  # Restore the exact writers-stopped recovery point before old code is allowed
  # to resolve or open any authoritative database.
  if [ -n "$preactivation_snapshot" ]; then
    case "$preactivation_marker_state" in present|absent) ;; *)
      echo "ROLLBACK REFUSED: invalid Remix marker state '$preactivation_marker_state'" >&2
      return 1
      ;;
    esac
    restore_helper="$release/scripts/restore_sqlite_snapshot.py"
    [ -f "$restore_helper" ] || restore_helper="$stage/scripts/restore_sqlite_snapshot.py"
    [ -f "$restore_helper" ] || { echo "ROLLBACK REFUSED: SQLite restore helper missing" >&2; return 1; }
    python3 "$restore_helper" \
      --snapshot "$preactivation_snapshot" \
      --target render-artifacts=/data/parkourforge/generated/history/render-artifacts.sqlite \
      --target production=/data/parkourforge/generated/history/production.sqlite \
      --target publishing=/data/parkourforge/generated/history/publishing.sqlite \
      --target video-worker=/data/parkourforge/runtime/video-worker/codex_video.sqlite \
      --marker-path "$remix_marker" \
      --marker-state "$preactivation_marker_state"
  elif [ "$preactivation_marker_state" != "unknown" ]; then
    echo "ROLLBACK REFUSED: marker state exists without a database snapshot" >&2
    return 1
  fi

  restore_previous_release_link "$current_link" "$old_target" "$release" /opt/parkourforge

  while IFS="$(printf '\t')" read -r unit _enabled _active; do
    [ -n "$unit" ] || continue
    systemctl disable "$unit" >/dev/null 2>&1 || true
  done < "$backup/unit-states.tsv"

  for name in parkourforge-web parkourforge-production-worker parkourforge-exclusive-worker parkourforge-video-worker parkourforge-projectx parkourforge-render-scheduler parkourforge-topic-harvester parkourforge-sqlite-backup parkourforge-cleanup parkourforge-job-cache-reclaimer; do
    rm -f "/etc/systemd/system/$name.service" || failed=1
    dropin="/etc/systemd/system/$name.service.d"
    if [ -d "$dropin" ] && [ ! -L "$dropin" ]; then
      find "$dropin" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + || failed=1
    elif [ -e "$dropin" ] || [ -L "$dropin" ]; then
      failed=1
    fi
  done
  while IFS= read -r extra; do
    [ -n "$extra" ] || continue
    rm -f "/etc/systemd/system/$extra" || failed=1
    dropin="/etc/systemd/system/$extra.d"
    if [ -d "$dropin" ] && [ ! -L "$dropin" ]; then
      find "$dropin" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + || failed=1
    elif [ -e "$dropin" ] || [ -L "$dropin" ]; then
      failed=1
    fi
  done < "$backup/extra-units.txt"
  for timer in $timers; do rm -f "/etc/systemd/system/$timer" || failed=1; done
  for saved in "$backup"/parkourforge-*; do
    [ -e "$saved" ] || [ -L "$saved" ] || continue
    cp -a "$saved" /etc/systemd/system/ || failed=1
  done
  # A previous release may have captured the retired per-unit guard. Remove it
  # and install the one tracked prefix guard before daemon-reload.
  for unit in $rollback_services; do
    rm -f "/etc/systemd/system/$unit.d/90-parkourforge-deploy-guard.conf" || failed=1
  done
  guard_conf="$release/deploy/systemd/parkourforge-deploy-guard.conf"
  [ -f "$guard_conf" ] || guard_conf="$stage/deploy/systemd/parkourforge-deploy-guard.conf"
  if [ ! -x /usr/local/libexec/parkourforge-deploy-guard ] || [ ! -f "$guard_conf" ]; then
    failed=1
  else
    install -d -m 0755 /etc/systemd/system/parkourforge-.service.d || failed=1
    guard_tmp=/etc/systemd/system/parkourforge-.service.d/.90-parkourforge-deploy-guard.conf.$$
    install -m 0644 "$guard_conf" "$guard_tmp" \
      && mv -f "$guard_tmp" /etc/systemd/system/parkourforge-.service.d/90-parkourforge-deploy-guard.conf \
      || failed=1
    rm -f "$guard_tmp" 2>/dev/null || true
  fi
  unit_snapshot_helper="$release/scripts/verify_systemd_snapshot.py"
  [ -f "$unit_snapshot_helper" ] || unit_snapshot_helper="$stage/scripts/verify_systemd_snapshot.py"
  [ -f "$unit_snapshot_helper" ] || failed=1
  if [ "$failed" -eq 0 ]; then
    python3 "$unit_snapshot_helper" verify \
      --backup "$backup" \
      --systemd-root /etc/systemd/system \
      --guard-source "$guard_conf" || failed=1
  fi
  systemctl daemon-reload || failed=1
  while IFS="$(printf '\t')" read -r unit enabled _active; do
    [ -n "$unit" ] || continue
    systemctl unmask "$unit" >/dev/null 2>&1 || true
    case "$enabled" in
      enabled|enabled-runtime|linked|linked-runtime) systemctl enable "$unit" >/dev/null 2>&1 || failed=1 ;;
      masked|masked-runtime) systemctl mask "$unit" >/dev/null 2>&1 || failed=1 ;;
    esac
  done < "$backup/unit-states.tsv"
  [ "$failed" -eq 0 ] || { echo "ROLLBACK DEFINITION RESTORE FAILED" >&2; return 1; }

  # Authorize only this live supervised rollback PID while the public and boot
  # gates stay armed. A SIGKILL invalidates the PID/starttime lease immediately;
  # The independent OnSuccess/OnFailure finalizer then stops anything that was
  # already started, and no second DB restore is ever attempted across that
  # possible write window.
  authorization=${PARKOURFORGE_PHASE_AUTHORIZATION:-/run/parkourforge-deploy-authorized}
  boot_id=$(cat /proc/sys/kernel/random/boot_id)
  stat_line=$(cat "/proc/$$/stat"); stat_tail=${stat_line##*) }
  set -- $stat_tail; [ "$#" -ge 20 ]; shift 19; shell_start="$1"
  authorization_tmp="$authorization.$$"
  umask 077
  printf 'pid=%s\nstart=%s\nboot=%s\ntoken=%s\n' \
    "$$" "$shell_start" "$boot_id" "$lock_token" > "$authorization_tmp"
  chmod 0600 "$authorization_tmp"
  mv -f "$authorization_tmp" "$authorization"

  start_order="parkourforge-video-worker.service parkourforge-projectx.service"
  while IFS= read -r extra; do
    case "$extra" in parkourforge-*.service) start_order="$start_order $extra" ;; esac
  done < "$backup/extra-units.txt"
  start_order="$start_order parkourforge-web.service parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service $timers"
  for unit in $start_order; do
    active=$(awk -F '\t' -v target="$unit" '$1 == target { print $3 }' "$backup/unit-states.tsv")
    case "$active" in active|activating) systemctl start "$unit" >/dev/null 2>&1 || failed=1 ;; esac
  done
  sleep 2
  while IFS="$(printf '\t')" read -r unit expected_enabled expected_active; do
    if ! read_systemd_unit_state "$unit"; then
      failed=1
      continue
    fi
    case "$expected_enabled" in
      enabled|enabled-runtime|linked|linked-runtime)
        case "$STATE_ENABLED" in enabled|enabled-runtime|linked|linked-runtime) ;; *) failed=1 ;; esac ;;
      masked|masked-runtime)
        case "$STATE_ENABLED" in masked|masked-runtime) ;; *) failed=1 ;; esac ;;
      not-found) [ "$STATE_LOAD" = not-found ] || failed=1 ;;
      *) case "$STATE_ENABLED" in enabled|enabled-runtime|linked|linked-runtime|masked|masked-runtime) failed=1 ;; esac ;;
    esac
    case "$expected_active" in
      active|activating) [ "$STATE_ACTIVE" = active ] || failed=1 ;;
      *)
        if [ "$STATE_LOAD" != not-found ]; then
          case "$STATE_ACTIVE:$STATE_PID" in inactive:0|failed:0) ;; *) failed=1 ;; esac
        fi
        ;;
    esac
  done < "$backup/unit-states.tsv"
  if [ "$failed" -ne 0 ]; then
    rm -f "$authorization" "$authorization_tmp"
    for unit in $timers $rollback_services; do stop_and_confirm "$unit" || true; done
    echo "ROLLBACK START/STATE VERIFICATION FAILED; gate retained and units stopped" >&2
    return 1
  fi

  rm -f "$authorization" "$authorization_tmp"
  # Only a fully restored and stable old stack reaches this gate-clear point.
  # It is serialized with commit, failure finalization and deploy unlock.
  exec 9>"$lock/mutex"
  flock -x 9
  [ "$(cat "$lock/token" 2>/dev/null)" = "$lock_token" ]
  if [ ! -f "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then return 1; fi
  grep -Fq "token=$lock_token " "$lock/recovery-required"
  rm -f "$lock/recovery-required" "$lock/transaction-active" "$lock/write-gate" "$lock/activation-committed"
  fsync_directory "$lock"
  flock -u 9
}

backup_sqlite() {
  helper="$1"
  python3 "$helper" \
    --backup-root /opt/parkourforge-db-backups \
    --source render-artifacts=/data/parkourforge/generated/history/render-artifacts.sqlite \
    --source production=/data/parkourforge/generated/history/production.sqlite \
    --source publishing=/data/parkourforge/generated/history/publishing.sqlite \
    --source video-worker=/data/parkourforge/runtime/video-worker/codex_video.sqlite
}

case "$phase" in
  prepare-runtime) [ "$#" -eq 1 ] || exit 2; prepare_runtime "$@" ;;
  repoint-state) [ "$#" -eq 1 ] || exit 2; repoint_state "$@" ;;
  install-guard) [ "$#" -eq 2 ] || exit 2; install_persistent_guard "$@" ;;
  install-nginx) [ "$#" -eq 4 ] || exit 2; install_nginx_gate "$@" ;;
  arm-gate) [ "$#" -eq 3 ] || exit 2; arm_gate "$@" ;;
  arm-transaction) [ "$#" -eq 3 ] || exit 2; arm_transaction "$@" ;;
  commit-activation) [ "$#" -eq 3 ] || exit 2; commit_activation "$@" ;;
  finalize-activation) [ "$#" -eq 2 ] || exit 2; finalize_activation "$@" ;;
  record-rollback-manifest) [ "$#" -eq 4 ] || exit 2; record_rollback_manifest "$@" ;;
  finalize-release) [ "$#" -eq 3 ] || exit 2; finalize_release "$@" ;;
  switch-current) [ "$#" -eq 2 ] || exit 2; switch_current "$@" ;;
  install-units) [ "$#" -eq 2 ] || exit 2; install_units "$@" ;;
  schema-migrate) [ "$#" -eq 1 ] || exit 2; schema_migrate "$@" ;;
  check-production-worker) [ "$#" -eq 1 ] || exit 2; check_production_worker "$@" ;;
  smoke-activation) [ "$#" -eq 2 ] || exit 2; run_smoke "$@" activation ;;
  smoke-full) [ "$#" -eq 2 ] || exit 2; run_smoke "$@" full ;;
  maintenance-stop) [ "$#" -eq 1 ] || exit 2; maintenance_stop "$@" ;;
  start-core) [ "$#" -eq 4 ] || exit 2; start_core "$@" ;;
  start-writers) [ "$#" -eq 1 ] || exit 2; start_writers "$@" ;;
  verify-full) [ "$#" -eq 3 ] || exit 2; verify_full_with_temporary_writers "$@" ;;
  activate-release) [ "$#" -eq 2 ] || exit 2; activate_release "$@" ;;
  rollback-restore) [ "$#" -eq 10 ] || exit 2; rollback_restore "$@" ;;
  self-test-release-link) [ "$#" -eq 0 ] || exit 2; self_test_release_link ;;
  backup-pre-build|backup-pre-activation|backup-sqlite)
    [ "$#" -eq 1 ] || exit 2
    backup_sqlite "$@"
    ;;
  *) echo "unknown phase: $phase" >&2; exit 2 ;;
esac

mark_phase_success
