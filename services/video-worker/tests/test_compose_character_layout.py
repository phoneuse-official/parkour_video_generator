from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np


REPO_ROOT = Path(__file__).resolve().parents[3]
COMPOSE_SCRIPT = REPO_ROOT / "vendor" / "Minecraft" / "compose_case_only_with_minecraft.py"
sys.path.insert(0, str(COMPOSE_SCRIPT.parent))

spec = importlib.util.spec_from_file_location("compose_case_only_with_minecraft", COMPOSE_SCRIPT)
assert spec and spec.loader
compose = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = compose
spec.loader.exec_module(compose)


def _write_short_video(path: Path, color: tuple[int, int, int]) -> Path:
    writer = compose.cv2.VideoWriter(
        str(path),
        compose.cv2.VideoWriter_fourcc(*"mp4v"),
        10,
        (40, 30),
    )
    if not writer.isOpened():
        raise RuntimeError("test video writer did not open")
    frame = np.full((30, 40, 3), color, dtype=np.uint8)
    writer.write(frame)
    writer.write(frame)
    writer.release()
    return path


class ComposeCharacterLayoutTests(unittest.TestCase):
    def test_standalone_assets_reject_stale_ledger_version(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            ledger = Path(tmp_dir) / "ledger.json"
            ledger.write_text(
                json.dumps(
                    {
                        "version": compose.BROLL_ASSET_LEDGER_VERSION - 1,
                        "renderStrategy": "standalone_image_video_assets_no_chroma_key",
                        "items": [],
                    }
                ),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(RuntimeError, "missing or stale"):
                compose.StandaloneBrollAssets(str(ledger))

    def test_standalone_assets_reauthor_hard_ad_over_minecraft(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            asset = root / "asset.png"
            compose.cv2.imwrite(str(asset), np.full((30, 40, 3), (20, 90, 220), dtype=np.uint8))
            hard_ad_asset = root / "hard-ad.png"
            compose.cv2.imwrite(
                str(hard_ad_asset),
                np.full((30, 40, 3), (210, 60, 30), dtype=np.uint8),
            )
            hard_ad_video_one = _write_short_video(root / "hard-ad-one.mp4", (210, 60, 30))
            hard_ad_video_two = _write_short_video(root / "hard-ad-two.mp4", (30, 180, 220))
            ledger = root / "ledger.json"
            ledger.write_text(
                json.dumps(
                    {
                        "version": compose.BROLL_ASSET_LEDGER_VERSION,
                        "renderStrategy": "standalone_image_video_assets_no_chroma_key",
                        "protectedHardAdStartSec": 2.0,
                        "items": [
                            {
                                "mediaType": "image",
                                "assetPath": str(asset),
                                "targetStartSec": 0.0,
                                "targetEndSec": 1.5,
                                "targetBbox": {"x": 0.2, "y": 0.1, "w": 0.4, "h": 0.3},
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            hard_ad_manifest = root / "hard-ad.json"
            hard_ad_manifest.write_text(
                json.dumps(
                    {
                        "version": 2,
                        "visualStrategy": "extracted_source_broll_timeline_recomposition_v1",
                        "hardAdStartSec": 2.0,
                        "durationSec": 1.0,
                        "brollAssets": [
                            {"id": "one", "mediaType": "video", "path": str(hard_ad_video_one)},
                            {"id": "two", "mediaType": "video", "path": str(hard_ad_video_two)},
                            {"id": "three", "mediaType": "image", "path": str(hard_ad_asset)},
                        ],
                        "productVisualWindows": [
                            {"startSec": 0.0, "endSec": 0.3, "brollId": "one"},
                            {"startSec": 0.3, "endSec": 0.6, "brollId": "two"},
                            {"startSec": 0.6, "endSec": 1.0, "brollId": "three"},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            provider = compose.StandaloneBrollAssets(str(ledger), str(hard_ad_manifest))
            self.assertEqual(provider.hard_ad_character_scale_multiplier, 1.0)
            background = np.zeros((100, 100, 3), dtype=np.uint8)
            original = np.full((100, 100, 3), 170, dtype=np.uint8)
            try:
                body, accepted = provider.composite(background, original, 0.5, None)
                # The first product clip is only 0.2s long while its timeline
                # window is 0.3s.  The final decoded frame must be held rather
                # than dropping the B-roll card before the next window begins.
                hard_ad, hard_ad_accepted = provider.composite(background, original, 2.25, None)
            finally:
                provider.close()

            self.assertTrue(accepted)
            self.assertTrue(np.array_equal(body[15:35, 25:55], np.full((20, 30, 3), (20, 90, 220))))
            self.assertTrue(hard_ad_accepted)
            self.assertGreater(int(hard_ad[20, 50, 0]), 180)
            self.assertLess(int(hard_ad[20, 50, 1]), 90)
            self.assertTrue(np.array_equal(hard_ad[99, 99], background[99, 99]))
            self.assertFalse(np.array_equal(hard_ad, original))

    def test_cluely_hard_ad_keeps_demo_until_coupon_after_clear_stewie_intro(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            body_asset = root / "body.png"
            coupon_asset = root / "coupon.png"
            compose.cv2.imwrite(str(body_asset), np.full((30, 40, 3), (20, 90, 220), dtype=np.uint8))
            compose.cv2.imwrite(
                str(coupon_asset), np.full((30, 40, 3), (25, 40, 60), dtype=np.uint8)
            )
            meeting_video = _write_short_video(root / "meeting.mp4", (210, 60, 30))
            ledger = root / "ledger.json"
            ledger.write_text(
                json.dumps(
                    {
                        "version": compose.BROLL_ASSET_LEDGER_VERSION,
                        "renderStrategy": "standalone_image_video_assets_no_chroma_key",
                        "protectedHardAdStartSec": 0.0,
                        "items": [
                            {
                                "mediaType": "image",
                                "assetPath": str(body_asset),
                                "targetStartSec": 0.0,
                                "targetEndSec": 1.5,
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            hard_ad_manifest = root / "cluely-hard-ad.json"
            hard_ad_manifest.write_text(
                json.dumps(
                    {
                        "version": 1,
                        "visualStrategy": "curated_cluely_broll_timeline_recomposition_v5",
                        "hardAdStartSec": 0.0,
                        "durationSec": 1.0,
                        "brollAssets": [
                            {"id": "meeting", "mediaType": "video", "path": str(meeting_video)},
                            {"id": "coupon", "mediaType": "image", "path": str(coupon_asset)},
                        ],
                        "productVisualWindows": [
                            {"startSec": 0.25, "endSec": 0.75, "brollId": "meeting"},
                            {"startSec": 0.75, "endSec": 1.0, "brollId": "coupon"},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            provider = compose.StandaloneBrollAssets(str(ledger), str(hard_ad_manifest))
            self.assertEqual(
                provider.hard_ad_character_scale_multiplier,
                compose.HARD_AD_CHARACTER_SCALE_MULTIPLIER,
            )
            self.assertEqual(
                provider.hard_ad_render_strategy,
                "minecraft_plus_reviewed_product_broll",
            )
            background = np.zeros((100, 100, 3), dtype=np.uint8)
            original = np.full((100, 100, 3), 170, dtype=np.uint8)
            try:
                intro, intro_accepted = provider.composite(background, original, 0.1, None)
                meeting, meeting_accepted = provider.composite(background, original, 0.35, None)
                continued_demo, continued_demo_accepted = provider.composite(
                    background, original, 0.6, None
                )
                coupon, coupon_accepted = provider.composite(background, original, 0.8, None)
            finally:
                provider.close()

            self.assertFalse(intro_accepted)
            self.assertTrue(np.array_equal(intro, background))
            self.assertTrue(meeting_accepted)
            self.assertTrue(continued_demo_accepted)
            self.assertTrue(coupon_accepted)
            self.assertGreater(int(continued_demo[20, 50, 0]), 180)
            self.assertLess(int(continued_demo[20, 50, 1]), 90)
            self.assertLess(int(coupon[20, 50, 0]), 80)

    def test_tall_hard_ad_product_card_stays_above_character_stage(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            body_asset = root / "body.png"
            portrait_asset = root / "portrait.png"
            compose.cv2.imwrite(str(body_asset), np.full((30, 40, 3), 80, dtype=np.uint8))
            compose.cv2.imwrite(
                str(portrait_asset), np.full((160, 80, 3), (220, 220, 220), dtype=np.uint8)
            )
            video_one = _write_short_video(root / "one.mp4", (210, 60, 30))
            video_two = _write_short_video(root / "two.mp4", (30, 180, 220))
            ledger = root / "ledger.json"
            ledger.write_text(
                json.dumps(
                    {
                        "version": compose.BROLL_ASSET_LEDGER_VERSION,
                        "renderStrategy": "standalone_image_video_assets_no_chroma_key",
                        "protectedHardAdStartSec": 0.0,
                        "items": [
                            {
                                "mediaType": "image",
                                "assetPath": str(body_asset),
                                "targetStartSec": 0.0,
                                "targetEndSec": 1.0,
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            manifest = root / "hard-ad.json"
            manifest.write_text(
                json.dumps(
                    {
                        "version": 2,
                        "visualStrategy": "extracted_source_broll_timeline_recomposition_v1",
                        "hardAdStartSec": 0.0,
                        "durationSec": 1.0,
                        "brollAssets": [
                            {"id": "one", "mediaType": "video", "path": str(video_one)},
                            {"id": "two", "mediaType": "video", "path": str(video_two)},
                            {"id": "portrait", "mediaType": "image", "path": str(portrait_asset)},
                        ],
                        "productVisualWindows": [
                            {"startSec": 0.0, "endSec": 0.3, "brollId": "one"},
                            {"startSec": 0.3, "endSec": 0.6, "brollId": "two"},
                            {"startSec": 0.6, "endSec": 1.0, "brollId": "portrait"},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            provider = compose.StandaloneBrollAssets(str(ledger), str(manifest))
            background = np.zeros((200, 100, 3), dtype=np.uint8)
            try:
                rendered, accepted = provider.composite(background, background, 0.8, None)
            finally:
                provider.close()

            self.assertTrue(accepted)
            safe_bottom = int(round(200 * compose.HARD_AD_PRODUCT_SAFE_BOTTOM_RATIO))
            # Border feathering may touch the boundary itself, but product
            # pixels must never enter the character stage below it.
            self.assertTrue(np.array_equal(rendered[safe_bottom + 1 :], background[safe_bottom + 1 :]))

    def test_shadow_tracker_records_candidate_without_changing_compose_mode(self) -> None:
        background = np.full((100, 140, 3), (10, 20, 30), dtype=np.uint8)
        original = np.full((100, 140, 3), 28, dtype=np.uint8)
        original[20:71, 30:91] = 220
        compose.cv2.rectangle(original, (30, 20), (90, 70), (250, 250, 250), 2)
        region = {
            "shape": "rect",
            "x": 24 / 140,
            "y": 14 / 100,
            "w": 73 / 140,
            "h": 63 / 100,
        }
        rows = [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "regions_norm": [region],
            },
            {
                "time_sec": 1.0,
                "action": "keep_regions",
                "regions_norm": [region],
            },
        ]
        tracker = compose.TemporalRegionTracker(
            mode="shadow",
            min_confidence=0.55,
            max_inset_ratio=0.12,
        )
        debug_stats: dict[str, object] = {}

        with mock.patch.object(
            compose,
            "trim_confirmed_frame_edge_overhang",
            side_effect=lambda _frame, x, y, w, h: (x, y, w, h),
        ):
            _, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                0.5,
                debug_stats=debug_stats,
                region_tracker=tracker,
            )

        self.assertTrue(accepted)
        self.assertEqual(debug_stats["temporal_region_shadow_candidates"], 1)
        self.assertNotIn("temporal_region_applied_frames", debug_stats)

    def test_tracking_negative_regions_include_active_subtitle_band(self) -> None:
        profile = {
            "character_tracks": [
                {
                    "start": 1.0,
                    "end": 3.0,
                    "regions_norm": [
                        {"shape": "rect", "x": 0.7, "y": 0.6, "w": 0.2, "h": 0.3}
                    ],
                }
            ],
            "subtitle_tracks": [
                {
                    "start": 1.0,
                    "end": 3.0,
                    "band_norm": {"x": 0.1, "y": 0.8, "w": 0.8, "h": 0.1},
                }
            ],
        }

        regions = compose.active_negative_tracking_regions(profile, 2.0)

        self.assertEqual(len(regions), 2)
        self.assertEqual(regions[1]["shape"], "rect")
        self.assertEqual(regions[1]["y"], 0.8)

    def test_circle_region_uses_same_pixel_radius_as_case_only_renderer(self) -> None:
        rect = compose._region_rect_px(
            {"shape": "circle", "cx": 0.5, "cy": 0.5, "r": 0.1},
            1080,
            1920,
        )

        self.assertEqual(rect, (432, 852, 217, 217))

    def test_circle_source_paste_leaves_square_corners_as_background(self) -> None:
        background = np.full((120, 200, 3), (255, 0, 0), dtype=np.uint8)
        original = np.full((120, 200, 3), (0, 0, 255), dtype=np.uint8)
        out = background.copy()
        source_circle = (100, 60, 30)

        rendered = compose.paste_source_region(
            out,
            original,
            background,
            70,
            30,
            61,
            61,
            None,
            source_circle,
        )

        self.assertTrue(np.array_equal(rendered[60, 100], np.array([0, 0, 255], dtype=np.uint8)))
        self.assertTrue(np.array_equal(rendered[30, 70], np.array([255, 0, 0], dtype=np.uint8)))
        self.assertTrue(np.array_equal(rendered[90, 130], np.array([255, 0, 0], dtype=np.uint8)))

    def test_source_alpha_mask_prevents_rectangle_background_leak(self) -> None:
        background = np.full((80, 120, 3), (255, 0, 0), dtype=np.uint8)
        original = np.full((80, 120, 3), (0, 0, 255), dtype=np.uint8)
        source_alpha = np.zeros((40, 60), dtype=np.uint8)
        source_alpha[:, :30] = 255

        rendered = compose.paste_source_region(
            background.copy(),
            original,
            background,
            20,
            20,
            60,
            40,
            None,
            None,
            source_alpha,
        )

        self.assertTrue(np.array_equal(rendered[40, 30], np.array([0, 0, 255], dtype=np.uint8)))
        self.assertTrue(np.array_equal(rendered[40, 70], np.array([255, 0, 0], dtype=np.uint8)))

    def test_default_visual_variation_still_cleans_confirmed_edge_overhang(self) -> None:
        background = np.full((80, 120, 3), (10, 20, 30), dtype=np.uint8)
        source = np.full((80, 120, 3), (0, 220, 0), dtype=np.uint8)
        source[20:60, 28:72] = (0, 0, 220)

        rendered = compose.paste_source_region(
            background.copy(),
            source,
            background,
            20,
            20,
            60,
            40,
            compose.VisualVariation(),
        )

        self.assertTrue(np.array_equal(rendered[30, 22], background[30, 22]))
        self.assertTrue(np.array_equal(rendered[30, 40], source[30, 40]))

    def test_required_source_mask_fails_closed_without_manifest(self) -> None:
        background = np.full((80, 120, 3), (255, 0, 0), dtype=np.uint8)
        original = np.full((80, 120, 3), (0, 0, 255), dtype=np.uint8)
        rows = [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "regions_norm": [
                    {
                        "shape": "rect",
                        "x": 0.1,
                        "y": 0.1,
                        "w": 0.5,
                        "h": 0.5,
                        "mask_ref": "subject",
                        "mask_required": True,
                    }
                ],
            }
        ]

        with self.assertRaises(compose.RequiredSourceMaskMissing):
            compose.composite_from_plan(background, original, rows, 0.0)

    def test_plan_region_preserves_source_mask_binding(self) -> None:
        rows = [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "regions_norm": [
                    {
                        "shape": "rect",
                        "x": 0.1,
                        "y": 0.1,
                        "w": 0.5,
                        "h": 0.5,
                        "mask_ref": "subject",
                        "mask_required": True,
                    }
                ],
            }
        ]

        planned = compose.plan_source_regions(rows, 0.0, 120, 80)

        self.assertIsNotNone(planned)
        assert planned is not None
        self.assertEqual(planned[0].mask_ref, "subject")
        self.assertTrue(planned[0].mask_required)

    def test_plan_region_preserves_source_card_presentation(self) -> None:
        rows = [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "regions_norm": [
                    {
                        "shape": "rect",
                        "x": 0.1,
                        "y": 0.1,
                        "w": 0.5,
                        "h": 0.5,
                        "presentation": "source_card",
                    }
                ],
            }
        ]

        planned = compose.plan_source_regions(rows, 0.0, 120, 80)

        self.assertIsNotNone(planned)
        assert planned is not None
        self.assertEqual(planned[0].presentation, "source_card")

    def test_source_card_renders_circle_bbox_as_intentional_rectangle(self) -> None:
        background = np.full((100, 140, 3), (255, 0, 0), dtype=np.uint8)
        source = np.full((100, 140, 3), (0, 0, 255), dtype=np.uint8)

        rendered = compose.paste_source_region(
            background.copy(),
            source,
            background,
            30,
            20,
            60,
            60,
            compose.VisualVariation(),
            (60, 50, 29),
            None,
            "source_card",
        )

        self.assertTrue(np.array_equal(rendered[30, 40], np.array([0, 0, 255], dtype=np.uint8)))

    def test_source_card_ignores_variant_scale_and_offset(self) -> None:
        background = np.full((100, 140, 3), (255, 0, 0), dtype=np.uint8)
        source = np.full((100, 140, 3), (0, 0, 255), dtype=np.uint8)
        source_rect = (30, 20, 60, 40)
        variation = compose.VisualVariation(
            source_scale=1.12,
            source_x_offset_px=24,
            source_y_offset_px=-12,
        )

        destination = compose.source_card_destination_rect(
            *source_rect,
            140,
            100,
        )
        with mock.patch.object(
            compose,
            "draw_source_border",
            side_effect=lambda frame, *_args: frame,
        ):
            rendered = compose.paste_source_region(
                background.copy(),
                source,
                background,
                *source_rect,
                variation,
                None,
                None,
                "source_card",
            )

        self.assertEqual(destination, source_rect)
        self.assertTrue(
            np.array_equal(
                rendered[40, 40],
                np.array([0, 0, 255], dtype=np.uint8),
            )
        )
        self.assertTrue(
            np.array_equal(
                rendered[40, 95],
                np.array([255, 0, 0], dtype=np.uint8),
            )
        )

    def test_explicit_small_circle_plan_renders_without_bbox_suppression(self) -> None:
        background = np.full((120, 200, 3), (255, 0, 0), dtype=np.uint8)
        original = np.full((120, 200, 3), (0, 0, 255), dtype=np.uint8)
        circle = {"shape": "circle", "cx": 0.5, "cy": 0.5, "r": 0.05}
        rows = [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "regions_norm": [circle],
                "bbox_norm": compose.normalize_bbox(circle),
            }
        ]

        rendered, accepted = compose.composite_from_plan(background, original, rows, 0.0)

        self.assertTrue(accepted)
        self.assertTrue(np.array_equal(rendered[60, 100], np.array([0, 0, 255], dtype=np.uint8)))
        self.assertTrue(np.array_equal(rendered[54, 94], np.array([255, 0, 0], dtype=np.uint8)))

    def test_circle_mask_follows_variant_scale_and_offset(self) -> None:
        background = np.full((180, 240, 3), (255, 0, 0), dtype=np.uint8)
        original = np.full((180, 240, 3), (0, 0, 255), dtype=np.uint8)
        variation = compose.VisualVariation(
            source_scale=1.1,
            source_x_offset_px=18,
            source_y_offset_px=-8,
        )
        source_rect = (70, 40, 61, 61)
        destination = compose.source_destination_rect(*source_rect, 240, 180, variation)
        center_x, center_y, _radius_x, _radius_y = compose.circle_destination_geometry(
            (100, 70, 30),
            source_rect,
            destination,
        )

        rendered = compose.paste_source_region(
            background.copy(),
            original,
            background,
            *source_rect,
            variation,
            (100, 70, 30),
        )

        self.assertTrue(np.array_equal(rendered[center_y, center_x], np.array([0, 0, 255], dtype=np.uint8)))
        self.assertTrue(
            np.array_equal(
                rendered[destination[1], destination[0]],
                np.array([255, 0, 0], dtype=np.uint8),
            )
        )

    def test_multi_region_timing_uses_only_nearest_keyframe(self) -> None:
        persistent = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.3, "h": 0.3}
        transient = {"shape": "rect", "x": 0.7, "y": 0.1, "w": 0.2, "h": 0.2}
        rows = [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "regions_norm": [persistent, transient],
            },
            {
                "time_sec": 2.0,
                "action": "keep_regions",
                "regions_norm": [persistent],
            },
        ]

        early = compose.plan_source_regions(rows, 0.4, 200, 120)
        late = compose.plan_source_regions(rows, 1.6, 200, 120)
        early_multi = compose.plan_multi_region_rects(rows, 0.4, 200, 120)
        late_multi = compose.plan_multi_region_rects(rows, 1.6, 200, 120)

        self.assertIsNotNone(early)
        self.assertIsNotNone(late)
        assert early is not None and late is not None
        self.assertEqual(len(early), 2)
        self.assertEqual(len(late), 1)
        self.assertEqual(len(early_multi or []), 2)
        self.assertIsNone(late_multi)

        background = np.full((120, 200, 3), (255, 0, 0), dtype=np.uint8)
        original = np.full((120, 200, 3), (0, 0, 255), dtype=np.uint8)
        variation = compose.VisualVariation()
        early_frame, _accepted = compose.composite_from_plan(background, original, rows, 0.4, variation=variation)
        late_frame, _accepted = compose.composite_from_plan(background, original, rows, 1.6, variation=variation)
        self.assertTrue(np.array_equal(early_frame[18, 150], np.array([0, 0, 255], dtype=np.uint8)))
        self.assertTrue(np.array_equal(late_frame[18, 150], np.array([255, 0, 0], dtype=np.uint8)))

    def test_explicit_full_green_row_does_not_count_as_pasted_source(self) -> None:
        background = np.full((120, 200, 3), (255, 0, 0), dtype=np.uint8)
        original = np.full((120, 200, 3), (0, 0, 255), dtype=np.uint8)
        rows = [
            {
                "time_sec": 0.0,
                "action": "full_green",
                "regions_norm": [],
                "bbox_norm": None,
            }
        ]

        rendered, accepted = compose.composite_from_plan(background, original, rows, 0.0)

        self.assertFalse(accepted)
        self.assertTrue(np.array_equal(rendered, background))

    def test_shape_regions_change_keep_state_only_at_explicit_keyframe(self) -> None:
        region = {"shape": "rect", "x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}
        keep_then_green = [
            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [region]},
            {"time_sec": 2.0, "action": "full_green", "regions_norm": []},
        ]
        green_then_keep = list(reversed(keep_then_green))
        green_then_keep[0] = {"time_sec": 0.0, "action": "full_green", "regions_norm": []}
        green_then_keep[1] = {"time_sec": 2.0, "action": "keep_regions", "regions_norm": [region]}

        self.assertEqual(len(compose.plan_source_regions(keep_then_green, 1.9, 200, 120) or []), 1)
        self.assertEqual(compose.plan_source_regions(keep_then_green, 2.0, 200, 120), [])
        self.assertEqual(compose.plan_source_regions(green_then_keep, 1.9, 200, 120), [])
        self.assertEqual(len(compose.plan_source_regions(green_then_keep, 2.0, 200, 120) or []), 1)

    def test_segment_plan_keeps_circle_shape_for_direct_compose(self) -> None:
        circle_a = {"shape": "circle", "cx": 0.4, "cy": 0.3, "r": 0.12}
        circle_b = {"shape": "circle", "cx": 0.41, "cy": 0.3, "r": 0.12}
        rows = compose.plan_rows_from_payload(
            {
                "segments": [
                    {
                        "start": 0.0,
                        "end": 1.0,
                        "action": "keep_regions",
                        "regions_keyframes": [
                            {"t": 0.0, "regions_norm": [circle_a]},
                            {"t": 1.0, "regions_norm": [circle_b]},
                        ],
                    }
                ]
            }
        )

        self.assertEqual(rows[0]["regions_norm"][0]["shape"], "circle")
        self.assertEqual(rows[1]["regions_norm"][0]["shape"], "circle")

    def test_confirmed_right_edge_band_is_trimmed_but_normal_content_is_untouched(self) -> None:
        frame = np.full((120, 200, 3), (0, 255, 0), dtype=np.uint8)
        frame[20:80, 40:196] = (0, 0, 255)

        trimmed = compose.trim_confirmed_frame_edge_overhang(frame, 40, 20, 160, 60)

        self.assertEqual(trimmed, (40, 20, 156, 60))

        full_content = frame.copy()
        full_content[20:80, 40:200] = (0, 0, 255)
        untouched = compose.trim_confirmed_frame_edge_overhang(full_content, 40, 20, 160, 60)
        self.assertEqual(untouched, (40, 20, 160, 60))

    def test_peter_layout_bottom_aligns_to_tiktok_safe_band(self) -> None:
        for layout in ("normal", "swapped"):
            _x, y, _w, h = compose.peter_billboard_layout(
                (1920, 1080, 3),
                asset_aspect=0.72,
                layout=layout,
                scale_multiplier=0.84,
            )

            self.assertEqual(y + h, compose.character_safe_bottom_y(1920))

    def test_speaker_layout_bottom_aligns_to_tiktok_safe_band(self) -> None:
        for layout in ("normal", "swapped"):
            for speaker in ("peter", "stewie"):
                track = compose.speaker_layout_track(speaker, 0, 2, 1080, 1920, 2, layout)

                self.assertEqual(track.y + track.h, compose.character_safe_bottom_y(1920))

    def test_peter_flips_only_when_placed_on_right_side(self) -> None:
        self.assertFalse(compose.should_flip_peter_on_right("peter", 80, 300, 1080))
        self.assertTrue(compose.should_flip_peter_on_right("peter", 700, 300, 1080))
        self.assertFalse(compose.should_flip_peter_on_right("stewie", 700, 300, 1080))

    def test_branded_peter_never_flips_readable_shirt_branding(self) -> None:
        for asset in (
            "/assets/peter_interviewcoder_yellow_transparent.png",
            "/assets/peter_cluely_blue.png",
            "/assets/peter_dapital_black.png",
            "/assets/peter_levels_fyi_hoodie.png",
            "/assets/peter_kled_white.png",
        ):
            self.assertFalse(compose.peter_asset_allows_horizontal_flip(asset))
        self.assertTrue(compose.peter_asset_allows_horizontal_flip("/assets/peter_default.png"))

    def test_source_destination_rect_preserves_size_and_applies_safe_offset(self) -> None:
        variation = compose.VisualVariation(source_scale=0.965, source_x_offset_px=24, source_y_offset_px=-14)

        x, y, w, h = compose.source_destination_rect(120, 300, 640, 540, 1080, 1920, variation)

        self.assertEqual(w, 640)
        self.assertEqual(h, 540)
        self.assertGreater(x, 120)
        self.assertLess(y, 300)
        self.assertGreaterEqual(x, 0)
        self.assertGreaterEqual(y, 0)
        self.assertLessEqual(x + w, 1080)
        self.assertLessEqual(y + h, 1920)

    def test_source_destination_rect_ignores_all_legacy_scale_values(self) -> None:
        for scale in (0.82, 0.965, 1.0, 1.12):
            with self.subTest(scale=scale):
                variation = compose.VisualVariation(
                    source_scale=scale,
                    source_x_offset_px=0,
                    source_y_offset_px=0,
                )
                destination = compose.source_destination_rect(
                    120,
                    300,
                    640,
                    540,
                    1080,
                    1920,
                    variation,
                )
                self.assertEqual(destination, (120, 300, 640, 540))

    def test_character_drift_offset_is_time_based_and_fades_in(self) -> None:
        variation = compose.VisualVariation(
            peter_drift_x_px=10,
            peter_drift_y_px=4,
            stewie_drift_x_px=-7,
            stewie_drift_y_px=6,
            character_drift_period_sec=4.0,
            character_drift_phase=0.0,
        )

        self.assertEqual(compose.character_drift_offset("peter", 1.0, 0.0, 0.0, variation), (0, 0))
        self.assertEqual(compose.character_drift_offset("peter", 1.0, 0.0, 1.0, variation)[0], 10)
        self.assertNotEqual(
            compose.character_drift_offset("peter", 1.0, 0.0, 1.0, variation),
            compose.character_drift_offset("stewie", 1.0, 0.0, 1.0, variation),
        )

    def test_keep_to_full_green_holds_keep_until_explicit_keyframe(self) -> None:
        bbox = {"x": 0.0, "y": 0.0, "w": 1.0, "h": 0.38}
        rows = [
            {"time_sec": 6.0, "action": "keep_regions", "bbox_norm": bbox},
            {"time_sec": 6.42, "action": "full_green", "bbox_norm": None},
        ]

        action, resolved_bbox = compose.resolve_action(rows, 6.3)
        boundary_action, boundary_bbox = compose.resolve_action(rows, 6.42)

        self.assertTrue(compose.is_keep_action(action))
        self.assertEqual(resolved_bbox, bbox)
        self.assertEqual(boundary_action, "full_green")
        self.assertIsNone(boundary_bbox)

    def test_keep_to_full_green_snaps_at_detected_source_cut(self) -> None:
        bbox = {"x": 0.0, "y": 0.0, "w": 1.0, "h": 0.5}
        rows = [
            {"time_sec": 6.0, "action": "keep_regions", "bbox_norm": bbox},
            {"time_sec": 7.0, "action": "full_green", "bbox_norm": None},
        ]
        state: dict[str, object] = {}
        panel_frame = np.full((100, 100, 3), 50, dtype=np.uint8)
        post_cut_frame = np.full((100, 100, 3), 200, dtype=np.uint8)
        cut_time = 6.4

        actions: dict[float, str] = {}
        for step in range(1, 25):
            t = round(6.0 + 0.04 * step, 4)
            frame = panel_frame if t < cut_time else post_cut_frame
            action, _resolved = compose.resolve_action(rows, t, source_frame=frame, transition_state=state)
            actions[t] = action

        self.assertTrue(compose.is_keep_action(actions[6.36]))
        self.assertEqual(actions[6.4], "full_green")
        self.assertEqual(actions[6.96], "full_green")

    def test_keep_to_full_green_without_cut_still_holds_to_keyframe(self) -> None:
        bbox = {"x": 0.0, "y": 0.0, "w": 1.0, "h": 0.5}
        rows = [
            {"time_sec": 6.0, "action": "keep_regions", "bbox_norm": bbox},
            {"time_sec": 7.0, "action": "full_green", "bbox_norm": None},
        ]
        state: dict[str, object] = {}
        steady_frame = np.full((100, 100, 3), 50, dtype=np.uint8)

        for step in range(1, 25):
            t = round(6.0 + 0.04 * step, 4)
            action, _resolved = compose.resolve_action(rows, t, source_frame=steady_frame, transition_state=state)
            self.assertTrue(compose.is_keep_action(action), f"expected keep at t={t}, got {action}")

    def test_plan_rows_smooth_short_full_green_segment_between_close_keeps(self) -> None:
        bbox = {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.38}
        payload = {
            "segments": [
                {
                    "start": 6.0,
                    "end": 6.42,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 6.0, "regions_norm": [bbox]}, {"t": 6.42, "regions_norm": [bbox]}],
                },
                {
                    "start": 6.42,
                    "end": 6.96,
                    "action": "full_green",
                    "reason": "source is fading but still visible",
                    "regions_keyframes": [],
                },
                {
                    "start": 6.96,
                    "end": 7.0,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 6.96, "regions_norm": [bbox]}, {"t": 7.0, "regions_norm": [bbox]}],
                },
            ]
        }
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload(payload, debug_stats)
        action, resolved_bbox = compose.resolve_action(rows, 6.5)

        self.assertEqual(action, "keep_bbox_raw")
        self.assertEqual(resolved_bbox["h"], 0.38)
        self.assertEqual(debug_stats["smoothed_short_full_green_gap_count"], 1)

    def test_plan_rows_preserves_short_safe_fallback_omission(self) -> None:
        bbox = {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.38}
        payload = {
            "segments": [
                {
                    "start": 6.0,
                    "end": 6.42,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 6.0, "regions_norm": [bbox]}, {"t": 6.42, "regions_norm": [bbox]}],
                },
                {
                    "start": 6.42,
                    "end": 6.8,
                    "action": "full_green",
                    "safe_fallback": "omit",
                    "reason": "safe fallback omit: subtitle_leak",
                    "regions_keyframes": [],
                },
                {
                    "start": 6.8,
                    "end": 7.0,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 6.8, "regions_norm": [bbox]}, {"t": 7.0, "regions_norm": [bbox]}],
                },
            ]
        }
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload(payload, debug_stats)
        action, resolved_bbox = compose.resolve_action(rows, 6.6)

        self.assertEqual(action, "full_green")
        self.assertIsNone(resolved_bbox)
        self.assertNotIn("smoothed_short_full_green_gap_count", debug_stats)

    def test_plan_rows_keeps_long_full_green_segment(self) -> None:
        bbox = {"shape": "rect", "x": 0.0, "y": 0.0, "w": 1.0, "h": 0.38}
        payload = {
            "segments": [
                {
                    "start": 6.0,
                    "end": 6.42,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 6.0, "regions_norm": [bbox]}, {"t": 6.42, "regions_norm": [bbox]}],
                },
                {"start": 6.42, "end": 7.42, "action": "full_green", "regions_keyframes": []},
                {
                    "start": 7.42,
                    "end": 8.0,
                    "action": "keep_regions",
                    "regions_keyframes": [{"t": 7.42, "regions_norm": [bbox]}, {"t": 8.0, "regions_norm": [bbox]}],
                },
            ]
        }
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload(payload, debug_stats)
        action, resolved_bbox = compose.resolve_action(rows, 6.8)

        self.assertEqual(action, "full_green")
        self.assertIsNone(resolved_bbox)
        self.assertNotIn("smoothed_short_full_green_gap_count", debug_stats)

    def test_composite_holds_last_valid_source_rect_for_short_refiner_miss(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        original[10:70, 10:70] = 255
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        rows = [
            {"time_sec": 0.0, "action": "keep_bbox", "bbox_norm": bbox},
            {"time_sec": 1.0, "action": "keep_bbox", "bbox_norm": bbox},
        ]
        hold_state: dict[str, object] = {"rect": None, "frames_left": 0}
        debug_stats: dict[str, object] = {}

        with mock.patch.object(compose, "resolve_material_window", return_value=(10, 10, 60, 60)):
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                0.0,
                hold_state=hold_state,
                max_hold_frames=3,
                debug_stats=debug_stats,
            )
        self.assertTrue(accepted)

        with mock.patch.object(compose, "resolve_material_window", return_value=None):
            held_frame, held = compose.composite_from_plan(
                background,
                original,
                rows,
                0.03,
                hold_state=hold_state,
                max_hold_frames=3,
                debug_stats=debug_stats,
            )

        self.assertTrue(held)
        self.assertEqual(debug_stats["keep_request_failures"], 1)
        self.assertEqual(debug_stats["held_source_frames"], 1)
        self.assertGreater(int(held_frame[20, 20, 0]), 0)
        self.assertNotIn("rejected_keep_frames", debug_stats)

    def test_read_frame_time_sec_prefers_pos_msec_with_non_monotonic_guard(self) -> None:
        class FakeCap:
            def __init__(self, values: list[float]) -> None:
                self._values = iter(values)

            def get(self, _prop: int) -> float:
                return next(self._values)

        fps = 30.0
        cap = FakeCap([0.0, 33.4, 0.0, 100.2])

        t0 = compose.read_frame_time_sec(cap, 0, fps, -1.0)
        t1 = compose.read_frame_time_sec(cap, 1, fps, t0)
        t2 = compose.read_frame_time_sec(cap, 2, fps, t1)
        t3 = compose.read_frame_time_sec(cap, 3, fps, t2)

        self.assertEqual(t0, 0.0)
        self.assertAlmostEqual(t1, 0.0334)
        self.assertAlmostEqual(t2, t1 + 1.0 / fps)
        self.assertAlmostEqual(t3, 0.1002)

    def test_composite_drops_raw_keep_rect_only_after_two_consecutive_background_verdicts(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        rows = [
            {"time_sec": 0.0, "action": "keep_regions", "bbox_norm": bbox},
            {"time_sec": 2.0, "action": "keep_regions", "bbox_norm": bbox},
        ]
        check_state: dict[str, object] = {}
        debug_stats: dict[str, object] = {}

        def composite_at(t: float) -> bool:
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                t,
                raw_keep_check_state=check_state,
                debug_stats=debug_stats,
            )
            return accepted

        with mock.patch.object(compose, "is_false_positive_window", return_value=True) as check:
            first = composite_at(0.0)
            cached = composite_at(0.1)
            second = composite_at(0.6)

        self.assertTrue(first)
        self.assertTrue(cached)
        self.assertFalse(second)
        self.assertEqual(check.call_count, 2)
        self.assertEqual(debug_stats["dropped_background_keep_rects"], 1)
        self.assertEqual(debug_stats["rejected_keep_frames"], 1)
        self.assertEqual(debug_stats["dropped_keep_frame_samples"][0]["reason"], "background_raw_rect")

    def test_composite_background_drop_streak_resets_on_clear_verdict(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        rows = [
            {"time_sec": 0.0, "action": "keep_regions", "bbox_norm": bbox},
            {"time_sec": 2.0, "action": "keep_regions", "bbox_norm": bbox},
        ]
        check_state: dict[str, object] = {}
        debug_stats: dict[str, object] = {}

        with mock.patch.object(compose, "is_false_positive_window", side_effect=[True, False, True]) as check:
            accepted = [
                compose.composite_from_plan(
                    background,
                    original,
                    rows,
                    t,
                    raw_keep_check_state=check_state,
                    debug_stats=debug_stats,
                )[1]
                for t in (0.0, 0.6, 1.2)
            ]

        self.assertEqual(accepted, [True, True, True])
        self.assertEqual(check.call_count, 3)
        self.assertNotIn("dropped_background_keep_rects", debug_stats)
        self.assertNotIn("rejected_keep_frames", debug_stats)

    def test_plan_rows_lock_keep_run_collapses_sampling_noise_to_median(self) -> None:
        # Measured oscillation from the diagnosis: alternating 6x between two
        # rects with IoU 0.62 must collapse to a single per-coordinate median.
        rect_a = {"x": 0.045, "y": 0.108, "w": 0.912, "h": 0.288}
        rect_b = {"x": 0.150, "y": 0.040, "w": 0.700, "h": 0.380}
        frames = []
        for index in range(6):
            bbox = dict(rect_a if index % 2 == 0 else rect_b)
            frames.append(
                {
                    "time_sec": index * 0.5,
                    "action": "keep_regions",
                    "bbox_norm": bbox,
                    "regions_norm": [dict(bbox, shape="rect")],
                }
            )
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload({"frames": frames}, debug_stats)

        median = {"x": 0.0975, "y": 0.074, "w": 0.806, "h": 0.334}
        self.assertEqual(len(rows), 6)
        for row in rows:
            for key, value in median.items():
                self.assertAlmostEqual(row["bbox_norm"][key], value, places=9)
                self.assertAlmostEqual(row["regions_norm"][0][key], value, places=9)
        self.assertEqual(debug_stats["rect_locked_runs"], 1)
        self.assertEqual(debug_stats["rect_locked_rows"], 6)

        # Identical adjacent bboxes make resolve_action's lerp a no-op.
        for t in (0.25, 0.75, 1.25, 1.75, 2.25):
            action, resolved = compose.resolve_action(rows, t)
            self.assertTrue(compose.is_keep_action(action))
            for key, value in median.items():
                self.assertAlmostEqual(resolved[key], value, places=9)

    def test_plan_rows_lock_keep_run_preserves_genuine_panel_switch(self) -> None:
        run_a = [
            {"x": 0.10, "y": 0.10, "w": 0.40, "h": 0.30},
            {"x": 0.11, "y": 0.10, "w": 0.40, "h": 0.30},
            {"x": 0.10, "y": 0.11, "w": 0.40, "h": 0.30},
        ]
        run_b = [
            {"x": 0.55, "y": 0.60, "w": 0.35, "h": 0.30},
            {"x": 0.56, "y": 0.60, "w": 0.35, "h": 0.30},
            {"x": 0.55, "y": 0.60, "w": 0.35, "h": 0.30},
        ]
        frames = [
            {"time_sec": index * 0.5, "action": "keep_regions", "bbox_norm": bbox}
            for index, bbox in enumerate(run_a + run_b)
        ]
        debug_stats: dict[str, object] = {}

        rows = compose.plan_rows_from_payload({"frames": frames}, debug_stats)

        median_a = {"x": 0.10, "y": 0.10, "w": 0.40, "h": 0.30}
        median_b = {"x": 0.55, "y": 0.60, "w": 0.35, "h": 0.30}
        for row in rows[:3]:
            self.assertEqual(row["bbox_norm"], median_a)
        for row in rows[3:]:
            self.assertEqual(row["bbox_norm"], median_b)
        self.assertNotEqual(rows[2]["bbox_norm"], rows[3]["bbox_norm"])
        self.assertEqual(debug_stats["rect_locked_runs"], 2)
        self.assertEqual(debug_stats["rect_locked_rows"], 3)

    def test_composite_never_drops_audit_material_provenance_raw_keep(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        original[10:70, 10:70] = 255
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        row = {
            "time_sec": 0.0,
            "action": "keep_regions",
            "bbox_norm": bbox,
            "confidence": 0.62,
            "notes": "qa repair v5: dense audit overtrimmed repair, material_present=True",
        }

        # Low confidence means the text-panel exemption does not apply; the
        # audit-provenance match alone must protect the row.
        self.assertFalse(compose._protected_text_panel_row(row))
        self.assertTrue(compose._audit_material_provenance_row(row))

        with mock.patch.object(compose, "is_false_positive_window", return_value=True) as check:
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                [row],
                0.0,
                raw_keep_check_state={},
                debug_stats={},
            )

        self.assertTrue(accepted)
        check.assert_not_called()

    def test_composite_small_rect_holds_previous_containing_rect(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        original[10:70, 10:70] = 255
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        big = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        # e74f3c06 t=68.08-68.77 blink: area 0.053 is below the 0.06 fragment
        # threshold while the panel scales up.
        small = {"x": 0.31, "y": 0.20, "w": 0.38, "h": 0.14}
        rows = [
            {"time_sec": 0.0, "action": "keep_regions", "bbox_norm": big},
            {"time_sec": 1.0, "action": "keep_regions", "bbox_norm": small},
        ]
        hold_state: dict[str, object] = {"rect": None, "frames_left": 0}
        debug_stats: dict[str, object] = {}

        with mock.patch.object(compose, "is_false_positive_window", return_value=False):
            _frame, first = compose.composite_from_plan(
                background,
                original,
                rows,
                0.0,
                hold_state=hold_state,
                max_hold_frames=0,
                debug_stats=debug_stats,
            )
            held_frame, held = compose.composite_from_plan(
                background,
                original,
                rows,
                0.9,
                hold_state=hold_state,
                max_hold_frames=0,
                debug_stats=debug_stats,
            )

        self.assertTrue(first)
        # max_hold_frames=0 proves the sub-threshold hold is independent of
        # the frames_left budget: the previous rect contains the small rect's
        # center, so it keeps pasting instead of blinking to background.
        self.assertTrue(held)
        self.assertEqual(hold_state["rect"], (10, 10, 60, 60))
        self.assertEqual(debug_stats["small_rect_hold_frames"], 1)
        self.assertNotIn("rejected_keep_frames", debug_stats)
        self.assertGreater(int(held_frame[20, 20, 0]), 0)

    def test_composite_small_rect_rejected_without_containing_previous_rect(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        small = {"x": 0.31, "y": 0.20, "w": 0.38, "h": 0.14}
        rows = [{"time_sec": 0.0, "action": "keep_regions", "bbox_norm": small}]

        for hold_state in (
            {"rect": None, "frames_left": 0},
            # Valid previous rect that does not contain the small rect center.
            {"rect": (5, 60, 60, 35), "frames_left": 0},
        ):
            debug_stats: dict[str, object] = {}
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                0.0,
                hold_state=hold_state,
                max_hold_frames=0,
                debug_stats=debug_stats,
            )

            self.assertFalse(accepted)
            self.assertNotIn("small_rect_hold_frames", debug_stats)
            self.assertEqual(debug_stats["rejected_keep_frames"], 1)
            self.assertEqual(debug_stats["dropped_keep_frame_samples"][0]["reason"], "blocking_bbox")

    def test_composite_never_drops_confident_text_panel_raw_keep(self) -> None:
        original = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        original[10:70, 10:70] = 255
        background = compose.np.zeros((100, 100, 3), dtype=compose.np.uint8)
        bbox = {"x": 0.1, "y": 0.1, "w": 0.6, "h": 0.6}
        rows = [
            {
                "time_sec": 0.0,
                "action": "keep_regions",
                "bbox_norm": bbox,
                "confidence": 100.0,
                "reason": "subtitle text panel stays readable",
            },
        ]

        with mock.patch.object(compose, "is_false_positive_window", return_value=True) as check:
            _frame, accepted = compose.composite_from_plan(
                background,
                original,
                rows,
                0.0,
                raw_keep_check_state={},
                debug_stats={},
            )

        self.assertTrue(accepted)
        check.assert_not_called()


if __name__ == "__main__":
    unittest.main()
