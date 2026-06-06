from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import main as worker_main  # noqa: E402


class WorkerRuntimeConfigTests(unittest.TestCase):
    def test_video_worker_defaults_to_services_projectx_root(self) -> None:
        expected = WORKER_ROOT.parents[1] / "services" / "projectX"

        self.assertEqual(worker_main.PROJECTX_ROOT, expected)

    def test_runtime_config_uses_root_env_instead_of_stale_codex_video_env(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            repo_root = Path(tmp_dir) / "repo"
            projectx_root = repo_root / "vendor" / "projectX"
            stale_env = projectx_root.parent / "codex-video" / ".env"
            root_env = repo_root / ".env.local"
            stale_env.parent.mkdir(parents=True)
            projectx_root.mkdir(parents=True)
            stale_env.write_text(
                "HEYTOKEN_API_BASE=https://stale.example/v1\nHEYTOKEN_API_KEY=stale-key\n",
                encoding="utf-8",
            )
            root_env.write_text(
                "HEYTOKEN_API_BASE=https://root.example/v1\nHEYTOKEN_API_KEY=root-key\n",
                encoding="utf-8",
            )

            with (
                mock.patch.object(worker_main, "ENV_FILE", root_env, create=True),
                mock.patch.object(worker_main, "PROJECTX_ROOT", projectx_root),
                mock.patch.dict(
                    os.environ,
                    {
                        "HEYTOKEN_API_BASE": "https://process-stale.example/v1",
                        "HEYTOKEN_API_KEY": "process-stale-key",
                    },
                    clear=False,
                ),
            ):
                payload = worker_main._worker_runtime_config_payload()

        self.assertEqual(
            payload["env"],
            {
                "HEYTOKEN_API_BASE": "https://root.example/v1",
                "HEYTOKEN_API_KEY": "root-key",
            },
        )

    def test_runtime_config_exports_projectx_secret_files_under_current_services_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            projectx_root = root / "services" / "projectX"
            runtime = projectx_root / "runtime"
            runtime.mkdir(parents=True)
            (runtime / "fish_audio_api_key.txt").write_text("fish-key\n", encoding="utf-8")
            env_file = root / ".env.local"
            env_file.write_text("", encoding="utf-8")

            with (
                mock.patch.object(worker_main, "ENV_FILE", env_file, create=True),
                mock.patch.object(worker_main, "PROJECTX_ROOT", projectx_root),
            ):
                payload = worker_main._worker_runtime_config_payload()

        self.assertEqual(
            payload["files"],
            {"services/projectX/runtime/fish_audio_api_key.txt": "fish-key"},
        )

    def test_projectx_secret_reads_standard_environment_name(self) -> None:
        with mock.patch.dict(os.environ, {"FISH_AUDIO_API_KEY": "env-fish-key"}, clear=False):
            self.assertEqual(worker_main._projectx_secret("fish_audio_api_key.txt"), "env-fish-key")


if __name__ == "__main__":
    unittest.main()
