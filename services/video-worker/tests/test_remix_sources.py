from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import remix_sources  # noqa: E402


class RemixSourceDiscoveryTests(unittest.TestCase):
    def test_fixed_source_handles_match_the_requested_six_profiles(self) -> None:
        self.assertEqual(
            remix_sources.REMIX_INSTAGRAM_SOURCE_HANDLES,
            (
                "griffins.tech",
                "technerdpeter",
                "codewith.peter",
                "codewithpetergriffin",
                "fullstackpeter",
                "petercodelogic",
            ),
        )
        self.assertEqual(
            remix_sources.canonical_instagram_profile_url(
                "https://www.instagram.com/griffins.tech?igsh=tracking"
            ),
            "https://www.instagram.com/griffins.tech/",
        )

    def test_normalizes_reel_post_tv_urls_and_source_keys(self) -> None:
        self.assertEqual(
            remix_sources.normalize_instagram_shortcode(
                "https://www.instagram.com/reel/AbC_123-x/?igsh=tracking"
            ),
            "AbC_123-x",
        )
        self.assertEqual(
            remix_sources.canonical_instagram_reel_url(
                "https://instagram.com/p/POST123/?utm_source=test"
            ),
            "https://www.instagram.com/reel/POST123/",
        )
        self.assertEqual(
            remix_sources.instagram_source_key("https://instagram.com/tv/TV123/"),
            "instagram:TV123",
        )
        self.assertEqual(
            remix_sources.instagram_source_key("instagram:TV123"),
            "instagram:TV123",
        )
        self.assertEqual(
            remix_sources.instagram_source_key("https://example.com/reel/TV123/"),
            "",
        )

    def test_normalizes_apify_instagram_scraper_reel_and_uses_max_play_or_view(self) -> None:
        source = remix_sources.normalize_apify_instagram_reel(
            {
                "type": "Video",
                "productType": "clips",
                "shortCode": "REEL123",
                "url": "https://www.instagram.com/reel/REEL123/?igsh=tracking",
                "ownerUsername": "Griffins.Tech",
                "caption": "A hidden Windows setting",
                "videoPlayCount": "125,000",
                "videoViewCount": 160_000,
                "plays": "170k",
                "views": 155_000,
                "likesCount": 4_500,
                "commentsCount": 320,
                "reshareCount": 91,
                "videoDuration": 42.4,
                "displayUrl": "https://cdn.example/reel.jpg",
                "timestamp": "2026-07-01T12:00:00.000Z",
            }
        )

        self.assertIsNotNone(source)
        assert source is not None
        self.assertEqual(source["sourceKey"], "instagram:REEL123")
        self.assertEqual(source["sourceRef"], "https://www.instagram.com/reel/REEL123/")
        self.assertEqual(source["authorHandle"], "griffins.tech")
        self.assertEqual(source["primaryMetric"], 170_000)
        self.assertEqual(source["metrics"]["plays"], 170_000)
        self.assertEqual(source["metrics"]["views"], 160_000)
        self.assertEqual(source["durationLabel"], "00:42")
        self.assertEqual(source["posterUrl"], "https://cdn.example/reel.jpg")
        self.assertIn("@griffins.tech", source["forbiddenCreatorTerms"])
        self.assertIn("griffins tech", source["forbiddenCreatorTerms"])
        self.assertNotIn("peter", source["forbiddenCreatorTerms"])

    def test_normalizes_nested_apify_shape_and_uses_account_hint(self) -> None:
        source = remix_sources.normalize_apify_instagram_reel(
            {
                "rawData": {
                    "code": "NESTED123",
                    "caption": {"text": "Nested reel"},
                    "videoViewCount": "1.2m",
                    "likeCount": 42_000,
                    "commentCount": 800,
                }
            },
            account_hint="@technerdpeter",
        )

        self.assertIsNotNone(source)
        assert source is not None
        self.assertEqual(source["authorHandle"], "technerdpeter")
        self.assertEqual(source["caption"], "Nested reel")
        self.assertEqual(source["primaryMetric"], 1_200_000)
        self.assertIn("tech nerd peter", source["forbiddenCreatorTerms"])

    def test_rejects_explicit_non_video_results_and_missing_authors(self) -> None:
        self.assertIsNone(
            remix_sources.normalize_apify_instagram_reel(
                {
                    "type": "Image",
                    "shortCode": "IMAGE123",
                    "url": "https://www.instagram.com/p/IMAGE123/",
                    "ownerUsername": "griffins.tech",
                }
            )
        )
        self.assertIsNone(
            remix_sources.normalize_apify_instagram_reel(
                {"shortCode": "NOAUTHOR", "videoPlayCount": 90_000}
            )
        )

    def test_dedupes_filters_used_and_takes_each_authors_top_n_before_global_sort(self) -> None:
        rows = [
            self._source("GRF1", "griffins.tech", 900_000, 30, 1_000),
            self._source("GRF2", "griffins.tech", 800_000, 900, 9_000),
            self._source("GRF1", "griffins.tech", 950_000, 20, 900),
            self._source("TEC1", "technerdpeter", 700_000, 500, 8_000),
            self._source("TEC2", "technerdpeter", 650_000, 100, 7_000),
            self._source("USED", "fullstackpeter", 2_000_000, 1_000, 10_000),
            self._source("UNKNOWN", "notconfigured", 3_000_000, 2_000, 20_000),
        ]

        ranked = remix_sources.select_ranked_remix_sources(
            rows,
            per_author_limit=1,
            used_source_keys={"instagram:USED"},
        )

        self.assertEqual(
            [source["sourceKey"] for source in ranked],
            ["instagram:GRF1", "instagram:TEC1"],
        )
        self.assertEqual(ranked[0]["primaryMetric"], 950_000)

    def test_global_ties_sort_by_comments_then_likes(self) -> None:
        ranked = remix_sources.select_ranked_remix_sources(
            [
                self._source("LIKES", "griffins.tech", 100_000, 10, 5_000),
                self._source("COMMENTS", "technerdpeter", 100_000, 50, 100),
                self._source("LOW", "fullstackpeter", 99_999, 5_000, 50_000),
            ],
            per_author_limit=2,
        )

        self.assertEqual(
            [source["sourceKey"] for source in ranked],
            ["instagram:COMMENTS", "instagram:LIKES", "instagram:LOW"],
        )

    def test_discovery_uses_injected_fetcher_and_returns_partial_results(self) -> None:
        calls: list[tuple[str, int]] = []

        def fake_fetcher(*, account: str, limit: int):
            calls.append((account, limit))
            if account == "technerdpeter":
                raise RuntimeError("fixture failure")
            return [
                {
                    "shortCode": f"{account.replace('.', '')}1",
                    "ownerUsername": account,
                    "videoPlayCount": 100_000 if account == "griffins.tech" else 80_000,
                    "commentsCount": 10,
                    "likesCount": 100,
                    "videoDuration": 42.0,
                }
            ]

        result = remix_sources.discover_ranked_remix_sources(
            fetch_account=fake_fetcher,
            handles=("griffins.tech", "technerdpeter", "fullstackpeter"),
            fetch_limit_per_author=12,
            per_author_limit=1,
            minimum_primary_metric=50_000,
        )

        self.assertEqual(
            calls,
            [("griffins.tech", 12), ("technerdpeter", 12), ("fullstackpeter", 12)],
        )
        self.assertEqual(result["fetchedCount"], 2)
        self.assertEqual(result["sourceCount"], 2)
        self.assertEqual(
            [source["authorHandle"] for source in result["sources"]],
            ["griffins.tech", "fullstackpeter"],
        )
        self.assertIn("fixture failure", result["errors"]["technerdpeter"])

    def test_official_apify_batch_fetch_uses_all_profile_urls_in_one_run(self) -> None:
        from app import soft_ad_learning

        calls: list[tuple[str, str, object]] = []

        def fake_request(path: str, *, method: str = "GET", body=None, timeout: int = 180):
            calls.append((path, method, body))
            if path.startswith("/acts/"):
                return {"data": {"status": "SUCCEEDED", "defaultDatasetId": "dataset-1"}}
            return [{"shortCode": "BATCH1", "ownerUsername": "griffins.tech", "videoPlayCount": 90_000}]

        with mock.patch.object(soft_ad_learning, "_apify_request_json", side_effect=fake_request):
            rows = remix_sources.fetch_configured_profiles_from_apify(
                handles=("griffins.tech", "technerdpeter"),
                limit_per_author=12,
            )

        self.assertEqual(len(rows), 1)
        actor_body = calls[0][2]
        self.assertEqual(actor_body["resultsLimit"], 12)
        self.assertEqual(
            actor_body["username"],
            [
                "https://www.instagram.com/griffins.tech/",
                "https://www.instagram.com/technerdpeter/",
            ],
        )
        self.assertFalse(actor_body["includeTranscript"])
        self.assertFalse(actor_body["includeDownloadedVideo"])
        self.assertEqual(calls[1][0], "/datasets/dataset-1/items")

    def test_empty_batch_never_fans_out_into_six_more_paid_actor_runs(self) -> None:
        with mock.patch.object(
            remix_sources,
            "fetch_configured_profiles_from_apify",
            return_value=[],
        ) as batch:
            result = remix_sources.discover_ranked_remix_sources(
                handles=("griffins.tech", "technerdpeter"),
                fetch_limit_per_author=12,
            )

        batch.assert_called_once()
        self.assertEqual(result["fetchedCount"], 0)
        self.assertEqual(result["sources"], [])

    @staticmethod
    def _source(
        shortcode: str,
        author: str,
        primary: int,
        comments: int,
        likes: int,
        duration_sec: float = 45.0,
    ) -> dict[str, object]:
        # duration defaults to the preferred (<=60s) tier; selection now
        # excludes sources longer than 90s or with unknown duration.
        return {
            "sourceKey": f"instagram:{shortcode}",
            "sourceRef": f"https://www.instagram.com/reel/{shortcode}/",
            "shortcode": shortcode,
            "authorHandle": author,
            "primaryMetric": primary,
            "durationSec": duration_sec,
            "metrics": {
                "plays": primary,
                "views": primary,
                "comments": comments,
                "likes": likes,
            },
        }


