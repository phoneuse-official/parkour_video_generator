#!/usr/bin/env python3
"""Regression tests for the independent systemd deployment finalizer."""

from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
FINALIZER = ROOT / "scripts" / "vps-deploy-finalizer.sh"


def run_finalizer(
    root: Path,
    *,
    receipt_present: bool,
    show_failure: bool = False,
    recovery_present: bool = False,
    terminal_content: str | None = None,
    terminal_mode: int = 0o600,
    authorization_content: str = "stale\n",
    flock_failure: bool = False,
    terminal_during_flock: bool = False,
) -> tuple[Path, Path, Path, Path]:
    lock = root / "lock"
    active = lock / "active"
    backup = root / "backup"
    fake_bin = root / "bin"
    log = root / "systemctl.log"
    authorization = root / "authorization"
    token = "a" * 32
    phase = "test-phase"
    receipt = active / "phase-test-phase-0123456789abcdef.success"
    finalizer_receipt = active / "phase-test-phase-0123456789abcdef.finalized"
    active.mkdir(parents=True)
    backup.mkdir()
    fake_bin.mkdir()
    (lock / "token").write_text(f"{token}\n", encoding="utf-8")
    (lock / "mutex").write_text("", encoding="utf-8")
    (backup / "extra-units.txt").write_text("parkourforge-video-worker-extra-1.service\n", encoding="utf-8")
    authorization.write_text(authorization_content, encoding="utf-8")
    if receipt_present:
        receipt.write_text(f"token={token}\nphase={phase}\n", encoding="utf-8")
    if terminal_content is not None:
        finalizer_receipt.write_text(terminal_content, encoding="utf-8")
        finalizer_receipt.chmod(terminal_mode)
    if recovery_present:
        (lock / "recovery-required").write_text(
            f"token={token} phase=earlier result=fail-closed\n",
            encoding="utf-8",
        )

    systemctl = fake_bin / "systemctl"
    systemctl.write_text(
        "#!/bin/sh\n"
        "printf '%s\\n' \"$*\" >> \"$PARKOURFORGE_TEST_SYSTEMCTL_LOG\"\n"
        "if [ \"${1:-}\" = show ]; then\n"
        "  [ \"${PARKOURFORGE_TEST_SHOW_FAILURE:-0}\" != 1 ] || exit 69\n"
        "  printf 'LoadState=loaded\\nActiveState=inactive\\nMainPID=0\\n'\n"
        "fi\n"
        "exit 0\n",
        encoding="utf-8",
    )
    systemctl.chmod(0o755)
    flock = fake_bin / "flock"
    flock.write_text(
        "#!/bin/sh\n"
        "if [ \"${PARKOURFORGE_TEST_TERMINAL_DURING_FLOCK:-0}\" = 1 ]; then\n"
        "  printf 'token=%s\\nphase=%s\\noutcome=phase-success\\n' \\\n"
        "    \"$PARKOURFORGE_PHASE_TOKEN\" \"$PARKOURFORGE_PHASE_NAME\" \\\n"
        "    > \"$PARKOURFORGE_PHASE_FINALIZER_RECEIPT\"\n"
        "  chmod 0600 \"$PARKOURFORGE_PHASE_FINALIZER_RECEIPT\"\n"
        "fi\n"
        "[ \"${PARKOURFORGE_TEST_FLOCK_FAILURE:-0}\" != 1 ] || exit 75\n"
        "exit 0\n",
        encoding="utf-8",
    )
    flock.chmod(0o755)
    timeout = fake_bin / "timeout"
    timeout.write_text(
        "#!/bin/sh\n"
        "case \"${1:-}\" in --kill-after=*) shift ;; esac\n"
        "[ \"$#\" -gt 0 ] && shift\n"
        "exec \"$@\"\n",
        encoding="utf-8",
    )
    timeout.chmod(0o755)
    environment = {
        **os.environ,
        "PATH": f"{fake_bin}:{os.environ['PATH']}",
        "PARKOURFORGE_PHASE_LOCK": str(lock),
        "PARKOURFORGE_PHASE_TOKEN": token,
        "PARKOURFORGE_PHASE_NAME": phase,
        "PARKOURFORGE_PHASE_RECEIPT": str(receipt),
        "PARKOURFORGE_PHASE_FINALIZER_RECEIPT": str(finalizer_receipt),
        "PARKOURFORGE_PHASE_UNIT_BACKUP": str(backup),
        "PARKOURFORGE_PHASE_AUTHORIZATION": str(authorization),
        "PARKOURFORGE_TEST_SYSTEMCTL_LOG": str(log),
        "PARKOURFORGE_TEST_SHOW_FAILURE": "1" if show_failure else "0",
        "PARKOURFORGE_TEST_FLOCK_FAILURE": "1" if flock_failure else "0",
        "PARKOURFORGE_TEST_TERMINAL_DURING_FLOCK": "1" if terminal_during_flock else "0",
    }
    completed = subprocess.run(
        [str(FINALIZER)],
        env=environment,
        check=not show_failure,
        capture_output=show_failure,
        text=show_failure,
    )
    if show_failure:
        assert completed.returncode != 0
        assert "cannot query parkourforge-web.service" in completed.stderr
    return lock, authorization, log, finalizer_receipt


