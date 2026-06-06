from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import video_case_loop  # noqa: E402


class FakeResponse:
    def __enter__(self) -> "FakeResponse":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def read(self) -> bytes:
        return json.dumps({"choices": [{"message": {"content": "OK"}}]}).encode("utf-8")


class VectorEngineRouteTests(unittest.TestCase):
    def test_openai_vectorengine_route_prefers_requested_model(self) -> None:
        requests: list[object] = []

        def fake_urlopen(request: object, timeout: int = 60) -> FakeResponse:
            requests.append(request)
            return FakeResponse()

        with (
            mock.patch.dict(
                os.environ,
                {
                    "OPENAI_BASE_URL": "https://vectorengine.ai/v1",
                    "OPENAI_API_KEY": "openai-compatible-vector-key",
                    "HEYTOKEN_API_BASE": "",
                    "HEYTOKEN_API_KEY": "",
                    "VECTORENGINE_API_KEY": "",
                    "COMFLY_API_KEY": "",
                },
                clear=False,
            ),
            mock.patch.object(video_case_loop.urllib.request, "urlopen", side_effect=fake_urlopen),
        ):
            result = video_case_loop.chat_completion(
                [{"type": "text", "text": "Reply with exactly OK"}],
                "",
                "",
                ["gemini-3.1-pro-preview"],
                max_attempts=1,
            )

        self.assertEqual(result, "OK")
        self.assertEqual(len(requests), 1)
        request = requests[0]
        self.assertEqual(request.full_url, "https://api.vectorengine.ai/v1/chat/completions")
        payload = json.loads(request.data.decode("utf-8"))
        self.assertEqual(payload["model"], "gemini-3.1-pro-preview")

    def test_vectorengine_flash_alias_keeps_flash_all_as_fallback(self) -> None:
        self.assertEqual(
            video_case_loop.provider_model_sequence(
                "https://api.vectorengine.ai/v1",
                "gemini-3.1-flash-lite-preview",
            ),
            ["gemini-3.1-flash-lite-preview", "gemini-2.5-flash-all", "gemini-2.5-pro-all"],
        )

    def test_openai_vectorengine_route_loads_from_root_env_file(self) -> None:
        requests: list[object] = []

        def fake_urlopen(request: object, timeout: int = 60) -> FakeResponse:
            requests.append(request)
            return FakeResponse()

        with tempfile.TemporaryDirectory() as tmp_dir:
            env_file = Path(tmp_dir) / ".env.local"
            env_file.write_text(
                "\n".join(
                    [
                        "OPENAI_BASE_URL=https://vectorengine.ai/v1",
                        "OPENAI_API_KEY=env-file-vector-key",
                    ]
                ),
                encoding="utf-8",
            )

            with (
                mock.patch.object(video_case_loop, "ENV_FILE", env_file, create=True),
                mock.patch.dict(
                    os.environ,
                    {
                        "OPENAI_BASE_URL": "",
                        "OPENAI_API_KEY": "",
                        "HEYTOKEN_API_BASE": "",
                        "HEYTOKEN_API_KEY": "",
                        "VECTORENGINE_API_KEY": "",
                        "COMFLY_API_KEY": "",
                    },
                    clear=False,
                ),
                mock.patch.object(video_case_loop.urllib.request, "urlopen", side_effect=fake_urlopen),
            ):
                result = video_case_loop.chat_completion(
                    [{"type": "text", "text": "Reply with exactly OK"}],
                    "",
                    "",
                    ["gemini-3.1-flash-lite-preview"],
                    max_attempts=1,
                )

        self.assertEqual(result, "OK")
        self.assertEqual(len(requests), 1)
        request = requests[0]
        self.assertEqual(request.full_url, "https://api.vectorengine.ai/v1/chat/completions")
        payload = json.loads(request.data.decode("utf-8"))
        self.assertEqual(payload["model"], "gemini-3.1-flash-lite-preview")

    def test_cached_provider_failure_is_not_reused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            path = Path(tmp_dir) / "sample_001.txt"
            path.write_text(
                json.dumps({"fallback": True, "stage": "planner", "error": "provider quota"}),
                encoding="utf-8",
            )

            cached = video_case_loop.load_cached_json(path, stage="planner")
            cache_path_exists = path.exists()

        self.assertIsNone(cached)
        self.assertFalse(cache_path_exists)

    def test_explicit_provider_order_keeps_openai_vectorengine_first(self) -> None:
        requests: list[object] = []

        def fake_urlopen(request: object, timeout: int = 60) -> FakeResponse:
            requests.append(request)
            return FakeResponse()

        with tempfile.TemporaryDirectory() as tmp_dir:
            env_file = Path(tmp_dir) / ".env.local"
            env_file.write_text(
                "\n".join(
                    [
                        "OPENAI_BASE_URL=https://vectorengine.ai/v1",
                        "OPENAI_API_KEY=env-file-vector-key",
                        "HEYTOKEN_API_BASE=https://api.vectorengine.ai/v1",
                        "HEYTOKEN_API_KEY=older-route-key",
                    ]
                ),
                encoding="utf-8",
            )

            with (
                mock.patch.object(video_case_loop, "ENV_FILE", env_file, create=True),
                mock.patch.dict(os.environ, {}, clear=True),
                mock.patch.object(video_case_loop.urllib.request, "urlopen", side_effect=fake_urlopen),
            ):
                result = video_case_loop.chat_completion(
                    [{"type": "text", "text": "Reply with exactly OK"}],
                    "https://api.vectorengine.ai/v1",
                    "older-route-key",
                    ["gemini-3.1-pro-preview"],
                    max_attempts=1,
                    provider_order=["comfly", "heytoken", "vectorengine"],
                )

        self.assertEqual(result, "OK")
        request = requests[0]
        self.assertEqual(request.full_url, "https://api.vectorengine.ai/v1/chat/completions")
        self.assertEqual(request.headers["Authorization"], "Bearer env-file-vector-key")
        payload = json.loads(request.data.decode("utf-8"))
        self.assertEqual(payload["model"], "gemini-3.1-pro-preview")


if __name__ == "__main__":
    unittest.main()
