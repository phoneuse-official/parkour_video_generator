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
    authorization.write_text("stale\n", encoding="utf-8")
    if receipt_present:
        receipt.write_text(f"token={token}\nphase={phase}\n", encoding="utf-8")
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
    flock.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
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

    print("deploy finalizer self-test passed (phase/finalizer receipts and fail-closed stop)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
