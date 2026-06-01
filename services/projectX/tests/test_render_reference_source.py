from __future__ import annotations

import tempfile
import unittest
import uuid
from pathlib import Path

from app import media_plan, render_pipeline


class RenderReferenceSourceTests(unittest.TestCase):
    def _plan_with_source(self, source_url: str) -> dict:
        return {
            "reference": {
                "source": {
                    "sourceUrl": source_url,
                }
            }
        }

    def test_reference_source_accepts_project_media_video(self) -> None:
        media_plan.UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        source = media_plan.UPLOADS_DIR / f"reference_source_{uuid.uuid4().hex[:8]}.mp4"
        source.write_bytes(b"video")
        self.addCleanup(source.unlink, missing_ok=True)

        resolved = render_pipeline._reference_source_path(self._plan_with_source(str(source)))

        self.assertEqual(resolved, source.resolve())

    def test_reference_source_ignores_external_local_paths(self) -> None:
        temp = tempfile.NamedTemporaryFile(suffix=".mp4", delete=False)
        temp.close()
        outside_path = Path(temp.name)
        self.addCleanup(outside_path.unlink, missing_ok=True)

        resolved = render_pipeline._reference_source_path(self._plan_with_source(str(outside_path)))

        self.assertIsNone(resolved)

    def test_reference_source_ignores_non_file_urls(self) -> None:
        resolved = render_pipeline._reference_source_path(self._plan_with_source("https://example.com/video.mp4"))

        self.assertIsNone(resolved)


if __name__ == "__main__":
    unittest.main()
