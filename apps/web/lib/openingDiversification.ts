/**
 * Opening-frame diversification — component 1 of
 * docs/selfimprove/auto-attribution-design.md.
 *
 * Behind PARKOURFORGE_DIVERSIFY_OPENING=1 (default OFF — byte-identical when
 * unset), every rendered video gets a visually distinct, deterministic first
 * frame. Seeding is FNV-1a 64 over the variantId (exclusive pipeline); no
 * Math.random and no re-rolls, so the same id always yields the same opening.
 *
 * This module is pure (no module-scope env reads) so it can be imported from
 * both server code and Remotion-bundled code. The env helper reads lazily and
 * guards `process` for non-Node bundles.
 */

import { openingFrameDiversificationPool } from "./openingFrame";

export const DIVERSIFY_OPENING_ENV = "PARKOURFORGE_DIVERSIFY_OPENING";

/**
 * The ONE flag grammar, shared verbatim with the Python side
 * (services/video-worker/app/variant_visual_profile.py
 * `diversify_opening_enabled`). Both pipelines read the same env var from the
 * same VPS env files, so they MUST parse it identically — a value one side
 * accepts and the other rejects would silently half-enable the rollout. A
 * cross-language parity test pins this set against the Python source.
 */
export const DIVERSIFY_OPENING_TRUTHY_VALUES = ["1", "true", "yes", "on"] as const;

export function isOpeningDiversificationEnabled(
  env?: Record<string, string | undefined>,
): boolean {
  const source =
    env ?? (typeof process === "undefined" ? undefined : process.env);
  const raw = source?.[DIVERSIFY_OPENING_ENV]?.trim().toLowerCase() ?? "";
  return (DIVERSIFY_OPENING_TRUTHY_VALUES as readonly string[]).includes(raw);
}

// BigInt() constructor form — the web tsconfig targets pre-ES2020, where
// bigint literals are a syntax error but the BigInt runtime is available.
const FNV1A64_OFFSET_BASIS = BigInt("0xcbf29ce484222325");
const FNV1A64_PRIME = BigInt("0x100000001b3");
const U64_MASK = BigInt("0xffffffffffffffff");

/**
 * FNV-1a 64-bit over the string's UTF-16 code units (variant ids are ASCII
 * slugs, where this matches the byte-wise definition). Dependency-free and
 * deterministic across processes — the design forbids Math.random here.
 */
export function fnv1a64(input: string): bigint {
  let hash = FNV1A64_OFFSET_BASIS;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index));
    hash = (hash * FNV1A64_PRIME) & U64_MASK;
  }
  return hash;
}

/** Deterministic index into a list of `length` items; 0 for empty/single. */
export function seededIndex(seedInput: string, length: number): number {
  if (!Number.isInteger(length) || length <= 1) {
    return 0;
  }
  return Number(fnv1a64(seedInput) % BigInt(length));
}

/**
 * Seeded opening-frame pick: pool[fnv1a64(seed) % pool.length] over the
 * DIVERSIFICATION pool (playbook file = default index-0 member, company map
 * entries widen it — see openingFrameDiversificationPool).
 *
 * `pinnedOpeningFrameFile` short-circuits the pool entirely. Exactly two
 * things may pin: a props value that already exists BEFORE the playbook fill
 * (i.e. the persisted pick of a resumed render — re-picking it keeps the
 * cover byte-identical to the already-rendered frame 0 even if the pool
 * changed between attempts), or a playbook with `openingFramePinned: true`
 * (explicit operator pin). The playbook's plain openingFrameFile must NOT be
 * passed as the pin — that was the bug that made the pool permanently dead
 * for every production brand (openingFrameFile is a required playbook key).
 */
export function pickOpeningFrameFile(
  companyId: string | undefined,
  pinnedOpeningFrameFile: string | null | undefined,
  playbookOpeningFrameFile: string | null | undefined,
  seedInput: string,
): string {
  if (pinnedOpeningFrameFile) return pinnedOpeningFrameFile;
  const pool = openingFrameDiversificationPool(companyId, playbookOpeningFrameFile);
  return pool[seededIndex(seedInput, pool.length)];
}
