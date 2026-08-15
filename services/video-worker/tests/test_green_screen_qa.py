import json
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from app.green_screen_qa import detect_green_contamination, repair_spans

GREEN = (0, 255, 0)
FPS = 10
W, H = 270, 480


def write_case_video(path: Path, frames: list[np.ndarray]) -> None:
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), FPS, (W, H))
    for frame in frames:
        writer.write(frame)
    writer.release()


def green_frame() -> np.ndarray:
    frame = np.zeros((H, W, 3), dtype=np.uint8)
    frame[:, :] = GREEN
    return frame


def panel_frame(rect=(0.2, 0.1, 0.6, 0.3), fill=(180, 120, 90)) -> np.ndarray:
    frame = green_frame()
    x, y, w, h = rect
    frame[int(y * H):int((y + h) * H), int(x * W):int((x + w) * W)] = fill
    return frame


def leaked_frame() -> np.ndarray:
    """Raw 'source' frame — nothing greened out (the render-leak class)."""
    frame = np.zeros((H, W, 3), dtype=np.uint8)
    frame[:, :] = (90, 140, 170)
    return frame


def caption_panel_frame() -> np.ndarray:
    """Kept rect reaching the caption band with big white glyph blobs."""
    frame = green_frame()
    frame[int(0.55 * H):int(0.95 * H), int(0.1 * W):int(0.9 * W)] = (60, 60, 60)
    # caption-like bright blobs in the band below 0.80
    band_y = int(0.86 * H)
    for cx in range(int(0.15 * W), int(0.85 * W), 14):
        cv2.rectangle(frame, (cx, band_y), (cx + 9, band_y + 12), (255, 255, 255), -1)
    return frame


def middle_caption_panel_frame() -> np.ndarray:
    frame = green_frame()
    frame[int(0.2 * H):int(0.75 * H), int(0.1 * W):int(0.9 * W)] = (45, 45, 45)
    text_y = int(0.48 * H)
    for cx in range(int(0.25 * W), int(0.75 * W), 18):
        cv2.rectangle(
            frame,
            (cx, text_y),
            (cx + 10, text_y + 15),
            (255, 255, 255),
            -1,
        )
    return frame


def plan_row(t, action="keep_regions", rect=(0.2, 0.1, 0.6, 0.3)):
    row = {"time_sec": t, "action": action, "regions_norm": []}
    if action == "keep_regions":
        x, y, w, h = rect
        row["regions_norm"] = [{"shape": "rect", "x": x, "y": y, "w": w, "h": h}]
    return row


class GreenScreenQaTests(unittest.TestCase):
    def run_case(self, frames, rows):
        with tempfile.TemporaryDirectory() as td:
            video = Path(td) / "case.mp4"
            plan = Path(td) / "case.plan.json"
            write_case_video(video, frames)
            plan.write_text(json.dumps({"frames": rows}), encoding="utf-8")
            return detect_green_contamination(video, plan, samples=20)

    def test_clean_case_passes(self):
        frames = [panel_frame() for _ in range(FPS * 2)] + [green_frame() for _ in range(FPS * 2)]
        rows = [plan_row(0.0), plan_row(2.0, action="full_green")]
        report = self.run_case(frames, rows)
        self.assertTrue(report.ok, report.note)
        self.assertEqual(report.leak_spans, [])

    def test_raw_source_during_full_green_is_flagged(self):
        frames = [panel_frame() for _ in range(FPS)] + [leaked_frame() for _ in range(FPS * 2)] + [green_frame() for _ in range(FPS)]
        rows = [plan_row(0.0), plan_row(1.0, action="full_green")]
        report = self.run_case(frames, rows)
        self.assertFalse(report.ok, report.note)
        self.assertTrue(report.leak_spans)
        spans = repair_spans(report)
        self.assertTrue(any(s <= 1.6 <= e for s, e in spans), spans)

    def test_content_outside_rect_is_flagged(self):
        bad = panel_frame()
        bad[int(0.7 * H):int(0.95 * H), int(0.1 * W):int(0.9 * W)] = (30, 30, 200)
        frames = [bad for _ in range(FPS * 3)]
        rows = [plan_row(0.0)]
        report = self.run_case(frames, rows)
        self.assertFalse(report.ok, report.note)

    def test_caption_band_carriage_is_flagged(self):
        frames = [caption_panel_frame() for _ in range(FPS * 3)]
        rows = [plan_row(0.0, rect=(0.1, 0.55, 0.8, 0.4))]
        report = self.run_case(frames, rows)
        self.assertTrue(report.subtitle_spans, report.note)

    def test_large_long_lived_middle_caption_is_flagged(self):
        frames = [middle_caption_panel_frame() for _ in range(FPS * 4)]
        rows = [plan_row(0.0, rect=(0.1, 0.2, 0.8, 0.55))]

        report = self.run_case(frames, rows)

        self.assertFalse(report.ok, report.note)
        self.assertTrue(report.middle_subtitle_spans, report.note)
        spans = repair_spans(report)
        self.assertTrue(any(start <= 2.0 <= end for start, end in spans), spans)

    def test_middle_caption_can_remain_advisory_after_dual_semantic_review(self):
        frames = [middle_caption_panel_frame() for _ in range(FPS * 4)]
        rows = [plan_row(0.0, rect=(0.1, 0.2, 0.8, 0.55))]

        report = self.run_case(frames, rows)

        self.assertTrue(report.middle_subtitle_spans, report.note)
        self.assertEqual(
            repair_spans(report, include_middle_subtitles=False),
            [],
            "ambiguous UI text must not become a destructive whole-span edit",
        )

    def test_giant_keep_is_advisory_only(self):
        frames = [panel_frame(rect=(0.02, 0.02, 0.96, 0.7), fill=(120, 90, 60)) for _ in range(FPS * 3)]
        rows = [plan_row(0.0, rect=(0.02, 0.02, 0.96, 0.7))]
        report = self.run_case(frames, rows)
        self.assertTrue(report.giant_keep_spans, report.note)
        self.assertTrue(report.ok, "giant keep alone must not hard-fail")
        self.assertEqual(repair_spans(report), [])


if __name__ == "__main__":
    unittest.main()
