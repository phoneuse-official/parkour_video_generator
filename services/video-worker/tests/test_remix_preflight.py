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


def valid_request() -> worker_main.JobCreateRequest:
    return worker_main.JobCreateRequest(
        sourceVideos=[
            {
                "id": "source_upload",
                "title": "Uploaded source",
                "sourceType": "upload",
                "sourceLabel": "Local file",
                "sourceRef": "upload:source.mp4",
            }
        ],
        selectedCharacterIds=["stewie_clean", "peter_clean"],
        subtitleTemplateId="signal-yellow",
        subtitlePosition="bottom",
        variantCount=3,
        projectMode="growth",
        videoStyleId="educational",
        scriptInputMode="remix",
    )


class RemixPreflightTests(unittest.TestCase):
    def test_preflight_blocks_queue_when_root_provider_env_is_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            script = root / "run_proven_pipeline.py"
            downloader = root / "download_instagram_reel.py"
            script.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            downloader.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            missing_env = root / ".env.local"

            with (
                mock.patch.object(worker_main, "ENV_FILE", missing_env, create=True),
                mock.patch.object(worker_main, "RUN_PROVEN_PIPELINE", script, create=True),
                mock.patch.object(worker_main, "DOWNLOAD_INSTAGRAM_REEL", downloader, create=True),
                mock.patch.object(
                    worker_main,
                    "background_source_summary",
                    return_value={"ok": True, "message": "Local test background is available."},
                ),
                mock.patch.object(worker_main, "_local_asr_available", return_value=True),
                mock.patch.object(worker_main.shutil, "which", return_value="/usr/bin/tool"),
                mock.patch.dict(os.environ, {"HEYTOKEN_API_BASE": "", "HEYTOKEN_API_KEY": ""}, clear=False),
            ):
                payload = worker_main._remix_preflight_payload(valid_request())

        self.assertFalse(payload["ok"])
        self.assertIn("HEYTOKEN_API_BASE", " ".join(payload["blockingIssues"]))
        self.assertIn("HEYTOKEN_API_KEY", " ".join(payload["blockingIssues"]))

    def test_preflight_allows_queue_when_required_local_dependencies_are_ready(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            script = root / "run_proven_pipeline.py"
            downloader = root / "download_instagram_reel.py"
            env_file = root / ".env.local"
            script.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            downloader.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            env_file.write_text(
                "HEYTOKEN_API_BASE=https://root.example/v1\nHEYTOKEN_API_KEY=root-key\n",
                encoding="utf-8",
            )

            with (
                mock.patch.object(worker_main, "ENV_FILE", env_file, create=True),
                mock.patch.object(worker_main, "RUN_PROVEN_PIPELINE", script, create=True),
                mock.patch.object(worker_main, "DOWNLOAD_INSTAGRAM_REEL", downloader, create=True),
                mock.patch.object(
                    worker_main,
                    "background_source_summary",
                    return_value={"ok": True, "message": "Local test background is available."},
                ),
                mock.patch.object(worker_main, "_local_asr_available", return_value=True),
                mock.patch.object(worker_main.shutil, "which", return_value="/usr/bin/tool"),
                mock.patch.dict(os.environ, {"HEYTOKEN_API_BASE": "", "HEYTOKEN_API_KEY": ""}, clear=False),
            ):
                payload = worker_main._remix_preflight_payload(valid_request())

        self.assertTrue(payload["ok"])
        self.assertEqual(payload["blockingIssues"], [])

    def test_preflight_blocks_two_right_side_peter_variants(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            script = root / "run_proven_pipeline.py"
            downloader = root / "download_instagram_reel.py"
            env_file = root / ".env.local"
            script.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            downloader.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            env_file.write_text(
                "HEYTOKEN_API_BASE=https://root.example/v1\nHEYTOKEN_API_KEY=root-key\n",
                encoding="utf-8",
            )
            request = valid_request()
            request.selectedCharacterIds = ["peter_clean", "peter_kled"]

            with (
                mock.patch.object(worker_main, "ENV_FILE", env_file, create=True),
                mock.patch.object(worker_main, "RUN_PROVEN_PIPELINE", script, create=True),
                mock.patch.object(worker_main, "DOWNLOAD_INSTAGRAM_REEL", downloader, create=True),
                mock.patch.object(
                    worker_main,
                    "background_source_summary",
                    return_value={"ok": True, "message": "Local test background is available."},
                ),
                mock.patch.object(worker_main, "_local_asr_available", return_value=True),
                mock.patch.object(worker_main.shutil, "which", return_value="/usr/bin/tool"),
                mock.patch.dict(os.environ, {"HEYTOKEN_API_BASE": "", "HEYTOKEN_API_KEY": ""}, clear=False),
            ):
                payload = worker_main._remix_preflight_payload(request)

        self.assertFalse(payload["ok"])
        self.assertIn("one left character track and one Peter appearance", " ".join(payload["blockingIssues"]))

    def test_preflight_requires_product_brief_for_soft_ad(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            script = root / "run_proven_pipeline.py"
            downloader = root / "download_instagram_reel.py"
            env_file = root / ".env.local"
            script.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            downloader.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            env_file.write_text(
                "HEYTOKEN_API_BASE=https://root.example/v1\nHEYTOKEN_API_KEY=root-key\n",
                encoding="utf-8",
            )
            request = valid_request()
            request.projectMode = "ad"
            request.productName = "InterviewCoder"
            request.productSummary = ""
            request.productUrl = ""

            with (
                mock.patch.object(worker_main, "ENV_FILE", env_file, create=True),
                mock.patch.object(worker_main, "RUN_PROVEN_PIPELINE", script, create=True),
                mock.patch.object(worker_main, "DOWNLOAD_INSTAGRAM_REEL", downloader, create=True),
                mock.patch.object(
                    worker_main,
                    "background_source_summary",
                    return_value={"ok": True, "message": "Local test background is available."},
                ),
                mock.patch.object(worker_main, "_local_asr_available", return_value=True),
                mock.patch.object(worker_main.shutil, "which", return_value="/usr/bin/tool"),
                mock.patch.dict(os.environ, {"HEYTOKEN_API_BASE": "", "HEYTOKEN_API_KEY": ""}, clear=False),
            ):
                payload = worker_main._remix_preflight_payload(request)

        self.assertFalse(payload["ok"])
        self.assertIn("product summary or product URL", " ".join(payload["blockingIssues"]))

    def test_preflight_blocks_queue_when_local_asr_is_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            script = root / "run_proven_pipeline.py"
            downloader = root / "download_instagram_reel.py"
            env_file = root / ".env.local"
            script.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            downloader.write_text("#!/usr/bin/env python3\n", encoding="utf-8")
            env_file.write_text(
                "HEYTOKEN_API_BASE=https://root.example/v1\nHEYTOKEN_API_KEY=root-key\n",
                encoding="utf-8",
            )

            with (
                mock.patch.object(worker_main, "ENV_FILE", env_file, create=True),
                mock.patch.object(worker_main, "RUN_PROVEN_PIPELINE", script, create=True),
                mock.patch.object(worker_main, "DOWNLOAD_INSTAGRAM_REEL", downloader, create=True),
                mock.patch.object(
                    worker_main,
                    "background_source_summary",
                    return_value={"ok": True, "message": "Local test background is available."},
                ),
                mock.patch.object(worker_main, "_local_asr_available", return_value=False),
                mock.patch.object(worker_main.shutil, "which", return_value="/usr/bin/tool"),
            ):
                payload = worker_main._remix_preflight_payload(valid_request())

        self.assertFalse(payload["ok"])
        self.assertIn("Install video worker requirements", " ".join(payload["blockingIssues"]))


if __name__ == "__main__":
    unittest.main()
