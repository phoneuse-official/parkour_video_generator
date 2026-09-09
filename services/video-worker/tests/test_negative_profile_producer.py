from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

import run_full_video_negative_profile as producer  # noqa: E402
from app.negative_profile import (  # noqa: E402
    NEGATIVE_PROFILE_CONTRACT_VERSION,
    build_negative_profile_prompt_block,
    load_negative_profile,
    negative_profile_contract_is_current,
    require_negative_profile,
)


def source_binding(duration: float = 20.0) -> dict[str, object]:
    return {
        "sha256": "a" * 64,
        "bytes": 1234,
        "durationSec": duration,
        "width": 1080,
        "height": 1920,
    }


def temporal_evidence(*, same_pixels: bool = False, independent_motion: bool = True) -> dict[str, object]:
    return {
        "method": "cross_content_temporal",
        "layerMembership": "outer_recurring_template",
        "categoryOnlyBasis": False,
        "sourceIntrinsicRuledOut": True,
        "sourceIntrinsicReason": "outside the depicted panel and independent while source content changes",
        "independentFromDepictedSourceWindow": True,
        "sameFullFrameGeometry": True,
        "samePixelsAcrossContentFrames": same_pixels,
        "independentMotionFromSource": independent_motion,
        "observations": [
            {"timeSec": 1.0, "contentSignature": "interview", "geometryObserved": True},
            {"timeSec": 5.0, "contentSignature": "product demo", "geometryObserved": True},
            {"timeSec": 9.0, "contentSignature": "chart", "geometryObserved": True},
        ],
    }


def subtitle_track(*, evidence: dict[str, object] | None = None) -> dict[str, object]:
    return {
        "start": 0.0,
        "end": 10.0,
        "confidence": 99,
        "style": "animated",
        "band_norm": {"x": 0.1, "y": 0.4, "w": 0.8, "h": 0.12},
        **({"templateEvidence": evidence} if evidence is not None else {}),
    }


