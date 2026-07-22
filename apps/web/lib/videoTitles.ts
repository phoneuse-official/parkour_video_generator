const VIDEO_TITLE_MAX_LENGTH = 72;

/**
 * Turn a social caption into a compact operator-facing video title.
 *
 * The source caption remains untouched in source metadata. Jobs and Library
 * cards only need a recognizable label, not URLs or a trailing hashtag cloud.
 */
export function compactVideoTitle(
  value: string | null | undefined,
  fallback = "Untitled video",
): string {
  const cleaned = String(value ?? "")
    .replace(/https?:\/\/\S+/giu, " ")
    .replace(/#(?:[\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const title = cleaned || fallback;
  if (title.length <= VIDEO_TITLE_MAX_LENGTH) return title;

  const available = VIDEO_TITLE_MAX_LENGTH - 1;
  const slice = title.slice(0, available).trimEnd();
  const lastSpace = slice.lastIndexOf(" ");
  const shortened = lastSpace >= Math.floor(available * 0.6)
    ? slice.slice(0, lastSpace).trimEnd()
    : slice;
  return `${shortened}…`;
}
