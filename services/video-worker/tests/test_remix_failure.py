from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.remix_failure import remix_failure_record  # noqa: E402


class RemixFailureTests(unittest.TestCase):
    def test_clusters_instance_specific_variant_paths_and_ids(self) -> None:
        first = remix_failure_record(
            "FFmpeg failed for /data/jobs/job_abc123/render-17.mp4 at 42.5 seconds",
            is_variant=True,
            phase="Packaging",
        )
        second = remix_failure_record(
            "FFmpeg failed for /data/jobs/job_xyz999/render-88.mp4 at 91.2 seconds",
            is_variant=True,
            phase="Packaging",
        )
        self.assertEqual(first["code"], "compose")
        self.assertEqual(first["fingerprint"], second["fingerprint"])

    def test_keeps_master_and_variant_blast_radius_separate(self) -> None:
        master = remix_failure_record(
            "Source admissibility clean coverage failed",
            is_variant=False,
        )
        variant = remix_failure_record(
            "Source admissibility clean coverage failed",
            is_variant=True,
        )
        self.assertEqual(master["layer"], "master")
        self.assertEqual(variant["layer"], "variant")
        self.assertNotEqual(master["fingerprint"], variant["fingerprint"])


if __name__ == "__main__":
    unittest.main()
