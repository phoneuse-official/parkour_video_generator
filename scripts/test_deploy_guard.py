#!/usr/bin/env python3
"""Portable 0/1 marker and stale-lease regression tests for the systemd guard."""

from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
GUARD = ROOT / "deploy" / "systemd" / "parkourforge-deploy-guard.sh"


def run_guard(environment: dict[str, str], expected: int) -> None:
    result = subprocess.run([str(GUARD)], env=environment, check=False)
    actual = 0 if result.returncode == 0 else 1
    if actual != expected:
        raise AssertionError(f"guard returned {result.returncode}; expected class {expected}")


def main() -> int:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        lock = root / "lock"
        authorization = root / "authorization"
        proc_root = root / "proc"
        boot_file = root / "boot-id"
        lock.mkdir(mode=0o755)
        (proc_root / "123").mkdir(parents=True)
        boot_file.write_text("test-boot\n", encoding="utf-8")
        # After the parenthesized command, starttime is field 20 (kernel field 22).
        stat_tail = ["S", *("0" for _ in range(18)), "4242", *("0" for _ in range(5))]
        (proc_root / "123" / "stat").write_text(
            f"123 (deploy shell with spaces) {' '.join(stat_tail)}\n",
            encoding="utf-8",
        )
        environment = {
            **os.environ,
            "PARKOURFORGE_DEPLOY_LOCK": str(lock),
            "PARKOURFORGE_DEPLOY_AUTHORIZATION": str(authorization),
            "PARKOURFORGE_PROC_ROOT": str(proc_root),
            "PARKOURFORGE_BOOT_ID_FILE": str(boot_file),
            "PARKOURFORGE_GUARD_EXPECTED_UID": str(os.getuid()),
        }

        run_guard(environment, 0)
        (lock / "token").write_text("test-token\n", encoding="utf-8")
        os.chmod(lock / "token", 0o600)
        for marker in ("transaction-active", "write-gate", "recovery-required", "activation-committed"):
            (lock / marker).write_text("active\n", encoding="utf-8")
            run_guard(environment, 1)
            authorization.write_text(
                "pid=123\nstart=4242\nboot=test-boot\ntoken=test-token\n",
                encoding="utf-8",
            )
            os.chmod(authorization, 0o600)
            run_guard(environment, 0)
            authorization.write_text(
                "pid=123\nstart=9999\nboot=test-boot\ntoken=test-token\n",
                encoding="utf-8",
            )
            os.chmod(authorization, 0o600)
            run_guard(environment, 1)
            authorization.write_text(
                "pid=123\nstart=4242\nboot=previous-boot\ntoken=test-token\n",
                encoding="utf-8",
            )
            os.chmod(authorization, 0o600)
            run_guard(environment, 1)
            authorization.unlink()
            (lock / marker).unlink()

        missing_lock_environment = {**environment, "PARKOURFORGE_DEPLOY_LOCK": str(root / "missing")}
        run_guard(missing_lock_environment, 1)

    print("deploy guard self-test passed (no-marker/marker/live-lease/stale-lease)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
