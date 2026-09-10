#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

bash -n \
  scripts/deploy-vps.sh \
  scripts/sync-vps.sh \
  scripts/vps-smoke.sh \
  scripts/run-script-generation-transaction.sh \
  scripts/provision-vps-runtime.sh \
  scripts/remote-command.sh \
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
  scripts/test_script_generation_transaction.py \
  scripts/test_vps_deploy_finalizer.py
python3 scripts/count_render_processes.py --self-test
python3 scripts/test_deploy_guard.py
python3 scripts/test_systemd_snapshot.py
python3 scripts/test_script_generation_transaction.py
python3 scripts/test_vps_deploy_finalizer.py
bash scripts/vps-deploy-phase.sh self-test-release-link
python3 -m unittest services.video-worker.tests.test_sqlite_maintenance

# OpenSSH executes one remote shell command rather than preserving a local
# argv array. Prove that our quoting layer retains empty middle arguments and
# does not re-evaluate spaces or shell metacharacters.
# shellcheck source=scripts/remote-command.sh
source scripts/remote-command.sh
remote_probe="$(parkourforge_quote_remote_command \
  python3 -c 'import json,sys; print(json.dumps(sys.argv[1:]))' \
  "" "space value" "semi;colon" '$literal')"
[ "$(bash -c "$remote_probe")" = '["", "space value", "semi;colon", "$literal"]' ]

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
import re
from pathlib import Path

root = Path(".")
for shell_path in (
    root / "scripts/deploy-vps.sh",
    root / "scripts/vps-deploy-phase.sh",
    root / "scripts/vps-deploy-finalizer.sh",
):
    logical_lines = []
    pending = ""
    for physical in shell_path.read_text().splitlines():
        pending += physical
        if pending.rstrip().endswith("\\"):
            pending = pending.rstrip()[:-1] + " "
            continue
        logical_lines.append(pending)
        pending = ""
    if pending:
        logical_lines.append(pending)
    for logical in logical_lines:
        stripped = logical.lstrip()
        assert not (
            re.match(r"^(?:\[\[?|test\s)", stripped) and "&&" in stripped
        ), f"standalone test && chain can bypass errexit: {shell_path}: {stripped}"
package = json.loads((root / "package.json").read_text())
node = (root / ".node-version").read_text().strip()
python = (root / ".python-version").read_text().strip()
assert package["engines"]["node"] == "24.x"
assert node == "24.18.0"
assert package["packageManager"] == "pnpm@10.34.0"
assert python == "3.12.13"

runtime_env = root / "deploy/systemd/parkourforge-runtime.env"
assert runtime_env.is_file()
runtime_env_text = runtime_env.read_text()
assert "RENDER_ARTIFACT_CALLBACK_URL=http://127.0.0.1:3000/api/library/remix-sync" in runtime_env_text
ci = (root / ".github/workflows/ci.yml").read_text()
assert "apt-get install --no-install-recommends --yes ffmpeg" in ci
deploy = (root / "scripts/deploy-vps.sh").read_text()
phase = (root / "scripts/vps-deploy-phase.sh").read_text()
finalizer = (root / "scripts/vps-deploy-finalizer.sh").read_text()
smoke = (root / "scripts/vps-smoke.sh").read_text()
assert "check-exclusive-production-inventory.ts" in phase
assert "producible contracts" in phase
assert '--env-file="$env_file"' in phase
assert "check-exclusive-production-inventory.ts" in smoke
assert "production inventory validation failed" in smoke
assert '--env-file="$ENV_FILE"' in smoke
assert "len(payload if isinstance(payload, list)" not in phase
assert "script_count()" not in smoke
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
    'OnSuccess=$finalizer_unit',
    'OnFailure=$finalizer_unit',
    "PARKOURFORGE_PHASE_FINALIZER_RECEIPT",
    "pfdeploy-finalizer@",
    "submissions-closed",
    "allow-submission-$finalizer_instance.permit",
    "Cannot serialize remote phase quiescence with phase submission",
    "Loaded deployment finalizer has no durable environment",
    "request_fail_closed_finalizer",
    "trap - EXIT",
    "remote lock cleanup is unverified",
    "inactive stage/release cleanup is incomplete",
    "EXTERNAL_RECOVERY_REQUIRED=1",
    'mark_recovery "rollback-phase-intervention"',
    'mark_recovery "exit-cleanup-recovery-retained"',
    "systemd-run --quiet --no-block --collect",
    "systemd-run --quiet --wait --collect --pipe",
    "--property=RuntimeMaxSec=900",
    "PHASE_UNIT_PREFIX=\"pfdeploy-$LOCK_TOKEN\"",
    'FINAL_ORIGIN_MAIN="$(git -C "$ROOT" rev-parse origin/main)"',
    "FINAL_VERCEL_SHA",
    'recorded_owner=$(cat "$release/.deploy-owner"',
    '"$recorded_owner" = "$release_owner"',
    'parkourforge_quote_remote_command "$@"',
    'if remote "test -L \'$CURRENT_LINK\'"',
    "OLD_TARGET=/opt/parkourforge",
):
    assert required in deploy, required
