#!/usr/bin/env python3
from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

from verify_systemd_snapshot import GUARD, capture, verify


def main() -> int:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        backup = root / "backup"
        systemd = root / "systemd"
        backup.mkdir()
        systemd.mkdir()
        (backup / "unit-states.tsv").write_text(
            "parkourforge-web.service\tenabled\tactive\n"
            "parkourforge-cleanup.timer\tenabled\tactive\n",
            encoding="utf-8",
        )
        (backup / "parkourforge-web.service").write_text("[Service]\nExecStart=/old\n", encoding="utf-8")
        dropins = backup / "parkourforge-web.service.d"
        dropins.mkdir()
        (dropins / "10-old.conf").write_text("[Service]\nEnvironment=OLD=1\n", encoding="utf-8")
        # A second deployment already has the permanent guard in its backup.
        # Capture must exclude it and verify the newly installed trusted copy.
        (dropins / GUARD).write_text("[Service]\nExecCondition=/stale-guard\n", encoding="utf-8")
        (backup / "parkourforge-cleanup.timer").write_text("[Timer]\nOnCalendar=daily\n", encoding="utf-8")
        capture(backup)

        shutil.copy2(backup / "parkourforge-web.service", systemd / "parkourforge-web.service")
        shutil.copytree(dropins, systemd / "parkourforge-web.service.d")
        trusted_guard = root / "trusted-guard.conf"
        trusted_guard.write_text(
            "[Service]\nExecCondition=/guard\n", encoding="utf-8"
        )
        # Restore discards the captured per-unit guard in favor of the trusted
        # prefix definition.
        (systemd / "parkourforge-web.service.d" / GUARD).unlink()
        prefix_dropins = systemd / "parkourforge-.service.d"
        prefix_dropins.mkdir()
        shutil.copy2(trusted_guard, prefix_dropins / GUARD)
        shutil.copy2(backup / "parkourforge-cleanup.timer", systemd / "parkourforge-cleanup.timer")
        verify(backup, systemd, trusted_guard)

        stale = systemd / "parkourforge-web.service.d" / "20-stale.conf"
        stale.write_text("[Service]\nEnvironment=STALE=1\n", encoding="utf-8")
        try:
            verify(backup, systemd, trusted_guard)
        except RuntimeError as error:
            assert "extra=['parkourforge-web.service.d/20-stale.conf']" in str(error)
        else:
            raise AssertionError("stale restored drop-in was accepted")
        stale.unlink()

        (prefix_dropins / GUARD).write_text(
            "[Service]\nExecCondition=/tampered\n", encoding="utf-8"
        )
        try:
            verify(backup, systemd, trusted_guard)
        except RuntimeError as error:
            assert "differs from tracked source" in str(error)
        else:
            raise AssertionError("tampered permanent guard was accepted")
        shutil.copy2(trusted_guard, prefix_dropins / GUARD)

        (backup / "parkourforge-web.service").write_text("tampered\n", encoding="utf-8")
        try:
            verify(backup, systemd, trusted_guard)
        except RuntimeError as error:
            assert "backup content/hash changed" in str(error)
        else:
            raise AssertionError("tampered rollback backup was accepted")

    print("systemd snapshot capture/restore verification self-test passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
