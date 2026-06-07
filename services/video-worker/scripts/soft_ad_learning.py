#!/usr/bin/env python3
from __future__ import annotations

import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.soft_ad_learning import cli_main  # noqa: E402


if __name__ == "__main__":
    raise SystemExit(cli_main())
