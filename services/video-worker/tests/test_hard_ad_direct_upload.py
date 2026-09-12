from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import db as worker_db  # noqa: E402
from app import hard_ads  # noqa: E402
from app import main as worker_main  # noqa: E402


SECRET = "hard-ad-upload-test-secret-that-is-long-enough"
APP_ORIGIN = "https://app.example"
VPS_ORIGIN = "https://video.example"
DIRECT_PATH = "/api/direct-upload/hard-ad"
SOURCE_DIRECT_PATH = "/api/direct-upload/source"


def _base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _ticket(body: bytes, *, jti: str = "a" * 32, origin: str = APP_ORIGIN, **overrides) -> str:
    claims = {
        "v": 1,
        "scope": "hard-ad-upload",
        "exp": int(time.time()) + 300,
        "jti": jti,
        "origin": origin,
        "aud": VPS_ORIGIN,
        "fileName": "cta.mp4",
        "contentType": "video/mp4",
        "fileBytes": len(body),
        "label": "CTA",
        "brand": "Brand",
        "variant": "v1",
        **overrides,
    }
    payload = _base64url(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
    signature = _base64url(hmac.new(SECRET.encode("utf-8"), payload.encode("ascii"), hashlib.sha256).digest())
    return f"{payload}.{signature}"


def _env():
    return mock.patch.dict(
        os.environ,
        {
            "HARD_AD_UPLOAD_TICKET_SECRET": SECRET,
            "HARD_AD_UPLOAD_ALLOWED_ORIGINS": APP_ORIGIN,
            # These tests exercise ticket and streaming behavior, not the
            # production VPS reserve policy. Keep them independent of the
            # developer machine's current free disk space.
            "HARD_AD_UPLOAD_MIN_FREE_DISK_BYTES": "0",
            "NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE": VPS_ORIGIN,
        },
    )


class HardAdDirectUploadTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(worker_main.app, client=("127.0.0.1", 50000))

    def test_preflight_reflects_only_the_configured_origin(self) -> None:
        with _env():
            allowed = self.client.options(
                DIRECT_PATH,
                headers={
                    "Origin": APP_ORIGIN,
                    "Access-Control-Request-Method": "PUT",
                    "Access-Control-Request-Headers": "authorization,content-type",
                },
            )
            denied = self.client.options(
                DIRECT_PATH,
                headers={
                    "Origin": "https://attacker.example",
                    "Access-Control-Request-Method": "PUT",
                    "Access-Control-Request-Headers": "authorization,content-type",
                },
            )

        self.assertEqual(allowed.status_code, 204)
        self.assertEqual(allowed.headers.get("access-control-allow-origin"), APP_ORIGIN)
        self.assertEqual(allowed.headers.get("access-control-allow-methods"), "PUT, OPTIONS")
        self.assertEqual(denied.status_code, 403)
        self.assertIsNone(denied.headers.get("access-control-allow-origin"))

    def test_valid_ticket_streams_raw_bytes_and_creates_the_hard_ad(self) -> None:
        body = b"raw-hard-ad-video"
        metadata = {
            "durationSec": 4.0,
            "width": 1080,
            "height": 1920,
            "size": len(body),
            "hasAudio": True,
        }
        with tempfile.TemporaryDirectory() as tmp_dir:
            ads_dir = Path(tmp_dir) / "hard_ads"
            index = ads_dir / "hard_ads.json"
            with (
                _env(),
                mock.patch.object(worker_main, "HARD_ADS_DIR", ads_dir),
                mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir),
                mock.patch.object(hard_ads, "HARD_ADS_INDEX", index),
                mock.patch.object(hard_ads, "probe_video", return_value=metadata),
                mock.patch.object(worker_main, "claim_direct_upload_ticket", return_value=True) as claim,
            ):
                response = self.client.put(
                    DIRECT_PATH,
                    content=body,
                    headers={
                        "Origin": APP_ORIGIN,
                        "Authorization": f"Bearer {_ticket(body)}",
                        "Content-Type": "video/mp4",
                    },
                )

            files = [path for path in ads_dir.iterdir() if path.name != "hard_ads.json"]
            saved_names = [path.name for path in files]
            saved_bytes = [path.read_bytes() for path in files]

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers.get("access-control-allow-origin"), APP_ORIGIN)
        self.assertEqual(response.json()["hardAd"]["label"], "CTA")
        self.assertEqual(len(saved_names), 1)
        self.assertEqual(saved_bytes, [body])
        self.assertFalse(any(name.endswith(".part") for name in saved_names))
        claim.assert_called_once()

    def test_ticket_is_claimed_before_body_processing_and_replay_returns_409(self) -> None:
        body = b"raw-video"
        created = {
            "id": "ad_once",
            "label": "CTA",
            "filename": "ad_once.mp4",
            "enabled": True,
        }
        with tempfile.TemporaryDirectory() as tmp_dir:
            ads_dir = Path(tmp_dir)
            with (
                _env(),
                mock.patch.object(worker_main, "HARD_ADS_DIR", ads_dir),
                mock.patch.object(worker_main, "claim_direct_upload_ticket", side_effect=[True, False]),
                mock.patch.object(worker_main, "create_hard_ad_from_upload", return_value=created) as create,
                mock.patch.object(worker_main, "list_hard_ads", return_value=[created]),
            ):
                headers = {
                    "Origin": APP_ORIGIN,
                    "Authorization": f"Bearer {_ticket(body)}",
                    "Content-Type": "video/mp4",
                }
                first = self.client.put(DIRECT_PATH, content=body, headers=headers)
                replay = self.client.put(DIRECT_PATH, content=body, headers=headers)

        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(replay.status_code, 409, replay.text)
        self.assertIn("already been used", replay.json()["error"])
        self.assertEqual(replay.headers.get("access-control-allow-origin"), APP_ORIGIN)
        create.assert_called_once()

    def test_invalid_signature_is_rejected_before_claim_or_disk_write(self) -> None:
        body = b"raw-video"
        token = _ticket(body)
        token = f"{token[:-1]}{'a' if token[-1] != 'a' else 'b'}"
        with tempfile.TemporaryDirectory() as tmp_dir:
            ads_dir = Path(tmp_dir)
            with (
                _env(),
                mock.patch.object(worker_main, "HARD_ADS_DIR", ads_dir),
                mock.patch.object(worker_main, "claim_direct_upload_ticket") as claim,
            ):
                response = self.client.put(
                    DIRECT_PATH,
                    content=body,
                    headers={
                        "Origin": APP_ORIGIN,
                        "Authorization": f"Bearer {token}",
                        "Content-Type": "video/mp4",
                    },
                )

            files = list(ads_dir.iterdir())

        self.assertEqual(response.status_code, 401)
        self.assertEqual(files, [])
        claim.assert_not_called()

    def test_content_length_mismatch_is_rejected_before_claim(self) -> None:
        body = b"raw-video"
        with _env(), mock.patch.object(worker_main, "claim_direct_upload_ticket") as claim:
            response = self.client.put(
                DIRECT_PATH,
                content=body,
                headers={
                    "Origin": APP_ORIGIN,
                    "Authorization": f"Bearer {_ticket(body, fileBytes=len(body) + 1)}",
                    "Content-Type": "video/mp4",
                },
            )

        self.assertEqual(response.status_code, 401)
        self.assertIn("Content-Length", response.json()["error"])
        claim.assert_not_called()

    def test_invalid_video_removes_the_staged_part(self) -> None:
        body = b"not-a-video"
        with tempfile.TemporaryDirectory() as tmp_dir:
            ads_dir = Path(tmp_dir)
            with (
                _env(),
                mock.patch.object(worker_main, "HARD_ADS_DIR", ads_dir),
                mock.patch.object(worker_main, "claim_direct_upload_ticket", return_value=True),
                mock.patch.object(
                    worker_main,
                    "create_hard_ad_from_upload",
                    side_effect=ValueError("Upload a valid hard ad video."),
                ),
            ):
                response = self.client.put(
                    DIRECT_PATH,
                    content=body,
                    headers={
                        "Origin": APP_ORIGIN,
                        "Authorization": f"Bearer {_ticket(body)}",
                        "Content-Type": "video/mp4",
                    },
                )
            files = list(ads_dir.iterdir())

        self.assertEqual(response.status_code, 400)
        self.assertEqual(files, [])

    def test_legacy_multipart_upload_is_gone_even_with_a_valid_proxy_token(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            ads_dir = Path(tmp_dir)
            with (
                mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": "proxy-test-token"}),
                mock.patch.object(worker_main, "HARD_ADS_DIR", ads_dir),
                mock.patch.object(worker_main, "create_hard_ad_from_upload") as create,
            ):
                response = self.client.post(
                    "/api/hard-ads/upload",
                    headers={"X-ParkourForge-Worker-Proxy-Token": "proxy-test-token"},
                    files={"file": ("small.mp4", b"small-video", "video/mp4")},
                    data={"label": "Legacy bypass"},
                )

            files = list(ads_dir.iterdir())

        self.assertEqual(response.status_code, 410)
        payload = response.json()
        self.assertIn("direct-upload ticket", str(payload.get("detail") or payload.get("error")))
        self.assertEqual(files, [])
        create.assert_not_called()

    def test_source_ticket_streams_a_large_source_without_multipart(self) -> None:
        body = b"raw-source-video"
        token = _ticket(
            body,
            scope="source-upload",
            fileName="source.mp4",
            label=None,
            brand=None,
            variant=None,
        )
        with tempfile.TemporaryDirectory() as tmp_dir:
            uploads_dir = Path(tmp_dir)
            with (
                _env(),
                mock.patch.dict(os.environ, {"SOURCE_UPLOAD_MIN_FREE_DISK_BYTES": "0"}),
                mock.patch.object(worker_main, "UPLOADS_DIR", uploads_dir),
                mock.patch.object(worker_main, "claim_direct_upload_ticket", return_value=True) as claim,
                mock.patch.object(worker_main, "ffprobe_duration", return_value=12.4),
            ):
                response = self.client.put(
                    SOURCE_DIRECT_PATH,
                    content=body,
                    headers={
                        "Origin": APP_ORIGIN,
                        "Authorization": f"Bearer {token}",
                        "Content-Type": "video/mp4",
                    },
                )
            saved_bytes = [
                path.read_bytes()
                for path in uploads_dir.iterdir()
                if not path.name.endswith(".part")
            ]

        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertEqual(payload["inputType"], "upload")
        self.assertEqual(payload["sourceVideos"][0]["durationLabel"], "00:12")
        self.assertEqual(saved_bytes, [body])
        claim.assert_called_once_with(
            "a" * 32,
            "source-upload",
            mock.ANY,
            now_epoch=mock.ANY,
            file_bytes=len(body),
        )


class DirectUploadTicketClaimTests(unittest.TestCase):
    def test_sqlite_claim_is_atomic_and_single_use(self) -> None:
        now = int(time.time())
        with tempfile.TemporaryDirectory() as tmp_dir:
            runtime_dir = Path(tmp_dir)
            db_path = runtime_dir / "worker.sqlite"
            with (
                mock.patch.object(worker_db, "RUNTIME_DIR", runtime_dir),
                mock.patch.object(worker_db, "DB_PATH", db_path),
            ):
                worker_db.init_db()
                first = worker_db.claim_direct_upload_ticket("b" * 32, "hard-ad-upload", now + 300, now_epoch=now)
                replay = worker_db.claim_direct_upload_ticket("b" * 32, "hard-ad-upload", now + 300, now_epoch=now)

        self.assertTrue(first)
        self.assertFalse(replay)

    def test_sqlite_daily_quota_bounds_open_access_upload_abuse(self) -> None:
        now = int(time.time())
        with tempfile.TemporaryDirectory() as tmp_dir:
            runtime_dir = Path(tmp_dir)
            db_path = runtime_dir / "worker.sqlite"
            with (
                mock.patch.object(worker_db, "RUNTIME_DIR", runtime_dir),
                mock.patch.object(worker_db, "DB_PATH", db_path),
                mock.patch.dict(
                    os.environ,
                    {
                        "HARD_AD_UPLOAD_MAX_DAILY_ATTEMPTS": "2",
                        "HARD_AD_UPLOAD_MAX_DAILY_BYTES": "100",
                    },
                ),
            ):
                worker_db.init_db()
                self.assertTrue(
                    worker_db.claim_direct_upload_ticket(
                        "c" * 32,
                        "hard-ad-upload",
                        now + 300,
                        now_epoch=now,
                        file_bytes=60,
                    )
                )
                with self.assertRaises(worker_db.DirectUploadQuotaError):
                    worker_db.claim_direct_upload_ticket(
                        "d" * 32,
                        "hard-ad-upload",
                        now + 300,
                        now_epoch=now,
                        file_bytes=60,
                    )

    def test_source_uploads_have_an_independent_daily_quota(self) -> None:
        now = int(time.time())
        with tempfile.TemporaryDirectory() as tmp_dir:
            runtime_dir = Path(tmp_dir)
            db_path = runtime_dir / "worker.sqlite"
            with (
                mock.patch.object(worker_db, "RUNTIME_DIR", runtime_dir),
                mock.patch.object(worker_db, "DB_PATH", db_path),
                mock.patch.dict(
                    os.environ,
                    {
                        "HARD_AD_UPLOAD_MAX_DAILY_ATTEMPTS": "1",
                        "SOURCE_UPLOAD_MAX_DAILY_ATTEMPTS": "1",
                    },
                ),
            ):
                worker_db.init_db()
                self.assertTrue(
                    worker_db.claim_direct_upload_ticket(
                        "e" * 32, "hard-ad-upload", now + 300, now_epoch=now
                    )
                )
                self.assertTrue(
                    worker_db.claim_direct_upload_ticket(
                        "f" * 32, "source-upload", now + 300, now_epoch=now
                    )
                )
                with self.assertRaises(worker_db.DirectUploadQuotaError):
                    worker_db.claim_direct_upload_ticket(
                        "0" * 32, "source-upload", now + 300, now_epoch=now
                    )


if __name__ == "__main__":
    unittest.main()
