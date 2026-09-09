from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.broll_asset_ledger import (  # noqa: E402
    BROLL_ASSET_LEDGER_NAME,
    build_broll_asset_ledger,
    validate_authoritative_speaker_compose_debug,
    validate_broll_asset_ledger,
    validate_standalone_broll_compose_debug,
)
import app.broll_asset_ledger as broll_asset_ledger_module  # noqa: E402
from app.remix_master_quality import (  # noqa: E402
    REMIX_MASTER_QUALITY_VERSION,
    interviewcoder_master_quality_verdict,
    read_interviewcoder_master_quality_proof,
)


def _write_source(path: Path, duration_sec: float = 8.0, fps: int = 10) -> Path:
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (320, 240))
    if not writer.isOpened():
        raise RuntimeError("test video writer did not open")
    for index in range(int(duration_sec * fps)):
        frame = np.zeros((240, 320, 3), dtype=np.uint8)
        frame[:] = (18, 28, 42)
        second = index / fps
        if second < 2.0:
            cv2.rectangle(frame, (32, 40), (286, 198), (220, 180, 40), -1)
        elif second >= 3.0:
            x = 32 + int((index % 20) * 5)
            cv2.rectangle(frame, (x, 40), (min(318, x + 150), 198), (30, 200, 240), -1)
        writer.write(frame)
    writer.release()
    return path


def _write_circle_source(path: Path, duration_sec: float = 2.0, fps: int = 10) -> Path:
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (320, 240))
    if not writer.isOpened():
        raise RuntimeError("test video writer did not open")
    for _index in range(int(duration_sec * fps)):
        frame = np.full((240, 320, 3), (210, 30, 180), dtype=np.uint8)
        cv2.circle(frame, (160, 120), 48, (20, 220, 35), -1, cv2.LINE_AA)
        writer.write(frame)
    writer.release()
    return path


def _write_solid_source(
    path: Path,
    *,
    color: tuple[int, int, int],
    duration_sec: float = 2.0,
    fps: int = 10,
) -> Path:
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (320, 240))
    if not writer.isOpened():
        raise RuntimeError("test video writer did not open")
    frame = np.full((240, 320, 3), color, dtype=np.uint8)
    for _index in range(int(duration_sec * fps)):
        writer.write(frame)
    writer.release()
    return path


def _bind_plan_to_source(plan_path: Path, source: Path) -> None:
    payload = json.loads(plan_path.read_text(encoding="utf-8"))
    payload["source_admissibility"] = {
        "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
        "sourceBytes": source.stat().st_size,
    }
    plan_path.write_text(json.dumps(payload), encoding="utf-8")


