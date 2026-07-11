from __future__ import annotations

import os
import sys
import tempfile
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

    def test_preview_busy_fails_fast_with_retry_after(self) -> None:
        with mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": ""}), mock.patch.object(
            worker_main,
            "ensure_instagram_preview_file",
            side_effect=worker_main.InstagramPreviewBusyError("busy"),
        ) as ensure:
            response = self.client.get("/api/instagram-preview/REEL123")

        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.headers.get("retry-after"), "3")
        self.assertNotIn("busy", response.text)
        ensure.assert_called_once_with("REEL123", wait_for_cache=False)

    def test_preview_supports_ranges_and_same_origin_resource_policy(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            preview = Path(temp_dir) / "REEL123.mp4"
            preview.write_bytes(b"\x00\x00\x00\x18ftypisom" + (b"x" * 4096))
            with mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": ""}), mock.patch.object(
                worker_main,
                "ensure_instagram_preview_file",
                return_value=preview,
            ):
                response = self.client.get(
                    "/api/instagram-preview/REEL123",
                    headers={"Range": "bytes=0-1023"},
                )

        self.assertEqual(response.status_code, 206)
        self.assertEqual(len(response.content), 1024)
        self.assertEqual(response.headers.get("accept-ranges"), "bytes")
        self.assertEqual(response.headers.get("content-range"), "bytes 0-1023/4108")
        self.assertEqual(response.headers.get("cross-origin-resource-policy"), "same-origin")

    def test_preview_rejects_invalid_shortcode_without_filling_cache(self) -> None:
        with mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": ""}), mock.patch.object(
            worker_main,
            "ensure_instagram_preview_file",
        ) as ensure:
            response = self.client.get("/api/instagram-preview/bad!")

        self.assertEqual(response.status_code, 400)
        ensure.assert_not_called()


if __name__ == "__main__":
    unittest.main()
