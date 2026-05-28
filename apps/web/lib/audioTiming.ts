export const TAIL_PADDING_SEC = 0.12;
export const INTER_SEGMENT_PAUSE_SEC = 0.14;
export const SEGMENT_OVERLAP_FRAMES = 0;
export const AUDIO_FADE_FRAMES = 1;

export function resolveSegmentDurationSec(
  words: Array<{ end: number }>,
): number {
  const lastWordEnd = words[words.length - 1]?.end ?? 0;
  return lastWordEnd + TAIL_PADDING_SEC + INTER_SEGMENT_PAUSE_SEC;
}
