from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.variant_visual_profile import (  # noqa: E402
    BACKGROUND_GRADE_CYCLE,
    CHARACTER_MOTION_CYCLE,
    CHARACTER_OFFSET_CYCLE,
    CHARACTER_SCALE_CYCLE,
    PETER_SCALE_CYCLE,
    SOURCE_TRANSFORM_CYCLE,
    STEWIE_SCALE_CYCLE,
    build_variant_visual_profile,
    generation_recipe_context,
    generation_recipe_snapshot,
    profile_compose_args,
    profile_hard_ad_mode,
    profile_subtitle_template,
    profile_voice_variation,
    select_variant_subtitle_template,
    _reset_generation_weights_cache_for_tests,
    write_variant_visual_profile,
)


def _expected_cycle_index(seed: str, dimension: str, cycle_length: int) -> int:
    return int(hashlib.sha256(f"{seed}:{dimension}".encode()).hexdigest()[:8], 16) % cycle_length


class VariantVisualProfileTests(unittest.TestCase):
    def tearDown(self) -> None:
        _reset_generation_weights_cache_for_tests()

    def test_profile_is_deterministic_for_same_job_and_variant(self) -> None:
        first = build_variant_visual_profile(
            job_id="job_demo_v2",
            parent_job_id="job_demo",
            variant_index=2,
            subtitle_template_id="signal-yellow",
        )
        second = build_variant_visual_profile(
            job_id="job_demo_v2",
            parent_job_id="job_demo",
            variant_index=2,
            subtitle_template_id="signal-yellow",
        )

        self.assertEqual(first, second)

    def test_forge_weights_bias_but_do_not_unbound_subtitle_choices(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            cache = Path(tmp_dir) / "generation-weights.json"
            cache.write_text(
                json.dumps(
                    {
                        "cluely": {
                            "subtitle_template": {
                                "signal-yellow": 0.5,
                                "studio-white": 2.0,
                                "arc-blue": 0.5,
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )
            with mock.patch.dict(
                os.environ,
                {
                    "PARKOURFORGE_USE_FORGE_WEIGHTS": "1",
                    "FORGE_WEIGHTS_CACHE_PATH": str(cache),
                },
                clear=False,
            ):
                _reset_generation_weights_cache_for_tests()
                picks = [
                    select_variant_subtitle_template(
                        "signal-yellow", index, f"job:{index}", "cluely"
                    )
                    for index in range(1, 401)
                ]
                snapshot = generation_recipe_snapshot("cluely")

        self.assertGreater(picks.count("studio-white"), picks.count("signal-yellow"))
        self.assertTrue(set(picks).issubset(set([
            "signal-yellow",
            "studio-white",
            "arc-blue",
            "signal-yellow-boxed",
            "studio-white-boxed",
            "arc-blue-boxed",
        ])))
        self.assertEqual(len(str(snapshot["weightsVersion"])), 16)
        self.assertIn("subtitle_template", snapshot["dimensions"])

    def test_forge_weights_are_byte_neutral_when_flag_is_off(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            cache = Path(tmp_dir) / "generation-weights.json"
            cache.write_text(
                '{"cluely":{"subtitle_template":{"studio-white":2}}}',
                encoding="utf-8",
            )
            with mock.patch.dict(
                os.environ,
                {"FORGE_WEIGHTS_CACHE_PATH": str(cache)},
                clear=False,
            ):
                os.environ.pop("PARKOURFORGE_USE_FORGE_WEIGHTS", None)
                _reset_generation_weights_cache_for_tests()
                actual = select_variant_subtitle_template(
                    "signal-yellow", 7, "job:7", "cluely"
                )
        expected_choices = [
            "signal-yellow",
            "studio-white",
            "arc-blue",
            "signal-yellow-boxed",
            "studio-white-boxed",
            "arc-blue-boxed",
        ]
        expected = expected_choices[
            _expected_cycle_index("job:7", "subtitle_template", len(expected_choices))
        ]
        self.assertEqual(actual, expected)

    def test_enabled_flag_without_valid_company_weights_does_not_stamp_recipe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            missing = Path(tmp_dir) / "missing.json"
            with mock.patch.dict(
                os.environ,
                {
                    "PARKOURFORGE_USE_FORGE_WEIGHTS": "1",
                    "FORGE_WEIGHTS_CACHE_PATH": str(missing),
                },
                clear=False,
            ):
                _reset_generation_weights_cache_for_tests()
                snapshot = generation_recipe_snapshot("cluely")

        self.assertFalse(snapshot["enabled"])
        self.assertIsNone(snapshot["weightsVersion"])
        self.assertEqual(snapshot["dimensions"], [])

    def test_creation_context_freezes_weights_across_cache_rotation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            cache = Path(tmp_dir) / "generation-weights.json"
            cache.write_text(
                json.dumps(
                    {
                        "cluely": {
                            "subtitle_template": {
                                "signal-yellow": 2.0,
                                "studio-white": 0.5,
                            }
                        }
                    }
                ),
                encoding="utf-8",
            )
            with mock.patch.dict(
                os.environ,
                {
                    "PARKOURFORGE_USE_FORGE_WEIGHTS": "1",
                    "FORGE_WEIGHTS_CACHE_PATH": str(cache),
                },
                clear=False,
            ):
                _reset_generation_weights_cache_for_tests()
                first_snapshot, first_payload = generation_recipe_context("cluely")
                first_picks = [
                    select_variant_subtitle_template(
                        "signal-yellow",
                        index,
                        f"job:{index}",
                        "cluely",
                        generation_weights=first_payload,
                    )
                    for index in range(1, 101)
                ]
                cache.write_text(
                    json.dumps(
                        {
                            "cluely": {
                                "subtitle_template": {
                                    "signal-yellow": 0.5,
                                    "studio-white": 2.0,
                                }
                            }
                        }
                    ),
                    encoding="utf-8",
                )
                _reset_generation_weights_cache_for_tests()
                second_snapshot, second_payload = generation_recipe_context("cluely")
                frozen_picks = [
                    select_variant_subtitle_template(
                        "signal-yellow",
                        index,
                        f"job:{index}",
                        "cluely",
                        generation_weights=first_payload,
                    )
                    for index in range(1, 101)
                ]
                second_picks = [
                    select_variant_subtitle_template(
                        "signal-yellow",
                        index,
                        f"job:{index}",
                        "cluely",
                        generation_weights=second_payload,
                    )
                    for index in range(1, 101)
                ]

        self.assertEqual(frozen_picks, first_picks)
        self.assertNotEqual(second_picks, first_picks)
        self.assertNotEqual(first_snapshot["weightsVersion"], second_snapshot["weightsVersion"])

    def test_first_variants_rotate_visual_dimensions(self) -> None:
        profiles = [
            build_variant_visual_profile(
                job_id=f"job_demo_v{index}",
                parent_job_id="job_demo",
                variant_index=index,
                subtitle_template_id="signal-yellow",
            )
            for index in range(1, 4)
        ]

        expected_layouts = [
            "swapped" if _expected_cycle_index(f"job_demo:{index}", "layout", 2) else "normal"
            for index in range(1, 4)
        ]
        self.assertEqual([item["character_layout"] for item in profiles], expected_layouts)
        self.assertEqual([item["hard_ad_mode"] for item in profiles], ["inset_blur", "color_pop", "inset_dark"])
        self.assertNotIn("original", [item["hard_ad_mode"] for item in profiles])
        all_modes = [
            build_variant_visual_profile(
                job_id=f"job_demo_v{index}",
                parent_job_id="job_demo",
                variant_index=index,
            )["hard_ad_mode"]
            for index in range(1, 66)
        ]
        self.assertNotIn("original", all_modes)
        self.assertGreater(len({item["subtitle_template_id"] for item in profiles}), 1)
        self.assertGreater(len({item["character_scale"] for item in profiles}), 1)

    def test_per_dimension_hash_selection_is_seed_derived(self) -> None:
        seed = "job_demo:7"
        profile = build_variant_visual_profile(
            job_id="job_demo_v7",
            parent_job_id="job_demo",
            variant_index=7,
            subtitle_template_id="signal-yellow",
        )

        self.assertEqual(profile["seed"], seed)
        self.assertEqual(
            profile["source_transform"],
            SOURCE_TRANSFORM_CYCLE[_expected_cycle_index(seed, "source_transform", len(SOURCE_TRANSFORM_CYCLE))],
        )
        self.assertEqual(
            profile["background_grade"],
            BACKGROUND_GRADE_CYCLE[_expected_cycle_index(seed, "background_grade", len(BACKGROUND_GRADE_CYCLE))],
        )
        self.assertEqual(
            profile["character_offset"],
            CHARACTER_OFFSET_CYCLE[_expected_cycle_index(seed, "character_offset", len(CHARACTER_OFFSET_CYCLE))],
        )
        self.assertEqual(
            profile["character_motion"],
            CHARACTER_MOTION_CYCLE[_expected_cycle_index(seed, "character_motion", len(CHARACTER_MOTION_CYCLE))],
        )
        self.assertEqual(
            profile["character_scale"],
            CHARACTER_SCALE_CYCLE[_expected_cycle_index(seed, "character_scale", len(CHARACTER_SCALE_CYCLE))],
        )
        self.assertEqual(
            profile["stewie_scale"],
            STEWIE_SCALE_CYCLE[_expected_cycle_index(seed, "stewie_scale", len(STEWIE_SCALE_CYCLE))],
        )
        self.assertEqual(
            profile["peter_scale"],
            PETER_SCALE_CYCLE[_expected_cycle_index(seed, "peter_scale", len(PETER_SCALE_CYCLE))],
        )
        self.assertEqual(profile["peter_mirror"], bool(_expected_cycle_index(seed, "peter_mirror", 2)))
        self.assertEqual(profile["stewie_mirror"], bool(_expected_cycle_index(seed, "stewie_mirror", 2)))

    def test_variant_dimensions_reach_all_cycle_entries(self) -> None:
        # The old shared cycle index (variant_index - 1) % 5 left the sixth
        # entry of every 6-entry cycle dead; the hash selection revives it.
        reached: dict[str, set[int]] = {"source_transform": set(), "background_grade": set(), "character_offset": set(), "character_motion": set()}
        for index in range(1, 41):
            profile = build_variant_visual_profile(
                job_id=f"job_demo_v{index}",
                parent_job_id="job_demo",
                variant_index=index,
            )
            reached["source_transform"].add(SOURCE_TRANSFORM_CYCLE.index(profile["source_transform"]))
            reached["background_grade"].add(BACKGROUND_GRADE_CYCLE.index(profile["background_grade"]))
            reached["character_offset"].add(CHARACTER_OFFSET_CYCLE.index(profile["character_offset"]))
            reached["character_motion"].add(CHARACTER_MOTION_CYCLE.index(profile["character_motion"]))

        for dimension, indexes in reached.items():
            self.assertEqual(indexes, set(range(6)), f"{dimension} did not reach all cycle entries")

    def test_no_full_profile_period_five_repeats(self) -> None:
        keys = ("source_transform", "background_grade", "character_offset", "character_motion", "character_layout", "character_scale")
        for index in range(1, 11):
            first = build_variant_visual_profile(job_id=f"a_v{index}", parent_job_id="job_demo", variant_index=index)
            second = build_variant_visual_profile(job_id=f"b_v{index + 5}", parent_job_id="job_demo", variant_index=index + 5)
            self.assertFalse(
                all(first[key] == second[key] for key in keys),
                f"variant {index} and {index + 5} share a full visual profile",
            )

    def test_source_transform_cycle_never_scales_broll(self) -> None:
        self.assertTrue(SOURCE_TRANSFORM_CYCLE)
        self.assertEqual(
            {float(item["scale"]) for item in SOURCE_TRANSFORM_CYCLE},
            {1.0},
        )

    def test_compose_args_ignore_legacy_source_scale_profiles(self) -> None:
        for scale in (0.9, 1.0, 1.2):
            with self.subTest(scale=scale):
                args = profile_compose_args(
                    {"source_transform": {"scale": scale, "x": 0, "y": 0}}
                )
                self.assertEqual(args[args.index("--source-scale") + 1], "1.000")

    def test_mirror_flags_default_false_for_parent(self) -> None:
        parent = build_variant_visual_profile(job_id="job_demo", variant_index=None)

        self.assertFalse(parent["peter_mirror"])
        self.assertFalse(parent["stewie_mirror"])

    def test_compose_args_include_layout_and_scale(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job_demo_v2",
            parent_job_id="job_demo",
            variant_index=2,
            subtitle_template_id="signal-yellow",
        )

        args = profile_compose_args(profile)

        seed = "job_demo:2"
        source_transform = SOURCE_TRANSFORM_CYCLE[_expected_cycle_index(seed, "source_transform", len(SOURCE_TRANSFORM_CYCLE))]
        character_offset = CHARACTER_OFFSET_CYCLE[_expected_cycle_index(seed, "character_offset", len(CHARACTER_OFFSET_CYCLE))]
        character_motion = CHARACTER_MOTION_CYCLE[_expected_cycle_index(seed, "character_motion", len(CHARACTER_MOTION_CYCLE))]
        self.assertEqual(args[args.index("--character-layout") + 1], "swapped")
        self.assertEqual(args[args.index("--character-scale") + 1], "0.760")
        self.assertEqual(args[args.index("--stewie-scale") + 1], "0.860")
        self.assertEqual(args[args.index("--peter-scale") + 1], "0.820")
        self.assertEqual(args[args.index("--source-scale") + 1], f"{source_transform['scale']:.3f}")
        self.assertEqual(args[args.index("--source-x-offset-px") + 1], str(source_transform["x"]))
        self.assertEqual(args[args.index("--source-border-style") + 1], source_transform["border"])
        self.assertEqual(args[args.index("--peter-x-offset-px") + 1], str(character_offset["peter_x"]))
        self.assertEqual(args[args.index("--peter-drift-x-px") + 1], str(character_motion["peter_dx"]))
        self.assertEqual(args[args.index("--stewie-drift-y-px") + 1], str(character_motion["stewie_dy"]))
        self.assertEqual(args[args.index("--character-drift-period-sec") + 1], f"{character_motion['period_sec']:.3f}")

    def test_row_selected_subtitle_template_is_not_rotated_again(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job_demo_v2",
            parent_job_id="job_demo",
            variant_index=2,
            subtitle_template_id="studio-white",
            subtitle_position="bottom",
            subtitle_variant_already_selected=True,
        )

        self.assertEqual(profile_subtitle_template("studio-white", profile), "studio-white")
        self.assertEqual(profile["subtitle_position"], "bottom")

    def test_variant_profile_includes_voice_variation(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job_demo_v1",
            parent_job_id="job_demo",
            variant_index=1,
            subtitle_template_id="signal-yellow",
        )

        variation = profile_voice_variation(profile)

        self.assertEqual(variation["id"], "slightly-bright")
        self.assertGreater(variation["semitones"], 0.0)

    def test_non_variant_only_applies_smaller_characters(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job_demo",
            variant_index=None,
            subtitle_template_id="karaoke-solo-yellow-medium",
        )

        self.assertFalse(profile["is_variant"])
        self.assertEqual(profile["character_scale"], 0.78)
        self.assertEqual(profile["source_transform"]["scale"], 1.0)
        self.assertEqual(profile["character_motion"]["period_sec"], 0.0)
        self.assertEqual(profile_subtitle_template("karaoke-solo-yellow-medium", profile), "karaoke-solo-yellow-medium")
        self.assertEqual(profile_voice_variation(profile)["id"], "natural")
        self.assertEqual(profile_hard_ad_mode(profile), "original")

    def test_variant_profile_artifact_is_written_for_variants_only(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            variant = build_variant_visual_profile(
                job_id="job_demo_v1",
                parent_job_id="job_demo",
                variant_index=1,
                subtitle_template_id="signal-yellow",
            )
            non_variant = build_variant_visual_profile(job_id="job_demo", variant_index=None)

            variant_path = write_variant_visual_profile(work_dir, "job_demo_v1", variant)
            non_variant_path = write_variant_visual_profile(work_dir, "job_demo", non_variant)

            self.assertIsNotNone(variant_path)
            self.assertTrue(Path(str(variant_path)).exists())
            self.assertIsNone(non_variant_path)


if __name__ == "__main__":
    unittest.main()
