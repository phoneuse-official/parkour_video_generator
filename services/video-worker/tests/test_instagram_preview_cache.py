from __future__ import annotations

import concurrent.futures
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import intake  # noqa: E402


VALID_MP4 = b"\x00\x00\x00\x18ftypisom" + (b"\x00" * 4096)


class FakeResponse:
    def __init__(
        self,
        body: bytes,
        *,
        content_length: int | None = None,
        final_url: str = "https://scontent.example.cdninstagram.com/video.mp4",
        chunk_delay: float = 0.0,
    ) -> None:
        self.body = body
        self.offset = 0
        self.final_url = final_url
        self.chunk_delay = chunk_delay
        self.headers = {
            "Content-Type": "video/mp4",
            "Content-Length": str(len(body) if content_length is None else content_length),
        }

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, size: int = -1) -> bytes:
        if self.chunk_delay:
            time.sleep(self.chunk_delay)
        if self.offset >= len(self.body):
            return b""
        end = len(self.body) if size < 0 else min(len(self.body), self.offset + size)
        chunk = self.body[self.offset:end]
        self.offset = end
        return chunk

    def geturl(self) -> str:
        return self.final_url


class InstagramPreviewCacheTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.preview_dir = Path(self.temp_dir.name) / "previews"
        self.patches = [
            mock.patch.object(intake, "PREVIEWS_DIR", self.preview_dir),
            mock.patch.object(intake, "INSTAGRAM_PREVIEW_MAX_BYTES", 1024 * 1024),
            mock.patch.object(intake, "INSTAGRAM_PREVIEW_DAILY_FILL_BYTES", 8 * 1024 * 1024),
            mock.patch.object(intake, "INSTAGRAM_PREVIEW_MIN_FREE_BYTES", 0),
            mock.patch.object(intake, "INSTAGRAM_PREVIEW_DOWNLOAD_TIMEOUT_SEC", 10),
            mock.patch.object(intake, "_PREVIEW_DOWNLOAD_SLOTS", threading.BoundedSemaphore(2)),
            mock.patch.object(intake, "_PREVIEW_PENDING_BYTES", 0),
            mock.patch.object(intake, "_instagram_media_url", side_effect=lambda value: value),
        ]
        for patcher in self.patches:
            patcher.start()

    def tearDown(self) -> None:
        for patcher in reversed(self.patches):
            patcher.stop()
        self.temp_dir.cleanup()

    def test_streams_atomically_and_reuses_the_cached_file(self) -> None:
        response = FakeResponse(VALID_MP4)
        with (
            mock.patch.object(intake, "resolve_instagram_preview_url", return_value=response.final_url) as resolve,
            mock.patch.object(intake, "open_public_url", return_value=response) as opener,
        ):
            first = intake.ensure_instagram_preview_file("REEL_123")
            second = intake.ensure_instagram_preview_file("REEL_123")

        self.assertEqual(first, second)
        self.assertEqual(first.read_bytes(), VALID_MP4)
        self.assertEqual(resolve.call_count, 1)
        self.assertEqual(opener.call_count, 1)
        self.assertEqual(list(self.preview_dir.glob("*.part")), [])

    def test_rejects_invalid_shortcodes_before_network_or_disk(self) -> None:
        with mock.patch.object(intake, "resolve_instagram_preview_url") as resolve:
            with self.assertRaises(intake.InstagramPreviewError):
                intake.ensure_instagram_preview_file("../escape")

        resolve.assert_not_called()
        self.assertFalse(self.preview_dir.exists())

    def test_rejects_oversized_content_without_publishing_a_partial_file(self) -> None:
        response = FakeResponse(VALID_MP4, content_length=2 * 1024 * 1024)
        with (
            mock.patch.object(intake, "resolve_instagram_preview_url", return_value=response.final_url),
            mock.patch.object(intake, "open_public_url", return_value=response),
        ):
            with self.assertRaises(intake.InstagramPreviewError):
                intake.ensure_instagram_preview_file("REEL_456")

        self.assertFalse((self.preview_dir / "REEL_456.mp4").exists())
        self.assertEqual(list(self.preview_dir.glob("*.part")), [])

    def test_rejects_non_mp4_payload_without_publishing_it(self) -> None:
        response = FakeResponse(b"<html>not a video</html>" + (b"x" * 2048))
        with (
            mock.patch.object(intake, "resolve_instagram_preview_url", return_value=response.final_url),
            mock.patch.object(intake, "open_public_url", return_value=response),
        ):
            with self.assertRaises(intake.InstagramPreviewError):
                intake.ensure_instagram_preview_file("REEL_789")

        self.assertFalse((self.preview_dir / "REEL_789.mp4").exists())
        self.assertEqual(list(self.preview_dir.glob("*.part")), [])

    def test_replaces_a_legacy_partial_cache_file(self) -> None:
        self.preview_dir.mkdir(parents=True, exist_ok=True)
        target = self.preview_dir / "REEL_OLD.mp4"
        target.write_bytes(b"partial")
        response = FakeResponse(VALID_MP4)
        with (
            mock.patch.object(intake, "resolve_instagram_preview_url", return_value=response.final_url),
            mock.patch.object(intake, "open_public_url", return_value=response),
        ):
            result = intake.ensure_instagram_preview_file("REEL_OLD")

        self.assertEqual(result.read_bytes(), VALID_MP4)

    def test_concurrent_requests_fill_a_shortcode_only_once(self) -> None:
        calls = 0
        calls_lock = threading.Lock()
        download_started = threading.Event()
        release_download = threading.Event()

        class BlockingResponse(FakeResponse):
            def read(self, size: int = -1) -> bytes:
                if self.offset == 0:
                    download_started.set()
                    if not release_download.wait(timeout=2):
                        raise TimeoutError("test did not release preview download")
                return super().read(size)

        def open_preview(*_args, **_kwargs):
            nonlocal calls
            with calls_lock:
                calls += 1
            return BlockingResponse(VALID_MP4)

        def contend(_index: int) -> str:
            try:
                intake.ensure_instagram_preview_file("REEL_ABC", wait_for_cache=False)
            except intake.InstagramPreviewBusyError:
                return "busy"
            return "unexpected"

        with (
            mock.patch.object(
                intake,
                "resolve_instagram_preview_url",
                return_value="https://scontent.example.cdninstagram.com/video.mp4",
            ),
            mock.patch.object(intake, "open_public_url", side_effect=open_preview),
            concurrent.futures.ThreadPoolExecutor(max_workers=41) as executor,
        ):
            active = executor.submit(
                intake.ensure_instagram_preview_file,
                "REEL_ABC",
                wait_for_cache=False,
            )
            self.assertTrue(download_started.wait(timeout=1))
            started_at = time.monotonic()
            contenders = list(executor.map(contend, range(40)))
            elapsed = time.monotonic() - started_at
            release_download.set()
            result = active.result(timeout=2)

        self.assertEqual(contenders, ["busy"] * 40)
        self.assertLess(elapsed, 1.0)
        self.assertEqual(calls, 1)
        self.assertEqual(result.read_bytes(), VALID_MP4)

    def test_full_download_slots_fail_fast_before_resolving_media(self) -> None:
        slots = threading.BoundedSemaphore(1)
        slots.acquire()
        try:
            with (
                mock.patch.object(intake, "_PREVIEW_DOWNLOAD_SLOTS", slots),
                mock.patch.object(intake, "resolve_instagram_preview_url") as resolve,
                self.assertRaises(intake.InstagramPreviewBusyError),
            ):
                intake.ensure_instagram_preview_file("REEL_SLOT", wait_for_cache=False)
        finally:
            slots.release()

        resolve.assert_not_called()

    def test_trusted_worker_waits_for_an_active_preview_and_reuses_it(self) -> None:
        download_started = threading.Event()
        release_download = threading.Event()
        calls = 0

        class BlockingResponse(FakeResponse):
            def read(self, size: int = -1) -> bytes:
                if self.offset == 0:
                    download_started.set()
                    if not release_download.wait(timeout=2):
                        raise TimeoutError("test did not release preview download")
                return super().read(size)

        def open_preview(*_args, **_kwargs):
            nonlocal calls
            calls += 1
            return BlockingResponse(VALID_MP4)

        with (
            mock.patch.object(
                intake,
                "resolve_instagram_preview_url",
                return_value="https://scontent.example.cdninstagram.com/video.mp4",
            ),
            mock.patch.object(intake, "open_public_url", side_effect=open_preview),
            concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor,
        ):
            preview = executor.submit(
                intake.ensure_instagram_preview_file,
                "REEL_JOB",
                wait_for_cache=False,
            )
            self.assertTrue(download_started.wait(timeout=1))
            worker = executor.submit(intake.ensure_instagram_preview_file, "REEL_JOB")
            time.sleep(0.05)
            self.assertFalse(worker.done())
            release_download.set()
            preview_path = preview.result(timeout=2)
            worker_path = worker.result(timeout=2)

        self.assertEqual(preview_path, worker_path)
        self.assertEqual(calls, 1)

    def test_daily_fill_budget_fails_closed(self) -> None:
        self.preview_dir.mkdir(parents=True, exist_ok=True)
        with (
            mock.patch.object(intake, "_preview_bytes_created_today", return_value=8 * 1024 * 1024),
            self.assertRaises(intake.InstagramPreviewError),
        ):
            intake._reserve_preview_budget(1)


if __name__ == "__main__":
    unittest.main()