guarded_start = deploy.index("run_guarded_remote_phase()")
guarded_end = deploy.index("reopen_phase_submissions()", guarded_start)
guarded = deploy[guarded_start:guarded_end]
intervention_check = guarded.index('if [ "$quiesce_status" -eq 3 ]')
external_latch = guarded.index("EXTERNAL_RECOVERY_REQUIRED=1", intervention_check)
assert intervention_check < external_latch, "intervened phase must latch external recovery"
submission_check = guarded[guarded.index("REMOTE_RUN_GUARDED_PHASE"):]
reject_recovery = 'if [ -e "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then exit 1; fi'
require_recovery = 'if [ ! -f "$lock/recovery-required" ] || [ -L "$lock/recovery-required" ]; then exit 1; fi'
assert reject_recovery in submission_check
assert require_recovery in submission_check
backup_start = deploy.index("run_remote_phase()")
backup_end = deploy.index("run_guarded_remote_phase()", backup_start)
backup_submit = deploy[backup_start:backup_end]
assert reject_recovery in backup_submit
receipt_start = deploy.index("phase_receipt_succeeded()")
receipt_end = deploy.index("mark_recovery()", receipt_start)
receipt_check = deploy[receipt_start:receipt_end]
assert 'flock -x -w 30 9' in receipt_check
assert reject_recovery in receipt_check
reopen_start = deploy.index("reopen_phase_submissions()")
reopen_end = deploy.index("await_guarded_finalizer()", reopen_start)
reopen_check = deploy[reopen_start:reopen_end]
assert reject_recovery in reopen_check
rollback_call = deploy.index("run_guarded_remote_phase rollback-restore")
rollback_done = deploy.index('if [ "$restore_status" -eq 0 ]', rollback_call)
rollback_check = deploy[rollback_call:rollback_done]
assert 'if [ "$EXTERNAL_RECOVERY_REQUIRED" = "1" ]' in rollback_check
assert 'mark_recovery "rollback-phase-intervention"' in rollback_check
cleanup_start = deploy.index("cleanup_local()")
cleanup_end = deploy.index("remote()", cleanup_start)
cleanup = deploy[cleanup_start:cleanup_end]
assert "local original_status=$?" in cleanup and 'exit "$final_status"' in cleanup
assert "REMOTE_UNLOCK_VERIFY" in cleanup
quiesce_start = deploy.index("quiesce_remote_phases()")
quiesce_end = deploy.index("count_remote_render_processes()", quiesce_start)
quiesce = deploy[quiesce_start:quiesce_end]
terminal_check = quiesce.index("terminal_completion=0")
conditional_replay = quiesce.index('if [ "$terminal_completion" -ne 1 ]', terminal_check)
finalizer_start = quiesce.index('systemctl start --no-block "$finalizer_unit"', conditional_replay)
assert terminal_check < conditional_replay < finalizer_start
assert "Replaying a historical fail-closed finalizer" in quiesce
assert quiesce.count("stat -c '%u:%a:%s'") >= 2
assert quiesce.count('"0:600:$expected_success_size"') >= 2
assert quiesce.count('"0:600:$expected_closed_size"') >= 2
await_start = deploy.index("await_guarded_finalizer()")
await_end = deploy.index("phase_receipt_succeeded()", await_start)
await_check = deploy[await_start:await_end]
assert "stat -c '%u:%a:%s'" in await_check
assert '"0:600:$expected_success_size"' in await_check
phase_receipt_end = deploy.index("mark_recovery()", receipt_start)
phase_receipt_check = deploy[receipt_start:phase_receipt_end]
assert phase_receipt_check.count("stat -c '%u:%a:%s'") >= 2
assert '"0:600:$receipt_expected_size"' in phase_receipt_check
assert '"0:600:$finalizer_expected_size"' in phase_receipt_check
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
assert 'current link is missing for non-legacy target' in phase
assert "self-test-release-link" in phase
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
assert "write_completion phase-success" in finalizer
assert "write_completion fail-closed" in finalizer
assert '[ ! -e "$lock/recovery-required" ]' in finalizer
assert "systemctl stop --no-block" in finalizer
terminal_guard_definition = finalizer.index("terminal_receipt_complete()")
prelock_terminal_check = finalizer.index("if terminal_receipt_complete; then", terminal_guard_definition)
lock_attempt = finalizer.index("failed=0", prelock_terminal_check)
postlock_terminal_check = finalizer.index("if terminal_receipt_complete; then", lock_attempt)
normal_success_check = finalizer.index("expected=$(printf", postlock_terminal_check)
service_stop = finalizer.index("systemctl stop --no-block", normal_success_check)
assert terminal_guard_definition < prelock_terminal_check < lock_attempt
assert lock_attempt < postlock_terminal_check < normal_success_check < service_stop
terminal_replay_block = finalizer[terminal_guard_definition:normal_success_check]
assert 'rm -f "$authorization"' not in terminal_replay_block
for required in (
    'metadata.st_uid != os.geteuid()',
    'stat.S_IMODE(metadata.st_mode) != 0o600',
    'for candidate in ("phase-success", "fail-closed")',
    'content == expected',
):
    assert required in finalizer, required