class RemixSourceDurationTierTests(unittest.TestCase):
    def test_tier_boundaries(self) -> None:
        tier = remix_sources.remix_source_duration_tier
        self.assertEqual(tier(45), 0)
        self.assertEqual(tier(60), 0)
        self.assertEqual(tier(61), 1)
        self.assertEqual(tier(90), 1)
        self.assertIsNone(tier(91))
        self.assertIsNone(tier(None))
        self.assertIsNone(tier(0))
        self.assertIsNone(tier("not-a-number"))

    def test_selection_excludes_long_sources_and_prefers_short(self) -> None:
        # A weaker short Reel must outrank a stronger 60-90s one, and a >90s
        # Reel must never be selected regardless of its metrics.
        short_weak = RemixSourceDiscoveryTests._source("SHORT", "griffins.tech", 50_000, 5, 50, duration_sec=48)
        mid_strong = RemixSourceDiscoveryTests._source("MID", "technerdpeter", 900_000, 500, 5_000, duration_sec=75)
        long_viral = RemixSourceDiscoveryTests._source("LONG", "fullstackpeter", 9_000_000, 9_000, 90_000, duration_sec=119)
        ranked = remix_sources.select_ranked_remix_sources(
            [long_viral, mid_strong, short_weak],
            per_author_limit=3,
        )
        self.assertEqual(
            [source["sourceKey"] for source in ranked],
            ["instagram:SHORT", "instagram:MID"],
        )


if __name__ == "__main__":
    unittest.main()
