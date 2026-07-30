import "server-only";

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";

import { registerPlaybookCompanyIds } from "@/lib/beatTimeline";

/**
 * Brand playbooks: per-company production config so onboarding a new company
 * is one JSON file + assets + a script workbook — zero code.
 *
 * Files live in apps/web/config/playbooks/<companyId>.json (versioned) and
 * can be overridden/extended at runtime via BRAND_PLAYBOOKS_DIR (so a VPS
 * deployment can add companies without a rebuild).
 *
 * Scope: the beat-pipeline production path. dapital's legacy storyboard
 * applier stays code-driven (proven in production); its peripheral facts
 * (cover, logo, library maps, hook briefs, stock queries) come from its
 * playbook. New companies run the generic playbook engine
 * (playbookBeatBroll.ts) end to end.
 */

export type PlaybookSlot = {
  /** Slot name, unique within the playbook (e.g. "sales_call"). */
  name: string;
  /** Case-insensitive alternation body, e.g. "sales|price|deal" — compiled as \b(...)\b. */
  keywords?: string;
  /** Anchor words: the broll starts at the first word matching this alternation. */
  startAnchor?: string;
  /** Display duration target in frames (30fps). */
  durationFrames: number;
  /** Library slot this maps to for gallery lookups. */
  librarySlot: "hook_graphic" | "proof_source" | "concept_visual" | "reaction_meme" | "product_bridge" | "cta_card";
  /** Product/brand slots are blocked before the first brand reveal. */
  isProductSlot?: boolean;
  /** Scene brief appended to the AI image prompt for this slot. */
  aiBrief?: string;
  /** Route Stewie panic lines here (reaction meme behavior). */
  isReactionMeme?: boolean;
};

