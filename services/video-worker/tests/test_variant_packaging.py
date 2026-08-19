from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

import cv2  # noqa: E402
import numpy as np  # noqa: E402

from app import pipeline, variant_uniqueness  # noqa: E402


class VariantCharacterMirrorTests(unittest.TestCase):
    @staticmethod
    def _write_test_png(path: Path) -> None:
        image = np.zeros((8, 8, 4), dtype=np.uint8)
        image[:, :4] = (255, 0, 0, 255)
        image[:, 4:] = (0, 255, 0, 255)
        cv2.imwrite(str(path), image)

    def test_variant_gets_horizontally_flipped_copy(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = work_dir / "peter_clean.png"
            self._write_test_png(source)
            profile = {"is_variant": True, "peter_mirror": True}

            mirrored = pipeline._mirrored_character_asset_for_variant(str(source), work_dir, profile, "peter_mirror")

            self.assertNotEqual(mirrored, str(source))
            self.assertTrue(Path(mirrored).exists())
            original = cv2.imread(str(source), cv2.IMREAD_UNCHANGED)
            flipped = cv2.imread(mirrored, cv2.IMREAD_UNCHANGED)
            self.assertTrue(np.array_equal(cv2.flip(original, 1), flipped))

    def test_mirror_disabled_returns_original_asset(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            source = work_dir / "peter_clean.png"
            self._write_test_png(source)

            for profile in (
                {"is_variant": True, "peter_mirror": False},
                {"is_variant": False, "peter_mirror": True},
                None,
            ):
                self.assertEqual(
                    pipeline._mirrored_character_asset_for_variant(str(source), work_dir, profile, "peter_mirror"),
                    str(source),
                )

    def test_brand_character_assets_are_never_mirrored(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            profile = {"is_variant": True, "peter_mirror": True}
            for name in ("peter_cluely_blue.png", "peter_dapital_black.png", "InterviewCoder_right_ab12cd.png", "levels_right_9f.png", "kled_left_00.png"):
                source = work_dir / name
                self._write_test_png(source)
                self.assertEqual(
                    pipeline._mirrored_character_asset_for_variant(str(source), work_dir, profile, "peter_mirror"),
                    str(source),
                )

    def test_render_profile_replays_persisted_generation_recipe(self) -> None:
        recipe = {
            "enabled": True,
            "weightsVersion": "frozen-version",
            "companyId": "cluely",
            "dimensions": ["subtitle_template", "subtitle_position"],
        }
        row = {
            "parent_job_id": "job_parent",
            "variant_index": 4,
            "selected_character_ids": json.dumps(["stewie_clean", "peter_cluely"]),
            "subtitle_template_id": "studio-white",
            "subtitle_position": "safe",
            "company_id": "cluely",
            "contract_json": json.dumps({"remixRecipe": recipe}),
        }

        with mock.patch(
            "app.variant_visual_profile.generation_recipe_snapshot",
            return_value={
                "enabled": True,
                "weightsVersion": "new-live-version",
                "companyId": "cluely",
                "dimensions": ["subtitle_template"],
            },
        ):
            profile = pipeline.variant_visual_profile_for_row("job_variant", row)

        self.assertEqual(profile["generation_recipe"], recipe)

    def test_branded_peter_stays_left_and_unmirrored_for_every_variant_seed(self) -> None:
        for parent_job_id, peter_id in (
            ("job_9ffe1e01", "peter_interviewcoder"),
            ("job_e07dd9cd", "peter_cluely"),
            ("job_dapital", "peter_dapital"),
            ("job_levels", "peter_levels_fyi"),
            ("job_kled", "peter_kled"),
        ):
            for variant_index in range(1, 13):
                profile = pipeline.variant_visual_profile_for_row(
                    f"{parent_job_id}_v{variant_index}_test",
                    {
                        "parent_job_id": parent_job_id,
                        "variant_index": variant_index,
                        "selected_character_ids": json.dumps(["stewie_clean", peter_id]),
                        "subtitle_template_id": "studio-white",
                        "subtitle_position": "safe",
                    },
                )
                compose_args = pipeline.profile_compose_args(profile)

                self.assertEqual(profile["character_layout"], "normal")
                self.assertFalse(profile["peter_mirror"])
                self.assertEqual(compose_args[compose_args.index("--character-layout") + 1], "normal")


class VariantOutroPadTests(unittest.TestCase):
    def test_outro_pad_is_seed_derived_within_range(self) -> None:
        first = pipeline._variant_outro_pad_sec({"is_variant": True, "seed": "job_demo:1"})
        repeat = pipeline._variant_outro_pad_sec({"is_variant": True, "seed": "job_demo:1"})
        second = pipeline._variant_outro_pad_sec({"is_variant": True, "seed": "job_demo:2"})

        self.assertEqual(first, repeat)
        self.assertNotEqual(first, second)
        for value in (first, second):
            self.assertGreaterEqual(value, 0.2)
            self.assertLessEqual(value, 1.0)

    def test_outro_pad_is_zero_for_parent_profile(self) -> None:
        self.assertEqual(pipeline._variant_outro_pad_sec({"is_variant": False}), 0.0)
        self.assertEqual(pipeline._variant_outro_pad_sec(None), 0.0)

    def test_apply_outro_pad_uses_tpad_and_apad(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            input_path = work_dir / "final.mp4"
            input_path.write_bytes(b"video" * 300_000)
            profile = {"is_variant": True, "seed": "job_demo:1"}

            def fake_run_process(args, cwd=None, on_heartbeat=None, heartbeat_sec=4.0):
                Path(str(args[-1])).write_bytes(b"video" * 300_000)
                return ""

            with mock.patch.object(pipeline, "ffprobe_has_audio", return_value=True), mock.patch.object(
                pipeline,
                "run_process",
                side_effect=fake_run_process,
            ) as run_process:
                output = pipeline._apply_variant_outro_pad(input_path, work_dir, profile)

            self.assertNotEqual(output, input_path)
            args = run_process.call_args.args[0]
            video_filter = args[args.index("-vf") + 1]
            audio_filter = args[args.index("-af") + 1]
            pad_sec = pipeline._variant_outro_pad_sec(profile)
            self.assertIn(f"tpad=stop_mode=clone:stop_duration={pad_sec:.3f}", video_filter)
            self.assertIn(f"apad=pad_dur={pad_sec:.3f}", audio_filter)

    def test_apply_outro_pad_skips_parent_profile(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            input_path = work_dir / "final.mp4"
            input_path.write_bytes(b"video" * 300_000)

            with mock.patch.object(pipeline, "run_process") as run_process:
                output = pipeline._apply_variant_outro_pad(input_path, work_dir, {"is_variant": False})

            self.assertEqual(output, input_path)
            run_process.assert_not_called()


class VariantMosaicFastConcatTests(unittest.TestCase):
    def test_parent_jobs_keep_fast_local_concat(self) -> None:
        self.assertTrue(
            pipeline._can_fast_concat_local_mosaic_segment(
                candidate={"source": "local-generated"},
                source_path=Path("/tmp/background.mp4"),
                source_duration_sec=6.0,
                segment_duration_sec=6.0,
                variant_index=0,
            )
        )

    def test_variant_jobs_never_emit_raw_shared_chunks(self) -> None:
        self.assertFalse(
            pipeline._can_fast_concat_local_mosaic_segment(
                candidate={"source": "local-generated"},
                source_path=Path("/tmp/background.mp4"),
                source_duration_sec=6.0,
                segment_duration_sec=6.0,
                variant_index=1,
            )
        )


class VariantUniquenessSiblingTests(unittest.TestCase):
    def test_report_persists_hashes_and_compares_against_siblings(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            parent_work_dir = Path(tmp_dir) / "parent"
            work_dir = Path(tmp_dir) / "variant"
            parent_work_dir.mkdir(parents=True)
            work_dir.mkdir(parents=True)
            sibling_hashes = ["ffffffffffffffff", "0000000000000000"]
            sibling_rms = [0.2, 0.3, 0.25]
            hashes_dir = parent_work_dir / "variant_hashes"
            hashes_dir.mkdir(parents=True)
            (hashes_dir / "job_demo_v1.json").write_text(
                json.dumps({"jobId": "job_demo_v1", "frameHashes": sibling_hashes, "audioRms": sibling_rms}),
                encoding="utf-8",
            )
            final_video = work_dir / "final.mp4"
            final_video.write_bytes(b"video")

            with mock.patch.object(variant_uniqueness, "_average_hashes", return_value=list(sibling_hashes)), mock.patch.object(
                variant_uniqueness,
                "_audio_rms_vector",
                return_value=list(sibling_rms),
            ):
                report_path = variant_uniqueness.write_variant_uniqueness_report(
                    job_id="job_demo_v2",
                    work_dir=work_dir,
                    final_video=final_video,
                    variant_profile={"is_variant": True, "seed": "job_demo:2"},
                    parent_work_dir=parent_work_dir,
                )

            report = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertEqual(report["siblingComparison"]["maxSiblingSimilarity"], 1.0)
            self.assertEqual(report["siblingComparison"]["closestSibling"], "job_demo_v1")
            self.assertEqual(report["audioSimilarity"]["maxSibling"], 1.0)
            self.assertEqual(report["audioSimilarity"]["closestSibling"], "job_demo_v1")
            persisted = json.loads((hashes_dir / "job_demo_v2.json").read_text(encoding="utf-8"))
            self.assertEqual(persisted["frameHashes"], sibling_hashes)
            self.assertEqual(persisted["audioRms"], sibling_rms)

    def test_report_has_no_sibling_comparison_without_parent_work_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            final_video = work_dir / "final.mp4"
            final_video.write_bytes(b"video")

            with mock.patch.object(variant_uniqueness, "_average_hashes", return_value=[]), mock.patch.object(
                variant_uniqueness,
                "_audio_rms_vector",
                return_value=[],
            ):
                report_path = variant_uniqueness.write_variant_uniqueness_report(
                    job_id="job_demo_v2",
                    work_dir=work_dir,
                    final_video=final_video,
                    variant_profile={"is_variant": True, "seed": "job_demo:2"},
                )

            report = json.loads(report_path.read_text(encoding="utf-8"))
            self.assertIsNone(report["siblingComparison"])
            self.assertIsNone(report["audioSimilarity"]["parent"])


if __name__ == "__main__":
    unittest.main()


class VariantMusicBedTests(unittest.TestCase):
    def test_parent_gets_no_bed(self):
        from app.pipeline import _variant_music_bed_choice
        self.assertIsNone(_variant_music_bed_choice({"is_variant": False, "seed": "x"}))
        self.assertIsNone(_variant_music_bed_choice(None))

    def test_seeded_choice_is_deterministic_and_varies_by_seed(self):
        from app.pipeline import _variant_music_bed_choice, MUSIC_BED_POOL_DIR
        if not MUSIC_BED_POOL_DIR.exists() or not any(MUSIC_BED_POOL_DIR.glob("*.mp3")):
            self.skipTest("music pool not present")
        a1 = _variant_music_bed_choice({"is_variant": True, "seed": "job:1"})
        a2 = _variant_music_bed_choice({"is_variant": True, "seed": "job:1"})
        self.assertEqual(a1, a2)
        picks = {
            _variant_music_bed_choice({"is_variant": True, "seed": f"job:{i}"})[:2]
            for i in range(12)
        }
        self.assertGreaterEqual(len(picks), 6, "seeds must spread across tracks/offsets")
        for choice in picks:
            self.assertTrue(str(choice[0]).endswith(".mp3"))
        volumes = [
            _variant_music_bed_choice({"is_variant": True, "seed": f"job:{i}"})[2]
            for i in range(12)
        ]
        self.assertTrue(all(0.05 <= v <= 0.095 for v in volumes), volumes)
