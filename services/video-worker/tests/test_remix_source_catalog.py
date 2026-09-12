from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import db  # noqa: E402


class RemixSourceCatalogTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        root = Path(self.temp_dir.name)
        self.patches = [
            mock.patch.object(db, "RUNTIME_DIR", root),
            mock.patch.object(db, "DB_PATH", root / "video-worker.sqlite"),
        ]
        for patch in self.patches:
            patch.start()
        db.init_db()

    def tearDown(self) -> None:
        for patch in reversed(self.patches):
            patch.stop()
        self.temp_dir.cleanup()

    def test_catalog_ranks_available_sources_and_preserves_identity(self) -> None:
        db.upsert_remix_source_catalog(
            [
                self._source("LOW123", "griffins.tech", 80_000, comments=900),
                self._source("HIGH123", "technerdpeter", 400_000, comments=10),
            ]
        )

        rows = db.list_available_remix_sources()

        self.assertEqual([row["sourceKey"] for row in rows], ["instagram:HIGH123", "instagram:LOW123"])
        self.assertEqual(rows[0]["authorHandle"], "technerdpeter")
        self.assertIn("tech nerd peter", rows[0]["forbiddenCreatorTerms"])
        self.assertTrue(rows[0]["autoDiscovered"])

    def test_catalog_keeps_image_poster_separate_from_video_preview(self) -> None:
        source = self._source("POSTER1", "griffins.tech", 90_000, comments=5)
        source["posterUrl"] = "https://cdn.example/poster.jpg"
        source["previewUrl"] = "/api/instagram-preview/POSTER1"
        db.upsert_remix_source_catalog([source])

        row = db.list_available_remix_sources()[0]

        self.assertEqual(row["posterUrl"], "https://cdn.example/poster.jpg")
        self.assertEqual(row["previewUrl"], "/api/instagram-preview/POSTER1")

    def test_catalog_never_promotes_internal_video_preview_to_an_image_poster(self) -> None:
        source = self._source("NOPOSTER", "griffins.tech", 90_000, comments=5)
        source["posterUrl"] = None
        source["previewUrl"] = "/api/instagram-preview/NOPOSTER"
        db.upsert_remix_source_catalog([source])

        row = db.list_available_remix_sources()[0]

        self.assertEqual(row["posterUrl"], "")
        self.assertEqual(row["previewUrl"], "/api/instagram-preview/NOPOSTER")

    def test_top_thirty_reserves_each_available_authors_best_reel(self) -> None:
        rows = [
            self._source(f"GRF{index:02d}", "griffins.tech", 1_000_000 - index, comments=100)
            for index in range(35)
        ]
        rows.extend(
            [
                self._source("TECHLOW", "technerdpeter", 40_000, comments=1),
                self._source("FULLLOW", "fullstackpeter", 35_000, comments=1),
            ]
        )
        db.upsert_remix_source_catalog(rows)

        sources = db.list_available_remix_sources(limit=30)

        self.assertEqual(len(sources), 30)
        authors = {str(source["authorHandle"]) for source in sources}
        self.assertEqual(authors, {"griffins.tech", "technerdpeter", "fullstackpeter"})
        self.assertIn("instagram:TECHLOW", {source["sourceKey"] for source in sources})
        self.assertIn("instagram:FULLLOW", {source["sourceKey"] for source in sources})

    def test_job_creation_claims_source_without_credit_gate_and_allows_sibling_variants(self) -> None:
        first = self._job("job_first", "instagram:REEL123", variant_index=1)
        sibling = self._job("job_sibling", "instagram:REEL123", variant_index=2)
        with db.connect() as conn:
            conn.execute("UPDATE workspace_user SET credits = 0")

        db.create_jobs_without_internal_billing([first, sibling])

        self.assertEqual(len(db.list_jobs()), 2)
        with db.connect() as conn:
            stored = conn.execute(
                "SELECT credits_cost FROM jobs ORDER BY id"
            ).fetchall()
            balance = int(conn.execute("SELECT credits FROM workspace_user").fetchone()[0])
            transaction_count = int(conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0])
        self.assertEqual([int(row["credits_cost"]) for row in stored], [0, 0])
        self.assertEqual(balance, 0)
        self.assertEqual(transaction_count, 0)
        with self.assertRaises(db.RemixSourceAlreadyClaimedError):
            db.create_jobs_without_internal_billing(
                [self._job("job_duplicate", "instagram:REEL123")]
            )

    def test_declared_variant_target_survives_the_insert_boundary(self) -> None:
        master = self._job("job_master", "")
        master["batch_variant_target"] = 65

        db.insert_job(master)

        stored = next(job for job in db.list_jobs() if job["id"] == "job_master")
        self.assertEqual(stored["batchVariantTarget"], 65)
        self.assertIsNone(stored["fanoutState"])

    def test_historical_manual_job_hides_and_blocks_the_same_reel(self) -> None:
        db.upsert_remix_source_catalog(
            [self._source("OLDREEL", "griffins.tech", 500_000, comments=100)]
        )
        historical = self._job("job_historical", "")
        historical["source_ref"] = "https://www.instagram.com/reel/OLDREEL?igsh=legacy"
        historical["remix_source_key"] = None
        db.insert_job(historical)
        self.assertEqual(db.list_available_remix_sources(), [])
        duplicate = self._job("job_duplicate_historical", "instagram:OLDREEL")
        duplicate["source_ref"] = "https://www.instagram.com/reel/OLDREEL/"
        with self.assertRaises(db.RemixSourceAlreadyClaimedError):
            db.create_jobs_without_internal_billing([duplicate])

    def test_week_old_top_viral_source_resurfaces_and_can_be_reclaimed(self) -> None:
        db.upsert_remix_source_catalog(
            [self._source("VIRAL1", "griffins.tech", 2_000_000, comments=1_000)]
        )
        db.create_jobs_without_internal_billing(
            [self._job("job_viral_first", "instagram:VIRAL1")]
        )
        with db.connect() as conn:
            conn.execute(
                "UPDATE remix_source_claims SET claimed_at = ? WHERE source_key = ?",
                ("2020-01-01T00:00:00Z", "instagram:VIRAL1"),
            )

        with mock.patch.dict(
            os.environ,
            {"REMIX_SOURCE_REUSE_AFTER_DAYS": "7", "REMIX_SOURCE_REUSE_TOP_N": "1"},
        ):
            sources = db.list_available_remix_sources()
            self.assertEqual([source["sourceKey"] for source in sources], ["instagram:VIRAL1"])
            self.assertTrue(sources[0]["previouslyUsed"])
            self.assertEqual(sources[0]["lastUsedAt"], "2020-01-01T00:00:00Z")
            self.assertIsNotNone(db.remix_source_catalog_entry_for_key("instagram:VIRAL1"))
            db.create_jobs_without_internal_billing(
                [self._job("job_viral_second", "instagram:VIRAL1")]
            )

        self.assertEqual(db.list_available_remix_sources(), [])
        with db.connect() as conn:
            claim = conn.execute(
                "SELECT root_job_id, claimed_at FROM remix_source_claims WHERE source_key = ?",
                ("instagram:VIRAL1",),
            ).fetchone()
        self.assertEqual(claim["root_job_id"], "job_viral_second")
        self.assertNotEqual(claim["claimed_at"], "2020-01-01T00:00:00Z")

    def test_week_old_source_is_ranked_after_cooldown_filter(self) -> None:
        db.upsert_remix_source_catalog(
            [
                self._source("TOP1", "griffins.tech", 2_000_000, comments=1_000),
                self._source("LOW1", "technerdpeter", 100_000, comments=10),
            ]
        )
        db.create_jobs_without_internal_billing(
            [self._job("job_low_first", "instagram:LOW1")]
        )
        with db.connect() as conn:
            conn.execute(
                "UPDATE remix_source_claims SET claimed_at = ? WHERE source_key = ?",
                ("2020-01-01T00:00:00Z", "instagram:LOW1"),
            )

        with mock.patch.dict(
            os.environ,
            {"REMIX_SOURCE_REUSE_AFTER_DAYS": "7", "REMIX_SOURCE_REUSE_TOP_N": "1"},
        ):
            keys = {source["sourceKey"] for source in db.list_available_remix_sources()}
            self.assertEqual(keys, {"instagram:TOP1", "instagram:LOW1"})
            self.assertIsNotNone(db.remix_source_catalog_entry_for_key("instagram:LOW1"))
            db.create_jobs_without_internal_billing(
                [self._job("job_low_second", "instagram:LOW1")]
            )

    def test_fresh_source_precedes_cooled_down_viral_repeat(self) -> None:
        db.upsert_remix_source_catalog(
            [
                self._source("OLDVIRAL", "griffins.tech", 2_000_000, comments=1_000),
                self._source("FRESH", "technerdpeter", 100_000, comments=10),
            ]
        )
        db.create_jobs_without_internal_billing(
            [self._job("job_old_viral", "instagram:OLDVIRAL")]
        )
        with db.connect() as conn:
            conn.execute(
                "UPDATE remix_source_claims SET claimed_at = ? WHERE source_key = ?",
                ("2020-01-01T00:00:00Z", "instagram:OLDVIRAL"),
            )

        with mock.patch.dict(
            os.environ,
            {"REMIX_SOURCE_REUSE_AFTER_DAYS": "7", "REMIX_SOURCE_REUSE_TOP_N": "1"},
        ):
            sources = db.list_available_remix_sources(limit=1)

        self.assertEqual([source["sourceKey"] for source in sources], ["instagram:FRESH"])
        self.assertFalse(sources[0]["previouslyUsed"])

    def test_authoritative_catalog_entry_is_available_only_until_the_reel_is_used(self) -> None:
        db.upsert_remix_source_catalog(
            [self._source("AUTH123", "griffins.tech", 500_000, comments=100)]
        )

        entry = db.remix_source_catalog_entry_for_key("instagram:AUTH123")

        self.assertIsNotNone(entry)
        assert entry is not None
        self.assertEqual(entry["authorHandle"], "griffins.tech")
        historical = self._job("job_auth_used", "instagram:AUTH123")
        historical["source_ref"] = "https://www.instagram.com/reel/AUTH123/"
        db.insert_job(historical)
        self.assertIsNone(db.remix_source_catalog_entry_for_key("instagram:AUTH123"))

    def test_paid_refresh_budget_survives_repeated_callers(self) -> None:
        self.assertTrue(
            db.begin_remix_source_refresh_attempt(
                now_epoch=1_700_020_000,
                retry_after_seconds=3600,
                max_attempts_per_day=2,
            )
        )
        self.assertFalse(
            db.begin_remix_source_refresh_attempt(
                now_epoch=1_700_020_100,
                retry_after_seconds=3600,
                max_attempts_per_day=2,
            )
        )
        db.finish_remix_source_refresh_attempt(
            now_epoch=1_700_020_200,
            next_attempt_seconds=3600,
            error="temporary failure",
        )
        self.assertTrue(
            db.begin_remix_source_refresh_attempt(
                now_epoch=1_700_024_000,
                retry_after_seconds=3600,
                max_attempts_per_day=2,
            )
        )
        self.assertFalse(
            db.begin_remix_source_refresh_attempt(
                now_epoch=1_700_028_000,
                retry_after_seconds=3600,
                max_attempts_per_day=2,
            )
        )
        self.assertEqual(db.remix_source_refresh_summary()["attemptsToday"], 2)

    @staticmethod
    def _source(shortcode: str, handle: str, plays: int, *, comments: int) -> dict[str, object]:
        return {
            "sourceKey": f"instagram:{shortcode}",
            "shortcode": shortcode,
            "authorHandle": handle,
            "sourceRef": f"https://www.instagram.com/reel/{shortcode}/",
            "caption": f"{handle} source",
            "durationSec": 41.0,
            "publishedAt": "2026-07-01T00:00:00Z",
            "forbiddenCreatorTerms": [
                f"@{handle}",
                handle.replace(".", " "),
                *(["tech nerd peter"] if handle == "technerdpeter" else []),
            ],
            "metrics": {"plays": plays, "views": plays - 1, "likes": 100, "comments": comments},
        }

    @staticmethod
    def _job(job_id: str, source_key: str, *, variant_index: int | None = None) -> dict[str, object]:
        now = db.now_iso()
        return {
            "id": job_id,
            "source_video_id": f"source_{job_id}",
            "title": job_id,
            "status": "QUEUED",
            "phase": "Waiting for slot",
            "progress": 0,
            "created_at": now,
            "updated_at": now,
            "duration_label": "00:40",
            "source_type": "profile",
            "source_label": "Instagram reel",
            "poster_seed": job_id,
            "source_ref": "https://www.instagram.com/reel/REEL123/",
            "preview_url": "",
            "credits_cost": 22,
            "selected_character_ids": json.dumps(["stewie_clean", "peter_clean"]),
            "subtitle_template_id": "signal-yellow",
            "subtitle_position": "safe",
            "resolution": "1080x1920",
            "output_label": "Growth · final render",
            "project_mode": "growth",
            "video_style_id": "educational",
            "script_input_mode": "remix",
            "remix_source_key": source_key,
            "source_identity_json": json.dumps({"authorHandle": "griffins.tech"}),
            "variant_index": variant_index,
        }


if __name__ == "__main__":
    unittest.main()
