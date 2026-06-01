from __future__ import annotations

import importlib.util
import os
import sys
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[3]
PROVEN_ROOT = REPO_ROOT / "vendor" / "proven-video"
MINECRAFT_ROOT = REPO_ROOT / "vendor" / "Minecraft"
WORKER_ROOT = REPO_ROOT / "services" / "video-worker"


def load_module_from_path(path: Path, module_name: str):
    spec = importlib.util.spec_from_file_location(module_name, path)
    assert spec is not None
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def load_proven_module(filename: str):
    old_env = os.environ.pop("CODEX_VIDEO_ROOT_DIR", None)
    sys.path.insert(0, str(PROVEN_ROOT))
    try:
        module = load_module_from_path(PROVEN_ROOT / filename, f"test_{Path(filename).stem}")
    finally:
        sys.path.remove(str(PROVEN_ROOT))
        if old_env is not None:
            os.environ["CODEX_VIDEO_ROOT_DIR"] = old_env
    return module


class ProvenPathTests(unittest.TestCase):
    def test_proven_router_defaults_to_combined_worker_root(self) -> None:
        module = load_proven_module("run_proven_pipeline.py")

        self.assertEqual(module.ROOT, WORKER_ROOT)
        self.assertTrue(module.FINALIZE.exists())

    def test_v1_precise_pipeline_defaults_to_combined_worker_root(self) -> None:
        module = load_proven_module("run_v1_precise_pipeline.py")

        self.assertEqual(module.CODEX_ROOT, WORKER_ROOT)
        self.assertTrue((module.CODEX_ROOT / "run_full_video_negative_profile.py").exists())

    def test_v2_precise_pipeline_defaults_to_combined_worker_root(self) -> None:
        module = load_proven_module("run_v2_precise_pipeline.py")

        self.assertEqual(module.CODEX_ROOT, WORKER_ROOT)
        self.assertTrue((module.CODEX_ROOT / "run_full_video_negative_profile.py").exists())

    def test_minecraft_vendor_scripts_default_to_root_env(self) -> None:
        old_env = os.environ.pop("PARKOURFORGE_ENV_FILE", None)
        sys.path.insert(0, str(MINECRAFT_ROOT))
        try:
            case_module = load_module_from_path(MINECRAFT_ROOT / "run_case_only_pipeline.py", "test_case_only_pipeline")
            full_module = load_module_from_path(MINECRAFT_ROOT / "run_full_minecraft_pipeline.py", "test_full_minecraft_pipeline")
        finally:
            sys.path.remove(str(MINECRAFT_ROOT))
            if old_env is not None:
                os.environ["PARKOURFORGE_ENV_FILE"] = old_env

        self.assertEqual(case_module.DEFAULT_ENV_FILE, REPO_ROOT / ".env.local")
        self.assertEqual(full_module.DEFAULT_ENV_FILE, REPO_ROOT / ".env.local")

    def test_proven_pipeline_default_export_dir_is_inside_worker_runtime(self) -> None:
        module = load_proven_module("run_proven_pipeline.py")

        self.assertEqual(module.DEFAULT_EXPORT_DIR, WORKER_ROOT / ".runtime" / "exports")

    def test_report_scripts_export_under_run_dir(self) -> None:
        production_module = load_module_from_path(
            WORKER_ROOT / "run_full_video_production_report.py",
            "test_full_video_production_report",
        )
        test_module = load_module_from_path(
            WORKER_ROOT / "run_full_video_test_report.py",
            "test_full_video_test_report",
        )
        run_dir = WORKER_ROOT / ".runtime" / "jobs" / "job_test"

        self.assertEqual(
            production_module.export_video_path(run_dir, "out.mp4"),
            run_dir / "exports" / "out.mp4",
        )
        self.assertEqual(
            test_module.export_video_path(run_dir, "out.mp4"),
            run_dir / "exports" / "out.mp4",
        )


if __name__ == "__main__":
    unittest.main()