class NegativeProfileProducerTests(unittest.TestCase):
    def test_prompt_requires_layer_membership_and_names_intrinsic_hard_negatives(self) -> None:
        prompt = str(producer.build_negative_profile_prompt(30.0)[0]["text"])

        for phrase in (
            "THREE DIFFERENT",
            "Pokemon names such as Pikachu or Caterpie",
            "faint/light text",
            "people shown by the source",
            "gameplay/HUD that is itself the depicted subject",
            "single frame",
            "independent from the depicted source window",
        ):
            self.assertIn(phrase, prompt)

    def test_category_or_position_only_text_is_rejected_and_preserved(self) -> None:
        raw = {
            "timeUnit": "seconds",
            "subtitle_tracks": [subtitle_track()],
            "character_tracks": [],
        }

        result = producer.finalize_negative_profile(
            raw,
            duration=20.0,
            source_binding=source_binding(),
            producer="test",
        )

        self.assertEqual(result["subtitle_tracks"], [])
        self.assertEqual(result["failSafeRetainedCount"], 1)

    def test_three_different_content_observations_with_independent_motion_are_accepted(self) -> None:
        raw = {
            "timeUnit": "seconds",
            "subtitle_tracks": [subtitle_track(evidence=temporal_evidence())],
            "character_tracks": [],
        }

        result = producer.finalize_negative_profile(
            raw,
            duration=20.0,
            source_binding=source_binding(),
            producer="test",
        )

        self.assertEqual(len(result["subtitle_tracks"]), 1)
        self.assertTrue(negative_profile_contract_is_current(result))

    def test_three_duplicate_content_observations_are_not_cross_content_evidence(self) -> None:
        evidence = temporal_evidence()
        for observation in evidence["observations"]:
            observation["contentSignature"] = "same depicted shot"
        raw = {
            "timeUnit": "seconds",
            "subtitle_tracks": [subtitle_track(evidence=evidence)],
            "character_tracks": [],
        }

        result = producer.finalize_negative_profile(
            raw,
            duration=20.0,
            source_binding=source_binding(),
            producer="test",
        )

        self.assertEqual(result["subtitle_tracks"], [])

    def test_same_location_without_same_pixels_or_independent_motion_is_rejected(self) -> None:
        raw = {
            "timeUnit": "seconds",
            "subtitle_tracks": [
                subtitle_track(evidence=temporal_evidence(same_pixels=False, independent_motion=False))
            ],
            "character_tracks": [],
        }

        result = producer.finalize_negative_profile(
            raw,
            duration=20.0,
            source_binding=source_binding(),
            producer="test",
        )

        self.assertEqual(result["subtitle_tracks"], [])

    def test_degenerate_band_is_rejected_instead_of_defaulted(self) -> None:
        track = subtitle_track(evidence=temporal_evidence())
        track["band_norm"] = {"x": 0.1, "y": 0.4, "w": 0.0, "h": 0.0}
        raw = producer._repair_degenerate_bands(
            {"timeUnit": "seconds", "subtitle_tracks": [track], "character_tracks": []}
        )

        result = producer.finalize_negative_profile(
            raw,
            duration=20.0,
            source_binding=source_binding(),
            producer="test",
        )

        self.assertEqual(result["subtitle_tracks"], [])
        self.assertNotIn("band_norm", result["rejectedTracks"][0])

    def test_ambiguous_fraction_time_is_not_silently_scaled(self) -> None:
        raw = {"subtitle_tracks": [subtitle_track(evidence=temporal_evidence())], "character_tracks": []}

        producer._correct_fraction_times(raw, 60.0)
        result = producer.finalize_negative_profile(
            raw,
            duration=60.0,
            source_binding=source_binding(60.0),
            producer="test",
        )

        self.assertTrue(raw["time_unit_rejected"])
        self.assertEqual(result["subtitle_tracks"], [])

    def test_registered_template_detector_requires_two_sample_hits(self) -> None:
        template_bytes = b"registered-peter-template"
        expected_sha = hashlib.sha256(template_bytes).hexdigest()
        with tempfile.TemporaryDirectory() as tmp_dir:
            template = Path(tmp_dir) / "peter.png"
            template.write_bytes(template_bytes)
            tracks = [
                SimpleNamespace(start=0.0, end=1.07, x=10, y=20, w=30, h=40),
                SimpleNamespace(start=3.0, end=6.07, x=10, y=20, w=30, h=40),
            ]
            context_observations = [
                {
                    "timeSec": float(index),
                    "contentSignature": str(index) * 64,
                    "contextChangeScore": 8.0,
                    "characterRegionMasked": True,
                }
                for index in (1, 2, 3)
            ]
            with (
                mock.patch.object(producer, "ORIGINAL_PETER_TEMPLATE", template),
                mock.patch.object(producer, "ORIGINAL_STEWIE_TEMPLATE", template),
                mock.patch.object(producer, "detect_peter_tracks", return_value=tracks),
                mock.patch.object(producer, "detect_stewie_tracks", return_value=[]),
                mock.patch.object(
                    producer,
                    "registered_track_context_observations",
                    return_value=context_observations,
                ),
            ):
                profile = producer.build_template_match_negative_profile(Path("source.mp4"), 100, 200)

        self.assertEqual(len(profile["character_tracks"]), 1)
        evidence = profile["character_tracks"][0]["templateEvidence"]
        self.assertEqual(evidence["registeredAssetSha256"], expected_sha)
        self.assertGreaterEqual(evidence["matchedSampleCount"], 3)
        self.assertEqual(evidence["differentContentFrameCount"], 3)

    def test_loader_rejects_old_unproven_cache_but_accepts_v2(self) -> None:
        valid = producer.finalize_negative_profile(
            {
                "timeUnit": "seconds",
                "subtitle_tracks": [subtitle_track(evidence=temporal_evidence())],
                "character_tracks": [],
            },
            duration=20.0,
            source_binding=source_binding(),
            producer="test",
        )
        self.assertEqual(valid["contractVersion"], NEGATIVE_PROFILE_CONTRACT_VERSION)
        with tempfile.TemporaryDirectory() as tmp_dir:
            path = Path(tmp_dir) / "negative-profile.json"
            path.write_text(json.dumps({"subtitle_tracks": [subtitle_track()]}), encoding="utf-8")
            self.assertEqual(load_negative_profile(path)["subtitle_tracks"], [])
            path.write_text(json.dumps(valid), encoding="utf-8")
            self.assertEqual(len(load_negative_profile(path)["subtitle_tracks"]), 1)

    def test_loader_explicitly_rejects_malformed_existing_profile(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            path = Path(tmp_dir) / "negative-profile.json"
            for malformed in ("{not-json", "[]"):
                with self.subTest(malformed=malformed):
                    path.write_text(malformed, encoding="utf-8")
                    rejected = load_negative_profile(path)
                    self.assertEqual(rejected["subtitle_tracks"], [])
                    self.assertEqual(rejected["character_tracks"], [])
                    self.assertEqual(
                        rejected["profile_rejected_reason"],
                        "malformed_negative_profile",
                    )

    def test_required_loader_allows_proven_empty_v2_but_rejects_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"current-source")
            empty_profile = producer.finalize_negative_profile(
                {
                    "timeUnit": "seconds",
                    "subtitle_tracks": [],
                    "character_tracks": [],
                },
                duration=20.0,
                source_binding=producer.build_source_binding(
                    source,
                    20.0,
                    1080,
                    1920,
                ),
                producer="test",
            )
            profile_path = root / "negative-profile.json"
            profile_path.write_text(json.dumps(empty_profile), encoding="utf-8")

            accepted = require_negative_profile(
                profile_path,
                source_path=source,
                purpose="test",
            )
            self.assertEqual(accepted["subtitle_tracks"], [])
            self.assertEqual(accepted["character_tracks"], [])
            self.assertEqual(
                build_negative_profile_prompt_block(
                    profile_path,
                    source_path=source,
                ),
                "",
            )
            with self.assertRaisesRegex(RuntimeError, "current_source_required"):
                require_negative_profile(profile_path, purpose="test")
            with self.assertRaisesRegex(RuntimeError, "missing_negative_profile"):
                require_negative_profile(
                    root / "missing.json",
                    source_path=source,
                    purpose="test",
                )

    def test_consumer_rejects_profile_bound_to_a_different_current_source(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"source-A" * 64)
            binding = producer.build_source_binding(source, 20.0, 1080, 1920)
            profile = producer.finalize_negative_profile(
                {
                    "timeUnit": "seconds",
                    "subtitle_tracks": [subtitle_track(evidence=temporal_evidence())],
                    "character_tracks": [],
                },
                duration=20.0,
                source_binding=binding,
                producer="test",
            )
            profile_path = root / "negative-profile.json"
            profile_path.write_text(json.dumps(profile), encoding="utf-8")

            self.assertEqual(
                len(load_negative_profile(profile_path, source_path=source)["subtitle_tracks"]),
                1,
            )
            self.assertIn(
                "Template-specific negative profile",
                build_negative_profile_prompt_block(
                    profile_path,
                    source_path=source,
                ),
            )
            # Same byte length defeats a size-only cache key; the SHA binding
            # must still reject the replacement source.
            source.write_bytes(b"source-B" * 64)
            rejected = load_negative_profile(profile_path, source_path=source)
            self.assertEqual(rejected["subtitle_tracks"], [])
            self.assertEqual(
                rejected["profile_rejected_reason"],
                "negative_profile_source_binding_mismatch",
            )
            with self.assertRaisesRegex(RuntimeError, "source_binding_mismatch"):
                build_negative_profile_prompt_block(
                    profile_path,
                    source_path=source,
                )

    def test_required_consumer_rejects_same_size_source_swap_during_hash(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source = root / "source.mp4"
            source.write_bytes(b"source-A" * 64)
            binding = producer.build_source_binding(source, 20.0, 1080, 1920)
            profile = producer.finalize_negative_profile(
                {
                    "timeUnit": "seconds",
                    "subtitle_tracks": [subtitle_track(evidence=temporal_evidence())],
                    "character_tracks": [],
                },
                duration=20.0,
                source_binding=binding,
                producer="test",
            )
            profile_path = root / "negative-profile.json"
            profile_path.write_text(json.dumps(profile), encoding="utf-8")
            replacement = root / "replacement.mp4"
            replacement.write_bytes(b"source-B" * 64)
            self.assertEqual(source.stat().st_size, replacement.stat().st_size)

            def swap_after_hash(path: Path) -> str:
                digest = hashlib.sha256(path.read_bytes()).hexdigest()
                replacement.replace(path)
                return digest

            with mock.patch(
                "app.negative_profile.file_sha256",
                side_effect=swap_after_hash,
            ):
                with self.assertRaisesRegex(RuntimeError, "source_binding_mismatch"):
                    require_negative_profile(
                        profile_path,
                        source_path=source,
                        purpose="destructive test consumer",
                    )

            self.assertEqual(source.read_bytes(), b"source-B" * 64)


if __name__ == "__main__":
    unittest.main()
