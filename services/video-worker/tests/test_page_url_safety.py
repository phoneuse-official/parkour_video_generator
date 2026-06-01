from __future__ import annotations

import socket
import sys
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import main as worker_main  # noqa: E402
from app import page_capture, url_safety  # noqa: E402


def fake_getaddrinfo(hostname: str, *args, **kwargs):
    addresses = {
        "example.com": "93.184.216.34",
        "private.example": "10.0.0.5",
    }
    address = addresses.get(str(hostname).lower())
    if not address:
        raise socket.gaierror("unknown host")
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 0))]


class VideoWorkerPageUrlSafetyTests(unittest.TestCase):
    def test_allows_public_http_urls(self) -> None:
        with mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo):
            self.assertEqual(
                url_safety.validate_public_http_url("https://example.com/page"),
                "https://example.com/page",
            )

    def test_rejects_loopback_metadata_and_private_dns_urls(self) -> None:
        blocked = [
            "http://localhost:8789/api/bootstrap",
            "http://127.0.0.1:8789/api/bootstrap",
            "http://[::1]:8789/api/bootstrap",
            "http://169.254.169.254/latest/meta-data/",
            "https://private.example/page",
        ]
        with mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo):
            for value in blocked:
                with self.subTest(value=value):
                    with self.assertRaises(url_safety.PublicUrlError):
                        url_safety.validate_public_http_url(value)

    def test_page_capture_rejects_local_url_before_browser_capture(self) -> None:
        client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

        with mock.patch.object(worker_main, "capture_page_screenshot") as capture:
            response = client.post(
                "/api/page/capture",
                json={"url": "http://127.0.0.1:8789/api/bootstrap", "device": "Desktop Chrome"},
            )

        self.assertEqual(response.status_code, 400)
        self.assertIn("public internet host", response.json()["error"])
        capture.assert_not_called()

    def test_page_clip_rejects_local_url_before_browser_capture(self) -> None:
        client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

        with (
            mock.patch.object(worker_main, "capture_page_screenshot") as capture,
            mock.patch.object(worker_main, "render_page_clip") as render,
        ):
            response = client.post(
                "/api/page/clip",
                json={"url": "http://127.0.0.1:8789/api/bootstrap", "device": "Desktop Chrome"},
            )

        self.assertEqual(response.status_code, 400)
        self.assertIn("public internet host", response.json()["error"])
        capture.assert_not_called()
        render.assert_not_called()

    def test_capture_function_rejects_local_url_before_subprocess(self) -> None:
        with mock.patch.object(page_capture.subprocess, "run") as run:
            with self.assertRaises(page_capture.PageCaptureError):
                page_capture.capture_page_screenshot(url="http://127.0.0.1:8789/api/bootstrap")

        run.assert_not_called()

    def test_clip_function_rejects_local_url_before_frame_capture(self) -> None:
        with mock.patch.object(page_capture, "capture_page_scroll_frames") as capture_frames:
            with self.assertRaises(page_capture.PageCaptureError):
                page_capture.render_page_clip(source_url="http://127.0.0.1:8789/api/bootstrap")

        capture_frames.assert_not_called()


if __name__ == "__main__":
    unittest.main()
