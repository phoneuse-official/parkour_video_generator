import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]
TIMER_PATH = REPO_ROOT / "deploy/systemd/parkourforge-job-cache-reclaimer.timer"
SERVICE_PATH = REPO_ROOT / "deploy/systemd/parkourforge-job-cache-reclaimer.service"


class JobCacheReclaimerTimerContractTests(unittest.TestCase):
    def test_timer_has_a_wall_clock_minute_anchor(self) -> None:
        lines = [
            line.strip()
            for line in TIMER_PATH.read_text(encoding="utf-8").splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        ]

        self.assertEqual(lines.count("OnCalendar=*-*-* *:*:00"), 1)
        self.assertIn("AccuracySec=5s", lines)
        self.assertIn("Persistent=true", lines)
        self.assertIn("Unit=parkourforge-job-cache-reclaimer.service", lines)

        relative_anchors = (
            "OnBootSec=",
            "OnActiveSec=",
            "OnUnitActiveSec=",
            "OnUnitInactiveSec=",
        )
        self.assertFalse(
            any(line.startswith(relative_anchors) for line in lines),
            "a relative-only anchor can leave the timer active(elapsed) after deployment",
        )

    def test_service_reclaims_receipted_worker_copies_before_storage_is_critical(self) -> None:
        service = SERVICE_PATH.read_text(encoding="utf-8")
        self.assertIn("reclaim_job_workdirs.py --min-free-percent 30", service)
        self.assertIn("reclaim_render_space.py", service)
        self.assertIn("--target-free-gb 150", service)
        self.assertIn("--delivered-min-age-days 7", service)
        self.assertIn("--include-delivered-worker-copies", service)
        self.assertIn("/data/parkourforge/runtime/video-worker/codex_video.sqlite", service)
        self.assertIn("/data/parkourforge/generated/history/render-artifacts.sqlite", service)
        self.assertIn("/data/parkourforge/generated/history/remix-artifacts", service)


if __name__ == "__main__":
    unittest.main()
