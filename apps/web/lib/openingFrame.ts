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
/**
 * PARKOURFORGE_DIVERSIFY_OPENING (auto-attribution design §1.1): each company
 * maps to a POOL of cover frames. Index 0 is the legacy cover and is what
 * every unseeded caller gets, so behavior without the flag stays
 * byte-identical. To widen a pool, ship more PNGs under
 * public/assets/opening-frame/ and append them here — the seeded pick in
 * lib/openingDiversification.ts (pool[fnv1a64(variantId) % pool.length])
 * starts using them with no further code changes.
 */
export const OPENING_FRAME_FILES_BY_COMPANY: Record<string, string[]> = {
  dapital: ["dapital-peter-stewie-bull.png"],
  // AI-generated candidate matching the dapital cover style; swap the file
  // to replace the Cluely cover without touching code.
  cluely: ["cluely-peter-stewie-blue.png"],
};

/**
 * Resolution pool for the composition/asset-path helpers: a non-null
 * `resolvedOpeningFrameFile` (the props value — either the playbook fill or a
 * seeded pick already made server-side) collapses the pool to that single
 * file, because the composition must render exactly the file recorded in its
 * props. This is NOT the diversification pool — see
 * openingFrameDiversificationPool for the seeded pick.
 */
export function openingFramePool(
  companyId?: string,
  resolvedOpeningFrameFile?: string | null,
): string[] {
  if (resolvedOpeningFrameFile) {
    return [resolvedOpeningFrameFile];
  }
  const pool = OPENING_FRAME_FILES_BY_COMPANY[companyId ?? ""];
  return pool && pool.length > 0 ? pool : [DEFAULT_OPENING_FRAME_FILE];
}

/**
 * Diversification pool (PARKOURFORGE_DIVERSIFY_OPENING, design §1.1): the
 * brand playbook's openingFrameFile is a pool MEMBER — the default index-0
 * entry — never a pin. Widening a brand's pool by appending PNGs to
 * OPENING_FRAME_FILES_BY_COMPANY therefore actually widens the seeded pick,
 * even though every production playbook is required to carry an
 * openingFrameFile. Pinning is only possible via the explicit
 * `openingFramePinned` playbook field (handled by the caller, which then
 * bypasses the pool entirely).
 */
export function openingFrameDiversificationPool(
  companyId?: string,
  playbookOpeningFrameFile?: string | null,
): string[] {
  const mapPool = OPENING_FRAME_FILES_BY_COMPANY[companyId ?? ""] ?? [];
  const pool = playbookOpeningFrameFile
    ? [playbookOpeningFrameFile, ...mapPool.filter((file) => file !== playbookOpeningFrameFile)]
    : [...mapPool];
  return pool.length > 0 ? pool : [DEFAULT_OPENING_FRAME_FILE];
}

export function openingFrameAssetParts(
  companyId?: string,
  playbookOpeningFrameFile?: string | null,
): [string, string] {
  return ["opening-frame", openingFramePool(companyId, playbookOpeningFrameFile)[0]];
}

export function openingFrameAssetPath(
  companyId?: string,
  playbookOpeningFrameFile?: string | null,
): string {
  return `assets/${openingFrameAssetParts(companyId, playbookOpeningFrameFile).join("/")}`;
}

export const OPENING_FRAME_DURATION_FRAMES = 1;
