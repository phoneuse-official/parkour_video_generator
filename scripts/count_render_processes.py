#!/usr/bin/env python3
"""Count live ParkourForge render processes without grep/pipefail ambiguity."""

from __future__ import annotations

import argparse
import os
import re
import tempfile
from pathlib import Path


PATTERNS = (
    re.compile(r"cli-render-batch"),
    re.compile(r"lib/dapitalClientBatch\.ts.*--run-(?:supply|batch)="),
    # Exclusive queue per-job render child (CODEX_EXCLUSIVE_WORKERS lane).
    # The resident claimer (scripts/exclusive-worker.ts) must NOT match: it is
    # a permanent daemon and counting it would keep the idle proof nonzero
    # forever, making deploys impossible.
    re.compile(r"scripts/render-one-exclusive\.ts"),
    re.compile(r"remotion(?:[^A-Za-z0-9]|$).*render"),
)


def count_render_processes(proc_root: Path = Path("/proc"), *, exclude_pids: set[int] | None = None) -> int:
    excluded = exclude_pids or set()
    count = 0
    for entry in proc_root.iterdir():
        if not entry.name.isdigit() or int(entry.name) in excluded:
            continue
        try:
            command = (entry / "comm").read_text(encoding="utf-8").strip()
            arguments = (
                (entry / "cmdline")
                .read_bytes()
                .replace(b"\0", b" ")
                .decode("utf-8", "replace")
            )
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
        if command == "ffmpeg" or any(pattern.search(arguments) for pattern in PATTERNS):
            count += 1
    return count


def _fake_process(root: Path, pid: int, command: str, arguments: str) -> None:
    process = root / str(pid)
    process.mkdir()
    (process / "comm").write_text(f"{command}\n", encoding="utf-8")
    (process / "cmdline").write_bytes(arguments.replace(" ", "\0").encode() + b"\0")


def self_test() -> None:
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        _fake_process(root, 100, "systemd", "/sbin/init")
        assert count_render_processes(root) == 0
        _fake_process(root, 101, "ffmpeg", "ffmpeg -i input.mp4 output.mp4")
        assert count_render_processes(root) == 1
        _fake_process(root, 102, "node", "node cli-render-batch.ts --execute")
        _fake_process(root, 103, "node", "node remotion render Composition out.mp4")
        _fake_process(
            root,
            104,
            "node",
            "node apps/web/lib/dapitalClientBatch.ts --run-supply=/data/run",
        )
        assert count_render_processes(root) == 4
        _fake_process(
            root,
            105,
            "node",
            "node --conditions=react-server --import tsx"
            " /opt/parkourforge-current/apps/web/scripts/render-one-exclusive.ts --job=42",
        )
        assert count_render_processes(root) == 5
        # The resident exclusive claimer is a daemon, never render activity.
        _fake_process(
            root,
            106,
            "node",
            "node --conditions=react-server --import tsx"
            " /opt/parkourforge-current/apps/web/scripts/exclusive-worker.ts",
        )
        assert count_render_processes(root) == 5
        assert count_render_processes(root, exclude_pids={101, 102, 103, 104, 105}) == 0
    print("render process counter self-test passed (0/1/N)")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        self_test()
    else:
        print(count_render_processes(exclude_pids={os.getpid(), os.getppid()}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
