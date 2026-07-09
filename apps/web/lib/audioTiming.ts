export const TAIL_PADDING_SEC = 0.16;
export const INTER_SEGMENT_PAUSE_SEC = 0.04;
export const SEGMENT_OVERLAP_FRAMES = 0;
export const AUDIO_FADE_FRAMES = 1;

/** Per-brand overrides for spoken-line timing.
 *
 * tailPaddingSec is written into the MP3 itself so the final word has room to
 * decay; interSegmentPauseSec is the only extra timeline gap between speakers.
 * Keep them separate so the anti-cutoff tail does not slow the dialogue down. */
export type SegmentPacing = {
  interSegmentPauseSec?: number;
  tailPaddingSec?: number;
};

export function resolveInterSegmentPauseSec(pacing?: SegmentPacing): number {
  return pacing?.interSegmentPauseSec ?? INTER_SEGMENT_PAUSE_SEC;
}

export function resolveTailPaddingSec(pacing?: SegmentPacing): number {
  return pacing?.tailPaddingSec ?? TAIL_PADDING_SEC;
}

export function resolveSegmentDurationSec(
  words: Array<{ end: number }>,
  pacing?: SegmentPacing,
): number {
  const lastWordEnd = words[words.length - 1]?.end ?? 0;
  return lastWordEnd + resolveTailPaddingSec(pacing) + resolveInterSegmentPauseSec(pacing);
}
