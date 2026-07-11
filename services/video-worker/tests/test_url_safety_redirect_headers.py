from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock
from urllib.request import Request

WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import url_safety  # noqa: E402


class RedirectCredentialSafetyTests(unittest.TestCase):
    def test_cross_origin_redirect_strips_credentials(self) -> None:
        request = Request(
            "https://www.instagram.com/reel/ABC/embed/",
            headers={"Authorization": "Bearer secret", "Cookie": "sessionid=secret"},
        )
        handler = url_safety._PublicUrlRedirectHandler()
        with mock.patch.object(url_safety, "validate_public_http_url", side_effect=lambda value: value):
            redirected = handler.redirect_request(
                request,
                None,
                302,
                "Found",
                {},
                "https://scontent.example.cdninstagram.com/video.mp4",
            )

        self.assertIsNotNone(redirected)
        self.assertIsNone(redirected.get_header("Authorization"))
        self.assertIsNone(redirected.get_header("Cookie"))

    def test_same_origin_redirect_keeps_credentials(self) -> None:
        request = Request(
            "https://www.instagram.com/reel/ABC/",
            headers={"Cookie": "sessionid=secret"},
        )
        handler = url_safety._PublicUrlRedirectHandler()
        with mock.patch.object(url_safety, "validate_public_http_url", side_effect=lambda value: value):
            redirected = handler.redirect_request(
                request,
                None,
                302,
                "Found",
                {},
                "https://www.instagram.com/reel/ABC/embed/",
            )

        self.assertIsNotNone(redirected)
        self.assertEqual(redirected.get_header("Cookie"), "sessionid=secret")


if __name__ == "__main__":
    unittest.main()
