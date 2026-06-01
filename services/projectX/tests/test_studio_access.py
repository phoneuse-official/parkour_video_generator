from __future__ import annotations

import os
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from app import main as projectx_main


class StudioAccessTests(unittest.TestCase):
    def test_local_health_and_local_cors_origin_are_allowed(self) -> None:
        client = TestClient(projectx_main.app, client=("127.0.0.1", 50000))

        health = client.get("/api/health")
        self.assertEqual(health.status_code, 200)

        preflight = client.options(
            "/api/health",
            headers={
                "Origin": "http://localhost:3000",
                "Access-Control-Request-Method": "GET",
            },
        )

        self.assertEqual(preflight.status_code, 200)
        self.assertEqual(preflight.headers.get("access-control-allow-origin"), "http://localhost:3000")

    def test_remote_cors_origin_is_not_allowed(self) -> None:
        client = TestClient(projectx_main.app, client=("127.0.0.1", 50000))

        response = client.options(
            "/api/health",
            headers={
                "Origin": "https://evil.example",
                "Access-Control-Request-Method": "GET",
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertIsNone(response.headers.get("access-control-allow-origin"))

    def test_remote_client_without_token_is_denied(self) -> None:
        client = TestClient(projectx_main.app, client=("203.0.113.10", 50000))

        with mock.patch.dict(os.environ, {"PROJECTX_API_TOKEN": "", "STUDIO_WORKER_TOKEN": ""}):
            response = client.get("/api/health")

        self.assertEqual(response.status_code, 403)
        self.assertIn("Remote Studio worker access is disabled", response.json()["detail"])

    def test_remote_client_with_configured_token_is_allowed(self) -> None:
        client = TestClient(projectx_main.app, client=("203.0.113.10", 50000))

        with mock.patch.dict(os.environ, {"PROJECTX_API_TOKEN": "secret-token", "STUDIO_WORKER_TOKEN": ""}):
            response = client.get("/api/health", headers={"X-ProjectX-Token": "secret-token"})

        self.assertEqual(response.status_code, 200)

    def test_remote_client_with_wrong_token_is_denied(self) -> None:
        client = TestClient(projectx_main.app, client=("203.0.113.10", 50000))

        with mock.patch.dict(os.environ, {"PROJECTX_API_TOKEN": "secret-token", "STUDIO_WORKER_TOKEN": ""}):
            response = client.get("/api/health", headers={"Authorization": "Bearer wrong-token"})

        self.assertEqual(response.status_code, 403)
        self.assertIn("requires a valid token", response.json()["detail"])

    def test_loopback_host_variants_are_allowed_without_token(self) -> None:
        with mock.patch.dict(os.environ, {"PROJECTX_API_TOKEN": "", "STUDIO_WORKER_TOKEN": ""}):
            for host in ("localhost", "127.0.0.1", "127.3.4.5", "::1", "[::1]"):
                with self.subTest(host=host):
                    denial = projectx_main._studio_access_denial_reason(host, None, None)
                    self.assertIsNone(denial)


if __name__ == "__main__":
    unittest.main()
