from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.variant_visual_profile import (  # noqa: E402
    build_variant_visual_profile,
    profile_compose_args,
    profile_hard_ad_mode,
    profile_subtitle_template,
    profile_voice_variation,
    write_variant_visual_profile,
)


class VariantVisualProfileTests(unittest.TestCase):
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

        self.assertEqual([item["character_layout"] for item in profiles], ["normal", "swapped", "normal"])
        self.assertEqual([item["hard_ad_mode"] for item in profiles], ["original", "inset_blur", "color_pop"])
        self.assertGreater(len({item["subtitle_template_id"] for item in profiles}), 1)
        self.assertGreater(len({item["character_scale"] for item in profiles}), 1)

    def test_compose_args_include_layout_and_scale(self) -> None:
        profile = build_variant_visual_profile(
            job_id="job_demo_v2",
            parent_job_id="job_demo",
            variant_index=2,
            subtitle_template_id="signal-yellow",
        )

        args = profile_compose_args(profile)

        self.assertEqual(args[args.index("--character-layout") + 1], "swapped")
        self.assertEqual(args[args.index("--character-scale") + 1], "0.750")
        self.assertEqual(args[args.index("--stewie-scale") + 1], "0.820")
        self.assertEqual(args[args.index("--peter-scale") + 1], "0.840")
        self.assertEqual(args[args.index("--source-scale") + 1], "0.965")
        self.assertEqual(args[args.index("--source-x-offset-px") + 1], "24")
        self.assertEqual(args[args.index("--source-border-style") + 1], "soft_shadow")
        self.assertEqual(args[args.index("--peter-x-offset-px") + 1], "-18")
        self.assertEqual(args[args.index("--peter-drift-x-px") + 1], "-11")
        self.assertEqual(args[args.index("--stewie-drift-y-px") + 1], "-6")
        self.assertEqual(args[args.index("--character-drift-period-sec") + 1], "5.600")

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
