const DEFAULT_OPENING_FRAME_FILE = "peter-stewie-living-room.png";

/**
 * Per-company cover frames: the composition shows this image for exactly one
 * frame at t=0, which feed platforms pick up as the video thumbnail. Brands
 * with their own art get it here; everything else uses the shared frame.
 */
const OPENING_FRAME_FILE_BY_COMPANY: Record<string, string> = {
  dapital: "dapital-peter-stewie-bull.png",
  // AI-generated candidate matching the dapital cover style; swap the file
  // to replace the Cluely cover without touching code.
  cluely: "cluely-peter-stewie-blue.png",
};

export function openingFrameAssetParts(companyId?: string): [string, string] {
  return [
    "opening-frame",
    OPENING_FRAME_FILE_BY_COMPANY[companyId ?? ""] ?? DEFAULT_OPENING_FRAME_FILE,
  ];
}

export function openingFrameAssetPath(companyId?: string): string {
  return `assets/${openingFrameAssetParts(companyId).join("/")}`;
}

export const OPENING_FRAME_DURATION_FRAMES = 1;
