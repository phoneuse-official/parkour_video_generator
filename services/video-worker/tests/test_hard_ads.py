from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.hard_ads import (  # noqa: E402
    build_hard_ad_filter_complex,
    build_preappended_hard_ad_visual_filter,
    get_hard_ad,
    list_hard_ads,
    path_looks_like_hard_ad_source,
    row_has_preappended_hard_ad_source,
    should_preappend_hard_ad_to_source,
)


class InterviewCoderExtractedBrollTests(unittest.TestCase):
    def test_authoritative_broll_contract_is_two_videos_and_one_image(self) -> None:
        from app import hard_ads

        specs = hard_ads.INTERVIEWCODER_HARD_AD_BROLL_SPECS

        self.assertEqual([item["id"] for item in specs], [
            "live_interview_demo",
            "dsa_solution_demo",
            "discount_code_card",
        ])
        self.assertEqual([item["mediaType"] for item in specs], ["video", "video", "image"])
        self.assertEqual(specs[0]["crop"], {"x": 48, "y": 218, "width": 984, "height": 616})
        self.assertEqual(specs[2]["crop"], {"x": 104, "y": 265, "width": 864, "height": 575})
        self.assertEqual(
            hard_ads.INTERVIEWCODER_HARD_AD_BROLL_SOURCE_SHA256,
            "178b27866faf5f097f7f4c5895d7f2a876f100017005764d08dd2c24f84e1017",
        )

    def test_broll_package_is_source_hash_bound_and_extracted_only_once(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "Interviewcoder-CTA.mov"
            source.write_bytes(b"raw-hard-ad" * 512)
            commands: list[list[str]] = []

            def fake_run(command, **_kwargs):
                commands.append(list(command))
                Path(command[-1]).write_bytes((Path(command[-1]).name.encode("utf-8") + b"x" * 4096))
                return subprocess.CompletedProcess(command, 0, "", "")

            real_sha256 = hard_ads._sha256

            def reviewed_source_sha(path: Path) -> str:
                if path == source:
                    return hard_ads.INTERVIEWCODER_HARD_AD_BROLL_SOURCE_SHA256
                return real_sha256(path)

            with mock.patch.object(hard_ads, "HARD_ADS_DIR", root), mock.patch.object(
                hard_ads.subprocess, "run", side_effect=fake_run
            ), mock.patch.object(hard_ads, "_sha256", side_effect=reviewed_source_sha):
                first = hard_ads._prepare_interviewcoder_broll_package(
                    ad={"id": "ad_demo"}, source=source
                )
                second = hard_ads._prepare_interviewcoder_broll_package(
                    ad={"id": "ad_demo"}, source=source
                )

            self.assertEqual(len(commands), 3)
            self.assertEqual(first, second)
            self.assertEqual([item["mediaType"] for item in first["items"]], ["video", "video", "image"])
            self.assertTrue(all(Path(item["path"]).is_file() for item in first["items"]))
            self.assertIn("crop=984:616:48:218", " ".join(commands[0]))
            self.assertIn("crop=864:575:104:265", " ".join(commands[2]))

    def test_changed_interviewcoder_source_fails_before_using_old_crops(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "Interviewcoder-CTA.mov"
            source.write_bytes(b"new-unreviewed-ad" * 512)
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", root), mock.patch.object(
                hard_ads.subprocess, "run"
            ) as run:
                with self.assertRaisesRegex(RuntimeError, "source changed"):
                    hard_ads._prepare_interviewcoder_broll_package(
                        ad={"id": "ad_demo"}, source=source
                    )

            run.assert_not_called()

    def test_master_cta_uses_extracted_broll_original_audio_and_no_blurred_raw_bed(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "Interviewcoder-CTA.mov"
            source.write_bytes(b"raw-hard-ad" * 512)
            broll_items = []
            for index, spec in enumerate(hard_ads.INTERVIEWCODER_HARD_AD_BROLL_SPECS, start=1):
                asset = root / f"broll-{index}{'.png' if spec['mediaType'] == 'image' else '.mp4'}"
                asset.write_bytes(f"asset-{index}".encode("utf-8") * 1024)
                broll_items.append({**spec, "path": str(asset), "sha256": hard_ads._sha256(asset)})
            captured: list[str] = []

            def fake_run(command, **_kwargs):
                captured.extend(command)
                Path(command[-1]).write_bytes(b"remixed-video" * 512)
                return subprocess.CompletedProcess(command, 0, "", "")

            metadata = {
                "durationSec": 9.167,
                "width": 1080,
                "height": 1920,
                "hasAudio": True,
            }
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", root), mock.patch.object(
                hard_ads, "probe_video", return_value=metadata
            ), mock.patch.object(
                hard_ads,
                "_prepare_interviewcoder_broll_package",
                return_value={"version": 1, "items": broll_items},
            ), mock.patch.object(hard_ads.subprocess, "run", side_effect=fake_run):
                output = hard_ads.prepare_interviewcoder_hard_ad_remix(
                    ad={
                        "id": "ad_demo",
                        "filename": source.name,
                        "brand": "InterviewCoder",
                    },
                    work_dir=root / "work",
                    job_id="job_demo",
                )

            self.assertTrue(output.is_file())
            filter_complex = captured[captured.index("-filter_complex") + 1]
            self.assertNotIn("gblur", filter_complex)
            self.assertNotIn("homepage.png", " ".join(captured))
            self.assertNotIn("peter_interviewcoder", " ".join(captured))
            self.assertIn("0:a:0", captured)
            self.assertTrue(all(str(item["path"]) in captured for item in broll_items))
            manifest = json.loads((root / "work" / "hard_ad_master_remix.json").read_text())
            self.assertEqual(manifest["version"], 2)
            self.assertEqual(manifest["visualStrategy"], "extracted_source_broll_timeline_recomposition_v1")
            self.assertEqual(len(manifest["productVisualWindows"]), 3)

    def test_broll_only_manifest_keeps_generated_cta_subtitles_enabled(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            manifest = root / hard_ads.HARD_AD_MASTER_REMIX_MANIFEST
            manifest.write_text(json.dumps({
                "visualStrategy": "extracted_source_broll_timeline_recomposition_v1",
            }))

            self.assertTrue(hard_ads.hard_ad_remix_uses_extracted_broll_only(root))
            manifest.write_text(json.dumps({"visualStrategy": "legacy_full_frame"}))
            self.assertFalse(hard_ads.hard_ad_remix_uses_extracted_broll_only(root))

    def test_appended_source_binding_follows_exact_retry_bytes(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            work_dir = root / "work"
            work_dir.mkdir()
            source_ad = root / "Interviewcoder-CTA.mov"
            remixed_ad = work_dir / "job_demo_interviewcoder_hard_ad_master_remix.mp4"
            package_manifest = root / hard_ads.HARD_AD_BROLL_PACKAGE_MANIFEST
            source_ad.write_bytes(b"source-ad" * 512)
            remixed_ad.write_bytes(b"remixed-ad" * 512)
            package_manifest.write_text("{}")
            real_sha256 = hard_ads._sha256
            assets = []
            for index, spec in enumerate(hard_ads.INTERVIEWCODER_HARD_AD_BROLL_SPECS):
                asset = root / f"asset-{index}.bin"
                asset.write_bytes(f"asset-{index}".encode() * 1024)
                assets.append({
                    "id": spec["id"],
                    "mediaType": spec["mediaType"],
                    "path": str(asset),
                    "sha256": real_sha256(asset),
                })
            package_payload = {"items": assets}
            manifest_path = work_dir / hard_ads.HARD_AD_MASTER_REMIX_MANIFEST
            manifest_path.write_text(json.dumps({
                "version": hard_ads.INTERVIEWCODER_HARD_AD_REMIX_VERSION,
                "jobId": "job_demo",
                "adId": "ad_demo",
                "sourceAdPath": str(source_ad),
                "sourceAdSha256": hard_ads.INTERVIEWCODER_HARD_AD_BROLL_SOURCE_SHA256,
                "brollPackagePath": str(package_manifest),
                "brollAssets": assets,
                "remixedAdPath": str(remixed_ad),
                "remixedAdSha256": real_sha256(remixed_ad),
                "productVisualWindows": [{}, {}, {}],
            }))
            first = root / "job_demo_source_with_hard_ad.mp4"
            retry_source = root / "job_demo_creator_sanitized.mp4"
            first.write_bytes(b"first-master" * 512)
            retry_source.write_bytes(b"retry-master" * 512)

            def reviewed_sha(path: Path) -> str:
                if path == source_ad:
                    return hard_ads.INTERVIEWCODER_HARD_AD_BROLL_SOURCE_SHA256
                return real_sha256(path)

            with mock.patch.object(
                hard_ads,
                "_read_valid_interviewcoder_broll_package",
                return_value=package_payload,
            ), mock.patch.object(hard_ads, "_sha256", side_effect=reviewed_sha):
                hard_ads.bind_hard_ad_remix_to_appended_source(
                    work_dir=work_dir,
                    appended_source=first,
                    main_duration_sec=30.0,
                )
                stale = hard_ads.validate_interviewcoder_hard_ad_remix_manifest(
                    manifest_path,
                    ad_id="ad_demo",
                    job_id="job_demo",
                    appended_source_path=retry_source,
                )
                self.assertFalse(stale["ok"])

                hard_ads.bind_hard_ad_remix_to_appended_source(
                    work_dir=work_dir,
                    appended_source=retry_source,
                    main_duration_sec=28.5,
                )
                rebound = hard_ads.validate_interviewcoder_hard_ad_remix_manifest(
                    manifest_path,
                    ad_id="ad_demo",
                    job_id="job_demo",
                    appended_source_path=retry_source,
                )
                self.assertTrue(rebound["ok"])
                payload = json.loads(manifest_path.read_text())
                self.assertEqual(payload["appendedSourcePath"], str(retry_source.resolve()))
                self.assertEqual(payload["appendedSourceSha256"], real_sha256(retry_source))
                self.assertEqual(payload["hardAdStartSec"], 28.5)

                retry_source.write_bytes(b"changed-retry-master" * 512)
                tampered = hard_ads.validate_interviewcoder_hard_ad_remix_manifest(
                    manifest_path,
                    ad_id="ad_demo",
                    job_id="job_demo",
                    appended_source_path=retry_source,
                )
                self.assertFalse(tampered["ok"])

    def test_creator_cleaned_retry_rebinds_hard_ad_proof(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            manifest = work_dir / "hard_ad_master_remix.json"
            manifest.write_text("{}")
            sanitized = work_dir / "job_demo_creator_sanitized.mp4"
            sanitized.write_bytes(b"sanitized-master" * 512)
            row = {"id": "job_demo", "hard_ad_id": "ad_demo"}

            with mock.patch.object(
                pipeline,
                "validate_interviewcoder_hard_ad_remix_manifest",
                side_effect=[{"ok": True}, {"ok": True}],
            ) as validate, mock.patch.object(
                pipeline,
                "_hard_ad_start_for_visual_qa",
                return_value=28.5,
            ), mock.patch.object(
                pipeline,
                "bind_hard_ad_remix_to_appended_source",
            ) as bind:
                pipeline.bind_remixed_hard_ad_to_final_source(
                    "job_demo",
                    row,
                    sanitized,
                    work_dir,
                )

            bind.assert_called_once_with(
                work_dir=work_dir,
                appended_source=sanitized,
                main_duration_sec=28.5,
            )
            self.assertEqual(validate.call_count, 2)
            self.assertEqual(validate.call_args_list[-1].kwargs["appended_source_path"], sanitized)


class CluelyCuratedHardAdTests(unittest.TestCase):
    def test_curated_cluely_ad_uses_two_direct_assets_and_varies_by_job(self) -> None:
        from app import hard_ads

        bundled = WORKER_ROOT / "assets" / "hard_ads" / "cluely-v1"
        source_provenance = json.loads((bundled / "manifest.json").read_text())
        self.assertEqual(
            [row["text"] for row in source_provenance["dialogue"]],
            [
                "How do you never panic on dates, meetings, or interviews?",
                "Oh, I panic. Cluely just feeds me the next move before anyone notices.",
                "Then it saves the notes and action items I was pretending to remember.",
                "Use code Cluely Peter twenty for twenty percent off.",
            ],
        )
        self.assertEqual(source_provenance["voiceDirection"]["speechSpeed"], 1.28)
        self.assertEqual(
            [row["role"] for row in source_provenance["visualWindows"]],
            ["whole-product-demo", "deterministic-coupon-card"],
        )
        self.assertEqual(source_provenance["officialSources"][0]["role"], "whole-product-demo")
        self.assertEqual(source_provenance["visualWindows"][0]["startSec"], 2.463)
        self.assertEqual(
            [row["sha256"] for row in source_provenance["brollAssets"]],
            [str(spec["sha256"]) for spec in hard_ads.CLUELY_HARD_AD_BROLL_SPECS],
        )
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / hard_ads.CLUELY_HARD_AD_FILENAME
            provenance = root / hard_ads.CLUELY_HARD_AD_MANIFEST_FILENAME
            shutil.copy2(bundled / "cluely-hard-ad-v1.mp4", source)
            shutil.copy2(bundled / "manifest.json", provenance)
            runtime_broll = root / hard_ads.CLUELY_HARD_AD_BROLL_DIRNAME
            shutil.copytree(bundled / "broll", runtime_broll)
            ad = {
                "id": hard_ads.CLUELY_HARD_AD_ID,
                "filename": source.name,
                "brand": "Cluely",
                "provenanceManifestFilename": provenance.name,
            }
            outputs: list[Path] = []
            presentations: list[dict[str, object]] = []
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", root):
                for job_id in ("job_cluely_alpha", "job_cluely_beta"):
                    work_dir = root / job_id
                    output = hard_ads.prepare_interviewcoder_hard_ad_remix(
                        ad=ad,
                        work_dir=work_dir,
                        job_id=job_id,
                    )
                    proof = hard_ads.validate_interviewcoder_hard_ad_remix_manifest(
                        hard_ads.hard_ad_master_remix_manifest_path(work_dir),
                        ad_id=ad["id"],
                        job_id=job_id,
                    )
                    self.assertTrue(proof["ok"], proof)
                    manifest = proof["manifest"]
                    self.assertEqual(manifest["coupon"], {"code": "CLUELYPETER20", "discount": "20% OFF"})
                    self.assertEqual(len(manifest["brollAssets"]), 2)
                    self.assertEqual(len(manifest["productVisualWindows"]), 2)
                    self.assertEqual(
                        [row["startSec"] for row in manifest["productVisualWindows"]],
                        [float(spec["targetStartSec"]) for spec in hard_ads.CLUELY_HARD_AD_BROLL_SPECS],
                    )
                    self.assertEqual(
                        manifest["productVisualWindows"][0]["startSec"],
                        source_provenance["dialogue"][1]["startSec"],
                    )
                    self.assertEqual(
                        manifest["productVisualWindows"][0]["endSec"],
                        source_provenance["dialogue"][3]["startSec"],
                    )
                    package = json.loads(Path(manifest["brollPackagePath"]).read_text())
                    self.assertEqual(
                        package["materialization"],
                        "direct_reviewed_assets_no_source_reextraction",
                    )
                    self.assertEqual(
                        manifest["visualStrategy"],
                        hard_ads.CLUELY_HARD_AD_VISUAL_STRATEGY,
                    )
                    outputs.append(output)
                    presentations.append(manifest["presentation"])

                self.assertNotEqual(hard_ads._sha256(outputs[0]), hard_ads._sha256(outputs[1]))
                self.assertNotEqual(presentations[0], presentations[1])

                manifest_path = hard_ads.hard_ad_master_remix_manifest_path(root / "job_cluely_alpha")
                tampered = json.loads(manifest_path.read_text())
                tampered["coupon"]["code"] = "WRONG"
                manifest_path.write_text(json.dumps(tampered))
                verdict = hard_ads.validate_interviewcoder_hard_ad_remix_manifest(
                    manifest_path,
                    ad_id=ad["id"],
                    job_id="job_cluely_alpha",
                )
                self.assertFalse(verdict["ok"])
                self.assertIn("coupon", verdict["reason"].lower())

                beta_manifest_path = hard_ads.hard_ad_master_remix_manifest_path(
                    root / "job_cluely_beta"
                )
                tampered = json.loads(beta_manifest_path.read_text())
                tampered["productVisualWindows"][0]["startSec"] = 0.0
                beta_manifest_path.write_text(json.dumps(tampered))
                verdict = hard_ads.validate_interviewcoder_hard_ad_remix_manifest(
                    beta_manifest_path,
                    ad_id=ad["id"],
                    job_id="job_cluely_beta",
                )
                self.assertFalse(verdict["ok"])
                self.assertIn("timeline", verdict["reason"].lower())


class HardAdVariantTests(unittest.TestCase):
    def test_preappended_variant_filter_transforms_only_the_ad_tail(self) -> None:
        filter_complex = build_preappended_hard_ad_visual_filter(8.25, "inset_dark")

        self.assertIn("trim=start=0:end=8.250", filter_complex)
        self.assertIn("trim=start=8.250", filter_complex)
        self.assertIn("[hardad]scale=972:1728", filter_complex)
        self.assertIn("color=0x111111", filter_complex)
        self.assertIn("[v0][v1]concat=n=2:v=1:a=0[v]", filter_complex)

    def test_preappended_variant_filter_rejects_raw_original_mode(self) -> None:
        with self.assertRaisesRegex(ValueError, "require a transformed"):
            build_preappended_hard_ad_visual_filter(8.25, "original")

    def test_color_pop_keeps_full_ad_inside_a_visible_frame(self) -> None:
        filter_complex = build_preappended_hard_ad_visual_filter(8.25, "color_pop")

        self.assertIn("scale=1026:1824:force_original_aspect_ratio=decrease", filter_complex)
        self.assertIn("color=0x081A2B", filter_complex)
        self.assertIn("contrast=1.06:saturation=1.08", filter_complex)

    def test_inset_blur_filter_preserves_full_ad_foreground_and_audio_concat(self) -> None:
        filter_complex = build_hard_ad_filter_complex("0:a", "1:a", "inset_blur")

        self.assertIn("split=2", filter_complex)
        self.assertIn("scale=972:1728:force_original_aspect_ratio=decrease", filter_complex)
        self.assertIn("overlay=(W-w)/2:(H-h)/2", filter_complex)
        self.assertIn("[0:a]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a0]", filter_complex)
        self.assertIn("[1:a]aformat=sample_rates=44100:channel_layouts=stereo,aresample=44100[a1]", filter_complex)
        self.assertIn("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]", filter_complex)

    def test_original_filter_does_not_apply_inset_or_blur(self) -> None:
        filter_complex = build_hard_ad_filter_complex("2:a", "3:a", "original")

        self.assertIn("scale=1080:1920:force_original_aspect_ratio=decrease", filter_complex)
        self.assertNotIn("gblur", filter_complex)
        self.assertNotIn("overlay=(W-w)/2:(H-h)/2", filter_complex)

    def test_append_is_atomic_and_validates_main_plus_ad_duration(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "ads"
            ads_dir.mkdir()
            main = root / "main.mp4"
            ad_path = ads_dir / "tail.mp4"
            output = root / "final.mp4"
            for path, color, frequency in (
                (main, "blue", "440"),
                (ad_path, "red", "660"),
            ):
                subprocess.run(
                    [
                        "ffmpeg", "-y",
                        "-f", "lavfi", "-i", f"color=c={color}:s=320x568:r=30:d=0.8",
                        "-f", "lavfi", "-i", f"sine=frequency={frequency}:duration=0.8",
                        "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                        str(path),
                    ],
                    check=True,
                    capture_output=True,
                )
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir):
                result = hard_ads.append_hard_ad_to_video(
                    main_video=main,
                    ad={"filename": "tail.mp4"},
                    output_path=output,
                    variant_profile={"hardAdMode": "original"},
                )

            metadata = hard_ads.probe_video(result)
            self.assertEqual(result, output)
            self.assertTrue(metadata["hasAudio"])
            self.assertAlmostEqual(float(metadata["durationSec"]), 1.6, delta=0.25)
            self.assertEqual(list(root.glob(".*.part.mp4")), [])

    def test_failed_append_leaves_an_existing_final_untouched(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "ads"
            ads_dir.mkdir()
            main = root / "main.mp4"
            ad_path = ads_dir / "tail.mp4"
            output = root / "final.mp4"
            main.write_bytes(b"main")
            ad_path.write_bytes(b"ad")
            output.write_bytes(b"existing-final")
            metadata = {
                "durationSec": 4.0,
                "width": 1080,
                "height": 1920,
                "videoCodec": "h264",
                "pixelFormat": "yuv420p",
                "audioCodec": "aac",
                "audioSampleRate": 44100,
                "audioChannelLayout": "stereo",
                "fps": 30.0,
                "hasAudio": True,
            }
            failed = subprocess.CompletedProcess([], 1, stdout="", stderr="encode failed")
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "probe_video", return_value=metadata
            ), mock.patch.object(
                hard_ads, "_append_hard_ad_stream_copy", side_effect=RuntimeError("copy failed")
            ), mock.patch.object(hard_ads.subprocess, "run", return_value=failed):
                with self.assertRaisesRegex(RuntimeError, "encode failed"):
                    hard_ads.append_hard_ad_to_video(
                        main_video=main,
                        ad={"filename": "tail.mp4"},
                        output_path=output,
                        variant_profile={"hardAdMode": "original"},
                    )

            self.assertEqual(output.read_bytes(), b"existing-final")
            self.assertEqual(list(root.glob(".*.part.mp4")), [])

    def test_growth_hard_ads_enter_the_remix_input(self) -> None:
        self.assertTrue(should_preappend_hard_ad_to_source({"project_mode": "growth", "hard_ad_id": "ad_1"}))
        self.assertFalse(should_preappend_hard_ad_to_source({"project_mode": "ad", "hard_ad_id": "ad_1"}))
        self.assertFalse(should_preappend_hard_ad_to_source({"project_mode": "growth", "hard_ad_id": ""}))

    def test_legacy_preappend_requires_the_exact_worker_generated_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir) / "job_123"
            source = work_dir / "job_123_source_with_hard_ad.mp4"
            malicious_name = Path(tmp_dir) / "upload_source_with_hard_ad.mp4"

            self.assertTrue(path_looks_like_hard_ad_source(source))
            self.assertTrue(
                row_has_preappended_hard_ad_source(
                    {"id": "job_123", "work_dir": str(work_dir), "original_path": str(source)}
                )
            )
            self.assertFalse(
                row_has_preappended_hard_ad_source(
                    {"id": "job_123", "work_dir": str(work_dir), "original_path": str(malicious_name)}
                )
            )

    def test_creator_cleanup_stops_before_the_preappended_hard_ad(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            row = {
                "id": "job_1",
                "work_dir": str(work_dir),
                "hard_ad_id": "ad_1",
                "original_path": str(work_dir / "job_1_source_with_hard_ad.mp4"),
            }
            with mock.patch.object(
                pipeline, "get_hard_ad", return_value={"id": "ad_1", "durationSec": 10.0}
            ):
                analysis_end = pipeline._creator_analysis_end(row, Path(row["original_path"]), 42.0)

            self.assertEqual(analysis_end, 32.0)
            self.assertEqual(
                pipeline._segments_before_time(
                    [
                        {"start": 30.0, "end": 33.0, "text": "source outro"},
                        {"start": 33.0, "end": 38.0, "text": "brand hard ad CTA"},
                    ],
                    analysis_end,
                ),
                [{"start": 30.0, "end": 32.0, "text": "source outro"}],
            )

    def test_local_final_append_skips_preappended_source(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            final_output = work_dir / "final.mp4"
            row = {
                "id": "job_1",
                "work_dir": str(work_dir),
                "project_mode": "growth",
                "hard_ad_id": "ad_1",
                "original_path": str(work_dir / "job_1_source_with_hard_ad.mp4"),
            }

            with mock.patch.object(pipeline, "append_hard_ad_to_video") as append:
                result = pipeline._append_hard_ad_if_configured("job_1", row, final_output, work_dir)

            self.assertEqual(result, final_output)
            append.assert_not_called()

    def test_prepare_remix_source_includes_hard_ad_before_rendering(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = work_dir / "source.mp4"
            source.write_bytes(b"source-video")
            row = {"project_mode": "growth", "hard_ad_id": "ad_1"}
            expected = work_dir / "job_1_source_with_hard_ad.mp4"

            def fake_append(*, main_video: Path, ad: dict, output_path: Path, variant_profile=None) -> Path:
                self.assertEqual(main_video, source)
                self.assertEqual(ad["id"], "ad_1")
                output_path.write_bytes(b"combined" * 256)
                return output_path

            with mock.patch.object(
                pipeline, "normalize_source_video"
            ) as normalize, mock.patch.object(
                pipeline, "get_hard_ad", return_value={"id": "ad_1"}
            ), mock.patch.object(
                pipeline, "append_hard_ad_to_video", side_effect=fake_append
            ) as append, mock.patch.object(
                pipeline, "update_job"
            ) as update_job:
                result = pipeline.prepare_remix_source_video("job_1", row, source, work_dir)

            self.assertEqual(result, expected)
            normalize.assert_not_called()
            append.assert_called_once()
            update_job.assert_any_call(
                "job_1", {"original_path": str(expected), "work_dir": str(work_dir)}
            )

    def test_prepare_remix_source_does_not_append_hard_ad_twice(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = work_dir / "job_1_source_with_hard_ad.mp4"
            source.write_bytes(b"already-combined")
            row = {"project_mode": "growth", "hard_ad_id": "ad_1"}

            with mock.patch.object(pipeline, "append_hard_ad_to_video") as append, mock.patch.object(
                pipeline, "update_job"
            ) as update_job:
                result = pipeline.prepare_remix_source_video("job_1", row, source, work_dir)

            self.assertEqual(result, source)
            append.assert_not_called()
            update_job.assert_called_once_with(
                "job_1", {"original_path": str(source), "work_dir": str(work_dir)}
            )

    def test_server_final_append_skips_preappended_source(self) -> None:
        from app import main as worker_main

        with tempfile.TemporaryDirectory() as tmp_dir:
            final_output = Path(tmp_dir) / "final.mp4"
            row = {
                "id": "job_1",
                "work_dir": str(Path(tmp_dir)),
                "project_mode": "growth",
                "hard_ad_id": "ad_1",
                "original_path": str(Path(tmp_dir) / "job_1_source_with_hard_ad.mp4"),
            }

            with mock.patch.object(worker_main, "append_hard_ad_to_video") as append:
                result = worker_main._append_hard_ad_for_job("job_1", row, final_output)

            self.assertEqual(result, final_output)
            append.assert_not_called()

    def test_server_prepares_the_same_remix_input_for_remote_workers(self) -> None:
        from app import main as worker_main

        def fake_append(*, main_video: Path, ad: dict, output_path: Path, variant_profile=None) -> Path:
            output_path.write_bytes(b"combined" * 256)
            return output_path

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "upload.mp4"
            source.write_bytes(b"source-video")
            jobs_dir = root / "jobs"
            row = {"id": "job_1", "work_dir": "", "project_mode": "growth", "hard_ad_id": "ad_1"}

            with mock.patch.object(worker_main, "JOBS_DIR", jobs_dir), mock.patch.object(
                worker_main, "get_hard_ad", return_value={"id": "ad_1"}
            ), mock.patch.object(
                worker_main, "append_hard_ad_to_video", side_effect=fake_append
            ) as append, mock.patch.object(worker_main, "update_job") as update_job:
                result = worker_main._prepare_worker_source_with_hard_ad(row, source)

            expected = jobs_dir / "job_1" / "job_1_source_with_hard_ad.mp4"
            self.assertEqual(result, expected)
            append.assert_called_once()
            update_job.assert_any_call(
                "job_1", {"original_path": str(expected), "work_dir": str(jobs_dir / "job_1")}
            )

    def test_growth_final_stage_refuses_to_append_an_unchanged_hard_ad(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            final_output = work_dir / "final.mp4"
            row = {
                "id": "job_1",
                "work_dir": str(work_dir),
                "project_mode": "growth",
                "hard_ad_id": "ad_1",
                "original_path": str(work_dir / "raw_original.mp4"),
            }

            with mock.patch.object(pipeline, "_remote_worker_mode", return_value=False), mock.patch.object(
                pipeline, "get_hard_ad", return_value={"id": "ad_1"}
            ), mock.patch.object(pipeline, "append_hard_ad_to_video") as append, mock.patch.object(
                pipeline, "update_job"
            ):
                with self.assertRaisesRegex(RuntimeError, "refusing to append an unchanged ad"):
                    pipeline._append_hard_ad_if_configured(
                        "job_1", row, final_output, work_dir
                    )

            append.assert_not_called()

    def test_variant_with_different_ad_does_not_inherit_parent_preappend_marker(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            child_work = root / "child"
            parent_work = root / "parent"
            child_work.mkdir()
            parent_work.mkdir()
            final_output = child_work / "final.mp4"
            child = {
                "id": "child",
                "parent_job_id": "parent",
                "work_dir": str(child_work),
                "hard_ad_id": "ad_2",
                "original_path": str(child_work / "raw.mp4"),
            }
            parent = {
                "id": "parent",
                "work_dir": str(parent_work),
                "hard_ad_id": "ad_1",
                "original_path": str(parent_work / "parent_source_with_hard_ad.mp4"),
            }

            with mock.patch.object(pipeline, "_remote_worker_mode", return_value=False), mock.patch.object(
                pipeline, "get_job_row", return_value=parent
            ), mock.patch.object(
                pipeline, "get_hard_ad", return_value={"id": "ad_2"}
            ), mock.patch.object(
                pipeline, "append_hard_ad_to_video", return_value=child_work / "child_with_hard_ad.mp4"
            ) as append, mock.patch.object(pipeline, "update_job"):
                with self.assertRaisesRegex(RuntimeError, "refusing to append an unchanged ad"):
                    pipeline._append_hard_ad_if_configured(
                        "child", child, final_output, child_work
                    )

            append.assert_not_called()

    def test_batch_variant_with_a_different_hard_ad_runs_the_full_remix_path(self) -> None:
        from app import pipeline

        child = {
            "id": "child",
            "parent_job_id": "parent",
            "project_mode": "growth",
            "hard_ad_id": "ad_2",
            "variant_index": 2,
            "subtitle_template_id": "signal-yellow",
            "subtitle_position": "bottom",
            "selected_character_ids": '["stewie_clean", "peter_kled"]',
        }
        parent = {
            "id": "parent",
            "project_mode": "growth",
            "hard_ad_id": "ad_1",
        }

        with tempfile.TemporaryDirectory() as tmp_dir, mock.patch.object(
            pipeline, "JOBS_DIR", Path(tmp_dir)
        ), mock.patch.object(
            pipeline, "get_job_row", side_effect=lambda job_id: parent if job_id == "parent" else child
        ), mock.patch.object(
            pipeline, "render_batch_variant_job"
        ) as render_batch, mock.patch.object(
            pipeline, "ensure_local_original", side_effect=RuntimeError("full remix path reached")
        ) as ensure_source, mock.patch.object(
            pipeline, "update_job"
        ), mock.patch.object(
            pipeline, "refund_failed_job_credits"
        ), mock.patch.object(
            pipeline, "set_current_job_context"
        ), mock.patch.object(
            pipeline, "update_current_job_work_dir"
        ), mock.patch.object(
            pipeline, "clear_current_job_context"
        ), mock.patch.object(
            pipeline, "write_variant_visual_profile"
        ):
            pipeline.process_queued_job("child")

        render_batch.assert_not_called()
        ensure_source.assert_called_once()


class HardAdHealthTests(unittest.TestCase):
    def test_missing_enabled_file_is_disabled_in_server_list(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            index.write_text(
                '{"ads":[{"id":"ad_missing","filename":"gone.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ):
                rows = list_hard_ads()
                enabled_rows = list_hard_ads(enabled_only=True)

        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0]["configuredEnabled"])
        self.assertFalse(rows[0]["enabled"])
        self.assertEqual(rows[0]["health"], "missing")
        self.assertEqual(rows[0]["healthReason"], "file_missing")
        self.assertEqual(enabled_rows, [])

    def test_hard_ad_api_exposes_authoritative_disabled_health(self) -> None:
        from fastapi.testclient import TestClient
        from app import hard_ads
        from app import main as worker_main

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            index.write_text(
                '{"ads":[{"id":"ad_missing","filename":"gone.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            client = TestClient(worker_main.app, client=("127.0.0.1", 50000))
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ), mock.patch.dict(os.environ, {"WORKER_PROXY_TOKEN": ""}):
                response = client.get("/api/hard-ads")

        self.assertEqual(response.status_code, 200)
        row = response.json()["hardAds"][0]
        self.assertTrue(row["configuredEnabled"])
        self.assertFalse(row["enabled"])
        self.assertEqual(row["health"], "missing")

    def test_empty_file_fails_closed_before_probe(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            (ads_dir / "empty.mp4").touch()
            index.write_text(
                '{"ads":[{"id":"ad_empty","filename":"empty.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ), mock.patch.object(hard_ads, "probe_video") as probe:
                row = get_hard_ad("ad_empty")

        self.assertIsNotNone(row)
        assert row is not None
        self.assertFalse(row["enabled"])
        self.assertEqual(row["health"], "unavailable")
        self.assertEqual(row["healthReason"], "file_empty")
        probe.assert_not_called()

    def test_current_file_is_read_and_probed_before_remaining_enabled(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            (ads_dir / "healthy.mp4").write_bytes(b"video-bytes")
            index.write_text(
                '{"ads":[{"id":"ad_ok","filename":"healthy.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            metadata = {
                "durationSec": 4.25,
                "width": 1080,
                "height": 1920,
                "size": 11,
                "hasAudio": True,
            }
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ), mock.patch.object(hard_ads, "probe_video", return_value=metadata) as probe:
                row = get_hard_ad("ad_ok")

        self.assertIsNotNone(row)
        assert row is not None
        self.assertTrue(row["enabled"])
        self.assertTrue(row["configuredEnabled"])
        self.assertEqual(row["health"], "available")
        self.assertEqual(row["durationSec"], 4.25)
        probe.assert_called_once_with(ads_dir / "healthy.mp4")

    def test_invalid_video_file_fails_closed(self) -> None:
        from app import hard_ads

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            ads_dir = root / "hard_ads"
            index = ads_dir / "hard_ads.json"
            ads_dir.mkdir()
            (ads_dir / "invalid.mp4").write_bytes(b"not-a-video")
            index.write_text(
                '{"ads":[{"id":"ad_bad","filename":"invalid.mp4","enabled":true}]}',
                encoding="utf-8",
            )
            with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                hard_ads, "HARD_ADS_INDEX", index
            ), mock.patch.object(
                hard_ads,
                "probe_video",
                return_value={"durationSec": 0, "width": 0, "height": 0, "size": 11},
            ):
                row = get_hard_ad("ad_bad")

        self.assertIsNotNone(row)
        assert row is not None
        self.assertFalse(row["enabled"])
        self.assertEqual(row["health"], "unavailable")
        self.assertEqual(row["healthReason"], "invalid_video")

    def test_job_validation_rejects_missing_or_invalid_media_explicitly(self) -> None:
        from fastapi import HTTPException
        from app import main as worker_main

        for health, expected in [
            ("missing", "video file is missing"),
            ("unavailable", "unreadable or invalid"),
        ]:
            with self.subTest(health=health), mock.patch.object(
                worker_main,
                "get_hard_ad",
                return_value={
                    "id": "ad_broken",
                    "configuredEnabled": True,
                    "enabled": False,
                    "health": health,
                },
            ):
                with self.assertRaises(HTTPException) as raised:
                    worker_main._validated_hard_ad_id("ad_broken")
                self.assertEqual(raised.exception.status_code, 400)
                self.assertIn(expected, str(raised.exception.detail))


class BatchVariantHardAdOverlayTests(unittest.TestCase):
    def test_variant_hard_ad_remix_uses_transformed_tail_and_preserves_audio(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "composite.mp4"
            source.write_bytes(b"video")
            profile = {"is_variant": True, "hard_ad_mode": "inset_dark"}
            def fake_run(command, **_kwargs):
                Path(command[-1]).write_bytes(b"remixed-variant-video" * 128)

            with mock.patch.object(pipeline, "ffprobe_has_audio", return_value=True), mock.patch.object(
                pipeline, "run_process", side_effect=fake_run
            ) as run, mock.patch.object(pipeline, "validate_render_duration") as validate:
                output = pipeline._remix_preappended_hard_ad_for_variant(
                    input_path=source,
                    work_dir=root,
                    variant_job_id="job_demo_v4",
                    hard_ad_start_sec=8.25,
                    variant_profile=profile,
                )

            command = run.call_args.args[0]
            filter_complex = command[command.index("-filter_complex") + 1]
            self.assertIn("trim=start=0:end=8.250", filter_complex)
            self.assertIn("trim=start=8.250", filter_complex)
            self.assertIn("color=0x111111", filter_complex)
            self.assertEqual(command[command.index("-map") + 1], "[v]")
            self.assertIn("0:a:0", command)
            self.assertIn("copy", command)
            self.assertEqual(output, root / "job_demo_v4_hard_ad_remixed.mp4")
            validate.assert_called_once_with(source, output, "Batch hard-ad remix")
            audit = json.loads((root / "hard_ad_variant_remix.json").read_text(encoding="utf-8"))
            self.assertEqual(audit["version"], 2)
            self.assertEqual(audit["mode"], "inset_dark")
            self.assertEqual(audit["hardAdStartSec"], 8.25)
            self.assertTrue(audit["remixed"])
            self.assertNotEqual(audit["inputSha256"], audit["outputSha256"])

    def test_clips_variant_character_and_caption_timelines_before_hard_ad(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "parent-track.json"
            output = root / "variant-track.json"
            source.write_text(
                json.dumps({
                    "method": "reviewed",
                    "segments": [
                        {"start": 1.0, "end": 2.0, "speaker": "peter"},
                        {"start": 7.5, "end": 9.5, "speaker": "stewie"},
                        {"start": 10.0, "end": 11.0, "speaker": "peter"},
                    ],
                }),
                encoding="utf-8",
            )

            pipeline._write_timeline_before(source, output, 8.0)

            payload = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(payload["method"], "reviewed")
            self.assertEqual(payload["segments"], [
                {"start": 1.0, "end": 2.0, "speaker": "peter"},
                {"start": 7.5, "end": 8.0, "speaker": "stewie"},
            ])
            self.assertEqual(len(list(root.glob(".*.tmp"))), 0)

    def test_legacy_hard_ad_overlay_policy_clips_speakers_and_subtitles(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            speaker = root / "speaker.json"
            subtitle = root / "subtitle.json"
            payload = {
                "method": "reviewed",
                "segments": [
                    {"start": 6.0, "end": 7.5, "text": "body"},
                    {"start": 7.5, "end": 9.0, "text": "hard ad"},
                ],
            }
            speaker.write_text(json.dumps(payload), encoding="utf-8")
            subtitle.write_text(json.dumps(payload), encoding="utf-8")

            compose_speaker, compose_subtitle = pipeline._resolve_hard_ad_overlay_tracks(
                speaker_track=speaker,
                subtitle_track=subtitle,
                output_dir=root / "render",
                source_work_dir=root,
                hard_ad_start_sec=8.0,
            )

            self.assertEqual(compose_speaker.name, "speaker_track.pre_hard_ad.json")
            self.assertEqual(compose_subtitle.name, "subtitle_track.pre_hard_ad.json")
            for path in (compose_speaker, compose_subtitle):
                self.assertEqual(
                    json.loads(path.read_text(encoding="utf-8"))["segments"],
                    [
                        {"start": 6.0, "end": 7.5, "text": "body"},
                        {"start": 7.5, "end": 8.0, "text": "hard ad"},
                    ],
                )

    def test_extracted_hard_ad_keeps_our_speaker_and_subtitle_tracks(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            speaker = root / "speaker.json"
            subtitle = root / "subtitle.json"
            payload = {
                "segments": [
                    {"start": 7.5, "end": 9.0, "speaker": "stewie", "text": "hard ad"},
                ],
            }
            speaker.write_text(json.dumps(payload), encoding="utf-8")
            subtitle.write_text(json.dumps(payload), encoding="utf-8")
            (root / "hard_ad_master_remix.json").write_text(
                json.dumps(
                    {"visualStrategy": "extracted_source_broll_timeline_recomposition_v1"}
                ),
                encoding="utf-8",
            )

            compose_speaker, compose_subtitle = pipeline._resolve_hard_ad_overlay_tracks(
                speaker_track=speaker,
                subtitle_track=subtitle,
                output_dir=root / "render",
                source_work_dir=root,
                hard_ad_start_sec=8.0,
            )

            self.assertEqual(compose_speaker, speaker)
            self.assertEqual(compose_subtitle, subtitle)
            self.assertFalse((root / "render" / "speaker_track.pre_hard_ad.json").exists())
            self.assertFalse((root / "render" / "subtitle_track.pre_hard_ad.json").exists())

    def test_clips_legacy_snake_case_timeline_without_rewriting_key_shape(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            path = Path(tmp_dir) / "track.json"
            path.write_text(
                json.dumps([
                    {"start_sec": 1.0, "end_sec": 4.0, "text": "keep"},
                    {"start_sec": 4.0, "end_sec": 5.0, "text": "drop"},
                ]),
                encoding="utf-8",
            )

            pipeline._write_timeline_before(path, path, 3.0)

            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), [
                {"start_sec": 1.0, "end_sec": 3.0, "text": "keep"},
            ])


class HardAdUploadValidationTests(unittest.TestCase):
    def test_upload_rejects_overlong_or_over_4k_media_and_removes_the_copy(self) -> None:
        from app import hard_ads

        invalid_metadata = [
            {"durationSec": 61.0, "width": 1080, "height": 1920, "size": 100},
            {"durationSec": 8.0, "width": 4320, "height": 7680, "size": 100},
        ]
        for metadata in invalid_metadata:
            with self.subTest(metadata=metadata), tempfile.TemporaryDirectory() as tmp_dir:
                root = Path(tmp_dir)
                ads_dir = root / "hard_ads"
                index = ads_dir / "hard_ads.json"
                source = root / "source.mp4"
                source.write_bytes(b"video-bytes")
                with mock.patch.object(hard_ads, "HARD_ADS_DIR", ads_dir), mock.patch.object(
                    hard_ads, "HARD_ADS_INDEX", index
                ), mock.patch.object(hard_ads, "probe_video", return_value=metadata):
                    with self.assertRaisesRegex(ValueError, "60 seconds|4K"):
                        hard_ads.create_hard_ad_from_upload(
                            source_path=source,
                            original_name="source.mp4",
                            label="Too large",
                            brand="",
                            variant="",
                        )

                self.assertEqual(
                    [path.name for path in ads_dir.iterdir() if path.name != "hard_ads.json"],
                    [],
                )

    def test_video_api_refuses_an_unavailable_index_entry(self) -> None:
        from fastapi import HTTPException
        from app import main as worker_main

        with mock.patch.object(
            worker_main,
            "get_hard_ad",
            return_value={"id": "ad_bad", "filename": "bad.mp4", "health": "unavailable"},
        ):
            with self.assertRaises(HTTPException) as raised:
                worker_main.hard_ad_video("ad_bad")

        self.assertEqual(raised.exception.status_code, 404)
        self.assertIn("missing or unavailable", str(raised.exception.detail))


if __name__ == "__main__":
    unittest.main()
