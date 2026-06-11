from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.script_variants import build_variant_script_lines, rewrite_subtitle_track_for_variant  # noqa: E402


class ScriptVariantTests(unittest.TestCase):
    def test_hook_families_keep_intent_but_change_opening(self) -> None:
        payload = {
            "segments": [
                {"start": 0.0, "end": 0.5, "text": "Comment"},
                {"start": 0.5, "end": 1.0, "text": "trade"},
                {"start": 1.0, "end": 1.5, "text": "for"},
                {"start": 1.5, "end": 2.0, "text": "this"},
                {"start": 2.0, "end": 2.5, "text": "AI"},
                {"start": 2.5, "end": 3.0, "text": "stock"},
                {"start": 3.0, "end": 3.5, "text": "app"},
            ]
        }
        row = {
            "product_name": "RiskPilot",
            "product_summary": "AI stock app that explains downside risk.",
            "cta_text": "Comment trade to get it",
        }

        first = build_variant_script_lines(payload, row, 1)
        second = build_variant_script_lines(payload, row, 2)

        self.assertNotEqual(first[0], second[0])
        self.assertIn("RiskPilot", first[0])
        self.assertIn("risk", " ".join(second).lower())
        self.assertIn("Comment trade", " ".join(first))

    def test_rewrite_preserves_timing_and_marks_variant_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            source = Path(tmp_dir) / "source.json"
            output = Path(tmp_dir) / "variant.json"
            source.write_text(
                json.dumps(
                    {
                        "segments": [
                            {"start": 0.0, "end": 0.5, "text": "COMMENT"},
                            {"start": 0.5, "end": 1.0, "text": "TRADE"},
                            {"start": 1.0, "end": 1.5, "text": "NOW"},
                        ]
                    }
                ),
                encoding="utf-8",
            )

            rewrite_subtitle_track_for_variant(
                source,
                output,
                row={"product_name": "RiskPilot", "product_summary": "AI stock risk checker"},
                variant_index=2,
            )
            payload = json.loads(output.read_text(encoding="utf-8"))

        self.assertEqual(len(payload["segments"]), 3)
        self.assertEqual(payload["segments"][0]["start"], 0.0)
        self.assertEqual(payload["segments"][2]["end"], 1.5)
        self.assertNotEqual([item["text"] for item in payload["segments"]], ["COMMENT", "TRADE", "NOW"])
        self.assertEqual(payload["script_variant"]["variantIndex"], 2)


if __name__ == "__main__":
    unittest.main()
