"""PARKOURFORGE_DIVERSIFY_OPENING (auto-attribution design §1, component 1).

Two contracts under test:
  * flag OFF (default): profiles, compose args, filter graphs, and start-sec
    math are byte-identical to the legacy behavior;
  * flag ON: every lever is deterministic from job/variant identity — same id,
    same output; no random, no re-rolls.
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.variant_visual_profile import (  # noqa: E402
    BACKGROUND_GRADE_CYCLE,
    BACKGROUND_HUE_CYCLE,
    CHARACTER_OFFSET_CYCLE,
    build_variant_visual_profile,
    diversify_opening_enabled,
    profile_compose_args,
)
from app import pipeline  # noqa: E402


class FlagParsingTests(unittest.TestCase):
    def test_default_off_and_strict_opt_in(self) -> None:
        with mock.patch.dict("os.environ", {}, clear=True):
            self.assertFalse(diversify_opening_enabled())
        for value in ("", "0", "false", "off", "maybe"):
            with mock.patch.dict("os.environ", {"PARKOURFORGE_DIVERSIFY_OPENING": value}):
                self.assertFalse(diversify_opening_enabled(), value)
        for value in ("1", "true", "yes", "on", " 1 "):
            with mock.patch.dict("os.environ", {"PARKOURFORGE_DIVERSIFY_OPENING": value}):
                self.assertTrue(diversify_opening_enabled(), value)


class Fnv1a64Tests(unittest.TestCase):
    def test_reference_vectors_and_determinism(self) -> None:
        self.assertEqual(pipeline._fnv1a64(""), 0xCBF29CE484222325)
        self.assertEqual(pipeline._fnv1a64("a"), 0xAF63DC4C8601EC8C)
        self.assertEqual(pipeline._fnv1a64("job_1:0"), pipeline._fnv1a64("job_1:0"))
        self.assertNotEqual(pipeline._fnv1a64("job_1:0"), pipeline._fnv1a64("job_1:1"))


class MasterProfileTests(unittest.TestCase):
    def test_flag_off_master_profile_is_legacy(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job_master", variant_index=0, diversify_opening=False,
        )
        self.assertFalse(profile["is_variant"])
        self.assertEqual(profile["character_layout"], "normal")
        self.assertEqual(profile["stewie_scale"], 0.86)
        self.assertEqual(profile["peter_scale"], 0.88)
        self.assertEqual(profile["character_offset"], CHARACTER_OFFSET_CYCLE[0])
        self.assertEqual(profile["background_grade"], BACKGROUND_GRADE_CYCLE[0])
        self.assertNotIn("hue", profile["background_grade"])
        self.assertNotIn("diversify_opening", profile)

    def test_flag_off_env_resolution_matches_explicit_false(self) -> None:
        with mock.patch.dict("os.environ", {}, clear=True):
            implicit = build_variant_visual_profile(job_id="job_env", variant_index=0)
        explicit = build_variant_visual_profile(
            job_id="job_env", variant_index=0, diversify_opening=False,
        )
        self.assertEqual(implicit, explicit)

    def test_flag_on_master_gets_seeded_mild_dimensions_only(self) -> None:
        first = build_variant_visual_profile(
            job_id="job_a", variant_index=0, diversify_opening=True,
        )
        again = build_variant_visual_profile(
            job_id="job_a", variant_index=0, diversify_opening=True,
        )
        self.assertEqual(first, again)  # deterministic — same id, same profile

        # Mild dimensions come from the seeded cycles.
        self.assertIn(first["stewie_scale"], [0.86, 0.82, 0.88, 0.80, 0.84])
        self.assertIn(first["peter_scale"], [0.88, 0.84, 0.86, 0.82, 0.85])
        self.assertIn(first["character_offset"], CHARACTER_OFFSET_CYCLE)
        grade = dict(first["background_grade"])
        hue = grade.pop("hue")
        self.assertIn(hue, BACKGROUND_HUE_CYCLE)
        self.assertIn(grade, BACKGROUND_GRADE_CYCLE)
        self.assertTrue(first["diversify_opening"])

        # Variant-only dimensions stay pinned on masters even under the flag.
        self.assertEqual(first["character_layout"], "normal")
        self.assertFalse(first["peter_mirror"])
        self.assertFalse(first["stewie_mirror"])
        self.assertEqual(first["character_scale"], 0.78)
        self.assertEqual(first["hard_ad_mode"], "original")
        self.assertEqual(first["voice_variation"], {"id": "natural", "semitones": 0.0})
        self.assertEqual(first["subtitle_template_id"], first["base_subtitle_template_id"])
        self.assertEqual(first["character_motion"]["period_sec"], 0.0)

    def test_flag_on_masters_differ_across_job_ids(self) -> None:
        mild = ("stewie_scale", "peter_scale", "character_offset", "background_grade")
        profiles = [
            build_variant_visual_profile(
                job_id=f"job_{index}", variant_index=0, diversify_opening=True,
            )
            for index in range(24)
        ]
        distinct = {
            tuple(str(profile[key]) for key in mild) for profile in profiles
        }
        self.assertGreater(len(distinct), 1)


class ComposeArgsTests(unittest.TestCase):
    def test_flag_off_args_have_no_hue_and_are_unchanged(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job_x", variant_index=0, diversify_opening=False,
        )
        args = profile_compose_args(profile)
        self.assertNotIn("--background-hue", args)
        # Legacy master arg values are pinned.
        self.assertEqual(args[args.index("--background-brightness") + 1], "0.0000")
        self.assertEqual(args[args.index("--background-saturation") + 1], "1.0000")

    def test_flag_on_args_emit_bounded_hue(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job_y", variant_index=0, diversify_opening=True,
        )
        args = profile_compose_args(profile)
        self.assertIn("--background-hue", args)
        hue = float(args[args.index("--background-hue") + 1])
        self.assertLessEqual(abs(hue), 3.0)
        self.assertGreaterEqual(abs(hue), 0.01)
        self.assertEqual(args, profile_compose_args(profile))  # deterministic

    def test_profile_without_hue_key_emits_no_hue_arg(self) -> None:
        self.assertNotIn(
            "--background-hue",
            profile_compose_args({"background_grade": {"brightness": 0.0, "contrast": 1.0, "saturation": 1.0}}),
        )


class BackgroundStartSecTests(unittest.TestCase):
    def test_default_path_is_untouched_by_the_new_parameter(self) -> None:
        kwargs = dict(
            seed=123456789,
            zero_based_index=3,
            pool_size=7,
            background_duration_sec=180.0,
            target_duration_sec=30.0,
        )
        self.assertEqual(
            pipeline._background_start_sec(**kwargs),
            pipeline._background_start_sec(**kwargs, wide_jitter_seed=None),
        )

    def test_wide_jitter_is_deterministic_bounded_and_seed_sensitive(self) -> None:
        max_start = 180.0 - 30.0 - 0.05
        values = set()
        for job in range(16):
            wide_seed = pipeline._fnv1a64(f"job_{job}:0")
            start = pipeline._background_start_sec(
                seed=987654321,
                zero_based_index=0,
                pool_size=7,
                background_duration_sec=180.0,
                target_duration_sec=30.0,
                wide_jitter_seed=wide_seed,
            )
            again = pipeline._background_start_sec(
                seed=987654321,
                zero_based_index=0,
                pool_size=7,
                background_duration_sec=180.0,
                target_duration_sec=30.0,
                wide_jitter_seed=wide_seed,
            )
            self.assertEqual(start, again)
            self.assertGreaterEqual(start, 0.0)
            self.assertLessEqual(start, max_start)
            values.add(round(start, 3))
        self.assertGreater(len(values), 1)

    def test_wide_jitter_returns_zero_when_clip_has_no_headroom(self) -> None:
        self.assertEqual(
            pipeline._background_start_sec(
                seed=42,
                zero_based_index=0,
                pool_size=1,
                background_duration_sec=8.0,
                target_duration_sec=8.0,
                wide_jitter_seed=pipeline._fnv1a64("job:0"),
            ),
            0.0,
        )


class MosaicSegmentFilterTests(unittest.TestCase):
    def test_zero_hue_filter_graph_is_byte_identical_to_legacy(self) -> None:
        seed = 246813579
        vf_default, variation_default = pipeline._mosaic_segment_filter(seed)
        vf_zero, variation_zero = pipeline._mosaic_segment_filter(seed, hue_deg=0.0)
        self.assertEqual(vf_default, vf_zero)
        self.assertEqual(variation_default, variation_zero)
        self.assertNotIn("hue=", vf_default)
        self.assertNotIn("hueDeg", variation_default)

    def test_nonzero_hue_appends_a_single_bounded_term(self) -> None:
        seed = 246813579
        vf_base, _ = pipeline._mosaic_segment_filter(seed)
        vf_hue, variation = pipeline._mosaic_segment_filter(seed, hue_deg=-2.5)
        self.assertEqual(vf_hue, f"{vf_base},hue=h=-2.50")
        self.assertEqual(variation["hueDeg"], -2.5)

    def test_seeded_hue_is_bounded_and_deterministic(self) -> None:
        for seed in (1, 999, 246813579, 2**31 - 1):
            hue = pipeline._seeded_background_hue_deg(seed)
            self.assertEqual(hue, pipeline._seeded_background_hue_deg(seed))
            self.assertGreaterEqual(hue, -3.0)
            self.assertLessEqual(hue, 3.0)


if __name__ == "__main__":
    unittest.main()
