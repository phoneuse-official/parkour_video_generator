from __future__ import annotations

import socket
import unittest
from unittest import mock

from app import reference_video, url_safety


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


class ProductUrlSafetyTests(unittest.TestCase):
    def test_product_site_context_reads_public_html(self) -> None:
        html = b"""
        <html>
          <head>
            <title>ProjectX Product</title>
            <meta name="description" content="A useful reference workflow">
          </head>
          <body><script>ignore()</script><p>Make sharper soft ads.</p></body>
        </html>
        """
        response = FakeResponse(body=html, final_url="https://example.com/")

        with (
            mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo),
            mock.patch.object(reference_video, "open_public_url", return_value=response) as opener,
        ):
            context = reference_video._product_site_context({"productUrl": " https://example.com/ "})

        self.assertIn("Website title: ProjectX Product", context)
        self.assertIn("Website description: A useful reference workflow", context)
        self.assertIn("Website summary:", context)
        opener.assert_called_once()

    def test_product_site_context_rejects_loopback_before_network(self) -> None:
        with mock.patch.object(reference_video, "urlopen") as opener:
            context = reference_video._product_site_context(
                {"productUrl": "http://127.0.0.1:8790/api/bootstrap"}
            )

        self.assertEqual(context, "")
        opener.assert_not_called()

    def test_product_site_context_rejects_private_dns_before_network(self) -> None:
        with (
            mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo),
            mock.patch.object(reference_video, "urlopen") as opener,
        ):
            context = reference_video._product_site_context({"productUrl": "https://private.example/admin"})

        self.assertEqual(context, "")
        opener.assert_not_called()

    def test_product_site_context_ignores_non_http_urls_before_network(self) -> None:
        for value in ("", "ftp://example.com/file", "file:///etc/passwd"):
            with self.subTest(value=value):
                with mock.patch.object(reference_video, "urlopen") as opener:
                    context = reference_video._product_site_context({"productUrl": value})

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
            mock.patch.object(reference_video, "open_public_url", return_value=response),
        ):
            context = reference_video._product_site_context({"productUrl": "https://example.com/logo.png"})

        self.assertEqual(context, "")


if __name__ == "__main__":
    unittest.main()
