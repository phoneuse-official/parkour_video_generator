from __future__ import annotations

import sys
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.creator_contamination import (  # noqa: E402
    CreatorContaminationError,
    SOURCE_AUTHOR_ALIASES,
    assert_no_forbidden_source_author_mentions,
    assert_segments_have_no_forbidden_source_author_mentions,
    build_creator_contamination_manifest,
    build_drop_timeline_spans,
    build_source_identity_spans,
    classify_creator_cta,
    complement_timeline_spans,
    filter_and_remap_segments,
    find_source_author_mentions,
    merge_timeline_spans,
    remap_span_after_cuts,
    remap_time_after_cuts,
    text_has_creator_visual_identity_leak,
)


def word_segments(words: list[str], *, start: float = 0.0, step: float = 0.3):
    return [
        {
            "start": round(start + index * step, 3),
            "end": round(start + (index + 1) * step, 3),
            "text": word,
        }
        for index, word in enumerate(words)
    ]


class CreatorIdentityTests(unittest.TestCase):
    def test_dotted_spaced_and_asr_aliases_resolve_to_exact_handles(self) -> None:
        cases = {
            "Follow @griffins.tech for more.": "griffins.tech",
            "Follow griffinstech for more.": "griffins.tech",
            "Follow Griffins dot Tech for more.": "griffins.tech",
            "Subscribe to Tech Nerd Peter.": "technerdpeter",
            "Check out code with Peter.": "codewith.peter",
            "Follow codewithpeter for more.": "codewith.peter",
            "Visit Code With Peter Griffin.": "codewithpetergriffin",
            "Find Full Stack Peter on Instagram.": "fullstackpeter",
            "Message Peter Code Logic.": "petercodelogic",
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertIn(expected, find_source_author_mentions(text))

    def test_short_ambiguous_names_are_never_aliases(self) -> None:
        normalized_aliases = {
            alias.casefold().strip()
            for aliases in SOURCE_AUTHOR_ALIASES.values()
            for alias in aliases
        }
        self.assertNotIn("peter", normalized_aliases)
        self.assertNotIn("griffin", normalized_aliases)
        self.assertEqual(find_source_author_mentions("Peter follows Griffin through the scene."), [])

    def test_possessive_handle_mentions_are_not_lost(self) -> None:
        cases = {
            "codewith.peter's tutorial": "codewith.peter",
            "griffins.tech's latest reel": "griffins.tech",
            "fullstackpeter's profile": "fullstackpeter",
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertIn(expected, find_source_author_mentions(text))

        self.assertEqual(find_source_author_mentions("Peter's code follows Griffin's example."), [])

    def test_handle_filter_can_be_scoped_to_the_actual_source_author(self) -> None:
        text = "Follow @griffins.tech, not @fullstackpeter."
        self.assertEqual(
            find_source_author_mentions(text, handles=["griffins.tech"]),
            ["griffins.tech"],
        )

    def test_unknown_handle_configuration_fails_closed(self) -> None:
        with self.assertRaises(ValueError):
            find_source_author_mentions("anything", handles=["peter"])


class CreatorCtaClassifierTests(unittest.TestCase):
    def test_identity_targeted_creator_ctas_are_detected(self) -> None:
        examples = [
            "Follow @griffins.tech for more AI tools.",
            "For more coding tips, follow code with Peter.",
            "Subscribe to Tech Nerd Peter.",
            "Check out Full Stack Peter.",
            "DM Peter Code Logic for the template.",
        ]
        for text in examples:
            with self.subTest(text=text):
                match = classify_creator_cta(text)
                self.assertTrue(match.contaminated)
                self.assertEqual(match.reason, "creator_identity_cta")
                self.assertTrue(match.matched_handles)

    def test_first_person_profile_ctas_are_detected_without_a_handle(self) -> None:
        examples = [
            "Follow me for daily coding tips.",
            "Follow for more AI tools.",
            "Check out my profile.",
            "Check my Instagram profile.",
            "The link is in my bio.",
            "Link in bio.",
            "DM me for the full checklist.",
            "Find me on Instagram.",
            "Follow for part two.",
            "Like and follow.",
            "Hit follow for more examples.",
        ]
        for text in examples:
            with self.subTest(text=text):
                match = classify_creator_cta(text)
                self.assertTrue(match.contaminated)
                self.assertEqual(match.reason, "first_person_profile_cta")

    def test_instruction_follow_does_not_hide_a_later_creator_cta(self) -> None:
        text = "Follow these steps first, then follow @griffins.tech for more."
        self.assertTrue(classify_creator_cta(text).contaminated)

    def test_instructional_follow_language_is_preserved(self) -> None:
        examples = [
            "Follow these steps to deploy the app.",
            "Follow the docs before changing the schema.",
            "Follow along while I open the terminal.",
            "Follow this workflow from @griffins.tech.",
            "Follow @codewith.peter's steps exactly.",
            "Instagram lets users follow developers.",
            "Peter follows the error stack until it reaches the database.",
        ]
        for text in examples:
            with self.subTest(text=text):
                self.assertFalse(classify_creator_cta(text).contaminated)

    def test_plain_author_attribution_is_not_a_timeline_cta(self) -> None:
        match = classify_creator_cta("Griffins Tech published this benchmark yesterday.")
        self.assertFalse(match.contaminated)
        self.assertEqual(match.matched_handles, ("griffins.tech",))

    def test_full_name_is_detected_only_when_a_creator_action_targets_it(self) -> None:
        match = classify_creator_cta("Follow Peter Griffin for more coding tips.")
        self.assertTrue(match.contaminated)
        self.assertEqual(match.matched_handles, ("codewithpetergriffin",))

        self.assertFalse(classify_creator_cta("Peter Griffin explains the code.").contaminated)
        self.assertFalse(classify_creator_cta("Peter follows Griffin through the scene.").contaminated)


class CreatorVisualLeakTextTests(unittest.TestCase):
    def test_exact_configured_handles_and_watermarked_handles_are_hard_signals(self) -> None:
        examples = [
            "@griffins.tech is visible in the upper corner",
            "@technerdpeter remains on the end card",
            "codewith.peter watermark remains",
            "@codewithpetergriffin profile overlay",
            "fullstackpeter is still visible",
            "@petercodelogic remains",
            "A watermark with @unlisted_creator remains visible",
            "Griffins Tech watermark remains",
            "Code With Peter profile is visible",
            "Full Stack Peter handle remains",
        ]
        for text in examples:
            with self.subTest(text=text):
                self.assertTrue(text_has_creator_visual_identity_leak(text))

    def test_high_specificity_creator_promotion_language_is_detected(self) -> None:
        examples = [
            "creator watermark remains",
            "Instagram username is visible",
            "Follow icon remains in the corner",
            "follow overlay is still shown",
            "Subscribe button remains visible",
            "Instagram profile page remains on screen",
            "source creator profile B-roll appears",
            "creator self-promo remains",
        ]
        for text in examples:
            with self.subTest(text=text):
                self.assertTrue(text_has_creator_visual_identity_leak(text))

    def test_ordinary_content_language_is_not_a_visual_creator_leak(self) -> None:
        examples = [
            "Follow these steps to update the code.",
            "The app contains a username field and a user profile screen.",
            "The product documentation explains how users subscribe to alerts.",
            "Peter follows Griffin through the scene.",
            "Griffins Tech published this benchmark yesterday.",
            "Code With Peter explains the algorithm.",
            "The GitHub watermark setting belongs to the demonstrated UI.",
            "No Instagram profile page or follow icon remains visible.",
            (
                "The extraction perfectly isolated the valid source panels while correctly "
                "applying full_green to the template gameplay, subtitles, character overlays, "
                "and the configured creator self-promotion card."
            ),
            "The source creator profile card was correctly identified and completely removed.",
        ]
        for text in examples:
            with self.subTest(text=text):
                self.assertFalse(text_has_creator_visual_identity_leak(text))

    def test_failed_or_unresolved_creator_cleanup_remains_a_hard_signal(self) -> None:
        examples = [
            "The pipeline failed to full_green the creator self-promotion card.",
            "The creator self-promotion card remains visible after full_green.",
            "The creator watermark was not removed.",
        ]
        for text in examples:
            with self.subTest(text=text):
                self.assertTrue(text_has_creator_visual_identity_leak(text))


class DropTimelineSpanTests(unittest.TestCase):
    def test_word_level_asr_builds_one_padded_cta_span(self) -> None:
        segments = word_segments(
            ["Follow", "griffins", "dot", "tech", "for", "more", "coding", "tips."],
            start=10.0,
            step=0.25,
        )
        spans = build_drop_timeline_spans(
            segments,
            handles=["griffins.tech"],
            duration_sec=20.0,
        )

        self.assertEqual(len(spans), 1)
        self.assertAlmostEqual(spans[0]["start"], 9.88, places=2)
        self.assertGreaterEqual(spans[0]["end"], 12.1)
        self.assertEqual(spans[0]["matchedHandles"], ["griffins.tech"])
        self.assertIn("creator_identity_cta", spans[0]["reasons"])

    def test_first_person_phrase_segment_is_removed(self) -> None:
        spans = build_drop_timeline_spans(
            [
                {"start": 0.0, "end": 2.0, "text": "Here is the useful part."},
                {"start": 2.2, "end": 4.0, "text": "Follow me for more coding tips."},
            ],
            duration_sec=5.0,
        )
        self.assertEqual(len(spans), 1)
        self.assertEqual(spans[0]["start"], 2.08)
        self.assertEqual(spans[0]["end"], 4.18)

    def test_instructional_asr_produces_no_drop_spans(self) -> None:
        segments = word_segments(["Follow", "these", "steps", "then", "open", "the", "docs."])
        self.assertEqual(build_drop_timeline_spans(segments), [])

    def test_nearby_cta_windows_are_merged(self) -> None:
        spans = merge_timeline_spans(
            [
                {"start": 8.0, "end": 8.8, "reason": "creator_identity_cta"},
                {"start": 9.0, "end": 9.7, "reason": "first_person_profile_cta"},
            ],
            max_gap_sec=0.35,
        )
        self.assertEqual(len(spans), 1)
        self.assertEqual((spans[0]["start"], spans[0]["end"]), (8.0, 9.7))
        self.assertEqual(
            spans[0]["reasons"],
            ["creator_identity_cta", "first_person_profile_cta"],
        )

    def test_padding_is_clamped_to_video_bounds(self) -> None:
        spans = merge_timeline_spans(
            [{"start": 0.05, "end": 9.9}],
            pad_before_sec=0.2,
            pad_after_sec=0.3,
            duration_sec=10.0,
        )
        self.assertEqual((spans[0]["start"], spans[0]["end"]), (0.0, 10.0))

    def test_manifest_exposes_merged_drop_timeline_spans(self) -> None:
        manifest = build_creator_contamination_manifest(
            [{"start": 4.0, "end": 5.0, "text": "Follow @technerdpeter for more."}],
            handles="technerdpeter",
            duration_sec=6.0,
        )
        self.assertEqual(manifest["analysisMode"], "asr_identity_and_creator_cta")
        self.assertEqual(manifest["sourceIdentity"]["handles"], ["technerdpeter"])
        self.assertEqual(len(manifest["dropTimelineSpans"]), 1)
        self.assertTrue(manifest["visualPolicy"]["excludeSourceCreatorFollowOverlays"])

    def test_plain_exact_author_attribution_is_removed_from_audio_timeline(self) -> None:
        spans = build_source_identity_spans(
            word_segments(["This", "came", "from", "Full", "Stack", "Peter"], start=3.0),
            handles=["fullstackpeter"],
            duration_sec=8.0,
        )
        self.assertEqual(len(spans), 1)
        self.assertEqual(spans[0]["matchedHandles"], ["fullstackpeter"])

    def test_plain_peter_or_griffin_never_creates_identity_span(self) -> None:
        spans = build_source_identity_spans(
            word_segments(["Peter", "follows", "Griffin", "through", "the", "scene"]),
            handles=["codewithpetergriffin"],
        )
        self.assertEqual(spans, [])


class TimelineRemapTests(unittest.TestCase):
    CUTS = [{"start": 2.0, "end": 3.0}, {"start": 6.0, "end": 7.5}]

    def test_complement_returns_ffmpeg_keep_intervals(self) -> None:
        self.assertEqual(
            complement_timeline_spans(10.0, self.CUTS),
            [
                {"start": 0.0, "end": 2.0},
                {"start": 3.0, "end": 6.0},
                {"start": 7.5, "end": 10.0},
            ],
        )

    def test_timestamp_remap_returns_none_inside_cut(self) -> None:
        self.assertEqual(remap_time_after_cuts(1.5, self.CUTS), 1.5)
        self.assertIsNone(remap_time_after_cuts(2.5, self.CUTS))
        self.assertEqual(remap_time_after_cuts(3.0, self.CUTS), 2.0)
        self.assertEqual(remap_time_after_cuts(8.0, self.CUTS), 5.5)

    def test_visual_span_is_split_and_remapped_around_cuts(self) -> None:
        self.assertEqual(
            remap_span_after_cuts(1.0, 8.0, self.CUTS),
            [
                {"originalStart": 1.0, "originalEnd": 2.0, "start": 1.0, "end": 2.0},
                {"originalStart": 3.0, "originalEnd": 6.0, "start": 2.0, "end": 5.0},
                {"originalStart": 7.5, "originalEnd": 8.0, "start": 5.0, "end": 5.5},
            ],
        )

    def test_text_segments_touching_cut_are_dropped_and_later_times_remap(self) -> None:
        segments = [
            {"start": 1.0, "end": 1.5, "text": "KEEP"},
            {"start": 1.8, "end": 2.2, "text": "PARTIAL"},
            {"start": 3.2, "end": 3.7, "text": "LATER"},
        ]
        self.assertEqual(
            filter_and_remap_segments(segments, self.CUTS),
            [
                {"start": 1.0, "end": 1.5, "text": "KEEP"},
                {"start": 2.2, "end": 2.7, "text": "LATER"},
            ],
        )

    def test_visual_tracks_can_keep_clean_pieces_of_partial_spans(self) -> None:
        result = filter_and_remap_segments(
            [{"start": 1.0, "end": 4.0, "kind": "profile_overlay"}],
            self.CUTS,
            split_partial=True,
        )
        self.assertEqual(
            result,
            [
                {"start": 1.0, "end": 2.0, "kind": "profile_overlay"},
                {"start": 2.0, "end": 3.0, "kind": "profile_overlay"},
            ],
        )


class FinalTextGateTests(unittest.TestCase):
    def test_publishable_script_with_handle_hard_fails(self) -> None:
        with self.assertRaises(CreatorContaminationError) as raised:
            assert_no_forbidden_source_author_mentions(
                "Stewie: Follow Griffins dot Tech for more.",
                context="final script",
            )
        self.assertIn("@griffins.tech", str(raised.exception))

    def test_subtitle_gate_detects_alias_split_across_word_segments(self) -> None:
        with self.assertRaises(CreatorContaminationError):
            assert_segments_have_no_forbidden_source_author_mentions(
                [
                    {"start": 0.0, "end": 0.2, "text": "FULL"},
                    {"start": 0.2, "end": 0.4, "text": "STACK"},
                    {"start": 0.4, "end": 0.6, "text": "PETER"},
                ]
            )

    def test_subtitle_gate_does_not_join_unrelated_words_across_large_gaps(self) -> None:
        assert_segments_have_no_forbidden_source_author_mentions(
            [
                {"start": 0.0, "end": 0.2, "text": "FULL"},
                {"start": 30.0, "end": 30.2, "text": "STACK"},
                {"start": 60.0, "end": 60.2, "text": "PETER"},
            ]
        )

    def test_normal_peter_and_griffin_dialogue_passes(self) -> None:
        assert_no_forbidden_source_author_mentions(
            "Peter: Griffin, follow these steps before Stewie deletes the database."
        )


if __name__ == "__main__":
    unittest.main()
