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
        selectedCharacterIds=["stewie_clean", "peter_interviewcoder"],
        subtitleTemplateId="signal-yellow",
        subtitlePosition="bottom",
        variantCount=3,
        projectMode="growth",
        videoStyleId="educational",
        scriptInputMode="remix",
        hardAdId="ad_interviewcoder",
    )


class RemixPreflightTests(unittest.TestCase):
    def setUp(self) -> None:
        self.hard_ad_patcher = mock.patch.object(
            worker_main,
            "get_hard_ad",
            return_value={
                "id": "ad_interviewcoder",
                "label": "InterviewCoder CTA",
                "brand": "InterviewCoder",
                "enabled": True,
                "configuredEnabled": True,
                "health": "available",
            },
        )
        self.hard_ad_patcher.start()

    def tearDown(self) -> None:
        self.hard_ad_patcher.stop()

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

    def test_preflight_accepts_a_non_interviewcoder_peter(self) -> None:
        request = valid_request()
        request.selectedCharacterIds = ["stewie_clean", "peter_clean"]
        with (
            mock.patch.object(
                worker_main,
                "_read_env_values",
                return_value={"HEYTOKEN_API_BASE": "x", "HEYTOKEN_API_KEY": "x"},
            ),
            mock.patch.object(worker_main, "_local_asr_available", return_value=True),
            mock.patch.object(
                worker_main,
                "background_source_summary",
                return_value={"ok": True, "message": "Ready"},
            ),
            mock.patch.object(worker_main.shutil, "which", return_value="/usr/bin/tool"),
            mock.patch.object(worker_main, "RUN_PROVEN_PIPELINE", Path(__file__)),
            mock.patch.object(worker_main, "DOWNLOAD_INSTAGRAM_REEL", Path(__file__)),
        ):
            payload = worker_main._remix_preflight_payload(request)

        self.assertTrue(payload["ok"])
        self.assertEqual(payload["blockingIssues"], [])

    def test_preflight_accepts_no_hard_ad(self) -> None:
        request = valid_request()
        request.hardAdId = ""
        with (
            mock.patch.object(
                worker_main,
                "_read_env_values",
                return_value={"HEYTOKEN_API_BASE": "x", "HEYTOKEN_API_KEY": "x"},
            ),
            mock.patch.object(worker_main, "_local_asr_available", return_value=True),
            mock.patch.object(
                worker_main,
                "background_source_summary",
                return_value={"ok": True, "message": "Ready"},
            ),
            mock.patch.object(worker_main.shutil, "which", return_value="/usr/bin/tool"),
            mock.patch.object(worker_main, "RUN_PROVEN_PIPELINE", Path(__file__)),
            mock.patch.object(worker_main, "DOWNLOAD_INSTAGRAM_REEL", Path(__file__)),
        ):
            payload = worker_main._remix_preflight_payload(request)

        self.assertTrue(payload["ok"])
        self.assertEqual(payload["blockingIssues"], [])
        hard_ad_check = next(check for check in payload["checks"] if check["id"] == "hard-ad")
        self.assertTrue(hard_ad_check["ok"])
        self.assertIn("No hard ad", hard_ad_check["message"])
        soft_ad_check = next(check for check in payload["checks"] if check["id"] == "soft-ad-brief")
        self.assertTrue(soft_ad_check["ok"])
        self.assertFalse(soft_ad_check["required"])
        self.assertEqual(soft_ad_check["message"], "Soft Ad is not selected; no product details are needed.")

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
