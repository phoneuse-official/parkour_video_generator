const DEFAULT_OPENING_FRAME_FILE = "peter-stewie-living-room.png";

/**
 * Per-company cover frames: the composition shows this image for exactly one
 * frame at t=0, which feed platforms pick up as the video thumbnail.
 *
 * This module is bundled into the Remotion composition, so it cannot read
 * brand playbooks from disk itself. Playbook companies resolve their
 * `openingFrameFile` server-side (see loadBrandPlaybook) and pass it through
 * as the optional override below; the map keeps the legacy hardcoded lookups
 * working when no override is supplied.
 */
const OPENING_FRAME_FILE_BY_COMPANY: Record<string, string> = {
  dapital: "dapital-peter-stewie-bull.png",
  // AI-generated candidate matching the dapital cover style; swap the file
  // to replace the Cluely cover without touching code.
  cluely: "cluely-peter-stewie-blue.png",
};

export function openingFrameAssetParts(
  companyId?: string,
  playbookOpeningFrameFile?: string | null,
): [string, string] {
  return [
    "opening-frame",
    playbookOpeningFrameFile ||
      OPENING_FRAME_FILE_BY_COMPANY[companyId ?? ""] ||
      DEFAULT_OPENING_FRAME_FILE,
  ];
}

export function openingFrameAssetPath(
  companyId?: string,
  playbookOpeningFrameFile?: string | null,
): string {
  return `assets/${openingFrameAssetParts(companyId, playbookOpeningFrameFile).join("/")}`;
}

export const OPENING_FRAME_DURATION_FRAMES = 1;
