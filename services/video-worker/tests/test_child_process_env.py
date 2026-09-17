from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = WORKER_ROOT.parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


class ChildProcessEnvTests(unittest.TestCase):
    def test_child_process_env_loads_fallback_provider_keys_from_root_env(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            env_file = Path(tmp_dir) / ".env.local"
            env_file.write_text(
                "\n".join(
                    [
                        "HEYTOKEN_API_BASE=https://root.example/v1",
                        "HEYTOKEN_API_KEY=root-heytoken-key",
                        "COMFLY_API_KEY=root-comfly-key",
                        "VECTORENGINE_API_KEY=root-vector-key",
                    ]
                ),
                encoding="utf-8",
            )

            with (
                mock.patch.object(pipeline, "ENV_FILE", env_file, create=True),
                mock.patch.dict(
                    os.environ,
                    {
                        "HEYTOKEN_API_BASE": "https://stale.example/v1",
                        "HEYTOKEN_API_KEY": "stale-heytoken-key",
                        "COMFLY_API_KEY": "",
                        "VECTORENGINE_API_KEY": "",
                    },
                    clear=False,
                ),
            ):
                env = pipeline.child_process_env()

        self.assertEqual(env["HEYTOKEN_API_BASE"], "https://root.example/v1")
        self.assertEqual(env["HEYTOKEN_API_KEY"], "root-heytoken-key")
        self.assertEqual(env["COMFLY_API_KEY"], "root-comfly-key")
        self.assertEqual(env["VECTORENGINE_API_KEY"], "root-vector-key")

    def test_child_process_env_keeps_runtime_paths_when_root_env_paths_are_stale(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            env_file = Path(tmp_dir) / ".env.local"
            env_file.write_text(
                "\n".join(
                    [
                        "CODEX_VIDEO_ROOT_DIR=/opt/parkourforge/services/video-worker",
                        "VIDEO_WORKER_ROOT_DIR=/opt/parkourforge/services/video-worker",
                        "VIDEO_WORKER_RUNTIME_DIR=/opt/parkourforge/runtime/video-worker",
                        "PROJECTX_ROOT_DIR=/opt/parkourforge/services/projectX",
                    ]
                ),
                encoding="utf-8",
            )

            with (
                mock.patch.object(pipeline, "ENV_FILE", env_file, create=True),
                mock.patch.dict(
                    os.environ,
                    {
                        "CODEX_VIDEO_ROOT_DIR": "/opt/parkourforge-current/services/video-worker",
                        "VIDEO_WORKER_ROOT_DIR": "/opt/parkourforge-current/services/video-worker",
                        "VIDEO_WORKER_RUNTIME_DIR": "/data/parkourforge/runtime/video-worker",
                        "PROJECTX_ROOT_DIR": "/opt/parkourforge-current/services/projectX",
                    },
                    clear=False,
                ),
            ):
                env = pipeline.child_process_env()

        self.assertEqual(env["CODEX_VIDEO_ROOT_DIR"], str(pipeline.ROOT_DIR))
        self.assertEqual(env["VIDEO_WORKER_ROOT_DIR"], str(pipeline.ROOT_DIR))
        self.assertEqual(env["VIDEO_WORKER_RUNTIME_DIR"], str(pipeline.RUNTIME_DIR))
        self.assertEqual(env["PROJECTX_ROOT_DIR"], str(pipeline.PROJECTX_ROOT))

        precise_pipeline = REPO_ROOT / "vendor" / "proven-video" / "run_v1_precise_pipeline.py"
        completed = subprocess.run(
            [sys.executable, str(precise_pipeline), "--help"],
            cwd=REPO_ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)

    def test_child_process_env_binds_usage_and_budget_to_the_current_job(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir) / "job-work"
            with (
                mock.patch.object(pipeline, "ACTIVE_JOB_ID", "job-cost-guard"),
                mock.patch.object(pipeline, "ACTIVE_WORK_DIR", work_dir),
            ):
                env = pipeline.child_process_env()

        self.assertEqual(env["PARKOURFORGE_JOB_ID"], "job-cost-guard")
        self.assertEqual(env["PARKOURFORGE_LLM_USAGE_PATH"], str(work_dir / "llm_usage.jsonl"))
        self.assertEqual(
            env["PARKOURFORGE_LLM_BUDGET_PATH"],
            str(work_dir / ".llm_request_budget.json"),
        )
        self.assertEqual(int(env["PARKOURFORGE_LLM_MAX_REQUESTS"]), pipeline.PROVEN_LLM_MAX_REQUESTS)


if __name__ == "__main__":
    unittest.main()
