from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import tenor_client


class GiphyConfigurationTests(unittest.TestCase):
    def test_configured_environment_key_overrides_local_key_file(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            key_file = Path(directory) / "giphy_api_key.txt"
            key_file.write_text("local-fixture", encoding="utf-8")
            with (
                mock.patch.object(tenor_client, "GIPHY_API_KEY_FILE", key_file),
                mock.patch.dict(os.environ, {"GIPHY_API_KEY": "  env-fixture  "}),
            ):
                self.assertEqual(tenor_client._giphy_key(), "env-fixture")
            with (
                mock.patch.object(tenor_client, "GIPHY_API_KEY_FILE", key_file),
                mock.patch.dict(os.environ, {"GIPHY_API_KEY": ""}),
            ):
                self.assertEqual(tenor_client._giphy_key(), "local-fixture")

    def test_unconfigured_giphy_uses_tenor_without_a_giphy_request(self) -> None:
        with (
            tempfile.TemporaryDirectory() as directory,
            mock.patch.object(tenor_client, "GIPHY_API_KEY_FILE", Path(directory) / "missing"),
            mock.patch.dict(os.environ, {"GIPHY_API_KEY": ""}),
            mock.patch.object(tenor_client, "_tenor_key", return_value="tenor-fixture"),
            mock.patch.object(tenor_client, "_search_tenor", return_value=[{"title": "GIF"}]) as tenor,
            mock.patch.object(tenor_client.urllib.request, "urlopen") as urlopen,
        ):
            self.assertEqual(tenor_client.search_gifs("hello"), [{"title": "GIF"}])
        tenor.assert_called_once_with("hello", count=5)
        urlopen.assert_not_called()
