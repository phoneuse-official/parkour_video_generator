from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import main as worker_main  # noqa: E402


class RemixSourceApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

    def test_get_returns_cached_sources_without_waiting_for_apify(self) -> None:
        payload = {
            "ok": True,
            "sources": [{"id": "instagram_REEL1", "sourceKey": "instagram:REEL1"}],
            "profiles": ["https://www.instagram.com/griffins.tech/"],
            "refreshing": False,
            "catalog": {"total": 1},
        }
        with mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": ""}), mock.patch.object(
            worker_main, "_remix_source_response", return_value=payload
        ) as response_builder:
            response = self.client.get("/api/remix/sources?limit=12&autoRefresh=false")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["sources"][0]["sourceKey"], "instagram:REEL1")
        response_builder.assert_called_once_with(12, auto_refresh=False)

    def test_refresh_starts_background_work_and_returns_immediately(self) -> None:
        payload = {
            "ok": True,
            "sources": [],
            "profiles": [],
            "refreshing": True,
            "catalog": {"total": 0},
        }
        with mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": ""}), mock.patch.object(
            worker_main, "_start_remix_source_refresh", return_value=True
        ) as start, mock.patch.object(
            worker_main, "_remix_source_response", return_value=payload
        ):
            response = self.client.post("/api/remix/sources/refresh?limit=24")

        self.assertEqual(response.status_code, 202)
        self.assertTrue(response.json()["started"])
        start.assert_called_once_with()

    def test_nonempty_but_old_catalog_is_marked_stale_without_get_starting_paid_work(self) -> None:
        with mock.patch.object(
            worker_main,
            "remix_source_catalog_summary",
            return_value={"total": 3, "claimed": 0, "lastRefreshedAt": "2020-01-01T00:00:00Z"},
        ), mock.patch.object(
            worker_main,
            "list_available_remix_sources",
            return_value=[{"sourceKey": "instagram:OLD1"}],
        ), mock.patch.object(
            worker_main,
            "_remix_source_refresh_snapshot",
            return_value={"refreshing": False, "error": None},
        ), mock.patch.object(worker_main, "_start_remix_source_refresh") as start:
            payload = worker_main._remix_source_response(12, auto_refresh=True)

        self.assertTrue(payload["catalogStale"])
        self.assertEqual(payload["sources"][0]["sourceKey"], "instagram:OLD1")
        start.assert_not_called()


if __name__ == "__main__":
    unittest.main()
