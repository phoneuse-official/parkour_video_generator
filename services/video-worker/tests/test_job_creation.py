from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.main import (  # noqa: E402
    BatchVariantsRequest,
    JobCreateRequest,
    _batch_variant_base_character_ids,
    _normalized_parent_title,
    _queue_job_payload,
    _renamed_job_title_for_parent,
    _stop_job_from_row,
    _validate_hard_ad_character_contract,
    _validated_character_ids,
    _validated_hard_ad_id,
    _variant_selected_character_ids,
    create_batch_variants,
    create_jobs,
)


class JobCreationTests(unittest.TestCase):
    def test_pause_is_a_distinct_non_failure_state(self) -> None:
        row = {
            "id": "job_pause",
            "status": "PROCESSING",
            "updated_at": "2026-07-30T01:02:03Z",
            "work_dir": None,
            "credits_cost": 22,
        }
        with (
            mock.patch(
                "app.main.pause_job_if_active_snapshot",
                return_value=True,
            ) as pause_snapshot,
            mock.patch(
                "app.main.refund_failed_job_credits",
                return_value=True,
            ) as refund,
            mock.patch("app.main.stop_job") as stop,
        ):
            self.assertEqual(_stop_job_from_row(row), {"ok": True})
        pause_snapshot.assert_called_once_with(
            "job_pause",
            expected_status="PROCESSING",
            expected_updated_at="2026-07-30T01:02:03Z",
        )
        refund.assert_called_once_with("job_pause", "Refunded paused job")
        stop.assert_called_once_with("job_pause", None)

    def test_stop_does_not_signal_process_when_snapshot_lost_the_race(self) -> None:
        from fastapi import HTTPException

        row = {
            "id": "job_stale_stop",
            "status": "PROCESSING",
            "updated_at": "2026-07-30T01:02:03Z",
            "work_dir": None,
        }
        with (
            mock.patch(
                "app.main.pause_job_if_active_snapshot",
                return_value=False,
            ),
            mock.patch("app.main.refund_failed_job_credits") as refund,
            mock.patch("app.main.stop_job") as stop,
            self.assertRaises(HTTPException) as caught,
        ):
            _stop_job_from_row(row)

        self.assertEqual(caught.exception.status_code, 409)
        refund.assert_not_called()
        stop.assert_not_called()

    def test_zero_credit_pause_does_not_create_refund_receipt(self) -> None:
        row = {
            "id": "job_free_pause",
            "status": "QUEUED",
            "updated_at": "2026-07-30T01:02:03Z",
            "work_dir": None,
            "credits_cost": 0,
        }
        with (
            mock.patch("app.main.pause_job_if_active_snapshot", return_value=True),
            mock.patch("app.main.refund_failed_job_credits") as refund,
            mock.patch("app.main.stop_job"),
        ):
            self.assertEqual(_stop_job_from_row(row), {"ok": True})

        refund.assert_not_called()

    def test_job_title_drops_hashtags_and_stays_compact(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            scriptInputMode="remix",
        )
        payload = _queue_job_payload(
            {
                "id": "source_reel",
                "title": "RAM prices are changing fast #tech #coding " + "extra words " * 20,
            },
            request,
        )
        self.assertNotIn("#", payload["title"])
        self.assertLessEqual(len(payload["title"]), 72)
        self.assertEqual(payload["credits_cost"], 0)

    def test_remix_requires_one_left_and_one_right_character(self) -> None:
        from fastapi import HTTPException

        available = {
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
            "peter_kled": {"id": "peter_kled", "slot": "right"},
        }
        with self.assertRaises(HTTPException):
            _validated_character_ids(
                ["peter_clean", "peter_kled"],
                available,
            )

    def test_remix_accepts_any_peter_and_optional_healthy_hard_ad(self) -> None:
        available = {
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "peter_kled": {"id": "peter_kled", "slot": "right"},
        }
        self.assertEqual(
            _validated_character_ids(
                ["stewie_clean", "peter_kled"],
                available,
            ),
            ["stewie_clean", "peter_kled"],
        )
        self.assertIsNone(_validated_hard_ad_id(""))
        with mock.patch(
            "app.main.get_hard_ad",
            return_value={
                "id": "ad_other",
                "label": "Other CTA",
                "brand": "Other",
                "enabled": True,
                "configuredEnabled": True,
                "health": "available",
            },
        ):
            self.assertEqual(
                _validated_hard_ad_id("ad_other"),
                "ad_other",
            )

    def test_new_remix_rejects_legacy_stewie_pose(self) -> None:
        available = {
            "stewie_tux_smirk": {"id": "stewie_tux_smirk", "slot": "left"},
            "peter_cluely": {"id": "peter_cluely", "slot": "right"},
        }
        with self.assertRaises(HTTPException) as caught:
            _validated_character_ids(
                ["stewie_tux_smirk", "peter_cluely"],
                available,
            )
        self.assertEqual(caught.exception.status_code, 400)
        self.assertIn("Stewie Clean or Stewie Nano", str(caught.exception.detail))

    def test_brand_hard_ads_require_the_matching_peter_before_spend(self) -> None:
        for brand, peter in (("InterviewCoder", "peter_interviewcoder"), ("Cluely", "peter_cluely")):
            with mock.patch(
                "app.main.get_hard_ad",
                return_value={"id": "ad_demo", "brand": brand, "label": f"{brand} CTA"},
            ):
                _validate_hard_ad_character_contract("ad_demo", ["stewie_clean", peter])
                with self.assertRaises(HTTPException) as caught:
                    _validate_hard_ad_character_contract(
                        "ad_demo", ["stewie_clean", "peter_clean"]
                    )
                self.assertEqual(caught.exception.status_code, 400)
                self.assertIn(peter, str(caught.exception.detail))

    def test_parent_rename_helpers_normalize_and_variant_titles(self) -> None:
        self.assertEqual(_normalized_parent_title("  New\nParent   Name  "), "New Parent Name")
        self.assertEqual(
            _renamed_job_title_for_parent(
                {"id": "parent", "title": "Old Parent", "parent_job_id": None, "variant_index": None},
                "New Parent Name",
                1,
            ),
            "New Parent Name",
        )
        self.assertEqual(
            _renamed_job_title_for_parent(
                {"id": "child", "title": "Old Parent · variant 7", "parent_job_id": "parent", "variant_index": 7},
                "New Parent Name",
                2,
            ),
            "New Parent Name · variant 7",
        )

    def test_initial_variant_payloads_get_distinct_titles_and_seeds(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            variantCount=4,
            projectMode="growth",
            videoStyleId="educational",
            scriptInputMode="remix",
        )
        source = {
            "id": "source_reel",
            "title": "Uploaded source",
            "sourceType": "upload",
            "sourceLabel": "Local file",
            "sourceRef": "/uploads/source.mp4",
            "previewUrl": "/api/uploads/source.mp4",
        }

        first = _queue_job_payload(source, request, variant_index=1, variant_count=4)
        second = _queue_job_payload(source, request, variant_index=2, variant_count=4)

        self.assertEqual(first["title"], "Uploaded source · variant 1")
        self.assertEqual(second["title"], "Uploaded source · variant 2")
        self.assertEqual(first["source_video_id"], "source_reel_v1")
        self.assertEqual(second["source_video_id"], "source_reel_v2")
        self.assertEqual(first["variant_index"], 1)
        self.assertEqual(second["variant_index"], 2)
        self.assertNotEqual(first["poster_seed"], second["poster_seed"])

    def test_interactive_growth_batch_stages_one_master_per_source(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[
                {"id": "source_a", "title": "A", "sourceRef": "/uploads/a.mp4", "selected": True},
                {"id": "source_b", "title": "B", "sourceRef": "/uploads/b.mp4", "selected": True},
            ],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            variantCount=3,
            scriptInputMode="remix",
        )
        inserted: list[dict[str, object]] = []
        with (
            mock.patch("app.main._validated_character_ids", side_effect=lambda value: value),
            mock.patch(
                "app.main.create_jobs_without_internal_billing",
                side_effect=lambda rows: inserted.extend(rows),
            ),
            mock.patch("app.main.trigger_queue"),
            mock.patch("app.main.get_job_row", side_effect=lambda job_id: {"id": job_id}),
            mock.patch("app.main.row_to_job", side_effect=lambda row: {"id": row["id"]}),
            mock.patch("app.main.get_user", return_value={}),
        ):
            response = create_jobs(request)

        self.assertEqual(len(inserted), 2)
        roots_a = {
            row["delivery_root_id"]
            for row in inserted
            if str(row["source_video_id"]) == "source_a"
        }
        roots_b = {
            row["delivery_root_id"]
            for row in inserted
            if str(row["source_video_id"]) == "source_b"
        }
        self.assertEqual(len(roots_a), 1)
        self.assertEqual(len(roots_b), 1)
        self.assertNotEqual(roots_a, roots_b)
        self.assertTrue(str(next(iter(roots_a))).startswith("remix:job_"))
        self.assertTrue(all(row["credits_cost"] == 0 for row in inserted))
        self.assertTrue(all(row["batch_variant_target"] == 3 for row in inserted))
        self.assertTrue(all(row["batch_variant_canary"] == 3 for row in inserted))
        self.assertEqual(
            [job["id"] for job in response["jobs"]],
            [row["id"] for row in inserted],
        )

    def test_interactive_growth_batch_limits_first_release_to_three_canaries(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[
                {"id": "source_a", "title": "A", "sourceRef": "/uploads/a.mp4", "selected": True},
            ],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            variantCount=65,
            projectMode="growth",
            scriptInputMode="remix",
        )
        inserted: list[dict[str, object]] = []
        with (
            mock.patch("app.main._validated_character_ids", side_effect=lambda value: value),
            mock.patch(
                "app.main.create_jobs_without_internal_billing",
                side_effect=lambda rows: inserted.extend(rows),
            ),
            mock.patch("app.main.trigger_queue"),
            mock.patch("app.main.get_job_row", return_value=None),
            mock.patch("app.main.get_user", return_value={}),
        ):
            create_jobs(request)

        self.assertEqual(len(inserted), 1)
        self.assertEqual(inserted[0]["source_video_id"], "source_a")
        self.assertIsNone(inserted[0]["variant_index"])
        self.assertEqual(inserted[0]["batch_variant_target"], 65)
        self.assertEqual(inserted[0]["batch_variant_canary"], 3)

    def test_growth_master_persists_declared_variant_target(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[
                {"id": "source_a", "title": "A", "sourceRef": "/uploads/a.mp4", "selected": True},
            ],
            selectedCharacterIds=["stewie_clean", "peter_interviewcoder"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            variantCount=1,
            projectMode="growth",
            scriptInputMode="remix",
            hardAdId="ad_interviewcoder",
            batchVariantTarget=65,
            batchVariantCanary=3,
        )
        inserted: list[dict[str, object]] = []
        with (
            mock.patch("app.main._validated_character_ids", side_effect=lambda value: value),
            mock.patch("app.main._validated_hard_ad_id", return_value="ad_interviewcoder"),
            mock.patch(
                "app.main.create_jobs_without_internal_billing",
                side_effect=lambda rows: inserted.extend(rows),
            ),
            mock.patch("app.main.trigger_queue"),
            mock.patch("app.main.get_job_row", return_value=None),
            mock.patch("app.main.get_user", return_value={}),
        ):
            create_jobs(request)

        self.assertEqual(len(inserted), 1)
        self.assertEqual(inserted[0]["batch_variant_target"], 65)
        self.assertEqual(inserted[0]["batch_variant_canary"], 3)

    def test_declared_canary_cannot_exceed_target(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[
                {"id": "source_a", "title": "A", "sourceRef": "/uploads/a.mp4", "selected": True},
            ],
            selectedCharacterIds=["stewie_clean", "peter_interviewcoder"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            variantCount=1,
            projectMode="growth",
            scriptInputMode="remix",
            batchVariantTarget=2,
            batchVariantCanary=3,
        )
        with mock.patch("app.main._validated_character_ids", side_effect=lambda value: value):
            with self.assertRaises(HTTPException) as caught:
                create_jobs(request)

        self.assertEqual(caught.exception.status_code, 400)
        self.assertIn("cannot exceed", str(caught.exception.detail))

    def test_declared_target_rejects_immediate_multi_variant_request(self) -> None:
        from fastapi import HTTPException

        request = JobCreateRequest(
            sourceVideos=[
                {"id": "source_a", "title": "A", "sourceRef": "/uploads/a.mp4", "selected": True},
            ],
            selectedCharacterIds=["stewie_clean", "peter_interviewcoder"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            variantCount=2,
            projectMode="growth",
            scriptInputMode="remix",
            batchVariantTarget=65,
        )
        with mock.patch("app.main._validated_character_ids", side_effect=lambda value: value):
            with self.assertRaises(HTTPException) as caught:
                create_jobs(request)

        self.assertEqual(caught.exception.status_code, 400)

    def test_balanced_variants_rotate_visual_settings(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            variantCount=4,
            variationStrategy="balanced",
            projectMode="growth",
            videoStyleId="educational",
            scriptInputMode="remix",
        )
        source = {
            "id": "source_reel",
            "title": "Uploaded source",
            "sourceType": "upload",
            "sourceLabel": "Local file",
            "sourceRef": "/uploads/source.mp4",
            "previewUrl": "/api/uploads/source.mp4",
        }

        payloads = [
            _queue_job_payload(source, request, variant_index=index, variant_count=4)
            for index in range(1, 5)
        ]

        self.assertEqual(
            [item["subtitle_position"] for item in payloads],
            ["bottom", "center", "center", "safe"],
        )
        self.assertEqual(
            [item["video_style_id"] for item in payloads],
            ["educational", "comedy", "educational", "comedy"],
        )
        self.assertEqual(
            [json.loads(item["selected_character_ids"])[0] for item in payloads],
            ["stewie_clean", "stewie_nano", "stewie_clean", "stewie_nano"],
        )
        self.assertEqual(
            [json.loads(item["selected_character_ids"])[1] for item in payloads],
            ["peter_clean", "peter_clean", "peter_clean", "peter_clean"],
        )
        self.assertIn("visual mix 2", payloads[1]["output_label"])

    def test_variant_rotation_preserves_selected_peter(self) -> None:
        available = {
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "stewie_nano": {"id": "stewie_nano", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
            "peter_kled": {"id": "peter_kled", "slot": "right"},
        }

        self.assertEqual(
            _variant_selected_character_ids(["stewie_clean", "peter_kled"], 2, available),
            ["stewie_nano", "peter_kled"],
        )

    def test_variant_rotation_preserves_uploaded_stewie(self) -> None:
        available = {
            "brand_left": {"id": "brand_left", "slot": "left", "uploaded": True},
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "stewie_nano": {"id": "stewie_nano", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
        }

        self.assertEqual(
            _variant_selected_character_ids(["brand_left", "peter_clean"], 3, available),
            ["brand_left", "peter_clean"],
        )

    def test_same_settings_variants_still_get_visual_mix_label_and_pose_cycle(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="bottom",
            variantCount=2,
            variationStrategy="same-settings",
            projectMode="growth",
            videoStyleId="educational",
            scriptInputMode="remix",
        )
        source = {
            "id": "source_reel",
            "title": "Uploaded source",
            "sourceType": "upload",
            "sourceLabel": "Local file",
            "sourceRef": "/uploads/source.mp4",
            "previewUrl": "/api/uploads/source.mp4",
        }

        second = _queue_job_payload(source, request, variant_index=2, variant_count=2)

        self.assertIn("visual mix 2", second["output_label"])
        self.assertEqual(json.loads(second["selected_character_ids"])[0], "stewie_nano")
        self.assertEqual(second["subtitle_position"], "center")
        self.assertEqual(second["video_style_id"], "educational")

    def test_auto_discovered_source_persists_claim_and_exact_creator_identity(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            scriptInputMode="remix",
        )
        with mock.patch(
            "app.main.remix_source_catalog_entry_for_key",
            return_value={
                "sourceKey": "instagram:REEL123",
                "shortcode": "REEL123",
                "authorHandle": "griffins.tech",
                "sourceUrl": "https://www.instagram.com/reel/REEL123/",
            },
        ):
            payload = _queue_job_payload(
                {
                    "id": "instagram_REEL123",
                    "title": "Popular Reel",
                    "sourceType": "profile",
                    "sourceLabel": "@griffins.tech",
                    "sourceRef": "https://www.instagram.com/reel/REEL123/",
                    "sourceKey": "instagram:REEL123",
                    "authorHandle": "griffins.tech",
                    "autoDiscovered": True,
                },
                request,
            )

        self.assertEqual(payload["remix_source_key"], "instagram:REEL123")
        identity = json.loads(payload["source_identity_json"])
        self.assertEqual(identity["handles"], ["griffins.tech"])
        self.assertIn("griffins tech", identity["forbiddenCreatorTerms"])
        self.assertNotIn("peter", identity["forbiddenCreatorTerms"])

    def test_auto_discovered_source_rejects_trusted_but_wrong_catalog_author(self) -> None:
        from fastapi import HTTPException

        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            scriptInputMode="remix",
        )
        with mock.patch(
            "app.main.remix_source_catalog_entry_for_key",
            return_value={
                "sourceKey": "instagram:REEL123",
                "shortcode": "REEL123",
                "authorHandle": "griffins.tech",
                "sourceUrl": "https://www.instagram.com/reel/REEL123/",
            },
        ), self.assertRaises(HTTPException):
            _queue_job_payload(
                {
                    "id": "instagram_REEL123",
                    "sourceRef": "https://www.instagram.com/reel/REEL123/",
                    "sourceKey": "instagram:REEL123",
                    "authorHandle": "technerdpeter",
                    "autoDiscovered": True,
                },
                request,
            )

    def test_auto_discovered_source_rejects_a_trusted_author_when_catalog_key_is_absent(self) -> None:
        from fastapi import HTTPException

        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            scriptInputMode="remix",
        )
        with mock.patch(
            "app.main.remix_source_catalog_entry_for_key", return_value=None
        ), self.assertRaises(HTTPException):
            _queue_job_payload(
                {
                    "id": "instagram_SPOOF123",
                    "sourceRef": "https://www.instagram.com/reel/SPOOF123/",
                    "sourceKey": "instagram:SPOOF123",
                    "authorHandle": "griffins.tech",
                    "autoDiscovered": True,
                },
                request,
            )

    def test_plain_peter_source_never_creates_creator_identity_metadata(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            scriptInputMode="remix",
        )
        payload = _queue_job_payload(
            {
                "id": "manual",
                "title": "Peter tutorial",
                "sourceType": "video",
                "sourceLabel": "Manual",
                "sourceRef": "https://example.com/video.mp4",
                "authorHandle": "peter",
            },
            request,
        )

        self.assertIsNone(payload["remix_source_key"])
        self.assertIsNone(payload["source_identity_json"])

    def test_manual_trusted_profile_label_still_enables_creator_cleanup(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            scriptInputMode="remix",
        )
        payload = _queue_job_payload(
            {
                "id": "manual_profile_reel",
                "title": "Manual trusted profile Reel",
                "sourceType": "profile",
                "sourceLabel": "@technerdpeter",
                "sourceRef": "https://www.instagram.com/reel/MANUAL123/",
            },
            request,
        )

        self.assertEqual(payload["remix_source_key"], "instagram:MANUAL123")
        identity = json.loads(payload["source_identity_json"])
        self.assertEqual(identity["handles"], ["technerdpeter"])
        self.assertIn("tech nerd peter", identity["forbiddenCreatorTerms"])

    def test_manual_uncatalogued_instagram_reel_uses_all_safe_creator_aliases(self) -> None:
        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            scriptInputMode="remix",
        )
        with mock.patch(
            "app.main.remix_source_catalog_entry_for_key", return_value=None
        ):
            payload = _queue_job_payload(
                {
                    "id": "manual_uncatalogued",
                    "title": "Manually pasted Reel",
                    "sourceType": "video",
                    "sourceLabel": "Instagram Reel",
                    "sourceRef": "https://www.instagram.com/reel/UNKNOWN123/",
                },
                request,
            )

        self.assertEqual(payload["remix_source_key"], "instagram:UNKNOWN123")
        identity = json.loads(payload["source_identity_json"])
        self.assertEqual(len(identity["handles"]), 6)
        self.assertIn("griffins.tech", identity["handles"])
        self.assertIn("full stack peter", identity["forbiddenCreatorTerms"])
        self.assertNotIn("peter", identity["forbiddenCreatorTerms"])
        self.assertNotIn("griffin", identity["forbiddenCreatorTerms"])

    def test_manual_catalogued_reel_rejects_a_different_trusted_author_label(self) -> None:
        from fastapi import HTTPException

        request = JobCreateRequest(
            sourceVideos=[],
            selectedCharacterIds=["stewie_clean", "peter_clean"],
            subtitleTemplateId="signal-yellow",
            subtitlePosition="safe",
            scriptInputMode="remix",
        )
        with mock.patch(
            "app.main.remix_source_catalog_entry_for_key",
            return_value={
                "sourceKey": "instagram:KNOWN123",
                "shortcode": "KNOWN123",
                "authorHandle": "griffins.tech",
                "sourceUrl": "https://www.instagram.com/reel/KNOWN123/",
            },
        ), self.assertRaises(HTTPException):
            _queue_job_payload(
                {
                    "id": "manual_known",
                    "sourceType": "profile",
                    "sourceLabel": "@technerdpeter",
                    "sourceRef": "https://www.instagram.com/reel/KNOWN123/",
                },
                request,
            )

    def test_batch_variants_prefer_request_characters_when_valid(self) -> None:
        available = {
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "stewie_nano": {"id": "stewie_nano", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
            "peter_kled": {"id": "peter_kled", "slot": "right"},
        }
        row = {"selected_character_ids": json.dumps(["stewie_nano", "peter_kled"])}
        request = BatchVariantsRequest(
            count=3,
            selectedCharacterIds=["stewie_clean", "peter_clean"],
        )

        self.assertEqual(
            _batch_variant_base_character_ids(row, request, available),
            ["stewie_clean", "peter_clean"],
        )

    def test_batch_variants_fall_back_to_parent_characters(self) -> None:
        available = {
            "stewie_clean": {"id": "stewie_clean", "slot": "left"},
            "stewie_nano": {"id": "stewie_nano", "slot": "left"},
            "peter_clean": {"id": "peter_clean", "slot": "right"},
            "peter_kled": {"id": "peter_kled", "slot": "right"},
        }
        row = {"selected_character_ids": json.dumps(["stewie_nano", "peter_kled"])}
        request = BatchVariantsRequest(count=3, selectedCharacterIds=[])

        self.assertEqual(
            _batch_variant_base_character_ids(row, request, available),
            ["stewie_nano", "peter_kled"],
        )

    def test_batch_variants_inherit_creator_identity_and_source_claim(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work_dir = Path(tmp_dir)
            case_video = work_dir / "case.mp4"
            case_plan = work_dir / "plan.json"
            case_video.write_bytes(b"video")
            case_plan.write_text("{}", encoding="utf-8")
            identity = json.dumps({"handles": ["griffins.tech"]})
            row = {
                "id": "parent",
                "status": "COMPLETED",
                "project_mode": "growth",
                "work_dir": str(work_dir),
                "source_video_id": "source",
                "title": "Parent",
                "duration_label": "00:30",
                "source_type": "profile",
                "source_label": "@griffins.tech",
                "poster_seed": "seed",
                "source_ref": "https://www.instagram.com/reel/REEL123/",
                "preview_url": None,
                "selected_character_ids": json.dumps(["stewie_clean", "peter_interviewcoder"]),
                "subtitle_template_id": "signal-yellow",
                "subtitle_position": "bottom",
                "resolution": "1080x1920",
                "original_path": str(case_video),
                "video_style_id": "educational",
                "script_input_mode": "remix",
                "product_name": None,
                "product_summary": None,
                "product_url": None,
                "target_audience": None,
                "cta_text": None,
                "editor_state_json": None,
                "hard_ad_id": "ad_interviewcoder",
                "remix_source_key": "instagram:REEL123",
                "source_identity_json": identity,
                "contamination_manifest_path": str(work_dir / "creator_contamination_manifest.json"),
                "delivery_root_id": "remix:job_original_delivery",
            }
            inserted: list[dict[str, object]] = []
            request = BatchVariantsRequest(
                count=1,
                selectedCharacterIds=["stewie_clean", "peter_interviewcoder"],
                hardAdId="ad_interviewcoder",
            )

            def insert_variants(parent_job_id, count, payload_factory, *, target_total=None):
                created = [payload_factory(index) for index in range(1, count + 1)]
                inserted.extend(created)
                return {
                    "created": created,
                    "count": len(created),
                    "existingCount": 0,
                    "totalCount": len(created),
                    "targetTotal": target_total,
                    "targetSatisfied": False,
                }

            with (
                mock.patch("app.main.get_job_row", return_value=row),
                mock.patch("app.main.resolve_batch_case_artifacts", return_value=(case_video, case_plan, None)),
                mock.patch(
                    "app.main._all_character_options",
                    return_value=[
                        {"id": "stewie_clean", "slot": "left"},
                        {"id": "peter_interviewcoder", "slot": "right"},
                    ],
                ),
                mock.patch(
                    "app.main.get_hard_ad",
                    return_value={
                        "id": "ad_interviewcoder",
                        "label": "InterviewCoder CTA",
                        "brand": "InterviewCoder",
                        "enabled": True,
                        "configuredEnabled": True,
                        "health": "available",
                    },
                ),
                mock.patch("app.main.insert_batch_variant_jobs", side_effect=insert_variants),
                mock.patch("app.main.trigger_queue"),
            ):
                result = create_batch_variants("parent", request)

        self.assertEqual(result["count"], 1)
        self.assertEqual(len(inserted), 1)
        self.assertEqual(inserted[0]["remix_source_key"], "instagram:REEL123")
        self.assertEqual(inserted[0]["source_identity_json"], identity)
        self.assertEqual(inserted[0]["delivery_root_id"], "remix:job_original_delivery")
        self.assertEqual(
            inserted[0]["contamination_manifest_path"],
            str(work_dir / "creator_contamination_manifest.json"),
        )


if __name__ == "__main__":
    unittest.main()
