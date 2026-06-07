from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

import run_dense_keep_frame_audit as dense_audit  # noqa: E402


def full_green(time_sec: float) -> dict[str, object]:
    return {
        "time_sec": time_sec,
        "action": "full_green",
        "regions_norm": [],
        "bbox_norm": None,
    }


def keep_rect(time_sec: float) -> dict[str, object]:
    rect = {"shape": "rect", "x": 0.25, "y": 0.178, "w": 0.5, "h": 0.117}
    return {
        "time_sec": time_sec,
        "action": "keep_regions",
        "regions_norm": [rect],
        "bbox_norm": {key: rect[key] for key in ("x", "y", "w", "h")},
    }


class DenseKeepFrameAuditTests(unittest.TestCase):
    def test_dense_keep_sampling_adds_tail_probe_for_long_keep_interval(self) -> None:
        rows = [full_green(56.0), keep_rect(60.0), full_green(64.0), full_green(69.567)]

        times = dense_audit.sample_dense_keep_times(rows, 69.567, 0.2)

        self.assertIn(60.0, times)
        self.assertIn(63.5, times)


if __name__ == "__main__":
    unittest.main()

