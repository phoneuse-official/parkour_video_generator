import { SEGMENT_OVERLAP_FRAMES } from "@/lib/audioTiming";

export function getCompositionDurationFrames(
  segments: Array<{ durationInFrames: number }>,
): number {
  return segments.reduce(
    (sum, segment, index) =>
      sum +
      segment.durationInFrames -
      (index > 0 ? SEGMENT_OVERLAP_FRAMES : 0),
    0,
  );
}
