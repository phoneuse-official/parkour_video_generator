from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.broll_geometry_memory import (  # noqa: E402
    TARGETED_AUDIT_CONTRACT_VERSION,
    load_verified_broll_geometry_memory,
    write_verified_broll_geometry_memory,
)
from app.broll_manual_annotations import (  # noqa: E402
    artifact_binding,
    sha256_file,
    write_evidence,
)
from app.remix_source_admissibility import normalize_source_admissibility  # noqa: E402
from app import quality_loop  # noqa: E402


class BrollGeometryMemoryTests(unittest.TestCase):
    _REGION = {
        "shape": "rect",
        "x": 0.08,
        "y": 0.10,
        "w": 0.84,
        "h": 0.62,
    }

    def setUp(self) -> None:
        patcher = mock.patch.object(
            quality_loop,
            "_validated_audit_media_duration",
            return_value=40.0,
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _fixture(self, root: Path) -> dict[str, Any]:
        source = root / "source.mp4"
        source.write_bytes(b"source-video-bytes" * 256)

        # This immutable snapshot is the artifact the operator actually saw
        # when drawing the rectangle. It must remain independent of the plan
        # produced by applying the annotation.
        manual_bound_plan = root / "manual-bound-plan.json"
        manual_bound_plan.write_text(
            json.dumps(
                {
                    "frames": [
                        {"time_sec": 0.0, "action": "full_green", "regions_norm": []},
                        {"time_sec": 40.0, "action": "full_green", "regions_norm": []},
                    ]
                }
            ),
            encoding="utf-8",
        )

        content_end = 40.0
        report = normalize_source_admissibility(
            {
                "admissible": True,
                "confidence": 94,
                "cleanExtractableBrollSecEstimate": 8.0,
                "cleanSegments": [
                    {
                        "start": 0.0,
                        "end": 8.0,
                        "content": "A complete product demonstration window.",
                        "intrinsicContent": (
                            "All depicted product pixels belong to the source content."
                        ),
                        "excludedTemplateLayers": [],
                        "watermarkCheck": "No recurring creator watermark is visible.",
                        "geometryConfidence": 0,
                        "geometrySource": "provider",
                        "regionsKeyframes": [],
                    }
                ],
                "blockingReasons": [],
                "summary": "Provider reviewed a clean product-demonstration interval.",
            },
            content_duration_sec=content_end,
        )
        report.update(
            {
                "sourceSha256": sha256_file(source),
                "sourceBytes": source.stat().st_size,
                "contentEndSec": content_end,
            }
        )
        report_path = root / "source-report.json"
        report_path.write_text(json.dumps(report), encoding="utf-8")

        manual_path = root / "manual.json"
        write_evidence(
            manual_path,
            job_id="job_memory",
            binding=artifact_binding(source, manual_bound_plan),
            segments=[
                {
                    "start": 0.0,
                    "end": 7.0,
                    "issue_type": "wrong_region",
                    "regions_norm": [dict(self._REGION)],
                }
            ],
        )

        # The learned rectangle must come from the executable, reviewed plan,
        # not directly from the annotation payload.
        verified_plan = root / "verified-plan.json"
        verified_plan.write_text(
            json.dumps(
                {
                    "frames": [
                        {
                            "time_sec": 0.0,
                            "action": "keep_regions",
                            "regions_norm": [dict(self._REGION)],
                        },
                        {"time_sec": 7.0, "action": "full_green", "regions_norm": []},
                        {"time_sec": 40.0, "action": "full_green", "regions_norm": []},
                    ]
                }
            ),
            encoding="utf-8",
        )
        verified_processed = root / "verified-processed.mp4"
        verified_processed.write_bytes(b"verified-processed-extraction" * 128)

        verification_path = root / "verification.json"
        binding = quality_loop.targeted_audit_artifact_binding(
            original=source,
            plan=verified_plan,
            processed=verified_processed,
            manual_region_evidence=manual_path,
        )
        verification_path.write_text(
            json.dumps(
                {
                    "auditContractVersion": TARGETED_AUDIT_CONTRACT_VERSION,
                    "reviewMode": "targeted-audit",
                    "providerReview": True,
                    "fallback": False,
                    "pass": True,
                    "issues": [],
                    "focusStartSec": 0.0,
                    "focusEndSec": content_end,
                    "reviewArtifactKey": quality_loop._targeted_audit_review_key(
                        binding,
                        focus_start=0.0,
                        focus_end=content_end,
                    ),
                    "artifactBinding": binding,
                }
            ),
            encoding="utf-8",
        )
        final_video = root / "final.mp4"
        final_video.write_bytes(b"verified-final-video" * 256)
        return {
            "source": source,
            "content_end": content_end,
            "report": report_path,
            "manual": manual_path,
            "manual_bound_plan": manual_bound_plan,
            "verification": verification_path,
            "verified_plan": verified_plan,
            "verified_processed": verified_processed,
            "final": final_video,
        }

    def _write(self, fixture: dict[str, Any], *, memory_dir: Path) -> Path:
        return write_verified_broll_geometry_memory(
            source=fixture["source"],
            content_end_sec=fixture["content_end"],
            source_report_path=fixture["report"],
            manual_evidence_path=fixture["manual"],
            manual_bound_plan_path=fixture["manual_bound_plan"],
            verification_report_path=fixture["verification"],
            verified_plan_path=fixture["verified_plan"],
            verified_processed_path=fixture["verified_processed"],
            final_video=fixture["final"],
            memory_dir=memory_dir,
        )

    @staticmethod
    def _rewrite_annotation_hash(path: Path) -> None:
        manual = json.loads(path.read_text(encoding="utf-8"))
        canonical = {key: value for key, value in manual.items() if key != "annotationSha256"}
        manual["annotationSha256"] = hashlib.sha256(
            json.dumps(
                canonical,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()
        path.write_text(json.dumps(manual), encoding="utf-8")

    @staticmethod
    def _refresh_verification_binding(fixture: dict[str, Any]) -> None:
        verification = json.loads(fixture["verification"].read_text(encoding="utf-8"))
        binding = quality_loop.targeted_audit_artifact_binding(
            original=fixture["source"],
            plan=fixture["verified_plan"],
            processed=fixture["verified_processed"],
            manual_region_evidence=fixture["manual"],
        )
        verification["artifactBinding"] = binding
        verification["reviewArtifactKey"] = quality_loop._targeted_audit_review_key(
            binding,
            focus_start=float(verification.get("focusStartSec") or 0.0),
            focus_end=float(verification.get("focusEndSec") or 0.0),
        )
        fixture["verification"].write_text(json.dumps(verification), encoding="utf-8")

    def test_verified_exact_source_geometry_is_reused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            path = self._write(fixture, memory_dir=root / "memory")
            self.assertTrue(path.is_file())
            remembered = load_verified_broll_geometry_memory(
                source=fixture["source"],
                content_end_sec=fixture["content_end"],
                memory_dir=root / "memory",
            )
            self.assertIsNotNone(remembered)
            assert remembered is not None
            self.assertEqual(remembered["learningMode"], "exact_source_verified")
            self.assertGreater(remembered["autoGeometryReadySegments"], 0)
            operator_evidence = next(
                item
                for item in remembered["segmentEvidence"]
                if item.get("geometrySource") == "operator_verified"
            )
            regions = operator_evidence["regionsKeyframes"][0]["regionsNorm"]
            self.assertEqual(regions[0]["x"], 0.08)
            self.assertEqual(regions[0]["w"], 0.84)

    def test_changed_source_or_boundary_cannot_reuse_memory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            self._write(fixture, memory_dir=root / "memory")
            self.assertIsNone(
                load_verified_broll_geometry_memory(
                    source=fixture["source"],
                    content_end_sec=39.0,
                    memory_dir=root / "memory",
                )
            )
            fixture["source"].write_bytes(b"different-source" * 256)
            self.assertIsNone(
                load_verified_broll_geometry_memory(
                    source=fixture["source"],
                    content_end_sec=fixture["content_end"],
                    memory_dir=root / "memory",
                )
            )

    def test_short_manual_interval_keeps_its_geometry_inside_broad_clean_window(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            manual = json.loads(fixture["manual"].read_text(encoding="utf-8"))
            manual["segments"][0]["start"] = 2.0
            manual["segments"][0]["end"] = 5.0
            fixture["manual"].write_text(json.dumps(manual), encoding="utf-8")
            self._rewrite_annotation_hash(fixture["manual"])
            self._refresh_verification_binding(fixture)

            self._write(fixture, memory_dir=root / "memory")
            remembered = load_verified_broll_geometry_memory(
                source=fixture["source"],
                content_end_sec=fixture["content_end"],
                memory_dir=root / "memory",
            )
            assert remembered is not None
            geometry = [
                item
                for item in remembered["segmentEvidence"]
                if item.get("geometrySource") == "operator_verified"
            ]
            self.assertEqual([(item["start"], item["end"]) for item in geometry], [(2.0, 5.0)])

    def test_clipped_dynamic_geometry_uses_compositor_boundary_interpolation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            left = {"shape": "rect", "x": 0.10, "y": 0.10, "w": 0.70, "h": 0.60}
            right = {"shape": "rect", "x": 0.16, "y": 0.10, "w": 0.70, "h": 0.60}
            report = normalize_source_admissibility(
                {
                    "admissible": True,
                    "confidence": 94,
                    "cleanExtractableBrollSecEstimate": 8.0,
                    "cleanSegments": [
                        {
                            "start": 0.0,
                            "end": 8.0,
                            "content": "Moving product demo.",
                            "intrinsicContent": "The moving crop is source material.",
                            "excludedTemplateLayers": [],
                            "watermarkCheck": "No recurring watermark.",
                            "geometryConfidence": 96,
                            "regionsKeyframes": [
                                {
                                    "t": 0.0,
                                    "regionsNorm": [left],
                                    "contentBoundaryEvidence": "Observed start boundary.",
                                },
                                {
                                    "t": 7.999,
                                    "regionsNorm": [right],
                                    "contentBoundaryEvidence": "Observed end boundary.",
                                },
                            ],
                        }
                    ],
                    "blockingReasons": [],
                    "summary": "Provider reviewed moving product geometry across the interval.",
                },
                content_duration_sec=fixture["content_end"],
            )
            report.update(
                {
                    "sourceSha256": sha256_file(fixture["source"]),
                    "sourceBytes": fixture["source"].stat().st_size,
                    "contentEndSec": fixture["content_end"],
                }
            )
            fixture["report"].write_text(json.dumps(report), encoding="utf-8")

            manual = json.loads(fixture["manual"].read_text(encoding="utf-8"))
            manual["segments"][0]["start"] = 2.0
            manual["segments"][0]["end"] = 5.0
            fixture["manual"].write_text(json.dumps(manual), encoding="utf-8")
            self._rewrite_annotation_hash(fixture["manual"])
            fixture["verified_plan"].write_text(
                json.dumps(
                    {
                        "frames": [
                            {"time_sec": 0.0, "action": "keep_regions", "regions_norm": [left]},
                            {"time_sec": 8.0, "action": "keep_regions", "regions_norm": [right]},
                            {"time_sec": 40.0, "action": "full_green", "regions_norm": []},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            self._refresh_verification_binding(fixture)

            self._write(fixture, memory_dir=root / "memory")
            remembered = load_verified_broll_geometry_memory(
                source=fixture["source"],
                content_end_sec=fixture["content_end"],
                memory_dir=root / "memory",
            )
            assert remembered is not None
            operator = next(
                item
                for item in remembered["segmentEvidence"]
                if item.get("geometrySource") == "operator_verified"
            )
            provider_tail = next(
                item
                for item in remembered["segmentEvidence"]
                if item.get("geometrySource") == "provider"
                and item.get("start") == 5.0
            )
            # The exact values come from the same resolve_action_at semantics
            # used by the compositor; clipping must not freeze the left crop.
            self.assertAlmostEqual(
                operator["regionsKeyframes"][-1]["regionsNorm"][0]["x"],
                0.1375,
                places=3,
            )
            self.assertAlmostEqual(
                provider_tail["regionsKeyframes"][0]["regionsNorm"][0]["x"],
                0.1375,
                places=3,
            )

    def test_missing_explicit_pass_or_empty_audit_object_prevents_learning(self) -> None:
        for verification in ({}, {"issues": []}):
            with self.subTest(verification=verification), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                fixture = self._fixture(root)
                fixture["verification"].write_text(json.dumps(verification), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "clean real pass"):
                    self._write(fixture, memory_dir=root / "memory")

    def test_qa_issue_fallback_or_incomplete_focus_prevents_learning(self) -> None:
        mutations = (
            {"pass": False, "issues": [{"type": "background_leak"}]},
            {"fallback": True},
            {"timeout_fallback": True},
            {"focusStartSec": 0.1},
            {"focusEndSec": 39.9},
        )
        for mutation in mutations:
            with self.subTest(mutation=mutation), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                fixture = self._fixture(root)
                verification = json.loads(fixture["verification"].read_text(encoding="utf-8"))
                verification.update(mutation)
                fixture["verification"].write_text(json.dumps(verification), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "clean real pass"):
                    self._write(fixture, memory_dir=root / "memory")

    def test_missing_fallback_or_wrong_review_key_prevents_learning(self) -> None:
        for mutation in ("missing-fallback", "wrong-review-key"):
            with self.subTest(mutation=mutation), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                fixture = self._fixture(root)
                verification = json.loads(
                    fixture["verification"].read_text(encoding="utf-8")
                )
                if mutation == "missing-fallback":
                    verification.pop("fallback")
                else:
                    verification["reviewArtifactKey"] = "0" * 64
                fixture["verification"].write_text(
                    json.dumps(verification),
                    encoding="utf-8",
                )
                with self.assertRaisesRegex(ValueError, "clean real pass"):
                    self._write(fixture, memory_dir=root / "memory")

    def test_stale_source_report_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            report = json.loads(fixture["report"].read_text(encoding="utf-8"))
            report["sourceSha256"] = "0" * 64
            fixture["report"].write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "source-admission evidence is not bound"):
                self._write(fixture, memory_dir=root / "memory")

    def test_semantically_invalid_source_report_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            report = json.loads(fixture["report"].read_text(encoding="utf-8"))
            report["admissible"] = False
            fixture["report"].write_text(json.dumps(report), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "source-admission evidence is not bound"):
                self._write(fixture, memory_dir=root / "memory")

    def test_manual_plan_binding_is_immutable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            fixture["manual_bound_plan"].write_text(
                json.dumps({"frames": [{"time_sec": 0.0, "action": "keep_full_frame"}]}),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "manual B-roll evidence is not bound"):
                self._write(fixture, memory_dir=root / "memory")

    def test_stale_reviewed_plan_or_processed_video_is_rejected(self) -> None:
        for artifact_key in ("verified_plan", "verified_processed"):
            with self.subTest(artifact_key=artifact_key), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                fixture = self._fixture(root)
                if artifact_key == "verified_plan":
                    fixture[artifact_key].write_text(
                        json.dumps({"frames": [{"time_sec": 0.0, "action": "full_green"}]}),
                        encoding="utf-8",
                    )
                else:
                    fixture[artifact_key].write_bytes(b"different-processed-video")
                with self.assertRaisesRegex(ValueError, "not bound to the reviewed artifacts"):
                    self._write(fixture, memory_dir=root / "memory")

    def test_tampered_annotation_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            manual = json.loads(fixture["manual"].read_text(encoding="utf-8"))
            manual["segments"][0]["regions_norm"][0]["x"] = 0.2
            fixture["manual"].write_text(json.dumps(manual), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "invalid annotation hash"):
                self._write(fixture, memory_dir=root / "memory")

    def test_negative_only_exclusion_can_be_remembered_when_coverage_still_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fixture = self._fixture(root)
            write_evidence(
                fixture["manual"],
                job_id="job_memory",
                binding=artifact_binding(fixture["source"], fixture["manual_bound_plan"]),
                segments=[],
                excluded_segments=[
                    {
                        "start": 2.0,
                        "end": 3.0,
                        "issue_type": "background_leak",
                        "regions_norm": [],
                    }
                ],
            )
            self._refresh_verification_binding(fixture)

            self._write(fixture, memory_dir=root / "memory")
            remembered = load_verified_broll_geometry_memory(
                source=fixture["source"],
                content_end_sec=fixture["content_end"],
                memory_dir=root / "memory",
            )
            assert remembered is not None
            self.assertEqual(remembered["autoGeometryReadySegments"], 0)
            self.assertEqual(remembered["verifiedExclusions"], [{"start": 2.0, "end": 3.0}])
            self.assertEqual(
                [(item["start"], item["end"]) for item in remembered["cleanSegments"]],
                [(0.0, 2.0), (3.0, 8.0)],
            )


if __name__ == "__main__":
    unittest.main()
