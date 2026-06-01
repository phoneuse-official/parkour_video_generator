from __future__ import annotations

import re
import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.db import now_iso  # noqa: E402


class DbTimeTests(unittest.TestCase):
    def test_now_iso_uses_utc_zulu_seconds_format(self) -> None:
        self.assertRegex(now_iso(), re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$"))


if __name__ == "__main__":
    unittest.main()