class BrollAssetLedgerTests(unittest.TestCase):
    def test_speaker_compose_proof_rejects_template_fallback_and_timing_drift(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            track = root / "speaker.json"
            debug = root / "compose.json"
            track.write_text(
                json.dumps(
                    {
                        "segments": [
                            {"speaker": "peter", "start": 0.1, "end": 1.0},
                            {"speaker": "stewie", "start": 1.1, "end": 2.0},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            payload = {
                "track_source": "template_match",
                "speaker_track": str(track),
                "tracks": [
                    {"name": "peter", "start": 0.1, "end": 1.0},
                    {"name": "stewie", "start": 1.1, "end": 2.0},
                ],
            }
            debug.write_text(json.dumps(payload), encoding="utf-8")
            self.assertFalse(validate_authoritative_speaker_compose_debug(debug, track)["ok"])

            payload["track_source"] = "explicit_speaker_track"
            debug.write_text(json.dumps(payload), encoding="utf-8")
            self.assertTrue(validate_authoritative_speaker_compose_debug(debug, track)["ok"])

            payload["tracks"][1]["start"] = 1.5
            debug.write_text(json.dumps(payload), encoding="utf-8")
            self.assertFalse(validate_authoritative_speaker_compose_debug(debug, track)["ok"])

    def test_compose_proof_rejects_green_fallback_and_accepts_asset_renderer(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            debug = Path(tmp_dir) / "compose.json"
            debug.write_text(
                json.dumps({"broll_render_strategy": "legacy_green_key", "standalone_body_asset_frames": 50}),
                encoding="utf-8",
            )
            self.assertFalse(validate_standalone_broll_compose_debug(debug)["ok"])
            debug.write_text(
                json.dumps(
                    {
                        "broll_render_strategy": "standalone_image_video_assets_no_chroma_key",
                        "standalone_body_asset_frames": 50,
                    }
                ),
                encoding="utf-8",
            )
            self.assertTrue(validate_standalone_broll_compose_debug(debug)["ok"])

    def test_compose_proof_requires_reauthored_hard_ad_assets_and_characters(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            debug = Path(tmp_dir) / "compose.json"
            payload = {
                "broll_render_strategy": "standalone_image_video_assets_no_chroma_key",
                "standalone_body_asset_frames": 50,
                "hard_ad_manifest": "/tmp/hard-ad.json",
                "hard_ad_render_strategy": "minecraft_plus_extracted_product_broll",
                "standalone_hard_ad_frames": 20,
                "hard_ad_expected_frames": 20,
                "hard_ad_character_frames": 10,
            }
            debug.write_text(json.dumps(payload), encoding="utf-8")
            self.assertTrue(validate_standalone_broll_compose_debug(debug)["ok"])

            for key in ("standalone_hard_ad_frames", "hard_ad_character_frames"):
                broken = dict(payload)
                broken[key] = 0
                debug.write_text(json.dumps(broken), encoding="utf-8")
                verdict = validate_standalone_broll_compose_debug(debug)
                self.assertFalse(verdict["ok"])

            partial = dict(payload)
            partial["standalone_hard_ad_frames"] = 10
            debug.write_text(json.dumps(partial), encoding="utf-8")
            self.assertFalse(validate_standalone_broll_compose_debug(debug)["ok"])

    def test_classifies_static_and_moving_items_and_binds_the_plan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_source(work / "source.mp4")
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            },
                            {"start": 2.0, "end": 3.0, "action": "full_green"},
                            {
                                "start": 3.0,
                                "end": 7.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.05, "y": 0.1, "w": 0.9, "h": 0.8}],
                            },
                            {
                                "start": 7.0,
                                "end": 8.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}],
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)

            ledger = build_broll_asset_ledger(
                source=source,
                plan_path=plan,
                work_dir=work,
                protected_start_sec=7.0,
            )
            verdict = validate_broll_asset_ledger(
                ledger_path=work / BROLL_ASSET_LEDGER_NAME,
                source=source,
                plan_path=plan,
                protected_start_sec=7.0,
            )

            self.assertTrue(verdict["ok"], verdict)
            self.assertEqual(ledger["itemCount"], 2)
            self.assertEqual(ledger["imageCount"], 1)
            self.assertEqual(ledger["videoCount"], 1)
            self.assertEqual(ledger["coverageSec"], 6.0)
            self.assertEqual(
                ledger["renderStrategy"],
                "standalone_image_video_assets_no_chroma_key",
            )
            self.assertTrue(
                all(item["renderStrategy"] == "standalone_timeline_asset" for item in ledger["items"])
            )
            self.assertEqual(
                {Path(item["assetPath"]).suffix for item in ledger["items"]},
                {".png", ".mp4"},
            )
            self.assertTrue(all(Path(item["assetPath"]).is_file() for item in ledger["items"]))
            self.assertTrue(all(len(item["assetSha256"]) == 64 for item in ledger["items"]))

    def test_does_not_bridge_short_authored_timeline_omission(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_source(work / "source.mp4", duration_sec=6.0)
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 2.9,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            },
                            {"start": 2.9, "end": 3.0, "action": "full_green"},
                            {
                                "start": 3.0,
                                "end": 5.9,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)

            ledger = build_broll_asset_ledger(
                source=source,
                plan_path=plan,
                work_dir=work,
                protected_start_sec=6.0,
            )

            self.assertEqual(ledger["itemCount"], 2)
            self.assertEqual(ledger["coverageSec"], 5.8)
            self.assertEqual(
                [
                    (item["targetStartSec"], item["targetEndSec"])
                    for item in ledger["items"]
                ],
                [(0.0, 2.9), (3.0, 5.9)],
            )

    def test_circle_asset_uses_pixel_radius_and_mattes_contaminated_corners(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_circle_source(work / "source.mp4")
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "circle", "cx": 0.5, "cy": 0.5, "r": 0.2}
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)

            ledger = build_broll_asset_ledger(
                source=source,
                plan_path=plan,
                work_dir=work,
                protected_start_sec=3.0,
            )

            self.assertEqual(ledger["itemCount"], 1)
            item = ledger["items"][0]
            self.assertEqual(item["sourceRegions"][0]["shape"], "circle")
            self.assertEqual(item["mattePolicy"], "neutral_card_outside_source_regions")
            self.assertLessEqual(abs(item["assetWidth"] - item["assetHeight"]), 2)
            asset = cv2.imread(item["assetPath"], cv2.IMREAD_COLOR)
            self.assertIsNotNone(asset)
            assert asset is not None
            neutral = np.array((20, 24, 31), dtype=np.int16)
            corner = asset[2, 2].astype(np.int16)
            center = asset[asset.shape[0] // 2, asset.shape[1] // 2]
            self.assertLess(float(np.linalg.norm(corner - neutral)), 25.0)
            self.assertGreater(int(center[1]), 150)

    def test_multi_region_row_becomes_independent_assets_without_union_card(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_source(work / "source.mp4", duration_sec=2.0)
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"shape": "rect", "x": 0.1, "y": 0.2, "w": 0.25, "h": 0.5},
                                    {"shape": "rect", "x": 0.65, "y": 0.2, "w": 0.25, "h": 0.5},
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)

            ledger = build_broll_asset_ledger(
                source=source,
                plan_path=plan,
                work_dir=work,
                protected_start_sec=3.0,
            )

            self.assertEqual(ledger["itemCount"], 2)
            self.assertEqual(ledger["coverageSec"], 2.0)
            self.assertTrue(all(item["regionCount"] == 1 for item in ledger["items"]))
            self.assertEqual(
                sorted(round(float(item["targetBbox"]["x"]), 2) for item in ledger["items"]),
                [0.1, 0.65],
            )
            self.assertTrue(
                all(round(float(item["targetBbox"]["w"]), 2) == 0.25 for item in ledger["items"])
            )
            self.assertTrue(all(len(item["sourceRegions"]) == 1 for item in ledger["items"]))
            for item in ledger["items"]:
                asset = cv2.imread(item["assetPath"], cv2.IMREAD_COLOR)
                self.assertIsNotNone(asset)
                assert asset is not None
                expected_width = int(round(0.25 * 320))
                self.assertLessEqual(abs(asset.shape[1] - expected_width), 1)

    def test_missing_materialized_asset_invalidates_the_package(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_source(work / "source.mp4")
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)
            ledger = build_broll_asset_ledger(
                source=source,
                plan_path=plan,
                work_dir=work,
                protected_start_sec=7.0,
            )
            Path(ledger["items"][0]["assetPath"]).unlink()

            verdict = validate_broll_asset_ledger(
                ledger_path=work / BROLL_ASSET_LEDGER_NAME,
                source=source,
                plan_path=plan,
                protected_start_sec=7.0,
            )

            self.assertFalse(verdict["ok"])
            self.assertIn("media asset", verdict["reason"])

    def test_changed_plan_hash_invalidates_the_ledger(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_source(work / "source.mp4")
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 5.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)
            build_broll_asset_ledger(source=source, plan_path=plan, work_dir=work, protected_start_sec=7.0)
            plan.write_text('{"segments":[]}', encoding="utf-8")

            verdict = validate_broll_asset_ledger(
                ledger_path=work / BROLL_ASSET_LEDGER_NAME,
                source=source,
                plan_path=plan,
                protected_start_sec=7.0,
            )

            self.assertFalse(verdict["ok"])
            self.assertIn("hash", verdict["reason"])

    def test_same_path_source_replacement_invalidates_ledger_and_admitted_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_solid_source(work / "source.mp4", color=(10, 10, 230))
            admitted_identity = {
                "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                "sourceBytes": source.stat().st_size,
            }
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)
            ledger = build_broll_asset_ledger(
                source=source,
                plan_path=plan,
                work_dir=work,
                protected_start_sec=2.0,
                expected_source_identity=admitted_identity,
            )
            self.assertEqual(ledger["sourceSha256"], admitted_identity["sourceSha256"])
            self.assertEqual(ledger["sourceBytes"], admitted_identity["sourceBytes"])

            _write_solid_source(source, color=(230, 10, 10))
            verdict = validate_broll_asset_ledger(
                ledger_path=work / BROLL_ASSET_LEDGER_NAME,
                source=source,
                plan_path=plan,
                protected_start_sec=2.0,
            )
            self.assertFalse(verdict["ok"])
            self.assertIn("source hash", verdict["reason"])
            with self.assertRaisesRegex(RuntimeError, "admitted before extraction"):
                build_broll_asset_ledger(
                    source=source,
                    plan_path=plan,
                    work_dir=work,
                    protected_start_sec=2.0,
                    expected_source_identity=admitted_identity,
                )
            with self.assertRaisesRegex(RuntimeError, "extraction plan's source-admission"):
                build_broll_asset_ledger(
                    source=source,
                    plan_path=plan,
                    work_dir=work,
                    protected_start_sec=2.0,
                )

    def test_validator_rejects_plan_admission_drift_even_with_rebound_plan_hash(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_solid_source(work / "source.mp4", color=(10, 10, 230))
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)
            build_broll_asset_ledger(
                source=source,
                plan_path=plan,
                work_dir=work,
                protected_start_sec=2.0,
            )

            changed_plan = json.loads(plan.read_text(encoding="utf-8"))
            changed_plan["source_admissibility"]["sourceSha256"] = "0" * 64
            plan.write_text(json.dumps(changed_plan), encoding="utf-8")
            ledger_path = work / BROLL_ASSET_LEDGER_NAME
            ledger = json.loads(ledger_path.read_text(encoding="utf-8"))
            ledger["planSha256"] = hashlib.sha256(plan.read_bytes()).hexdigest()
            ledger_path.write_text(json.dumps(ledger), encoding="utf-8")

            verdict = validate_broll_asset_ledger(
                ledger_path=ledger_path,
                source=source,
                plan_path=plan,
                protected_start_sec=2.0,
            )
            self.assertFalse(verdict["ok"])
            self.assertIn("source-admission", verdict["reason"])

    def test_source_replacement_during_materialization_never_publishes_ledger(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            source = _write_solid_source(work / "source.mp4", color=(10, 10, 230))
            plan = work / "plan.json"
            plan.write_text(
                json.dumps(
                    {
                        "segments": [
                            {
                                "start": 0.0,
                                "end": 2.0,
                                "action": "keep_regions",
                                "regions_norm": [
                                    {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}
                                ],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            _bind_plan_to_source(plan, source)
            original_materialize = broll_asset_ledger_module._classify_and_materialize

            def replace_after_materialize(*args, **kwargs):
                original_materialize(*args, **kwargs)
                _write_solid_source(source, color=(230, 10, 10))

            with mock.patch.object(
                broll_asset_ledger_module,
                "_classify_and_materialize",
                side_effect=replace_after_materialize,
            ):
                with self.assertRaisesRegex(RuntimeError, "changed while standalone assets"):
                    build_broll_asset_ledger(
                        source=source,
                        plan_path=plan,
                        work_dir=work,
                        protected_start_sec=2.0,
                    )

            self.assertFalse((work / BROLL_ASSET_LEDGER_NAME).is_file())


class InterviewCoderMasterQualityTests(unittest.TestCase):
    def _fixture(self, work: Path, *, terminal: bool = False, peter: bool = True):
        source = work / "source.mp4"
        source.write_bytes(b"video")
        plan = work / "selected.json"
        plan.write_text(
            json.dumps(
                {
                    "segments": [
                        {
                            "start": 0.0,
                            "end": 10.0,
                            "action": "keep_regions",
                            "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                        },
                        {
                            "start": 10.0,
                            "end": 12.0,
                            "action": "keep_regions",
                            "regions_norm": [{"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}],
                        },
                    ]
                }
            ),
            encoding="utf-8",
        )
        report = work / "job_v1_precise_report.json"
        report.write_text(
            json.dumps(
                {
                    "artifacts": {"selected_plan": str(plan)},
                    "gate_result": {"release_ready": True, "terminal_no_broll_delivery": terminal},
                }
            ),
            encoding="utf-8",
        )
        row = {
            "id": "job_1",
            "project_mode": "growth",
            "parent_job_id": "",
            "hard_ad_id": "ad_1",
            "work_dir": str(work),
            "original_path": str(source),
            "selected_character_ids": json.dumps(
                ["stewie_clean", "peter_interviewcoder" if peter else "peter_clean"]
            ),
        }
        ledger = {
            "coverageSec": 10.0,
            "itemCount": 2,
            "imageCount": 1,
            "videoCount": 1,
        }
        manifest = {
            "hardAdStartSec": 10.0,
            "durationSec": 2.0,
            "productVisualWindows": [{}, {}, {}],
        }
        return row, ledger, manifest

    def test_publish_contract_requires_broll_product_visuals_and_interview_peter(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            row, ledger, manifest = self._fixture(Path(tmp_dir))
            with (
                mock.patch("app.remix_master_quality.get_hard_ad", return_value={"id": "ad_1", "brand": "InterviewCoder"}),
                mock.patch("app.remix_master_quality.is_interviewcoder_hard_ad", return_value=True),
                mock.patch("app.remix_master_quality.validate_interviewcoder_hard_ad_remix_manifest", return_value={"ok": True, "manifest": manifest}),
                mock.patch("app.remix_master_quality.validate_broll_asset_ledger", return_value={"ok": True, "ledger": ledger}),
                mock.patch("app.remix_master_quality.probe_video", return_value={"durationSec": 12.0}),
            ):
                verdict = interviewcoder_master_quality_verdict(row)

            self.assertTrue(verdict["ok"], verdict)
            self.assertEqual(verdict["brollItemCount"], 2)
            self.assertEqual(verdict["peterAsset"], "peter_interviewcoder")

    def test_publish_contract_accepts_frame_aligned_extracted_hard_ad_broll(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            row, ledger, manifest = self._fixture(Path(tmp_dir))
            plan_path = Path(row["work_dir"]) / "selected.json"
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            },
                            {
                                "time_sec": 9.9667,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            },
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                            {
                                "time_sec": 10.0333,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.07, "y": 0.32, "w": 0.86, "h": 0.35}],
                            },
                            {
                                "time_sec": 10.0667,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.04, "y": 0.32, "w": 0.91, "h": 0.35}],
                            },
                            {
                                "time_sec": 12.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.0, "y": 0.31, "w": 1.0, "h": 0.37}],
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            manifest.update(
                {
                    "hardAdStartSec": 10.005,
                    "durationSec": 1.995,
                    "visualStrategy": "extracted_source_broll_timeline_recomposition_v1",
                }
            )
            with (
                mock.patch("app.remix_master_quality.get_hard_ad", return_value={"id": "ad_1", "brand": "InterviewCoder"}),
                mock.patch("app.remix_master_quality.is_interviewcoder_hard_ad", return_value=True),
                mock.patch("app.remix_master_quality.validate_interviewcoder_hard_ad_remix_manifest", return_value={"ok": True, "manifest": manifest}),
                mock.patch("app.remix_master_quality.validate_broll_asset_ledger", return_value={"ok": True, "ledger": ledger}),
                mock.patch("app.remix_master_quality.probe_video", return_value={"durationSec": 12.0}),
            ):
                verdict = interviewcoder_master_quality_verdict(row)

            self.assertTrue(verdict["ok"], verdict)

    def test_publish_contract_allows_intro_before_first_hard_ad_product_window(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            row, ledger, manifest = self._fixture(Path(tmp_dir))
            row["selected_character_ids"] = json.dumps(["stewie_clean", "peter_cluely"])
            plan_path = Path(row["work_dir"]) / "selected.json"
            plan_path.write_text(
                json.dumps(
                    {
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            },
                            {"time_sec": 10.0, "action": "full_green", "regions_norm": []},
                            {"time_sec": 12.463, "action": "keep_regions", "regions_norm": [{"x": 0.04, "y": 0.32, "w": 0.92, "h": 0.36}]},
                            {"time_sec": 18.766, "action": "keep_regions", "regions_norm": [{"x": 0.04, "y": 0.19, "w": 0.92, "h": 0.62}]},
                            {"time_sec": 21.167, "action": "keep_regions", "regions_norm": [{"x": 0.04, "y": 0.19, "w": 0.92, "h": 0.62}]},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            manifest.update(
                {
                    "hardAdStartSec": 10.0,
                    "durationSec": 11.167,
                    "visualStrategy": "curated_cluely_broll_timeline_recomposition_v5",
                    "productVisualWindows": [
                        {"startSec": 2.463, "endSec": 8.766},
                        {"startSec": 8.766, "endSec": 11.167},
                    ],
                }
            )
            with (
                mock.patch("app.remix_master_quality.get_hard_ad", return_value={"id": "ad_1", "brand": "Cluely"}),
                mock.patch("app.remix_master_quality.is_interviewcoder_hard_ad", return_value=False),
                mock.patch("app.remix_master_quality.is_cluely_hard_ad", return_value=True),
                mock.patch("app.remix_master_quality.validate_interviewcoder_hard_ad_remix_manifest", return_value={"ok": True, "manifest": manifest}),
                mock.patch("app.remix_master_quality.validate_broll_asset_ledger", return_value={"ok": True, "ledger": ledger}),
                mock.patch("app.remix_master_quality.probe_video", return_value={"durationSec": 21.167}),
            ):
                verdict = interviewcoder_master_quality_verdict(row)

            self.assertTrue(verdict["ok"], verdict)
            self.assertEqual(verdict["hardAdProductVisualStartSec"], 12.463)

    def test_terminal_no_broll_artifact_cannot_publish(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            row, _ledger, manifest = self._fixture(Path(tmp_dir), terminal=True)
            with (
                mock.patch("app.remix_master_quality.get_hard_ad", return_value={"id": "ad_1", "brand": "InterviewCoder"}),
                mock.patch("app.remix_master_quality.is_interviewcoder_hard_ad", return_value=True),
                mock.patch("app.remix_master_quality.validate_interviewcoder_hard_ad_remix_manifest", return_value={"ok": True, "manifest": manifest}),
                mock.patch("app.remix_master_quality.probe_video", return_value={"durationSec": 12.0}),
            ):
                verdict = interviewcoder_master_quality_verdict(row)

            self.assertFalse(verdict["ok"])
            self.assertIn("diagnostic", verdict["reason"])

    def test_publish_contract_binds_ledger_to_effective_sidecar_plan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            row, _ledger, manifest = self._fixture(work)
            selected_video = work / "selected.mp4"
            selected_video.write_bytes(b"video")
            effective_plan = selected_video.with_suffix(".plan.json")
            effective_plan.write_text(
                json.dumps(
                    {
                        "duration_sec": 12.0,
                        "frames": [
                            {
                                "time_sec": 0.0,
                                "action": "keep_regions",
                                "regions_norm": [{"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}],
                            },
                            {"time_sec": 8.0, "action": "full_green"},
                            {"time_sec": 10.0, "action": "full_green"},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            report_path = work / "job_v1_precise_report.json"
            report = json.loads(report_path.read_text(encoding="utf-8"))
            report["artifacts"]["selected_video"] = str(selected_video)
            report_path.write_text(json.dumps(report), encoding="utf-8")
            validated_paths: list[Path] = []

            def validate(**kwargs):
                validated_paths.append(kwargs["plan_path"])
                return {
                    "ok": True,
                    "ledger": {
                        "coverageSec": 8.0,
                        "itemCount": 1,
                        "imageCount": 1,
                        "videoCount": 0,
                    },
                }

            with (
                mock.patch("app.remix_master_quality.get_hard_ad", return_value={"id": "ad_1", "brand": "InterviewCoder"}),
                mock.patch("app.remix_master_quality.is_interviewcoder_hard_ad", return_value=True),
                mock.patch("app.remix_master_quality.validate_interviewcoder_hard_ad_remix_manifest", return_value={"ok": True, "manifest": manifest}),
                mock.patch("app.remix_master_quality.validate_broll_asset_ledger", side_effect=validate),
                mock.patch("app.remix_master_quality.probe_video", return_value={"durationSec": 12.0}),
            ):
                verdict = interviewcoder_master_quality_verdict(row)

            self.assertTrue(verdict["ok"], verdict)
            self.assertEqual(validated_paths, [effective_plan])
            self.assertEqual(verdict["effectivePlanPath"], str(effective_plan))
            self.assertEqual(verdict["retainedBrollSec"], 8.0)

    def test_wrong_peter_asset_fails_before_fanout(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            row, _ledger, _manifest = self._fixture(Path(tmp_dir), peter=False)
            with (
                mock.patch("app.remix_master_quality.get_hard_ad", return_value={"id": "ad_1", "brand": "InterviewCoder"}),
                mock.patch("app.remix_master_quality.is_interviewcoder_hard_ad", return_value=True),
            ):
                verdict = interviewcoder_master_quality_verdict(row)

            self.assertFalse(verdict["ok"])
            self.assertIn("peter_interviewcoder", verdict["reason"])

    def test_snapshot_proof_survives_live_media_reclaim(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            row, _ledger, _manifest = self._fixture(work)
            (work / "remix_master_quality_proof.json").write_text(
                json.dumps(
                    {
                        "ok": True,
                        "applicable": True,
                        "version": REMIX_MASTER_QUALITY_VERSION,
                        "jobId": "job_1",
                        "peterAsset": "peter_interviewcoder",
                    }
                ),
                encoding="utf-8",
            )
            # The stable proof is sufficient even if the live source/B-roll
            # paths have already been pruned by the operator janitor.
            Path(str(row["original_path"])).unlink()

            verdict = read_interviewcoder_master_quality_proof(row, work_dir=work)

            self.assertIsNotNone(verdict)
            self.assertTrue(verdict["ok"])

    def test_snapshot_proof_rejects_wrong_interview_peter_contract(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            work = Path(tmp_dir)
            row, _ledger, _manifest = self._fixture(work, peter=False)
            (work / "remix_master_quality_proof.json").write_text(
                json.dumps(
                    {
                        "ok": True,
                        "applicable": True,
                        "version": REMIX_MASTER_QUALITY_VERSION,
                        "jobId": "job_1",
                        "peterAsset": "peter_interviewcoder",
                    }
                ),
                encoding="utf-8",
            )

            self.assertIsNone(
                read_interviewcoder_master_quality_proof(row, work_dir=work)
            )


if __name__ == "__main__":
    unittest.main()
