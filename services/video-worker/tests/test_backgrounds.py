from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import backgrounds  # noqa: E402


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback) -> None:
        self.close()


class WorkerBackgroundTests(unittest.TestCase):
    @staticmethod
    def _mock_mosaic_video_durations(pipeline, duration: float = 180.0):
        return mock.patch.multiple(
            pipeline,
            _safe_video_duration=mock.Mock(return_value=duration),
            _opencv_readable_video_duration=mock.Mock(return_value=duration),
        )

    def test_supabase_catalog_matches_frontend_backgrounds(self) -> None:
        objects = backgrounds.static_supabase_background_objects()

        self.assertEqual(len(objects), 41)
        self.assertEqual(objects[0]["id"], "background-201")
        self.assertTrue(any(item["id"] == "minecraft-vibeloopzz-mute" for item in objects))

    def test_dynamic_supabase_catalog_lists_storage_objects(self) -> None:
        def fake_urlopen(request, timeout=60):
            payload = {
                "prefix": "minecraft",
                "limit": 1000,
                "offset": 0,
                "sortBy": {"column": "name", "order": "asc"},
            }
            self.assertEqual(request.data, json.dumps(payload).encode("utf-8"))
            return FakeResponse(
                json.dumps(
                    [
                        {
                            "name": "clip one.mp4",
                            "updated_at": "2026-06-01T00:00:00Z",
                            "metadata": {"size": 2048},
                        },
                        {
                            "name": "not-a-video.txt",
                            "metadata": {"size": 12},
                        },
                    ]
                )
                .encode("utf-8")
            )

        with mock.patch.object(backgrounds.urllib.request, "urlopen", side_effect=fake_urlopen):
            objects = backgrounds.dynamic_supabase_background_objects(
                {
                    "NEXT_PUBLIC_SUPABASE_URL": "https://example-project.supabase.co",
                    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY": "publishable-key",
                    "SUPABASE_BACKGROUND_BUCKET": "minecraft_parkour_backgrounds",
                    "SUPABASE_BACKGROUND_PREFIXES": "minecraft",
                },
                use_cache=False,
            )

        self.assertEqual(
            objects,
            [
                {
                    "id": "clip-one",
                    "object_path": "minecraft/clip one.mp4",
                    "durationSec": 0.0,
                    "size": 2048,
                    "updated_at": "2026-06-01T00:00:00Z",
                    "discovery": "dynamic",
                }
            ],
        )

    def test_supabase_candidates_use_public_encoded_urls(self) -> None:
        candidates = backgrounds.supabase_background_candidates(
            {
                "NEXT_PUBLIC_SUPABASE_URL": "https://example-project.supabase.co/",
                "SUPABASE_BACKGROUND_BUCKET": "minecraft_parkour_backgrounds",
            }
        )

        cobalt = next(item for item in candidates if item["id"] == "minecraft-cobalt-tiktok-rephyr2000-mute")
        self.assertEqual(
            cobalt["url"],
            "https://example-project.supabase.co/storage/v1/object/public/"
            "minecraft_parkour_backgrounds/minecraft/Cobalt%20TikTok%20Rephyr2000%20Mute.mp4",
        )

    def test_ensure_supabase_background_downloads_to_runtime_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            cache_dir = Path(tmp_dir) / "cache"
            target = cache_dir / "background.mp4"
            candidate = {
                "source": "supabase",
                "id": "background-201",
                "url": "https://example.test/background.mp4",
                "cache_path": target,
            }

            with mock.patch.object(
                backgrounds.urllib.request,
                "urlopen",
                return_value=FakeResponse(b"0" * (backgrounds.MIN_BACKGROUND_CACHE_BYTES + 1)),
            ) as urlopen:
                result = backgrounds.ensure_minecraft_background_candidate(candidate)

            self.assertEqual(result, target)
            self.assertGreater(target.stat().st_size, backgrounds.MIN_BACKGROUND_CACHE_BYTES)
            urlopen.assert_called_once()

    def test_select_background_falls_back_to_local_when_remote_download_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            local = Path(tmp_dir) / "local.mp4"
            local.write_bytes(b"local")
            remote = {
                "source": "supabase",
                "id": "remote",
                "url": "https://example.test/missing.mp4",
                "cache_path": Path(tmp_dir) / "missing.mp4",
            }

            with mock.patch.object(backgrounds, "supabase_background_candidates", return_value=[remote]), mock.patch.object(
                backgrounds, "local_background_candidates", return_value=[{"source": "local", "id": "local", "path": local}]
            ), mock.patch.object(backgrounds.urllib.request, "urlopen", side_effect=OSError("network down")):
                result = backgrounds.select_minecraft_background("job_1")

            self.assertEqual(result, local)

    def test_worker_prefers_generated_local_background_segments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            generated_dir = root / "generated"
            generated_dir.mkdir()
            local_video = generated_dir / "background-local-001.mp4"
            local_video.write_bytes(b"local")
            unconfigured_source = generated_dir / "background-source.mp4"
            unconfigured_source.write_bytes(b"source")
            config_path = root / "backgroundVideos.local.ts"
            config_path.write_text(
                'const LOCAL_BACKGROUND_SEGMENTS = [["background-local-001", 6.4]];\n',
                encoding="utf-8",
            )
            remote = {"source": "supabase", "id": "remote", "path": root / "remote.mp4", "durationSec": 120.0}

            with mock.patch.object(backgrounds, "LOCAL_BACKGROUND_CONFIG", config_path), mock.patch.object(
                backgrounds, "LOCAL_GENERATED_BACKGROUNDS_DIR", generated_dir
            ), mock.patch.object(backgrounds, "supabase_background_candidates", return_value=[remote]):
                candidates = backgrounds.minecraft_background_candidates()
                summary = backgrounds.background_source_summary()

            self.assertEqual(candidates[0]["source"], "local-generated")
            self.assertEqual(candidates[0]["id"], "background-local-001")
            self.assertEqual(candidates[0]["path"], local_video)
            self.assertEqual(candidates[0]["durationSec"], 6.4)
            self.assertEqual([item["id"] for item in candidates], ["background-local-001", "background-source"])
            self.assertEqual(candidates[1]["source"], "local-generated")
            self.assertEqual(candidates[1]["path"], unconfigured_source)
            self.assertEqual(candidates[1]["durationSec"], 0.0)
            self.assertEqual(summary["source"], "local")
            self.assertEqual(summary["count"], 2)

    def test_batch_variant_background_rotation_uses_supabase_candidates(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            first = root / "first.mp4"
            second = root / "second.mp4"
            first.write_bytes(b"first")
            second.write_bytes(b"second")
            candidates = [
                {"source": "supabase", "id": "remote-first", "path": first, "durationSec": 300.0},
                {"source": "supabase", "id": "remote-second", "path": second, "durationSec": 300.0},
            ]

            with mock.patch.object(pipeline, "minecraft_background_candidates", return_value=candidates), mock.patch.object(
                pipeline,
                "ensure_minecraft_background_candidate",
                side_effect=lambda candidate: Path(str(candidate["path"])),
            ):
                first_selected, _first_seed, first_start = pipeline._pick_background_for_variant(1, "parent_job", 30.0)
                second_selected, _second_seed, second_start = pipeline._pick_background_for_variant(2, "parent_job", 30.0)

            self.assertEqual({first_selected, second_selected}, {first, second})
            self.assertGreaterEqual(first_start, 0.0)
            self.assertGreaterEqual(second_start, 0.0)

    def test_master_background_selection_sets_nonzero_start_for_long_backgrounds(self) -> None:
        from app import pipeline

        with tempfile.TemporaryDirectory() as tmp_dir:
            background = Path(tmp_dir) / "background.mp4"
            background.write_bytes(b"background")
            row = {"created_at": "2026-06-08T00:00:00Z", "poster_seed": "poster", "variant_index": 0}
            candidate = {"source": "supabase", "id": "remote", "path": background, "durationSec": 900.0}

            with mock.patch.object(pipeline, "minecraft_background_candidates", return_value=[candidate]), mock.patch.object(
                pipeline,
                "ensure_minecraft_background_candidate",
                return_value=background,
            ):
                selected, seed, start_sec = pipeline._pick_background_for_master_row(row, "job_1", 30.0)

            self.assertEqual(selected, background)
            self.assertGreater(seed, 0)
            self.assertGreater(start_sec, 0.0)

    def test_background_mosaic_builds_nonadjacent_segment_recipe(self) -> None:
        from app import pipeline

        def fake_run_process(args, cwd=None, on_heartbeat=None, heartbeat_sec=4.0):
            output = Path(str(args[-1]))
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(b"video" * 300_000)
            return ""

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            source_paths = []
            candidates = []
            for index in range(4):
                path = root / f"source_{index}.mp4"
                path.write_bytes(b"source")
                source_paths.append(path)
                candidates.append({"source": "supabase", "id": f"remote-{index}", "path": path, "durationSec": 180.0})

            with mock.patch.object(pipeline, "minecraft_background_candidates", return_value=candidates), mock.patch.object(
                pipeline,
                "ensure_minecraft_background_candidate",
                side_effect=lambda candidate: Path(str(candidate["path"])),
            ), mock.patch.object(
                pipeline, "run_process", side_effect=fake_run_process
            ) as run_process, self._mock_mosaic_video_durations(pipeline):
                mosaic = pipeline._build_background_mosaic(
                    job_id="job_1",
                    work_dir=root / "work",
                    seed_key="job_1:seed",
                    target_duration_sec=42.0,
                    variant_index=0,
                )

            self.assertIsNotNone(mosaic)
            output_path, seed, start_sec = mosaic
            self.assertEqual(output_path.name, "job_1_background_mosaic.mp4")
            self.assertGreater(seed, 0)
            self.assertEqual(start_sec, 0.0)
            recipe = json.loads((root / "work" / "job_1_background_recipe.json").read_text(encoding="utf-8"))
            segments = recipe["segments"]
            self.assertGreaterEqual(len(segments), 3)
            for left, right in zip(segments, segments[1:]):
                self.assertNotEqual(left["backgroundId"], right["backgroundId"])
            self.assertTrue(any("-f" in call.args[0] and "concat" in call.args[0] for call in run_process.mock_calls))

    def test_variant_background_mosaic_allocates_disjoint_segments_by_variant(self) -> None:
        from app import pipeline

        def fake_run_process(args, cwd=None, on_heartbeat=None, heartbeat_sec=4.0):
            output = Path(str(args[-1]))
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(b"video" * 300_000)
            return ""

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            candidates = []
            for index in range(12):
                path = root / f"source_{index}.mp4"
                path.write_bytes(b"source")
                candidates.append(
                    {"source": "local-generated", "id": f"local-{index}", "path": path, "durationSec": 5.1}
                )

            recipes = []
            with mock.patch.object(pipeline, "minecraft_background_candidates", return_value=candidates), mock.patch.object(
                pipeline,
                "ensure_minecraft_background_candidate",
                side_effect=lambda candidate: Path(str(candidate["path"])),
            ), mock.patch.object(
                pipeline, "run_process", side_effect=fake_run_process
            ), self._mock_mosaic_video_durations(pipeline):
                for variant_index in (1, 2, 3):
                    job_id = f"job_v{variant_index}"
                    mosaic = pipeline._build_background_mosaic(
                        job_id=job_id,
                        work_dir=root / f"work_{variant_index}",
                        seed_key=f"parent:{job_id}:{variant_index}",
                        selection_seed_key="parent:background-mosaic",
                        target_duration_sec=9.0,
                        variant_index=variant_index,
                    )
                    self.assertIsNotNone(mosaic)
                    recipes.append(
                        json.loads(
                            (root / f"work_{variant_index}" / f"{job_id}_background_recipe.json").read_text(
                                encoding="utf-8"
                            )
                        )
                    )

            segment_sets = [{segment["backgroundId"] for segment in recipe["segments"]} for recipe in recipes]
            for left_index, left in enumerate(segment_sets):
                for right in segment_sets[left_index + 1 :]:
                    self.assertFalse(left & right)
            self.assertEqual({recipe["selectionSeedKey"] for recipe in recipes}, {"parent:background-mosaic"})
            self.assertEqual(
                {recipe["selectionStrategy"] for recipe in recipes},
                {pipeline.BACKGROUND_MOSAIC_SELECTION_STRATEGY},
            )

    def test_variant_background_mosaic_repeats_only_after_pool_exhaustion(self) -> None:
        from app import pipeline

        def fake_run_process(args, cwd=None, on_heartbeat=None, heartbeat_sec=4.0):
            output = Path(str(args[-1]))
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(b"video" * 300_000)
            return ""

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            candidates = []
            for index in range(5):
                path = root / f"source_{index}.mp4"
                path.write_bytes(b"source")
                candidates.append(
                    {"source": "local-generated", "id": f"local-{index}", "path": path, "durationSec": 5.1}
                )

            recipes = []
            with mock.patch.object(pipeline, "minecraft_background_candidates", return_value=candidates), mock.patch.object(
                pipeline,
                "ensure_minecraft_background_candidate",
                side_effect=lambda candidate: Path(str(candidate["path"])),
            ), mock.patch.object(
                pipeline, "run_process", side_effect=fake_run_process
            ), self._mock_mosaic_video_durations(pipeline):
                for variant_index in (1, 2, 3):
                    job_id = f"job_v{variant_index}"
                    pipeline._build_background_mosaic(
                        job_id=job_id,
                        work_dir=root / f"work_{variant_index}",
                        seed_key=f"parent:{job_id}:{variant_index}",
                        selection_seed_key="parent:background-mosaic",
                        target_duration_sec=9.0,
                        variant_index=variant_index,
                    )
                    recipes.append(
                        json.loads(
                            (root / f"work_{variant_index}" / f"{job_id}_background_recipe.json").read_text(
                                encoding="utf-8"
                            )
                        )
                    )

            seen: set[str] = set()
            exhausted_before_duplicate = False
            for recipe in recipes:
                for segment in recipe["segments"]:
                    background_id = segment["backgroundId"]
                    if background_id in seen:
                        exhausted_before_duplicate = len(seen) == len(candidates)
                        break
                    seen.add(background_id)
                if exhausted_before_duplicate:
                    break
            self.assertTrue(exhausted_before_duplicate)

    def test_variant_background_mosaic_skips_parent_used_ids_until_pool_exhaustion(self) -> None:
        from app import pipeline

        def fake_run_process(args, cwd=None, on_heartbeat=None, heartbeat_sec=4.0):
            output = Path(str(args[-1]))
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(b"video" * 300_000)
            return ""

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            candidates = []
            for index in range(6):
                path = root / f"source_{index}.mp4"
                path.write_bytes(b"source")
                candidates.append(
                    {"source": "local-generated", "id": f"local-{index}", "path": path, "durationSec": 5.1}
                )

            with mock.patch.object(pipeline, "minecraft_background_candidates", return_value=candidates), mock.patch.object(
                pipeline,
                "ensure_minecraft_background_candidate",
                side_effect=lambda candidate: Path(str(candidate["path"])),
            ), mock.patch.object(
                pipeline, "run_process", side_effect=fake_run_process
            ), self._mock_mosaic_video_durations(pipeline):
                pipeline._build_background_mosaic(
                    job_id="job_v2",
                    work_dir=root / "work_2",
                    seed_key="parent:job_v2:2",
                    selection_seed_key="parent:background-mosaic",
                    target_duration_sec=9.0,
                    variant_index=2,
                    excluded_background_ids={"local-0", "local-1", "local-2", "local-3"},
                )

            recipe = json.loads((root / "work_2" / "job_v2_background_recipe.json").read_text(encoding="utf-8"))
            selected = [segment["backgroundId"] for segment in recipe["segments"]]
            self.assertIn("local-4", selected)
            self.assertIn("local-5", selected)
            self.assertEqual(set(selected[:2]), {"local-4", "local-5"})
            self.assertEqual(recipe["excludedBackgroundCount"], 4)

    def test_background_mosaic_regenerates_stale_cached_recipe(self) -> None:
        from app import pipeline

        def fake_run_process(args, cwd=None, on_heartbeat=None, heartbeat_sec=4.0):
            output = Path(str(args[-1]))
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(b"video" * 300_000)
            return ""

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            work_dir = root / "work"
            work_dir.mkdir()
            output_path = work_dir / "job_1_background_mosaic.mp4"
            output_path.write_bytes(b"old" * 400_000)
            (work_dir / "job_1_background_recipe.json").write_text(
                json.dumps({"version": 1, "seedKey": "old-seed", "segments": []}),
                encoding="utf-8",
            )
            source = root / "source.mp4"
            source.write_bytes(b"source")
            candidates = [{"source": "local-generated", "id": "local-1", "path": source, "durationSec": 30.0}]

            with mock.patch.object(pipeline, "minecraft_background_candidates", return_value=candidates), mock.patch.object(
                pipeline,
                "ensure_minecraft_background_candidate",
                side_effect=lambda candidate: Path(str(candidate["path"])),
            ), mock.patch.object(
                pipeline, "run_process", side_effect=fake_run_process
            ) as run_process, self._mock_mosaic_video_durations(pipeline):
                mosaic = pipeline._build_background_mosaic(
                    job_id="job_1",
                    work_dir=work_dir,
                    seed_key="new-seed",
                    selection_seed_key="new-selection",
                    target_duration_sec=12.0,
                    variant_index=1,
                )

            self.assertIsNotNone(mosaic)
            self.assertGreater(len(run_process.mock_calls), 0)
            recipe = json.loads((work_dir / "job_1_background_recipe.json").read_text(encoding="utf-8"))
            self.assertEqual(recipe["selectionSeedKey"], "new-selection")
            self.assertEqual(recipe["selectionStrategy"], pipeline.BACKGROUND_MOSAIC_SELECTION_STRATEGY)


if __name__ == "__main__":
    unittest.main()