export type BrandPlaybook = {
  companyId: string;
  displayName: string;
  /** Word-boundary alternation matching brand mentions, e.g. "cluely". */
  brandMentionPattern: string;
  /** Speech playback rates by speaker (lowercased); "default" required. */
  playbackRates: Record<string, number>;
  /** Opening cover frame filename under public/assets/opening-frame/. */
  openingFrameFile: string;
  /** Explicit operator pin for the opening frame. When true, the playbook's
   * openingFrameFile is used for EVERY render even under
   * PARKOURFORGE_DIVERSIFY_OPENING (the seeded pool pick is bypassed). When
   * absent/false, the playbook file is only the pool's default index-0 member
   * and diversification may pick any pool entry. Flag-off renders always use
   * openingFrameFile regardless of this field. */
  openingFramePinned?: boolean;
  /** Extra [dir, file] asset pairs to sync into render bundles (logos etc.). */
  bundleAssets?: Array<[string, string]>;
  /** Brand-reference fallback image (public path) for product slots post-reveal. */
  brandReferenceAsset?: string;
  /** Preferred gameplay background series (e.g. ["minecraft","gta"]) — the
   * "Minecraft parkour" format is game-agnostic; this narrows the random
   * pool when set. Unknown names are ignored (pool stays full). */
  backgroundSeries?: string[];
  /** Brand-specific script-generation guardrails, appended to the generic
   * set (e.g. "at most one line may describe on-screen UI behavior"). */
  scriptGuardrails?: string[];
  /** Per-line silence padding (seconds) — tighter = snappier Peter/Stewie
   * handoffs. Omitted fields use the legacy 0.14/0.12 defaults. */
  pacing?: {
    interSegmentPauseSec?: number;
    tailPaddingSec?: number;
  };
  /** DETERMINISTIC caps on claim density — prompt guardrails are soft, these
   * reject at validation. Each entry: lines matching the (case-insensitive,
   * word-bounded) pattern may appear at most `max` times per script. */
  scriptClaimCaps?: Array<{ pattern: string; max: number; label?: string }>;
  /** Creative direction for script generation — brand voice, personas, hook
   * styles. When present it OVERRIDES the generic personas / stat-hook default
   * so a brand can carry its own edge (e.g. cluely's "cheat on everything"). */
  scriptGen?: {
    /** 2-4 sentences: the brand's real positioning + tone (edgy? dry? bold?). */
    brandVoice: string;
    /** How Peter behaves in dialogue (persona), overrides the generic default. */
    peterPersona?: string;
    /** How Stewie behaves in dialogue (persona). */
    stewiePersona?: string;
    /** Hook styles to rotate (replaces the generic HOOK_FAMILIES). Each is a
     * short instruction, e.g. "a taboo callout that indicts the viewer". */
    hookStyles?: string[];
    /** Edgy content angles to pick from (overrides company.contentAngles). */
    contentAngles?: string[];
    /** Example bridge/payoff lines in the brand voice. */
    exampleLines?: string[];
  };

  /** Which engine renders b-roll: "playbook" (generic engine) or "legacy" (code applier). */
  brollEngine: "playbook" | "legacy";

  beatBroll?: {
    /** Ordered slot definitions; first keyword match wins. */
    slots: PlaybookSlot[];
    /** Fallback slot name when nothing matches. */
    defaultSlot: string;
    /** CTA slot name (beat function cta routes here). */
    ctaSlot: string;
    /** First brand mention (segment index >= 1) plays this library clip. */
    revealClipId?: string;
    /** Reveal broll duration source slot. */
    revealSlot?: string;
    /** Stock gallery candidates must beat this score (memes exempt). */
    stockMinScore: number;
    /** Official brand clips must beat this score in NON-product slots
     * (softer than stockMinScore; product slots stay exempt). Default 110. */
    officialMinScore?: number;
    /** Max AI-generated images per video. */
    maxGeneratedImages: number;
    /** SFX asset paths by event type for broll-entrance pops. */
    sfxAssets: Record<string, string>;
    /** Regex body: segments with these words (or >= minSegmentFrames) get broll. */
    brollWorthyPattern: string;
    minSegmentFrames: number;
    /** Min frames per panel window when splitting a segment into multiple
     * panels — the "comfort hold". Lower = more panels per line = higher visual
     * density (changes/min). Floor is the flicker limit (~42f/1.4s); winners
     * run ~24 changes/min. Default 90 (3s) keeps holds long/un-choppy; set
     * lower (e.g. 70 ≈ 2.3s) to lift density. */
    comfortHoldFrames?: number;
    /** Density FLOOR: no single broll panel may hold longer than this — long
     * segments (incl. the outro/CTA and other single-panel lines) are split
     * into enough panels that each window stays <= maxHoldFrames, so broll
     * keeps changing. This is the real density lever (metric = panel count /
     * min): winners never hold > ~2.5s. 0/undefined = disabled. Bounded by the
     * 42f/1.4s flicker floor. */
    maxHoldFrames?: number;
    /** When true, disable the cross-line span (one clip held across two lines).
     * Spanning halves the panel count over ~8.5s, tanking density; off for
     * brands chasing winners' ~24 changes/min. */
    disableCrossLineSpan?: boolean;
    /** Comfortable minimum window for a FORCED (maxHold) split — the split
     * never creates a panel shorter than this, so density rises without
     * flickering. Winners sit ~2.5s; 60f/2.0s is the floor below which cuts
     * read as choppy. Distinct from the 42f/1.4s hard flicker limit. */
    minHoldFrames?: number;
    /** AI text-to-video b-roll (pixverse via the relay — ~¥1.85/5s clip at
     * 720p). Clips are cached by prompt hash, so fanout variants reuse
     * them — cost scales per SCRIPT, not per variant. kling-relay works but
     * is cost-rejected for production; explicit opt-in only. */
    aiVideo?: {
      enabled: boolean;
      /** Max generated clips per video (cached; pixverse ≈25s each). */
      maxPerVideo: number;
      /** Slot names eligible for video; omit = all non-hook AI slots. */
      slots?: string[];
      durationSec?: 5 | 10;
      provider?: "pixverse-relay" | "kling-relay" | "gemini-veo";
      model?: string;
    };
  };

  library: {
    manifestsBySlot: Record<string, string[]>;
    officialHandles: string[];
    /** Clip-id prefix that routes clips to this brand's Marengo index. */
    clipIdPrefix?: string;
  };

  hooks: {
    /** Visual brief injected into the thumbnail-style hook AI prompt. */
    visualBrief: string;
    /** Allowed/forbidden visual language for hook generation. */
    visualRules: string;
  };

  stockIntake?: {
    queries: Array<{ query: string; tags: string[] }>;
  };
};

