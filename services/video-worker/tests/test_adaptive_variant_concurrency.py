from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


def reset_busy_cache() -> None:
    pipeline.VARIANT_BUSY_PROCESS_CACHE["checked_at"] = 0.0
    pipeline.VARIANT_BUSY_PROCESS_CACHE["busy"] = False


class AdaptiveVariantConcurrencyTests(unittest.TestCase):
    def tearDown(self) -> None:
        reset_busy_cache()

    def test_variant_lane_runs_full_solo_cap_when_no_external_batch_is_active(self) -> None:
        reset_busy_cache()
        with mock.patch.dict(os.environ, {"CODEX_VARIANT_WORKERS": "8"}, clear=False), mock.patch.object(
            pipeline,
            "_iter_process_cmdlines",
            return_value=[],
        ):
            self.assertEqual(pipeline._variant_lane_worker_cap(), 8)

    def test_variant_lane_uses_shared_cap_when_cli_batch_is_active(self) -> None:
        reset_busy_cache()
        with mock.patch.dict(os.environ, {"CODEX_VARIANT_WORKERS": "8"}, clear=False), mock.patch.object(
            pipeline,
            "_iter_process_cmdlines",
            return_value=["node --conditions=react-server --import tsx scripts/cli-render-batch.ts --execute"],
        ):
            self.assertEqual(pipeline._variant_lane_worker_cap(), 4)

    def test_variant_lane_honors_custom_shared_cap(self) -> None:
        reset_busy_cache()
        with mock.patch.dict(
            os.environ,
            {
                "CODEX_VARIANT_WORKERS": "8",
                "CODEX_VARIANT_SHARED_WORKERS": "3",
                "CODEX_VARIANT_SHARED_BUSY_PATTERNS": "production-batch",
            },
            clear=False,
        ), mock.patch.object(
            pipeline,
            "_iter_process_cmdlines",
            return_value=["node production-batch --execute"],
        ):
            self.assertEqual(pipeline._variant_lane_worker_cap(), 3)

    def test_variant_lane_yields_to_exclusive_render_scratch_on_tmpfs_hosts(self) -> None:
        # A8/A10 handoff: exclusive-queue render children carry a
        # <TMPDIR>/cli-render-batch-… scratch path; TMPDIR points at
        # /data/parkourforge/tmp-ram on tmpfs hosts, so detection must be
        # TMPDIR-agnostic, not anchored on the literal /tmp/ prefix.
        reset_busy_cache()
        with mock.patch.dict(os.environ, {"CODEX_VARIANT_WORKERS": "8"}, clear=False), mock.patch.object(
            pipeline,
            "_iter_process_cmdlines",
            return_value=[
                "ffmpeg -i /data/parkourforge/tmp-ram/cli-render-batch-ab12cd/muted.mp4 -filter_complex ...",
            ],
        ):
            self.assertEqual(pipeline._variant_lane_worker_cap(), 4)

    def test_variant_lane_never_yields_to_the_resident_exclusive_claimer(self) -> None:
        # The claimer is a permanent daemon once the lane is enabled; matching
        # its argv would make the variant lane believe a heavy render is
        # always active and deadlock adaptive concurrency.
        reset_busy_cache()
        with mock.patch.dict(os.environ, {"CODEX_VARIANT_WORKERS": "8"}, clear=False), mock.patch.object(
            pipeline,
            "_iter_process_cmdlines",
            return_value=[
                "node --conditions=react-server --import tsx /opt/parkourforge-current/apps/web/scripts/exclusive-worker.ts",
            ],
        ):
            self.assertEqual(pipeline._variant_lane_worker_cap(), 8)

    def test_adaptive_variant_concurrency_can_be_disabled(self) -> None:
        reset_busy_cache()
        with mock.patch.dict(
            os.environ,
            {
                "CODEX_VARIANT_WORKERS": "8",
                "CODEX_VARIANT_ADAPTIVE_CONCURRENCY": "0",
            },
            clear=False,
        ), mock.patch.object(
            pipeline,
            "_iter_process_cmdlines",
            return_value=["node --conditions=react-server --import tsx scripts/cli-render-batch.ts --execute"],
        ):
            self.assertEqual(pipeline._variant_lane_worker_cap(), 8)

    def test_variant_claim_stops_at_current_dynamic_cap(self) -> None:
        with mock.patch.object(pipeline, "_variant_lane_worker_cap", return_value=4), mock.patch.object(
            pipeline,
            "_variant_processing_count",
            return_value=4,
        ):
            self.assertFalse(pipeline._variant_lane_may_claim())

        with mock.patch.object(pipeline, "_variant_lane_worker_cap", return_value=4), mock.patch.object(
            pipeline,
            "_variant_processing_count",
            return_value=3,
        ):
            self.assertTrue(pipeline._variant_lane_may_claim())


if __name__ == "__main__":
    unittest.main()