def main() -> int:
    with tempfile.TemporaryDirectory() as temporary:
        success_root = Path(temporary) / "success"
        success_root.mkdir()
        lock, authorization, log, completion = run_finalizer(success_root, receipt_present=True)
        assert not (lock / "write-gate").exists()
        assert not (lock / "recovery-required").exists()
        assert not authorization.exists()
        assert not log.exists(), "successful phase unexpectedly stopped services"
        assert completion.read_text(encoding="utf-8") == (
            f"token={'a' * 32}\nphase=test-phase\noutcome=phase-success\n"
        )

        replay_success_root = Path(temporary) / "replay-success"
        replay_success_root.mkdir()
        terminal_success = f"token={'a' * 32}\nphase=test-phase\noutcome=phase-success\n"
        lock, authorization, log, completion = run_finalizer(
            replay_success_root,
            receipt_present=False,
            terminal_content=terminal_success,
            authorization_content="newer phase lease\n",
        )
        assert not (lock / "write-gate").exists()
        assert not (lock / "recovery-required").exists()
        assert authorization.read_text(encoding="utf-8") == "newer phase lease\n"
        assert not log.exists(), "completed success finalizer replay touched systemd"
        assert completion.read_text(encoding="utf-8") == terminal_success

        failure_root = Path(temporary) / "failure"
        failure_root.mkdir()
        lock, authorization, log, completion = run_finalizer(failure_root, receipt_present=False)
        write_gate = (lock / "write-gate").read_text(encoding="utf-8")
        recovery = (lock / "recovery-required").read_text(encoding="utf-8")
        assert "token=" + "a" * 32 in write_gate
        assert "phase=test-phase" in recovery
        assert not authorization.exists()
        calls = log.read_text(encoding="utf-8")
        assert "stop --no-block parkourforge-production-worker.service" in calls
        assert "stop --no-block parkourforge-video-worker-extra-1.service" in calls
        assert completion.read_text(encoding="utf-8") == (
            f"token={'a' * 32}\nphase=test-phase\noutcome=fail-closed\n"
        )

        replay_failure_root = Path(temporary) / "replay-fail-closed-after-rollback"
        replay_failure_root.mkdir()
        terminal_failure = f"token={'a' * 32}\nphase=test-phase\noutcome=fail-closed\n"
        lock, authorization, log, completion = run_finalizer(
            replay_failure_root,
            receipt_present=False,
            terminal_content=terminal_failure,
            authorization_content="newer rollback lease\n",
        )
        assert not (lock / "write-gate").exists(), "replay recreated the cleared write gate"
        assert not (lock / "recovery-required").exists(), "replay recreated recovery state"
        assert authorization.read_text(encoding="utf-8") == "newer rollback lease\n"
        assert not log.exists(), "completed fail-closed finalizer replay stopped restored services"
        assert completion.read_text(encoding="utf-8") == terminal_failure

        replay_lock_timeout_root = Path(temporary) / "replay-lock-timeout"
        replay_lock_timeout_root.mkdir()
        lock, authorization, log, completion = run_finalizer(
            replay_lock_timeout_root,
            receipt_present=False,
            terminal_content=terminal_failure,
            authorization_content="newer phase holding mutex\n",
            flock_failure=True,
        )
        assert not (lock / "write-gate").exists()
        assert not (lock / "recovery-required").exists()
        assert authorization.read_text(encoding="utf-8") == "newer phase holding mutex\n"
        assert not log.exists(), "terminal replay reached systemd after a lock timeout"
        assert completion.read_text(encoding="utf-8") == terminal_failure

        terminal_during_lock_root = Path(temporary) / "terminal-during-failed-lock"
        terminal_during_lock_root.mkdir()
        lock, authorization, log, completion = run_finalizer(
            terminal_during_lock_root,
            receipt_present=False,
            terminal_during_flock=True,
            flock_failure=True,
            authorization_content="newer phase after terminal publication\n",
        )
        assert not (lock / "write-gate").exists()
        assert not (lock / "recovery-required").exists()
        assert authorization.read_text(encoding="utf-8") == "newer phase after terminal publication\n"
        assert not log.exists(), "post-lock terminal recheck reached systemd"
        assert completion.read_text(encoding="utf-8") == terminal_success

        malformed_terminal_root = Path(temporary) / "malformed-terminal"
        malformed_terminal_root.mkdir()
        lock, authorization, log, completion = run_finalizer(
            malformed_terminal_root,
            receipt_present=False,
            terminal_content=(
                f"token={'a' * 32}\nphase=test-phase\noutcome=phase-success\n"
                "unexpected=true\n"
            ),
        )
        assert (lock / "write-gate").is_file()
        assert (lock / "recovery-required").is_file()
        assert not authorization.exists()
        assert "stop --no-block parkourforge-web.service" in log.read_text(encoding="utf-8")
        assert completion.read_text(encoding="utf-8") == terminal_failure

        wrong_mode_terminal_root = Path(temporary) / "wrong-mode-terminal"
        wrong_mode_terminal_root.mkdir()
        lock, authorization, log, completion = run_finalizer(
            wrong_mode_terminal_root,
            receipt_present=False,
            terminal_content=terminal_success,
            terminal_mode=0o644,
        )
        assert (lock / "write-gate").is_file()
        assert (lock / "recovery-required").is_file()
        assert not authorization.exists()
        assert "stop --no-block parkourforge-web.service" in log.read_text(encoding="utf-8")
        assert completion.read_text(encoding="utf-8") == terminal_failure

        monotonic_root = Path(temporary) / "monotonic-recovery"
        monotonic_root.mkdir()
        lock, authorization, log, completion = run_finalizer(
            monotonic_root,
            receipt_present=True,
            recovery_present=True,
        )
        assert (lock / "write-gate").is_file()
        assert (lock / "recovery-required").is_file()
        assert not authorization.exists()
        assert "stop --no-block parkourforge-web.service" in log.read_text(encoding="utf-8")
        assert completion.read_text(encoding="utf-8") == (
            f"token={'a' * 32}\nphase=test-phase\noutcome=fail-closed\n"
        ), "a pre-existing recovery barrier was incorrectly downgraded to success"

        query_failure_root = Path(temporary) / "query-failure"
        query_failure_root.mkdir()
        lock, authorization, _log, completion = run_finalizer(
            query_failure_root,
            receipt_present=False,
            show_failure=True,
        )
        assert (lock / "write-gate").is_file()
        assert (lock / "recovery-required").is_file()
        assert not authorization.exists()
        assert not completion.exists(), "an unproven stop wrote a completion receipt"

    print(
        "deploy finalizer self-test passed "
        "(phase/finalizer receipts, replay idempotence, and fail-closed stop)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