const PLAYBOOK_REQUIRED_KEYS: Array<keyof BrandPlaybook> = [
  "companyId",
  "displayName",
  "brandMentionPattern",
  "playbackRates",
  "openingFrameFile",
  "brollEngine",
  "library",
  "hooks",
];

export function validatePlaybook(raw: unknown, source: string): BrandPlaybook {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${source}: playbook must be a JSON object`);
  }
  const playbook = raw as BrandPlaybook;
  for (const key of PLAYBOOK_REQUIRED_KEYS) {
    if (playbook[key] === undefined || playbook[key] === null) {
      throw new Error(`${source}: missing required field "${key}"`);
    }
  }
  if (typeof playbook.playbackRates.default !== "number") {
    throw new Error(`${source}: playbackRates.default is required`);
  }
  if (playbook.brollEngine === "playbook") {
    const beat = playbook.beatBroll;
    if (!beat) {
      throw new Error(`${source}: brollEngine "playbook" requires a beatBroll section`);
    }
    if (!Array.isArray(beat.slots) || beat.slots.length === 0) {
      throw new Error(`${source}: beatBroll.slots must be a non-empty array`);
    }
    const names = new Set(beat.slots.map((slot) => slot.name));
    if (names.size !== beat.slots.length) {
      throw new Error(`${source}: beatBroll.slots contains duplicate names`);
    }
    for (const required of [beat.defaultSlot, beat.ctaSlot]) {
      if (!names.has(required)) {
        throw new Error(`${source}: slot "${required}" referenced but not defined`);
      }
    }
    for (const slot of beat.slots) {
      if (!Number.isFinite(slot.durationFrames) || slot.durationFrames < 24) {
        throw new Error(`${source}: slot "${slot.name}" needs durationFrames >= 24`);
      }
      // Compile eagerly so a bad pattern fails at load, not mid-render.
      if (slot.keywords) new RegExp(`\\b(${slot.keywords})\\b`, "i");
      if (slot.startAnchor) new RegExp(`\\b(${slot.startAnchor})\\b`, "i");
    }
    if (typeof beat.brollWorthyPattern !== "string" || !beat.brollWorthyPattern) {
      throw new Error(`${source}: beatBroll.brollWorthyPattern is required`);
    }
    new RegExp(`\\b(${beat.brollWorthyPattern})\\b`, "i");
    if (!beat.sfxAssets || typeof beat.sfxAssets !== "object" || Array.isArray(beat.sfxAssets)) {
      throw new Error(`${source}: beatBroll.sfxAssets must be an object (may be empty)`);
    }
    for (const [numField, minimum] of [["stockMinScore", 0], ["maxGeneratedImages", 0], ["minSegmentFrames", 1]] as const) {
      const value = beat[numField];
      if (!Number.isFinite(value) || (value as number) < minimum) {
        throw new Error(`${source}: beatBroll.${numField} must be a number >= ${minimum}`);
      }
    }
    if (beat.aiVideo) {
      if (typeof beat.aiVideo.enabled !== "boolean" || !Number.isFinite(beat.aiVideo.maxPerVideo) || beat.aiVideo.maxPerVideo < 0) {
        throw new Error(`${source}: beatBroll.aiVideo needs enabled (boolean) and maxPerVideo (number >= 0)`);
      }
      const names = new Set(beat.slots.map((slot) => slot.name));
      for (const slotName of beat.aiVideo.slots ?? []) {
        if (!names.has(slotName)) {
          throw new Error(`${source}: aiVideo.slots references unknown slot "${slotName}"`);
        }
      }
      if (beat.aiVideo.durationSec !== undefined && beat.aiVideo.durationSec !== 5 && beat.aiVideo.durationSec !== 10) {
        throw new Error(`${source}: aiVideo.durationSec must be 5 or 10`);
      }
      if (beat.aiVideo.provider !== undefined &&
          !["pixverse-relay", "kling-relay", "gemini-veo"].includes(beat.aiVideo.provider)) {
        throw new Error(`${source}: aiVideo.provider "${beat.aiVideo.provider}" is not a known provider`);
      }
    }
  }
  for (const cap of playbook.scriptClaimCaps ?? []) {
    if (typeof cap.pattern !== "string" || !cap.pattern || !Number.isFinite(cap.max) || cap.max < 0) {
      throw new Error(`${source}: scriptClaimCaps entries need a pattern (string) and max (number >= 0)`);
    }
    new RegExp(`\\b(${cap.pattern})\\b`, "i");
  }
  if (playbook.scriptGen && (typeof playbook.scriptGen.brandVoice !== "string" || !playbook.scriptGen.brandVoice.trim())) {
    throw new Error(`${source}: scriptGen.brandVoice is required when scriptGen is set`);
  }
  if (playbook.pacing) {
    for (const field of ["interSegmentPauseSec", "tailPaddingSec"] as const) {
      const value = playbook.pacing[field];
      if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) {
        throw new Error(`${source}: pacing.${field} must be a number between 0 and 1`);
      }
    }
  }
  const KNOWN_LIBRARY_SLOTS = new Set(["hook_graphic", "proof_source", "concept_visual", "reaction_meme", "product_bridge", "cta_card"]);
  for (const slotKey of Object.keys(playbook.library.manifestsBySlot ?? {})) {
    if (!KNOWN_LIBRARY_SLOTS.has(slotKey)) {
      throw new Error(`${source}: library.manifestsBySlot has unknown slot "${slotKey}"`);
    }
  }
  new RegExp(`\\b(${playbook.brandMentionPattern})\\b`, "i");
  return playbook;
}

const BUILTIN_DIR = path.join(process.cwd(), "config", "playbooks");

function playbookDirs(): string[] {
  const dirs = [BUILTIN_DIR];
  const extra = process.env.BRAND_PLAYBOOKS_DIR?.trim();
  if (extra) dirs.push(extra);
  return dirs.filter((dir) => existsSync(dir));
}

type CacheEntry = {
  playbook: BrandPlaybook | null;
  filePath: string | null;
  mtimeMs: number;
  checkedAt: number;
};

const cache = new Map<string, CacheEntry>();
const NEGATIVE_CACHE_TTL_MS = 15_000;

/** Loads a playbook by company id; runtime dir overrides the built-in one.
 * Cache hits revalidate against the file's mtime so live edits and newly
 * dropped playbooks (BRAND_PLAYBOOKS_DIR) apply without a process restart. */
export function loadBrandPlaybook(companyId: string): BrandPlaybook | null {
  const entry = cache.get(companyId);
  if (entry) {
    if (entry.filePath) {
      try {
        const { mtimeMs } = statSync(entry.filePath);
        if (mtimeMs === entry.mtimeMs) {
          return entry.playbook;
        }
      } catch {
        // File vanished — fall through to a fresh scan.
      }
    } else if (Date.now() - entry.checkedAt < NEGATIVE_CACHE_TTL_MS) {
      return null;
    }
  }
  let found: BrandPlaybook | null = null;
  let foundPath: string | null = null;
  let foundMtime = 0;
  for (const dir of playbookDirs().reverse()) {
    const filePath = path.join(dir, `${companyId}.json`);
    if (!existsSync(filePath)) continue;
    found = validatePlaybook(JSON.parse(readFileSync(filePath, "utf8")), filePath);
    if (found.companyId !== companyId) {
      throw new Error(`${filePath}: companyId "${found.companyId}" does not match filename`);
    }
    foundPath = filePath;
    foundMtime = statSync(filePath).mtimeMs;
    break;
  }
  cache.set(companyId, { playbook: found, filePath: foundPath, mtimeMs: foundMtime, checkedAt: Date.now() });
  if (found) {
    registerPlaybookCompanyIds([companyId]);
  }
  return found;
}

export function listPlaybookCompanyIds(): string[] {
  const ids = new Set<string>();
  for (const dir of playbookDirs()) {
    for (const file of readdirSync(dir)) {
      if (file.endsWith(".json") && !file.startsWith(".")) {
        ids.add(file.slice(0, -5));
      }
    }
  }
  const sorted = [...ids].sort();
  registerPlaybookCompanyIds(sorted);
  return sorted;
}

/** True when this company runs the exclusive beat pipeline. */
export function isPlaybookCompany(companyId: string | undefined | null): boolean {
  return !!companyId && loadBrandPlaybook(companyId) !== null;
}

export function clearPlaybookCacheForTests(): void {
  cache.clear();
}
