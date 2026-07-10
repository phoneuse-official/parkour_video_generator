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

from app import main as worker_main


class VideoWorkerAccessTests(unittest.TestCase):
    def test_local_health_and_local_cors_origin_are_allowed(self) -> None:
        client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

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
        client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

        response = client.options(
            "/api/health",
            headers={
                "Origin": "https://evil.example",
                "Access-Control-Request-Method": "GET",
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertIsNone(response.headers.get("access-control-allow-origin"))

    def test_remote_core_api_is_denied_without_token(self) -> None:
        client = TestClient(worker_main.app, client=("203.0.113.10", 50000))

        with mock.patch.dict(os.environ, {"CODEX_REMOTE_WORKER_TOKEN": ""}):
            response = client.post("/api/jobs")

        self.assertEqual(response.status_code, 403)
        self.assertIn("limited to localhost", response.json()["detail"])

    def test_remote_core_api_is_denied_even_with_worker_token(self) -> None:
        client = TestClient(worker_main.app, client=("203.0.113.10", 50000))

        with mock.patch.dict(os.environ, {"CODEX_REMOTE_WORKER_TOKEN": "worker-secret"}):
            response = client.get("/api/bootstrap", headers={"X-Worker-Token": "worker-secret"})

        self.assertEqual(response.status_code, 403)
        self.assertIn("limited to localhost", response.json()["detail"])

    def test_remote_worker_api_accepts_valid_worker_token(self) -> None:
        client = TestClient(worker_main.app, client=("203.0.113.10", 50000))

        with tempfile.TemporaryDirectory() as tmp_dir:
            runtime_dir = Path(tmp_dir) / "runtime"
            runtime_dir.mkdir(parents=True)
            with (
                mock.patch.object(worker_main, "RUNTIME_DIR", runtime_dir),
                mock.patch.dict(os.environ, {"CODEX_REMOTE_WORKER_TOKEN": "worker-secret"}),
            ):
                response = client.post(
                    "/api/worker/heartbeat",
                    headers={"X-Worker-Token": "worker-secret"},
                    json={
                        "workerId": "win-01",
                        "hostname": "windows-render",
                        "version": "test",
                        "capacity": 1,
                    },
                )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["ok"], True)

    def test_remote_worker_api_rejects_wrong_token(self) -> None:
        client = TestClient(worker_main.app, client=("203.0.113.10", 50000))

        with mock.patch.dict(os.environ, {"CODEX_REMOTE_WORKER_TOKEN": "worker-secret"}):
            response = client.post(
                "/api/worker/heartbeat",
                headers={"X-Worker-Token": "wrong-secret"},
                json={"workerId": "win-01"},
            )

        self.assertEqual(response.status_code, 403)
        self.assertIn("requires a valid token", response.json()["detail"])

    def test_loopback_host_variants_are_allowed_without_token_in_local_development(self) -> None:
        with mock.patch.dict(
            os.environ,
            {"CODEX_REMOTE_WORKER_TOKEN": "", "WORKER_PROXY_TOKEN": ""},
        ):
            for host in ("localhost", "127.0.0.1", "127.3.4.5", "::1", "[::1]"):
                with self.subTest(host=host):
                    denial = worker_main._video_worker_access_denial_reason(
                        "/api/jobs", host, None, None
                    )
                    self.assertIsNone(denial)

    def test_configured_web_proxy_token_is_required_even_from_loopback(self) -> None:
        with mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": "proxy-secret"}):
            denial = worker_main._video_worker_access_denial_reason(
                "/api/jobs", "127.0.0.1", None, None
            )
            allowed = worker_main._video_worker_access_denial_reason(
                "/api/jobs", "127.0.0.1", None, "proxy-secret"
            )

        self.assertIn("valid proxy token", denial or "")
        self.assertIsNone(allowed)

    def test_health_remains_available_when_web_proxy_token_is_configured(self) -> None:
        with mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": "proxy-secret"}):
            denial = worker_main._video_worker_access_denial_reason(
                "/api/health", "203.0.113.10", None, None
            )

        self.assertIsNone(denial)


if __name__ == "__main__":
    unittest.main()
