export const TAIL_PADDING_SEC = 0.12;
export const INTER_SEGMENT_PAUSE_SEC = 0.14;
export const SEGMENT_OVERLAP_FRAMES = 0;
export const AUDIO_FADE_FRAMES = 1;

/** Per-brand overrides for the silence padded onto each spoken line. Tighter
 * values snap up the Peter/Stewie handoffs (operator: cluely felt slow at the
 * line transitions). Omitted fields fall back to the legacy defaults. */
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
