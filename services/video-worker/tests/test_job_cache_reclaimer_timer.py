import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]
TIMER_PATH = REPO_ROOT / "deploy/systemd/parkourforge-job-cache-reclaimer.timer"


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


if __name__ == "__main__":
    unittest.main()
