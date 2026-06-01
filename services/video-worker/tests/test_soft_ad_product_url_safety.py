from __future__ import annotations

import socket
import sys
import unittest
from pathlib import Path
from unittest import mock

WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import ad_copy, url_safety  # noqa: E402


class FakeResponse:
    def __init__(self, *, body: bytes, content_type: str = "text/html", final_url: str = "https://example.com/") -> None:
        self.body = body
        self.headers = {"Content-Type": content_type}
        self.final_url = final_url

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, _size: int = -1) -> bytes:
        return self.body

    def geturl(self) -> str:
        return self.final_url


def fake_getaddrinfo(hostname: str, *args, **kwargs):
    addresses = {
        "example.com": "93.184.216.34",
        "private.example": "10.0.0.5",
    }
    address = addresses.get(str(hostname).lower())
    if not address:
        raise socket.gaierror("unknown host")
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 0))]


class SoftAdProductUrlSafetyTests(unittest.TestCase):
    def test_product_site_context_reads_public_html(self) -> None:
        html = b"""
        <html>
          <head>
            <title>Example Product</title>
            <meta name="description" content="A useful workflow tool">
          </head>
          <body><script>ignore()</script><p>Build better videos.</p></body>
        </html>
        """
        response = FakeResponse(body=html, final_url="https://example.com/")

        with (
            mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo),
            mock.patch.object(ad_copy, "open_public_url", return_value=response) as opener,
        ):
            context = ad_copy.product_site_context(" https://example.com/ ")

        self.assertIn("Website title: Example Product", context)
        self.assertIn("Website description: A useful workflow tool", context)
        self.assertIn("Website summary:", context)
        opener.assert_called_once()

    def test_product_site_context_rejects_loopback_before_network(self) -> None:
        with mock.patch.object(ad_copy, "open_public_url") as opener:
            context = ad_copy.product_site_context("http://127.0.0.1:8789/api/bootstrap")

        self.assertEqual(context, "")
        opener.assert_not_called()

    def test_product_site_context_rejects_private_dns_before_network(self) -> None:
        with (
            mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo),
            mock.patch.object(ad_copy, "open_public_url") as opener,
        ):
            context = ad_copy.product_site_context("https://private.example/admin")

        self.assertEqual(context, "")
        opener.assert_not_called()

    def test_product_site_context_ignores_non_http_urls_before_network(self) -> None:
        for value in ("", "ftp://example.com/file", "file:///etc/passwd"):
            with self.subTest(value=value):
                with mock.patch.object(ad_copy, "open_public_url") as opener:
                    context = ad_copy.product_site_context(value)

                self.assertEqual(context, "")
                opener.assert_not_called()

    def test_product_site_context_ignores_non_html_responses(self) -> None:
        response = FakeResponse(
            body=b"\x89PNG\r\n",
            content_type="image/png",
            final_url="https://example.com/logo.png",
        )

        with (
            mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo),
            mock.patch.object(ad_copy, "open_public_url", return_value=response),
        ):
            context = ad_copy.product_site_context("https://example.com/logo.png")

        self.assertEqual(context, "")


if __name__ == "__main__":
    unittest.main()
