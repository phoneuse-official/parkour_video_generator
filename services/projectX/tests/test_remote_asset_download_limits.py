from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import remote_asset


class _Headers:
    def __init__(self, values: dict[str, str]) -> None:
        self._values = {key.lower(): value for key, value in values.items()}

    def get(self, name: str, default: str | None = None) -> str | None:
        return self._values.get(name.lower(), default)


class _FakeResponse:
    def __init__(
        self,
        body: bytes,
        *,
        content_type: str = "image/png",
        content_length: int | None = None,
        url: str = "https://example.com/image.png",
    ) -> None:
        self._body = body
        self._offset = 0
        headers = {"Content-Type": content_type}
        if content_length is not None:
            headers["Content-Length"] = str(content_length)
        self.headers = _Headers(headers)
        self._url = url

    def __enter__(self):
        return self

    def __exit__(self, *_args) -> None:
        return None

    def geturl(self) -> str:
        return self._url

    def read(self, size: int = -1) -> bytes:
        if size is None or size < 0:
            size = len(self._body) - self._offset
        chunk = self._body[self._offset : self._offset + size]
        self._offset += len(chunk)
        return chunk


class RemoteAssetDownloadLimitTests(unittest.TestCase):
    def _run_with_upload_dir(self, tmp_dir: str, response: _FakeResponse):
        with (
            mock.patch.object(remote_asset, "UPLOADS_DIR", Path(tmp_dir)),
            mock.patch.object(remote_asset, "validate_public_http_url", side_effect=lambda value: value),
            mock.patch.object(remote_asset, "open_public_url", return_value=response),
        ):
            return remote_asset.download_remote_asset(url="https://example.com/image.png", timeout=1)

    def test_valid_image_download_streams_to_uploads_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            result = self._run_with_upload_dir(
                tmp_dir,
                _FakeResponse(b"image-bytes", content_length=len(b"image-bytes")),
            )

            self.assertEqual(result["mediaType"], "image/png")
            self.assertEqual(result["size"], len(b"image-bytes"))
            self.assertEqual((Path(tmp_dir) / str(result["filename"])).read_bytes(), b"image-bytes")

    def test_declared_oversized_asset_is_rejected_before_file_write(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                mock.patch.object(remote_asset, "MAX_REMOTE_ASSET_BYTES", 4, create=True),
                self.assertRaises(remote_asset.RemoteAssetError),
            ):
                self._run_with_upload_dir(
                    tmp_dir,
                    _FakeResponse(b"tiny", content_length=5),
                )

            self.assertEqual(list(Path(tmp_dir).iterdir()), [])

    def test_streaming_oversized_asset_is_rejected_and_partial_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with (
                mock.patch.object(remote_asset, "MAX_REMOTE_ASSET_BYTES", 4, create=True),
                mock.patch.object(remote_asset, "REMOTE_ASSET_CHUNK_BYTES", 3, create=True),
                self.assertRaises(remote_asset.RemoteAssetError),
            ):
                self._run_with_upload_dir(
                    tmp_dir,
                    _FakeResponse(b"12345", content_length=None),
                )

            self.assertEqual(list(Path(tmp_dir).iterdir()), [])

    def test_empty_remote_asset_is_rejected_and_file_removed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            with self.assertRaises(remote_asset.RemoteAssetError):
                self._run_with_upload_dir(
                    tmp_dir,
                    _FakeResponse(b"", content_length=0),
                )

            self.assertEqual(list(Path(tmp_dir).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