finalizer_test = (root / "scripts/test_vps_deploy_finalizer.py").read_text()
for required in (
    "replay-success",
    "replay-fail-closed-after-rollback",
    "replay recreated recovery state",
    "malformed-terminal",
    "wrong-mode-terminal",
    "newer phase lease",
    "newer rollback lease",
    "replay-lock-timeout",
    "terminal-during-failed-lock",
    "PARKOURFORGE_TEST_FLOCK_FAILURE",
):
    assert required in finalizer_test, required
assert "ExecStopPost=" not in deploy
finalizer_unit = (root / "deploy/systemd/pfdeploy-finalizer@.service").read_text()
for required in (
    "RefuseManualStop=yes",
    "Restart=on-failure",
    "StartLimitIntervalSec=0",
    "TimeoutStartSec=infinity",
    "EnvironmentFile=/opt/parkourforge-deploy-lock/active/finalizer-%i.env",
):
    assert required in finalizer_unit, required
backup_unit = (root / "deploy/systemd/parkourforge-sqlite-backup.service").read_text()
for required in ("Restart=on-failure", "RestartSec=15", "StartLimitBurst=3", "TimeoutStartSec=15min"):
    assert required in backup_unit, required

phase_helper = (root / "scripts/vps-deploy-phase.sh").read_text()
assert "systemctl start --wait parkourforge-sqlite-backup.service" in phase_helper
assert 'backup_result=$(systemctl show parkourforge-sqlite-backup.service -p Result --value)' in phase_helper
assert "persistent deployment finalizer installed" in smoke
assert "independent deployment finalizer template loaded" in smoke
env_key_block_start = smoke.index("for key in GENERATED_DIR")
env_key_block = smoke[env_key_block_start:smoke.index("; do", env_key_block_start)]
assert "OPERATOR_AUTH_DISABLED" in env_key_block
for required in (
    'env_val OPERATOR_AUTH_DISABLED',
    'operator_auth_disabled=$(env_val OPERATOR_AUTH_DISABLED)',
    '[ "$operator_auth_disabled" = "1" ]',
    'deploy env OPERATOR_AUTH_DISABLED must be exactly 1',
    'live_operator_auth_disabled=$(process_env_val "$unit" OPERATOR_AUTH_DISABLED)',
    '[ "$live_operator_auth_disabled" = "1" ]',
    'unit $unit loaded OPERATOR_AUTH_DISABLED=1',
    'payload.get("authenticationRequired") is False',
    'operator.get("email") == "open-access@parkourforge.local"',
    'operator.get("name") == "Open Access"',
    "http://127.0.0.1:3000/api/auth/session",
    '"$PRODUCTION_ORIGIN/api/auth/session"',
    'if session_json_is_open_access "$local_session_json"; then',
    'if session_json_is_open_access "$public_session_json"; then',
    "local session API confirms authenticationRequired=false with Open Access identity",
    "canonical public session API confirms authenticationRequired=false with Open Access identity",
    "renders API without login -> 200 (explicit open access)",
    "direct Worker jobs without token -> 403",
    "unsigned worker download -> 403",
    "OPENAI_DAILY_IMAGE_LIMIT",
    "OPENAI_DAILY_RESPONSES_LIMIT",
    "0 means unlimited, not disabled",
    "version API reports the finite OpenAI budgets loaded by the web process",
    "release manifest identifies 40-hex sha",
    "current symlink resolves to manifest release",
):
    assert required in smoke, required
renders_probe_start = smoke.index('c=$(code "$PUB/api/clients/dapital/renders")')
renders_probe = smoke[renders_probe_start:smoke.index("direct_worker_c=", renders_probe_start)]
assert "403" not in renders_probe
assert "auth gate armed" not in smoke
assert "/etc/systemd/system/parkourforge-.service.d" in phase
for unit in root.glob("deploy/systemd/parkourforge-*.service"):
    text = unit.read_text()
    assert "EnvironmentFile=/opt/parkourforge-current/deploy/systemd/parkourforge-runtime.env" in text, unit
for name in ("parkourforge-web", "parkourforge-production-worker", "parkourforge-video-worker", "parkourforge-projectx"):
    text = (root / f"deploy/systemd/{name}.service").read_text()
    assert "/opt/parkourforge-current" in text
PY

git diff --check
echo "release governance checks passed"
