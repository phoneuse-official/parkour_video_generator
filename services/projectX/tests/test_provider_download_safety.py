from __future__ import annotations

import unittest
from unittest import mock

from app import comfly_client, vectorengine_client
from app import url_safety
from app.url_safety import PublicUrlError


class _Headers:
    def __init__(self, values: dict[str, str]):
        self.values = {key.lower(): value for key, value in values.items()}

    def get(self, name: str, default: str = "") -> str:
        return self.values.get(name.lower(), default)


class _Response:
    def __init__(self, *, content_length: int):
        self.headers = _Headers({"Content-Length": str(content_length), "Content-Type": "video/mp4"})

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None

    def geturl(self):
        return "https://cdn.example/video.mp4"

    def read(self, _size=-1):
        return b""


class ProviderDownloadSafetyTests(unittest.TestCase):
    def test_declared_oversized_provider_response_is_rejected_before_reading(self) -> None:
        response = _Response(content_length=101)
        with (
            mock.patch.object(url_safety, "validate_public_http_url", side_effect=lambda value: value),
            mock.patch.object(url_safety, "open_public_url", return_value=response),
            self.assertRaisesRegex(PublicUrlError, "larger than"),
        ):
            url_safety.download_public_bytes(
                "https://cdn.example/video.mp4",
                timeout=1,
                max_bytes=100,
            )
    def test_vector_video_uses_bounded_public_downloader(self) -> None:
        with mock.patch.object(vectorengine_client, "download_public_bytes", return_value=b"video") as download:
            body, url = vectorengine_client.extract_video_bytes({"data": [{"url": "https://cdn.example/video.mp4"}]})
        self.assertEqual(body, b"video")
        self.assertEqual(url, "https://cdn.example/video.mp4")
        self.assertEqual(download.call_args.kwargs["max_bytes"], vectorengine_client.MAX_GENERATED_VIDEO_BYTES)

    def test_comfly_rejects_an_unsafe_generated_url(self) -> None:
        with mock.patch.object(
            comfly_client,
            "download_public_bytes",
            side_effect=PublicUrlError("URL must point to a public internet host."),
        ):
            with self.assertRaisesRegex(comfly_client.ComflyError, "was rejected"):
                comfly_client.extract_image_bytes({"data": [{"url": "http://127.0.0.1/secret"}]})


if __name__ == "__main__":
    unittest.main()
