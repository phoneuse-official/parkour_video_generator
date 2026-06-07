from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
import sys


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import soft_ad_learning  # noqa: E402


class SoftAdLearningTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.original_paths = {
            "SOFT_AD_LEARNING_DIR": soft_ad_learning.SOFT_AD_LEARNING_DIR,
            "SOFT_AD_REPORTS_DIR": soft_ad_learning.SOFT_AD_REPORTS_DIR,
            "SOFT_AD_REFERENCE_LIBRARY_PATH": soft_ad_learning.SOFT_AD_REFERENCE_LIBRARY_PATH,
            "SOFT_AD_DOWNLOAD_DIR": soft_ad_learning.SOFT_AD_DOWNLOAD_DIR,
            "SOFT_AD_VISUAL_REVIEW_DIR": soft_ad_learning.SOFT_AD_VISUAL_REVIEW_DIR,
        }
        soft_ad_learning.SOFT_AD_LEARNING_DIR = root
        soft_ad_learning.SOFT_AD_REPORTS_DIR = root / "reports"
        soft_ad_learning.SOFT_AD_REFERENCE_LIBRARY_PATH = root / "reference_library.json"
        soft_ad_learning.SOFT_AD_DOWNLOAD_DIR = root / "downloads"
        soft_ad_learning.SOFT_AD_VISUAL_REVIEW_DIR = root / "visual_reviews"

    def tearDown(self) -> None:
        for name, value in self.original_paths.items():
            setattr(soft_ad_learning, name, value)
        self.tmp.cleanup()

    def test_relative_ranking_uses_account_baseline(self) -> None:
        candidates = [
            {"id": "a1", "sourceUrl": "https://www.instagram.com/reel/a1/", "account": "small", "metrics": {"plays": 100}},
            {"id": "a2", "sourceUrl": "https://www.instagram.com/reel/a2/", "account": "small", "metrics": {"plays": 200}},
            {"id": "a3", "sourceUrl": "https://www.instagram.com/reel/a3/", "account": "small", "metrics": {"plays": 1000}},
            {"id": "b1", "sourceUrl": "https://www.instagram.com/reel/b1/", "account": "big", "metrics": {"plays": 6000}},
            {"id": "b2", "sourceUrl": "https://www.instagram.com/reel/b2/", "account": "big", "metrics": {"plays": 5000}},
        ]

        ranked = soft_ad_learning.rank_candidates_relative(candidates)

        self.assertEqual(ranked[0]["id"], "a3")
        self.assertGreater(ranked[0]["relativePerformanceScore"], ranked[1]["relativePerformanceScore"])

    def test_relative_ranking_prioritizes_conversion_signals(self) -> None:
        candidates = [
            {
                "id": "tool-list",
                "sourceUrl": "https://www.instagram.com/reel/LIST123/",
                "account": "creator",
                "caption": "Best AI tools for every task",
                "metrics": {"plays": 100000},
            },
            {
                "id": "lead-magnet",
                "sourceUrl": "https://www.instagram.com/reel/CTA123/",
                "account": "creator",
                "caption": "Here is the full workflow. Comment GUIDE and I will send you the template.",
                "metrics": {"plays": 80000},
            },
        ]

        ranked = soft_ad_learning.rank_candidates_relative(candidates)

        self.assertEqual(ranked[0]["id"], "lead-magnet")
        self.assertGreater(ranked[0]["conversionSignalScore"], ranked[1]["conversionSignalScore"])

    def test_normalizes_keyword_search_reel_shape(self) -> None:
        candidate = soft_ad_learning.normalize_instagram_candidate(
            {
                "code": "SEARCH123",
                "caption": {"text": "Comment AI for the full list."},
                "user": {"username": "creator"},
                "ig_play_count": 123456,
                "like_count": 1200,
                "comment_count": 88,
                "share_count": 42,
                "video_url": "https://cdn.example/video.mp4",
                "video_duration": 41.5,
                "taken_at_date": "2026-06-01T12:00:00Z",
            }
        )

        self.assertIsNotNone(candidate)
        assert candidate is not None
        self.assertEqual(candidate["sourceUrl"], "https://www.instagram.com/reel/SEARCH123/")
        self.assertEqual(candidate["account"], "creator")
        self.assertEqual(candidate["metrics"]["plays"], 123456)
        self.assertEqual(candidate["metrics"]["shares"], 42)
        self.assertEqual(candidate["videoUrl"], "https://cdn.example/video.mp4")

    def test_keyword_discovery_candidate_survives_keyword_filter(self) -> None:
        original_fetch = soft_ad_learning.fetch_instagram_keyword_candidates_from_apify
        original_token = soft_ad_learning._apify_token

        def fake_fetch(*, query: str, max_pages: int = 1, timeout_sec: int = 240) -> list[dict[str, object]]:
            return [
                {
                    "id": "kw",
                    "sourceUrl": "https://www.instagram.com/reel/KW123/",
                    "account": "creator",
                    "caption": "Comment list for the workflow.",
                    "metrics": {"plays": 50000},
                    "discoveryQuery": query,
                }
            ]

        soft_ad_learning.fetch_instagram_keyword_candidates_from_apify = fake_fetch  # type: ignore[assignment]
        soft_ad_learning._apify_token = lambda: "token"  # type: ignore[assignment]
        try:
            candidates = soft_ad_learning.discover_candidates(
                {
                    "allowNetwork": True,
                    "keywords": ["ai tools for developers"],
                    "maxCandidatesPerRun": 5,
                    "maxKeywordSearchPages": 1,
                }
            )
        finally:
            soft_ad_learning.fetch_instagram_keyword_candidates_from_apify = original_fetch  # type: ignore[assignment]
            soft_ad_learning._apify_token = original_token  # type: ignore[assignment]

        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["sourceUrl"], "https://www.instagram.com/reel/KW123/")

    def test_learning_report_does_not_auto_approve_patterns(self) -> None:
        report = soft_ad_learning.run_soft_ad_learning_task(
            {
                "platform": "instagram",
                "allowNetwork": False,
                "downloadVideos": False,
                "maxCandidatesPerRun": 3,
                "maxDownloadsPerRun": 0,
                "inputRecords": [
                    {
                        "url": "https://www.instagram.com/reel/ABC123/",
                        "ownerUsername": "creator",
                        "playCount": 42000,
                        "caption": "Debugging interviews faster",
                        "transcript": (
                            "Debugging under pressure is where people fall apart. "
                            "The trick is to ask what changed first. "
                            "Comment VC and I will send you the interview tool."
                        ),
                    }
                ],
            }
        )

        self.assertEqual(report["patterns"][0]["status"], "candidate")
        self.assertEqual(report["patterns"][0]["visualReviewStatus"], "not_reviewed")
        self.assertEqual(report["patterns"][0]["approvalRecommendation"], "needs_visual_review")
        self.assertTrue(Path(report["reportPath"]).exists())
        self.assertTrue(Path(report["markdownPath"]).exists())
        self.assertFalse(soft_ad_learning.SOFT_AD_REFERENCE_LIBRARY_PATH.exists())

    def test_approval_moves_candidate_into_approved_library(self) -> None:
        report = soft_ad_learning.run_soft_ad_learning_task(
            {
                "platform": "instagram",
                "allowNetwork": False,
                "downloadVideos": False,
                "inputRecords": [
                    {
                        "url": "https://www.instagram.com/reel/DEF456/",
                        "ownerUsername": "creator",
                        "playCount": 40000,
                        "caption": "A useful coding interview lesson",
                        "transcript": (
                            "Most people practice answers but ignore the timer. "
                            "That is why a real mock workflow matters. "
                            "Try the tool after you understand the pattern."
                        ),
                    }
                ],
            }
        )
        pattern_id = report["patterns"][0]["id"]

        soft_ad_learning.apply_soft_ad_visual_reviews(
            report_id_or_path=report["runId"],
            reviews=[
                {
                    "patternId": pattern_id,
                    "visualReviewStatus": "reviewed",
                    "notes": "Watched the reference and confirmed the product is integrated after the useful setup.",
                }
            ],
        )
        result = soft_ad_learning.approve_soft_ad_patterns(
            report_id_or_path=report["runId"],
            pattern_ids=[pattern_id],
        )
        approved = soft_ad_learning.load_approved_soft_ad_patterns(
            {
                "productName": "InterviewCoder",
                "productSummary": "Mock interview practice for software engineers",
                "targetAudience": "software engineers",
            },
            limit=3,
        )

        self.assertTrue(result["ok"])
        self.assertEqual(result["approvedCount"], 1)
        self.assertEqual(approved[0]["id"], pattern_id)
        self.assertEqual(approved[0]["status"] if "status" in approved[0] else "approved", "approved")

    def test_approval_requires_visual_review_by_default(self) -> None:
        report = soft_ad_learning.run_soft_ad_learning_task(
            {
                "platform": "instagram",
                "allowNetwork": False,
                "downloadVideos": False,
                "inputRecords": [
                    {
                        "url": "https://www.instagram.com/reel/VISUAL123/",
                        "ownerUsername": "creator",
                        "playCount": 40000,
                        "caption": "A useful coding interview lesson",
                        "transcript": "Learn the pattern first. Comment VC and I will send the tool.",
                    }
                ],
            }
        )

        with self.assertRaises(ValueError):
            soft_ad_learning.approve_soft_ad_patterns(
                report_id_or_path=report["runId"],
                pattern_ids=[report["patterns"][0]["id"]],
            )

    def test_restricted_patterns_are_separate_from_default_generation(self) -> None:
        report = soft_ad_learning.run_soft_ad_learning_task(
            {
                "platform": "instagram",
                "allowNetwork": False,
                "downloadVideos": False,
                "inputRecords": [
                    {
                        "url": "https://www.instagram.com/reel/RISK123/",
                        "ownerUsername": "creator",
                        "playCount": 90_000,
                        "caption": "Use this paid tool for free. It is undetectable in interviews.",
                        "transcript": (
                            "Here is the workflow first. "
                            "Then use this paid tool for free and keep it undetectable. "
                            "Comment TOOL and I will send it."
                        ),
                    }
                ],
            }
        )
        pattern_id = report["patterns"][0]["id"]

        soft_ad_learning.apply_soft_ad_visual_reviews(
            report_id_or_path=report["runId"],
            reviews=[
                {
                    "patternId": pattern_id,
                    "visualReviewStatus": "reviewed",
                    "notes": "Useful conversion structure, but the claim itself is restricted.",
                    "updates": {
                        "usagePolicy": "restricted",
                        "riskCategory": "paid_tool_free, cheating_undetectable",
                        "restrictedUseGuidance": (
                            "Study only the hook, retention bridge, reveal timing, and CTA mechanics; "
                            "rewrite bypass or cheating claims into compliant alternatives."
                        ),
                        "risks": ["paid tool for free", "undetectable interview cheating claim"],
                    },
                }
            ],
        )
        reviewed_report = soft_ad_learning._read_json(Path(report["reportPath"]))
        self.assertEqual(reviewed_report["patterns"][0]["approvalRecommendation"], "restricted_candidate")

        soft_ad_learning.approve_soft_ad_patterns(report_id_or_path=report["runId"], pattern_ids=[pattern_id])

        self.assertEqual(soft_ad_learning.load_approved_soft_ad_patterns(limit=3), [])
        self.assertEqual(soft_ad_learning.list_approved_soft_ad_patterns(), [])
        restricted = soft_ad_learning.list_restricted_soft_ad_patterns()
        with_restricted = soft_ad_learning.load_approved_soft_ad_patterns(limit=3, include_restricted=True)
        self.assertEqual(restricted[0]["id"], pattern_id)
        self.assertEqual(with_restricted[0]["id"], pattern_id)
        self.assertIn("restricted", soft_ad_learning.format_patterns_for_prompt(with_restricted).lower())

    def test_reject_refreshes_approval_recommendation(self) -> None:
        report = soft_ad_learning.run_soft_ad_learning_task(
            {
                "platform": "instagram",
                "allowNetwork": False,
                "downloadVideos": False,
                "inputRecords": [
                    {
                        "url": "https://www.instagram.com/reel/REJECT123/",
                        "ownerUsername": "creator",
                        "playCount": 50_000,
                        "caption": "Comment GUIDE for the useful workflow.",
                        "transcript": "Learn the workflow first. Comment guide for the template.",
                    }
                ],
            }
        )
        pattern_id = report["patterns"][0]["id"]
        soft_ad_learning.apply_soft_ad_visual_reviews(
            report_id_or_path=report["runId"],
            reviews=[{"patternId": pattern_id, "visualReviewStatus": "reviewed"}],
        )

        soft_ad_learning.reject_soft_ad_patterns(report_id_or_path=report["runId"], pattern_ids=[pattern_id])
        updated = soft_ad_learning._read_json(Path(report["reportPath"]))

        self.assertEqual(updated["patterns"][0]["status"], "rejected")
        self.assertEqual(updated["patterns"][0]["approvalRecommendation"], "reject")

    def test_learning_filters_candidates_below_primary_metric_threshold(self) -> None:
        report = soft_ad_learning.run_soft_ad_learning_task(
            {
                "platform": "instagram",
                "allowNetwork": False,
                "downloadVideos": False,
                "minPrimaryMetric": 30_000,
                "inputRecords": [
                    {
                        "url": "https://www.instagram.com/reel/LOW111/",
                        "ownerUsername": "creator",
                        "playCount": 8000,
                        "caption": "Low-view soft ad sample",
                        "transcript": "This is useful. Comment LINK and I will send it.",
                    },
                    {
                        "url": "https://www.instagram.com/reel/HIGH111/",
                        "ownerUsername": "creator",
                        "playCount": 35_000,
                        "caption": "High-view soft ad sample",
                        "transcript": "This solves the real interview pressure. Comment VC and I will send the tool.",
                    },
                ],
            }
        )

        self.assertEqual(report["candidateCount"], 1)
        self.assertEqual(len(report["patterns"]), 1)
        self.assertIn("HIGH111", report["patterns"][0]["sourceUrl"])
        self.assertEqual(len(report["filteredOutCandidates"]), 1)
        self.assertIn("LOW111", report["filteredOutCandidates"][0]["sourceUrl"])

    def test_learning_can_limit_transcriptions_separately_from_downloads(self) -> None:
        original_download = soft_ad_learning._maybe_download_and_transcribe
        calls: list[bool] = []

        def fake_download(candidate: dict[str, object], *, run_id: str, keep_videos: bool, max_bytes: int, transcribe: bool = True):
            calls.append(transcribe)
            return (
                "Try the tool after the useful setup." if transcribe else "",
                {
                    "status": "completed" if transcribe else "contact_sheet_only",
                    "contactSheetPath": f"/tmp/{candidate['id']}.jpg",
                    "transcribed": transcribe,
                    "transcriptChars": 36 if transcribe else 0,
                },
            )

        soft_ad_learning._maybe_download_and_transcribe = fake_download  # type: ignore[assignment]
        try:
            report = soft_ad_learning.run_soft_ad_learning_task(
                {
                    "platform": "instagram",
                    "allowNetwork": False,
                    "downloadVideos": True,
                    "maxCandidatesPerRun": 3,
                    "maxDownloadsPerRun": 3,
                    "maxTranscriptionsPerRun": 1,
                    "inputRecords": [
                        {
                            "url": f"https://www.instagram.com/reel/LIMIT{index}/",
                            "ownerUsername": "creator",
                            "playCount": 50_000 + index,
                            "caption": "Comment GUIDE for the full tool workflow.",
                        }
                        for index in range(3)
                    ],
                }
            )
        finally:
            soft_ad_learning._maybe_download_and_transcribe = original_download  # type: ignore[assignment]

        self.assertEqual(calls, [True, False, False])
        self.assertEqual(report["task"]["maxTranscriptionsPerRun"], 1)
        self.assertEqual(report["downloadLogs"][report["patterns"][1]["id"]]["status"], "contact_sheet_only")

    def test_learning_report_includes_material_strategy(self) -> None:
        report = soft_ad_learning.run_soft_ad_learning_task(
            {
                "platform": "instagram",
                "allowNetwork": False,
                "downloadVideos": False,
                "inputRecords": [
                    {
                        "url": "https://www.instagram.com/reel/MATERIAL123/",
                        "ownerUsername": "creator",
                        "playCount": 80_000,
                        "caption": "Claude Code is expensive, but this GitHub repo shows a free AI workflow.",
                        "transcript": (
                            "Claude Code is powerful but the cost scares beginners. "
                            "I tested a GitHub repo that shows the workflow step by step. "
                            "Comment CLAUDE and I will send you the guide."
                        ),
                    }
                ],
            }
        )

        strategy = report["patterns"][0]["materialStrategy"]

        self.assertEqual(strategy["sourceMaterialType"], "public repo or resource page")
        self.assertEqual(strategy["viralHookMechanism"], "cost shock or free-access hook")
        self.assertIn("claude code", strategy["sourceSearchQuery"])
        self.assertGreaterEqual(len(strategy["scriptBlueprint"]), 5)
        self.assertTrue(Path(report["materialStrategyMarkdownPath"]).exists())

    def test_pattern_extracts_ad_integration_context(self) -> None:
        candidate = soft_ad_learning.rank_candidates_relative(
            [
                {
                    "id": "ctx",
                    "sourceUrl": "https://www.instagram.com/reel/CTX123/",
                    "account": "creator",
                    "caption": "Useful lesson",
                    "transcript": "First learn the mistake. Then use the workflow to check it. Comment LINK and I will send it. After that, keep practicing.",
                    "metrics": {"plays": 9000},
                }
            ]
        )[0]

        pattern = soft_ad_learning.build_soft_ad_pattern(candidate)

        self.assertEqual(pattern["adRevealTiming"], "mid")
        self.assertIn("workflow", pattern["preAdContext"])
        self.assertIn("comment", pattern["adMoment"].lower())
        self.assertIn("practicing", pattern["postAdContinuation"])

    def test_caption_only_offer_code_is_not_treated_as_spoken_ad_integration(self) -> None:
        candidate = soft_ad_learning.rank_candidates_relative(
            [
                {
                    "id": "caption-only",
                    "sourceUrl": "https://www.instagram.com/reel/CAP123/",
                    "account": "creator",
                    "caption": "Use code interviewpeter20 to get a discount on Interview Coder.",
                    "transcript": (
                        "Nobody tells you this, but Google launched a hiring ecosystem. "
                        "First use Stitch to build designs. Then use AI Studio to create the app."
                    ),
                    "metrics": {"plays": 45_000},
                }
            ]
        )[0]

        pattern = soft_ad_learning.build_soft_ad_pattern(candidate)

        self.assertEqual(pattern["adIntegrationType"], "caption_only_promo")
        self.assertEqual(pattern["adRevealTiming"], "unclear")
        self.assertIn("caption", " ".join(pattern["risks"]).lower())
        self.assertEqual(pattern["adMoment"], "")

    def test_interviewpeter_seller_product_is_interviewcoder_not_lead_magnet(self) -> None:
        candidate = soft_ad_learning.rank_candidates_relative(
            [
                {
                    "id": "interviewpeter-repo",
                    "sourceUrl": "https://www.instagram.com/reel/TECH123/",
                    "account": "interviewpeter",
                    "caption": "Sharing the GitHub repository which is a cheatcode for tech interviews.",
                    "transcript": (
                        "This GitHub repo is an entire tech interview cheat sheet. "
                        "It covers big O notation and graph search algorithms. "
                        "Okay, that actually sounds useful. Where do I get it? "
                        "Comment tech and I'll send you the direct link. "
                        "But let's be real. A cheat sheet won't save you when you panic during the live interview."
                    ),
                    "metrics": {"plays": 58_000},
                }
            ]
        )[0]

        pattern = soft_ad_learning.build_soft_ad_pattern(candidate)

        self.assertEqual(pattern["sellerProduct"], "InterviewCoder")
        self.assertIn("GitHub", pattern["leadMagnet"])
        self.assertEqual(pattern["productRole"], "live interview support / mock interview performance tool")
        self.assertIn("cheat sheet", pattern["leadMagnetRole"])


if __name__ == "__main__":
    unittest.main()
