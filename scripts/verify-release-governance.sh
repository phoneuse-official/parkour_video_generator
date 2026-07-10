#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

bash -n \
  scripts/deploy-vps.sh \
  scripts/sync-vps.sh \
  scripts/vps-smoke.sh \
  scripts/provision-vps-runtime.sh \
  scripts/migrate-vps-backgrounds.sh \
  scripts/vps-deploy-phase.sh \
  scripts/vps-deploy-finalizer.sh \
  deploy/nginx/install-parkourforge-nginx.sh \
  deploy/nginx/verify-parkourforge-edge.sh
sh -n deploy/systemd/parkourforge-deploy-guard.sh

python3 -m py_compile \
  scripts/backup_sqlite.py \
  scripts/cleanup_vps_storage.py \
  scripts/restore_sqlite_snapshot.py \
  scripts/count_render_processes.py \
  scripts/test_deploy_guard.py \
  scripts/verify_systemd_snapshot.py \
  scripts/test_systemd_snapshot.py \
  scripts/test_vps_deploy_finalizer.py
python3 scripts/count_render_processes.py --self-test
python3 scripts/test_deploy_guard.py
python3 scripts/test_systemd_snapshot.py
python3 scripts/test_vps_deploy_finalizer.py
python3 -m unittest services.video-worker.tests.test_sqlite_maintenance

safe_sha=918d9488a26a41b29049e6db7f2a14f138e6b916
PARKOURFORGE_VALIDATE_STAGE_ONLY=1 \
  PARKOURFORGE_VPS_STAGE="/opt/parkourforge-release-staging/$safe_sha" \
  scripts/sync-vps.sh >/dev/null
PARKOURFORGE_VALIDATE_STAGE_ONLY=1 \
  PARKOURFORGE_VPS_STAGE="/opt/parkourforge-releases/.staging-$safe_sha-20260710T090000Z" \
  scripts/sync-vps.sh >/dev/null
for unsafe in \
  /opt/parkourforge-releases/a/../../parkourforge \
  /opt/parkourforge-releases/.. \
  "/opt/parkourforge-releases/x';touch-pwn" \
  /opt/parkourforge; do
  if PARKOURFORGE_VALIDATE_STAGE_ONLY=1 PARKOURFORGE_VPS_STAGE="$unsafe" scripts/sync-vps.sh >/dev/null 2>&1; then
    echo "Unsafe VPS stage path was accepted: $unsafe" >&2
    exit 1
  fi
done

uv lock --check
exported="$(mktemp)"
trap 'rm -f "$exported"' EXIT
uv export --frozen --no-dev --no-emit-project --no-hashes > "$exported"
diff -u <(tail -n +3 requirements.lock) <(tail -n +3 "$exported")

python3 - <<'PY'
import json
from pathlib import Path

root = Path(".")
package = json.loads((root / "package.json").read_text())
node = (root / ".node-version").read_text().strip()
python = (root / ".python-version").read_text().strip()
assert package["engines"]["node"] == "24.x"
assert node == "24.18.0"
assert package["packageManager"] == "pnpm@10.34.0"
assert python == "3.12.13"

runtime_env = root / "deploy/systemd/parkourforge-runtime.env"
assert runtime_env.is_file()
ci = (root / ".github/workflows/ci.yml").read_text()
assert "apt-get install --no-install-recommends --yes ffmpeg" in ci
deploy = (root / "scripts/deploy-vps.sh").read_text()
phase = (root / "scripts/vps-deploy-phase.sh").read_text()
finalizer = (root / "scripts/vps-deploy-finalizer.sh").read_text()
for required in (
    "transaction-active",
    "recovery-required",
    "trap 'rollback 130' INT",
    "trap 'rollback 143' TERM",
    "trap 'rollback 129' HUP",
    "PREACTIVATION_LOCAL_SNAPSHOT",
    "PREACTIVATION_REMOTE_SNAPSHOT",
    "PREACTIVATION_MARKER_STATE",
    "DEPLOY_LOCK=/opt/parkourforge-deploy-lock",
    "parkourforge-deploy-guard.sh",
    "parkourforge-deploy-guard.conf",
    "extra-units.txt",
    "write-gate",
    "activation-committed",
    "count_remote_render_processes",
    "run_guarded_remote_phase schema-migrate",
    "run_guarded_remote_phase rollback-restore",
    "run_guarded_remote_phase verify-full",
    "run_guarded_remote_phase activate-release",
    "ExecStopPost=$finalizer",
    "PHASE_UNIT_PREFIX=\"pfdeploy-$LOCK_TOKEN\"",
    'FINAL_ORIGIN_MAIN="$(git -C "$ROOT" rev-parse origin/main)"',
    "FINAL_VERCEL_SHA",
    'recorded_owner=$(cat "$release/.deploy-owner"',
    '"$recorded_owner" = "$release_owner"',
):
    assert required in deploy, required
