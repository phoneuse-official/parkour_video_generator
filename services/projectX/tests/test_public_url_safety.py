from __future__ import annotations

import socket
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

from fastapi.testclient import TestClient

from app import main as projectx_main
from app import remote_asset, url_safety


def fake_getaddrinfo(hostname: str, *args, **kwargs):
    addresses = {
        "example.com": "93.184.216.34",
        "www.example.com": "93.184.216.34",
        "private.example": "10.0.0.5",
    }
    address = addresses.get(str(hostname).lower())
    if not address:
        raise socket.gaierror("unknown host")
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 0))]


class PublicUrlSafetyTests(unittest.TestCase):
    def test_public_opener_connects_to_the_pinned_address(self) -> None:
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"pinned")

            def log_message(self, _format: str, *_args) -> None:
                return None

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            request = url_safety.urllib.request.Request(
                f"http://transport.example:{server.server_port}/asset"
            )
            with (
                mock.patch.object(url_safety, "validate_public_http_url", side_effect=lambda value: value),
                mock.patch.object(url_safety, "_pinned_addresses_for_url", return_value=("127.0.0.1",)),
            ):
                with url_safety.open_public_url(request, timeout=2) as response:
                    self.assertEqual(response.read(), b"pinned")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_allows_public_http_urls(self) -> None:
        with mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo):
            self.assertEqual(
                url_safety.validate_public_http_url("https://example.com/assets/photo.png"),
                "https://example.com/assets/photo.png",
            )

    def test_rejects_loopback_and_metadata_urls(self) -> None:
        blocked = [
            "http://localhost:8790/api/bootstrap",
            "http://127.0.0.1:8790/api/bootstrap",
            "http://[::1]:8790/api/bootstrap",
            "http://169.254.169.254/latest/meta-data/",
        ]
        for value in blocked:
            with self.subTest(value=value):
                with self.assertRaises(url_safety.PublicUrlError):
                    url_safety.validate_public_http_url(value)

    def test_rejects_hosts_that_resolve_to_private_addresses(self) -> None:
        with mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo):
            with self.assertRaises(url_safety.PublicUrlError):
                url_safety.validate_public_http_url("https://private.example/image.png")

    def test_discovered_image_urls_skip_private_candidates(self) -> None:
        html = """
        <html><head>
          <meta property="og:image" content="http://127.0.0.1/private.png">
          <meta name="twitter:image" content="https://example.com/public.png">
        </head></html>
        """

        with (
            mock.patch.object(url_safety.socket, "getaddrinfo", side_effect=fake_getaddrinfo),
            mock.patch.object(remote_asset, "_fetch_text", return_value=html),
        ):
            self.assertEqual(
                remote_asset.discover_remote_image_url(url="https://example.com/page", timeout=1),
                "https://example.com/public.png",
            )

    def test_import_url_rejects_local_gif_before_tenor_download(self) -> None:
        client = TestClient(projectx_main.app, client=("127.0.0.1", 50000))

        with mock.patch.object(projectx_main, "download_tenor_asset") as download_tenor:
            response = client.post(
                "/api/assets/import-url",
                json={"url": "http://127.0.0.1/private.gif", "mode": "clip"},
            )

        self.assertEqual(response.status_code, 400)
        self.assertIn("public internet host", response.json()["error"])
        download_tenor.assert_not_called()

    def test_page_capture_rejects_local_urls_before_browser_capture(self) -> None:
        client = TestClient(projectx_main.app, client=("127.0.0.1", 50000))

        with mock.patch.object(projectx_main, "capture_page_screenshot") as capture:
            response = client.post(
                "/api/page/capture",
                json={"url": "http://127.0.0.1:8790/api/bootstrap", "device": "desktop"},
            )

        self.assertEqual(response.status_code, 400)
        self.assertIn("public internet host", response.json()["error"])
        capture.assert_not_called()


if __name__ == "__main__":
    unittest.main()