for required in (
    "restore_sqlite_snapshot.py",
    "db:schema:migrate",
    "rollback_restore",
    "verify_full_with_temporary_writers",
    "activate_release",
    "PARKOURFORGE_SMOKE_PHASE",
):
    assert required in phase, required
restore = phase.index('python3 "$restore_helper"')
old_services = phase.index('start_order="parkourforge-video-worker.service')
rollback_gate_clear = phase.index('rm -f "$lock/recovery-required"', old_services)
assert restore < old_services < rollback_gate_clear, "rollback must restore and verify old services before clearing its gate"
assert phase.count('python3 "$restore_helper"') == 1, "rollback must never perform a second DB restore"
build = deploy.index("--filter @parkourforge/web build")
preactivation = deploy.index('create_verified_backup "pre-activation"')
prepare_call = deploy.index("\nprepare_runtime_state\n")
schema_migration = deploy.index("run_guarded_remote_phase schema-migrate")
activation_start = deploy.index("start_guarded_phase activation")
guard_install = deploy.index("run_guarded_remote_phase install-guard")
nginx_install = deploy.index("run_guarded_remote_phase install-nginx")
arm_gate = deploy.index("run_guarded_remote_phase arm-gate")
maintenance = deploy.index("run_guarded_remote_phase maintenance-stop")
arm_transaction = deploy.index("run_guarded_remote_phase arm-transaction")
assert build < preactivation < prepare_call < schema_migration < activation_start
assert guard_install < nginx_install < arm_gate < maintenance < arm_transaction
commit = deploy.index("run_guarded_remote_phase commit-activation")
full_smoke = deploy.index("run_guarded_remote_phase verify-full", commit)
final_identity = deploy.index('COMMIT_ORIGIN_MAIN="$(git -C "$ROOT" rev-parse origin/main', full_smoke)
finalize = deploy.index("run_guarded_remote_phase activate-release", final_identity)
assert commit < full_smoke < final_identity < finalize
assert "render_procs=$(ps" not in deploy
assert "grep -E 'cli-render-batch" not in deploy
guard = (root / "deploy/systemd/parkourforge-deploy-guard.sh").read_text()
for marker in ("transaction-active", "recovery-required", "write-gate", "activation-committed"):
    assert marker in guard
assert "boot_id" in guard and "/stat" in guard and '"$lock/token"' in guard
dropin = (root / "deploy/systemd/parkourforge-deploy-guard.conf").read_text()
assert "ExecCondition=/usr/local/libexec/parkourforge-deploy-guard" in dropin
assert "PARKOURFORGE_PHASE_RECEIPT" in phase
assert "mark_phase_success" in phase
assert "verify_full_with_temporary_writers" in phase
assert phase.index("run_smoke \"$current\" \"$env_file\" full") < phase.index("stop_writers", phase.index("verify_full_with_temporary_writers"))
assert "write_marker recovery-required" in finalizer
assert "systemctl stop" in finalizer
assert "/etc/systemd/system/parkourforge-.service.d" in phase
for unit in root.glob("deploy/systemd/*.service"):
    text = unit.read_text()
    assert "EnvironmentFile=/opt/parkourforge-current/deploy/systemd/parkourforge-runtime.env" in text, unit
for name in ("parkourforge-web", "parkourforge-production-worker", "parkourforge-video-worker", "parkourforge-projectx"):
    text = (root / f"deploy/systemd/{name}.service").read_text()
    assert "/opt/parkourforge-current" in text
PY

git diff --check
echo "release governance checks passed"
