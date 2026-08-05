import "server-only";

import { createReadStream } from "node:fs";
import { access, copyFile, lstat, mkdir, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

import { listPlaybookCompanyIds, loadBrandPlaybook } from "@/lib/brandPlaybook";
import { GENERATED_BROLL_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import type { BrollMediaType, PlannedSegment } from "@/lib/types";

export type DapitalLibrarySlot =
  | "hook_graphic"
  | "proof_source"
  | "concept_visual"
  | "reaction_meme"
  | "product_bridge"
  | "cta_card";

type DapitalLibraryClip = {
  clipId: string;
  localPath: string;
  absolutePath: string;
  sourceUrl?: string;
  creatorHandle?: string;
  summary?: string;
  group?: string;
  slotTypes: DapitalLibrarySlot[];
  semanticTags: string[];
  assetIntents: string[];
  memeCategories: string[];
  hookUseCases: string[];
  notFor: string[];
  hookEligible: boolean;
  selectionPriority?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  sourceManifest: string;
  rightsStatus: "stock_free_license" | "official_brand_content" | "user_supplied_approved";
  allowedUse: "production";
  qaStatus: "pass";
  approvalBasis: "clip_qa" | "production_metadata" | "manifest_policy";
};

export type DapitalLibraryCandidateSummary = {
  clipId: string;
  slot: DapitalLibrarySlot;
  mediaType: BrollMediaType;
  width?: number;
  height?: number;
  durationSec?: number;
  score: number;
  group?: string;
  summary?: string;
  semanticTags: string[];
  assetIntents: string[];
  memeCategories: string[];
  hookUseCases: string[];
  selectionPriority?: string;
  sourceManifest: string;
  rightsStatus: DapitalLibraryClip["rightsStatus"];
  allowedUse: DapitalLibraryClip["allowedUse"];
  qaStatus: DapitalLibraryClip["qaStatus"];
  approvalBasis: DapitalLibraryClip["approvalBasis"];
  librarySlotTypes: DapitalLibrarySlot[];
  /** Spoken-line keywords that are actually present in semantic clip metadata.
   * Optional only for backwards-compatible fixture/custom loaders; the real
   * library loader always supplies all three relevance fields. */
  keywordOverlap?: number;
  keywordCoverage?: number;
  matchedKeywords?: string[];
  reactionCategoryOverlap?: number;
  matchedReactionCategories?: string[];
};

export type DapitalCandidateSemanticRelevance = {
  keywordOverlap: number;
  keywordCoverage: number;
  matchedKeywords: string[];
};

const SEMANTIC_STOP_WORDS = new Set([
  "about", "after", "again", "against", "almost", "along", "already", "also", "another",
  "around", "because", "before", "being", "beside", "between", "both", "could", "does",
  "doing", "during", "each", "every", "from", "gets", "going", "have", "having", "into",
  "just", "more", "most", "much", "only", "other", "over", "really", "should", "still",
  "than", "that", "their", "them", "then", "there", "these", "they", "this", "those",
  "through", "under", "until", "very", "want", "what", "when", "where", "which", "while",
  "with", "would", "your", "mine", "ours", "peter", "stewie", "dapital", "cluely",
  "interviewcoder", "trade", "trading", "market", "approved", "official", "visual", "video",
  "image", "content",
]);

// Short domain entities carry more meaning than their length suggests. The
// generic four-character floor otherwise makes an AMD/GPU/AI clip invisible
// to an AMD/GPU/AI news line while preserving ordinary short filler words as
// non-evidence.
const SEMANTIC_SHORT_KEYWORDS = new Set([
  "ai", "amd", "btc", "cex", "dex", "eth", "gpu", "llm",
]);

function substantiveSemanticKeywords(text: string): string[] {
  return [...new Set(
    (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
      .filter((word) =>
        (word.length >= 4 || SEMANTIC_SHORT_KEYWORDS.has(word)) &&
        !SEMANTIC_STOP_WORDS.has(word)
      ),
  )];
}

function conservativeSemanticForms(token: string): Set<string> {
  const forms = new Set([token]);
  if (token.length >= 6 && token.endsWith("ies")) {
    forms.add(`${token.slice(0, -3)}y`);
  } else if (
    token.length >= 5 &&
    token.endsWith("s") &&
    !token.endsWith("ss") &&
    !token.endsWith("ous")
  ) {
    forms.add(token.slice(0, -1));
  }
  if (token.length >= 7 && token.endsWith("ing")) {
    const root = token.slice(0, -3);
    forms.add(root);
    forms.add(`${root}e`);
    if (/([a-z])\1$/.test(root)) forms.add(root.slice(0, -1));
  }
  if (token.length >= 6 && token.endsWith("ed")) {
    const root = token.slice(0, -2);
    forms.add(root);
    forms.add(`${root}e`);
    if (token.endsWith("ied")) forms.add(`${token.slice(0, -3)}y`);
  }
  return forms;
}

function semanticKeywordRelevance(searchableText: string, spokenText: string): DapitalCandidateSemanticRelevance {
  const searchableTokens = searchableText.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const searchableForms = new Set(searchableTokens.flatMap((token) => [...conservativeSemanticForms(token)]));
  const keywords = substantiveSemanticKeywords(spokenText);
  const matchedKeywords = keywords.filter((keyword) =>
    [...conservativeSemanticForms(keyword)].some((form) => searchableForms.has(form)),
  );
  return {
    keywordOverlap: matchedKeywords.length,
    keywordCoverage: keywords.length === 0 ? 0 : matchedKeywords.length / keywords.length,
    matchedKeywords,
  };
}

/** Semantic relevance is deliberately independent from slot/format score.
 * A landscape clip in the correct manifest can score well while being about
 * something else; contracts use this signal to reject that false positive. */
export function dapitalCandidateSemanticRelevance(
  candidate: Pick<
    DapitalLibraryCandidateSummary,
    "summary" | "group" | "semanticTags" | "assetIntents" | "memeCategories" | "hookUseCases"
  >,
  spokenText: string,
): DapitalCandidateSemanticRelevance {
  return semanticKeywordRelevance([
    candidate.summary ?? "",
    candidate.group ?? "",
    candidate.semanticTags.join(" "),
    candidate.assetIntents.join(" "),
    candidate.memeCategories.join(" "),
    candidate.hookUseCases.join(" "),
  ].join(" "), spokenText);
}

type ResolvedDapitalBroll = {
  url: string;
  source: "manual";
  mediaType: BrollMediaType;
  sourceDurationSec?: number;
  title: string;
  query: string;
  attributionUrl?: string;
  attributionSource?: string;
  libraryClipId: string;
  sourceManifest: string;
  rightsStatus: DapitalLibraryClip["rightsStatus"];
  allowedUse: DapitalLibraryClip["allowedUse"];
  qaStatus: DapitalLibraryClip["qaStatus"];
  approvalBasis: DapitalLibraryClip["approvalBasis"];
  librarySlotTypes: DapitalLibrarySlot[];
};

const DAPITAL_BROLL_ROOT =
  process.env.DAPITAL_BROLL_LIBRARY_ROOT?.trim() ||
  "/Volumes/Mac SSD/ParkourForge/broll";

export function dapitalBrollLibraryRoot(): string {
  return DAPITAL_BROLL_ROOT;
}

/**
 * Per-clip semantic intelligence produced by scripts/analyze-broll-gallery.ts
 * (Twelve Labs Pegasus watches every curated clip once). Selection uses it
 * deterministically — no per-render API calls; absence of the file leaves
 * scoring unchanged.
 */
export type DapitalClipIntel = {
  description: string;
  primarySubject: string;
  onScreenText: string;
  emotion: string;
  energy: "low" | "medium" | "high";
  bestRoles: string[];
  claimsItCouldSupport: string[];
  proofBelievability: "high" | "medium" | "low";
  hookStrength: number;
  distractionRisk: "low" | "medium" | "high";
};

export function dapitalClipIntelPath(): string {
  return path.join(DAPITAL_BROLL_ROOT, "indexes", "twelvelabs-clip-intel.json");
}

let clipIntelCache: Map<string, DapitalClipIntel> | null = null;

async function loadClipIntel(): Promise<Map<string, DapitalClipIntel>> {
  if (clipIntelCache) {
    return clipIntelCache;
  }
  try {
    const raw = JSON.parse(await readFile(dapitalClipIntelPath(), "utf8")) as {
      clips?: Record<string, DapitalClipIntel>;
    };
    clipIntelCache = new Map(Object.entries(raw.clips ?? {}));
  } catch {
    clipIntelCache = new Map();
  }
  return clipIntelCache;
}

const INTEL_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "you", "are",
  "was", "have", "has", "its", "who", "what", "when", "how", "why", "into",
  "over", "about", "just", "like", "gets", "then", "them", "they",
]);

function intelTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 3 && !INTEL_STOP_WORDS.has(token)),
  );
}

const INTEL_ROLE_BY_SLOT: Record<DapitalLibrarySlot, string> = {
  hook_graphic: "hook_attention",
  proof_source: "claim_evidence",
  concept_visual: "claim_evidence",
  reaction_meme: "contrast_reaction",
  product_bridge: "product_demo",
  cta_card: "cta_moment",
};

/** Additive score boost from clip intel; 0 when no intel exists for a clip. */
export function scoreClipIntelBoost(
  intel: DapitalClipIntel | undefined,
  slot: DapitalLibrarySlot,
  segmentText: string,
): number {
  if (!intel) {
    return 0;
  }
  let boost = 0;
  if (intel.bestRoles.includes(INTEL_ROLE_BY_SLOT[slot])) {
    boost += 20;
  }
  const wanted = intelTokens(segmentText);
  const offered = intelTokens(
    `${intel.description} ${intel.claimsItCouldSupport.join(" ")} ${intel.onScreenText}`,
  );
  let overlap = 0;
  for (const token of wanted) {
    if (offered.has(token)) overlap += 1;
  }
  boost += Math.min(30, overlap * 6);
  if (slot === "hook_graphic") {
    boost += Math.round(Math.max(0, Math.min(100, intel.hookStrength)) * 0.3);
  }
  if (slot === "proof_source" || slot === "product_bridge") {
    if (intel.proofBelievability === "high") boost += 18;
    if (intel.proofBelievability === "low") boost -= 20;
    if (intel.distractionRisk === "high") boost -= 12;
  }
  return boost;
}

const BLOCKED_DAPITAL_CLIP_IDS = new Set([
  // Elon/trillionaire X clip is a research reference with celebrity/IP blockers;
  // it is not Dapital-context production B-roll.
  "dapital_clip_02e11a9a91b0",
]);

/** Widened to plain strings so playbook-onboarded company ids flow through
 * without code changes; kept as an exported alias for compatibility. */
export type BrandLibraryCompanyId = string;

export const DAPITAL_LIBRARY_SLOTS: readonly DapitalLibrarySlot[] = [
  "hook_graphic",
  "proof_source",
  "concept_visual",
  "reaction_meme",
  "product_bridge",
  "cta_card",
];

function isLibrarySlot(value: string): value is DapitalLibrarySlot {
  return (DAPITAL_LIBRARY_SLOTS as readonly string[]).includes(value);
}

const MANIFESTS_BY_SLOT: Record<DapitalLibrarySlot, string[]> = {
  hook_graphic: [
    "manifests/dapital-user-provided-authority-speedclips-v01.yaml",
    "manifests/dapital-user-provided-memes-v01.yaml",
    "manifests/dapital-user-provided-family-guy-memes-v01.yaml",
    "manifests/dapital-secondary-meme-hook-candidates-v01.yaml",
    "manifests/dapital-clean-hook-review-v04.yaml",
    // Rights-safe stock intake; only capability-card-promoted clips carry
    // hook_graphic slot types (see scripts/source-stock-broll.ts --promote).
    "manifests/dapital-stock-intake-v01.yaml",
  ],
  proof_source: [
    "manifests/dapital-user-provided-authority-speedclips-v01.yaml",
    "manifests/dapital-real-market-context-v01.yaml",
    "manifests/clips.yaml",
  ],
  concept_visual: [
    "manifests/dapital-real-market-context-v01.yaml",
    "manifests/dapital-user-provided-memes-v01.yaml",
    "manifests/clips.yaml",
    "manifests/dapital-stock-intake-v01.yaml",
    // The operator-collected hook libraries carry thematic clips that also
    // serve mid-script concept lines; without them here the contract matcher
    // never even sees them for the 10 concept slots per script.
    "manifests/dapital-user-provided-authority-speedclips-v01.yaml",
    "manifests/dapital-user-provided-family-guy-memes-v01.yaml",
    "manifests/dapital-secondary-meme-hook-candidates-v01.yaml",
    "manifests/dapital-clean-hook-review-v04.yaml",
  ],
  reaction_meme: [
    "manifests/dapital-user-provided-memes-v01.yaml",
    "manifests/dapital-user-provided-family-guy-memes-v01.yaml",
  ],
  product_bridge: [
    "manifests/dapital-official-drive-assets-v01.yaml",
    "manifests/clips.yaml",
  ],
  cta_card: [
    "manifests/dapital-official-drive-assets-v01.yaml",
    "manifests/clips.yaml",
  ],
};

/** Playbook manifests win (cluely's map now lives in its playbook, verified
 * equal before the hardcoded copy was deleted); legacy companies without a
 * playbook keep the code-defined dapital maps. */
export function manifestsBySlotFor(companyId: BrandLibraryCompanyId): Record<DapitalLibrarySlot, string[]> {
  const playbook = loadBrandPlaybook(companyId);
  if (!playbook) {
    return MANIFESTS_BY_SLOT;
  }
  const bySlot = Object.fromEntries(
    DAPITAL_LIBRARY_SLOTS.map((slot) => [slot, [] as string[]]),
  ) as Record<DapitalLibrarySlot, string[]>;
  for (const [slot, manifests] of Object.entries(playbook.library.manifestsBySlot)) {
    if (!isLibrarySlot(slot)) {
      // validatePlaybook rejects unknown keys at load now; tolerate stale
      // files here so one typo cannot crash a mid-render library lookup.
      console.warn(`[brandLibrary] ${companyId} playbook: ignoring unknown library slot "${slot}"`);
      continue;
    }
    bySlot[slot] = manifests;
  }
  return bySlot;
}

type LibraryCacheEntry = {
  clips: DapitalLibraryClip[];
  /** Topic-proof manifests are rewritten by the twice-daily harvester while
   * the exclusive worker stays alive. Static manifests remain process-cached,
   * but a topic manifest inode/mtime change invalidates the company snapshot
   * so a new receipt is usable without restarting the daemon. */
  dynamicManifestSignature: string;
};

const libraryCacheByCompany = new Map<BrandLibraryCompanyId, LibraryCacheEntry>();

function isDynamicTopicProofManifest(relativeManifestPath: string): boolean {
  return /^manifests\/topic-proof-[a-z0-9_-]+\.ya?ml$/i.test(relativeManifestPath);
}

async function dynamicManifestSignature(relativeManifestPaths: readonly string[]): Promise<string> {
  const dynamicPaths = relativeManifestPaths.filter(isDynamicTopicProofManifest).sort();
  const parts = await Promise.all(dynamicPaths.map(async (relativePath) => {
    try {
      const info = await lstat(path.join(DAPITAL_BROLL_ROOT, relativePath));
      return `${relativePath}:${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    } catch {
      return `${relativePath}:missing`;
    }
  }));
  return parts.join("|");
}

function hashValue(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function cleanScalar(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim().replace(/^['"]|['"]$/g, "");
  return trimmed || undefined;
}

function scalar(block: string, key: string): string | undefined {
  return cleanScalar(new RegExp(`^\\s{2}${key}:\\s*(.+?)\\s*$`, "m").exec(block)?.[1]);
}

function numberScalar(block: string, key: string): number | undefined {
  const raw = scalar(block, key);
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) ? value : undefined;
}

function sequence(block: string, key: string): string[] {
  const lines = block.split("\n");
  const startIndex = lines.findIndex((line) => new RegExp(`^\\s{2}${key}:\\s*$`).test(line));
  if (startIndex < 0) return [];
  const values: string[] = [];
  for (const line of lines.slice(startIndex + 1)) {
    if (/^\s{2}[a-zA-Z0-9_]+:/.test(line) || /^-\s+clip_id:/.test(line)) {
      break;
    }
    const value = cleanScalar(/^\s{2,}-\s*(.+?)\s*$/.exec(line)?.[1]);
    if (value) {
      values.push(value);
    }
  }
  return values;
}

function nestedScalar(block: string, section: string, key: string): string | undefined {
  const sectionMatch = new RegExp(`^  ${section}:\\s*$([\\s\\S]*?)(?=^  [a-zA-Z0-9_]+:|(?![\\s\\S]))`, "m").exec(block);
  if (!sectionMatch?.[1]) return undefined;
  return cleanScalar(new RegExp(`^    ${key}:\\s*(.+?)\\s*$`, "m").exec(sectionMatch[1])?.[1]);
}

function nestedSequence(block: string, section: string, key: string): string[] {
  const sectionMatch = new RegExp(`^  ${section}:\\s*$([\\s\\S]*?)(?=^  [a-zA-Z0-9_]+:|(?![\\s\\S]))`, "m").exec(block);
  if (!sectionMatch?.[1]) return [];
  const keyMatch = new RegExp(`^    ${key}:\\s*(?:&[a-zA-Z0-9_]+)?\\s*$([\\s\\S]*?)(?=^    [a-zA-Z0-9_]+:|(?![\\s\\S]))`, "m")
    .exec(sectionMatch[1]);
  if (!keyMatch?.[1]) return [];
  return [...keyMatch[1].matchAll(/^      -\s*(.+?)\s*$/gm)]
    .map((match) => cleanScalar(match[1]))
    .filter((value): value is string => Boolean(value));
}

function splitClipBlocks(raw: string): string[] {
  return raw
    .split(/\n(?=-\s+clip_id:)/g)
    .filter((block) => /^- clip_id:/m.test(block));
}

function mediaTypeFromPath(filePath: string): BrollMediaType {
  if (/\.(mp4|mov|webm|m4v)$/i.test(filePath)) return "video";
  if (/\.gif$/i.test(filePath)) return "gif";
  return "image";
}

function hasProductionBlocker(block: string): boolean {
  return /\bproduction_blockers\s*:/i.test(block) ||
    /\bunknown_high_risk\b/i.test(block) ||
    /\bcopyright_ip\b/i.test(block) ||
    /\bunapproved_logo\b/i.test(block);
}

type ProductionApproval = Pick<
  DapitalLibraryClip,
  "rightsStatus" | "allowedUse" | "qaStatus" | "approvalBasis"
>;

function productionApprovalForBlock(
  block: string,
  manifestHeader: string,
  officialProduct: boolean,
): ProductionApproval | null {
  const explicitQaStatus = nestedScalar(block, "qa", "status")?.toLowerCase();
  let rightsStatus = (
    nestedScalar(block, "rights", "rights_status") ?? scalar(block, "rights_status")
  )?.toLowerCase();
  const allowedUse = [
    ...nestedSequence(block, "rights", "allowed_use"),
    ...(nestedScalar(block, "rights", "allowed_use")?.split(/[\s,\[\]]+/).filter(Boolean) ?? []),
    ...(scalar(block, "allowed_use")?.split(/[\s,\[\]]+/).filter(Boolean) ?? []),
  ].map((value) => value.toLowerCase());
  const reviewStatus = scalar(block, "review_status")?.toLowerCase() ?? "";
  const blockedQa = /needs_review|needs_rights_review|quarantined|needs_replacement|fail/.test(explicitQaStatus ?? "") ||
    /needs_|hook_candidate_needs_review|loop_required_before_hook|research_reference|research_only/.test(reviewStatus);
  const allowedRights = new Set(["stock_free_license", "official_brand_content", "user_supplied_approved"]);
  let productionApproved = allowedUse.includes("production") || /\bapproved_production\b/i.test(block);
  let approvalBasis: ProductionApproval["approvalBasis"] = explicitQaStatus === "pass"
    ? "clip_qa"
    : "production_metadata";

  // Two older, hand-reviewed Dapital pools carry their license once at the
  // manifest level instead of repeating it on every clip. Accept only these
  // explicit active-pool policies; every other missing-rights clip fails
  // closed.
  if (!rightsStatus && explicitQaStatus === "pass") {
    if (
      officialProduct &&
      /\bstatus:\s*active_official_product_pool\b/i.test(manifestHeader) &&
      /official|client-provided/i.test(manifestHeader) &&
      /production use/i.test(manifestHeader)
    ) {
      rightsStatus = "official_brand_content";
      productionApproved = true;
      approvalBasis = "manifest_policy";
    } else if (
      /\bstatus:\s*active_real_market_context_pool\b/i.test(manifestHeader) &&
      /commercial-use|free stock video license|free stock/i.test(manifestHeader)
    ) {
      rightsStatus = "stock_free_license";
      productionApproved = true;
      approvalBasis = "manifest_policy";
    }
  }

  if (
    blockedQa ||
    (explicitQaStatus !== undefined && explicitQaStatus !== "pass") ||
    !productionApproved ||
    !allowedRights.has(rightsStatus ?? "")
  ) {
    return null;
  }

  // Newer production manifests use rights_status + allowed_use at clip
  // level. When they omit a separate qa block, require complete media
  // metadata before treating that production approval as the QA receipt.
  if (
    explicitQaStatus === undefined &&
    !(numberScalar(block, "width") && numberScalar(block, "height") && numberScalar(block, "duration_sec"))
  ) {
    return null;
  }
  return {
    rightsStatus: rightsStatus as ProductionApproval["rightsStatus"],
    allowedUse: "production",
    qaStatus: "pass",
    approvalBasis,
  };
}

function isDapitalStrictSelfMadeClip(clip: Pick<
  DapitalLibraryClip,
  "clipId" | "localPath" | "sourceUrl" | "creatorHandle" | "summary" | "group" | "semanticTags" | "assetIntents" | "sourceManifest"
>): boolean {
  const descriptor = [
    clip.clipId,
    clip.localPath,
    clip.sourceUrl ?? "",
    clip.creatorHandle ?? "",
    clip.summary ?? "",
    clip.group ?? "",
    clip.semanticTags.join(" "),
    clip.assetIntents.join(" "),
    clip.sourceManifest,
  ].join(" ").toLowerCase();

  return /\b(vgs|self[-_ ]?made|generic_explainer_card|vgs_self_made_card|parkourforge_generated|clean_market_context)\b/.test(descriptor) ||
    /\bgenerated:\/\//.test(descriptor);
}

async function parseManifest(relativeManifestPath: string): Promise<DapitalLibraryClip[]> {
  const manifestPath = path.join(DAPITAL_BROLL_ROOT, relativeManifestPath);
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch {
    return [];
  }
  const clipsHeaderIndex = raw.search(/^clips:\s*$/m);
  const manifestHeader = clipsHeaderIndex >= 0 ? raw.slice(0, clipsHeaderIndex) : "";

  const clips: DapitalLibraryClip[] = [];
  for (const block of splitClipBlocks(raw)) {
    const clipId = cleanScalar(/^- clip_id:\s*(.+?)\s*$/m.exec(block)?.[1]);
    const localPath = scalar(block, "local_path");
    const creatorHandle = scalar(block, "creator_handle");
    const slotTypes = sequence(block, "slot_types").filter((slot): slot is DapitalLibrarySlot =>
      slot === "hook_graphic" ||
      slot === "proof_source" ||
      slot === "concept_visual" ||
      slot === "reaction_meme" ||
      slot === "product_bridge" ||
      slot === "cta_card",
    );
    const officialDapitalProduct =
      officialBrandHandles().has(creatorHandle?.toLowerCase() ?? "") &&
      slotTypes.some((slot) => slot === "product_bridge" || slot === "cta_card");
    const approval = productionApprovalForBlock(block, manifestHeader, officialDapitalProduct);
    if (
      !clipId ||
      BLOCKED_DAPITAL_CLIP_IDS.has(clipId) ||
      hasProductionBlocker(block) ||
      !approval ||
      !localPath ||
      localPath.includes("..") ||
      path.isAbsolute(localPath)
    ) {
      continue;
    }
    const absolutePath = path.join(DAPITAL_BROLL_ROOT, localPath);
    if (path.basename(absolutePath).startsWith("._")) {
      continue;
    }
    try {
      await access(absolutePath);
    } catch {
      continue;
    }

    const clip = {
      clipId,
      localPath,
      absolutePath,
      sourceUrl: scalar(block, "source_url"),
      creatorHandle,
      summary: scalar(block, "summary"),
      group: scalar(block, "group"),
      slotTypes,
      semanticTags: sequence(block, "semantic_tags"),
      assetIntents: sequence(block, "asset_intents"),
      memeCategories: sequence(block, "meme_categories"),
      hookUseCases: sequence(block, "hook_use_cases"),
      notFor: sequence(block, "not_for"),
      hookEligible: /^  hook_eligible:\s*true\s*$/m.test(block),
      selectionPriority: scalar(block, "selection_priority"),
      width: numberScalar(block, "width"),
      height: numberScalar(block, "height"),
      durationSec: numberScalar(block, "duration_sec"),
      sourceManifest: relativeManifestPath,
      ...approval,
    };
    if (isDapitalStrictSelfMadeClip(clip)) {
      continue;
    }
    clips.push(clip);
  }
  return clips;
}

async function loadLibrary(companyId: BrandLibraryCompanyId = "dapital"): Promise<DapitalLibraryClip[]> {
  const allManifestPaths = Array.from(new Set(Object.values(manifestsBySlotFor(companyId)).flat()));
  const liveDynamicSignature = await dynamicManifestSignature(allManifestPaths);
  const cached = libraryCacheByCompany.get(companyId);
  if (cached && cached.dynamicManifestSignature === liveDynamicSignature) {
    return cached.clips;
  }
  const manifests = await Promise.all(allManifestPaths.map(parseManifest));
  const parsedClips = manifests.flat();
  const clipIdCounts = new Map<string, number>();
  for (const clip of parsedClips) {
    clipIdCounts.set(clip.clipId, (clipIdCounts.get(clip.clipId) ?? 0) + 1);
  }
  const duplicateClipIds = new Set(
    [...clipIdCounts].flatMap(([clipId, count]) => count > 1 ? [clipId] : []),
  );
  if (duplicateClipIds.size > 0) {
    const conflicts = [...duplicateClipIds].sort().map((clipId) => {
      const owners = parsedClips
        .filter((clip) => clip.clipId === clipId)
        .map((clip) => `${clip.sourceManifest}:${clip.localPath}`)
        .join(", ");
      return `${clipId} [${owners}]`;
    });
    // A contract and its composition audit identify a library asset by clip
    // id. If manifests map one id to several files, none of those files is a
    // safe exact match. Quarantine every conflicting occurrence instead of
    // letting score/rotation choose a different physical asset at render time.
    console.error(
      `[brandLibrary] "${companyId}" quarantined ambiguous duplicate clip ids: ${conflicts.join("; ")}`,
    );
  }
  const clips = parsedClips.filter((clip) => !duplicateClipIds.has(clip.clipId));
  if (clips.length === 0 && allManifestPaths.length > 0) {
    // Every manifest read failed — almost always the external library volume
    // being unmounted. Caching [] would blank the gallery for the entire
    // process lifetime even after the volume returns; stay uncached so the
    // next call retries.
    console.warn(`[brandLibrary] "${companyId}" library loaded 0 clips from ${allManifestPaths.length} manifests (volume offline?) — not caching`);
    return clips;
  }
  libraryCacheByCompany.set(companyId, {
    clips,
    dynamicManifestSignature: liveDynamicSignature,
  });
  return clips;
}

function sourceText(segment: PlannedSegment): string {
  return [
    segment.text,
    segment.brollPlan?.searchQuery ?? "",
    segment.brollPlan?.reactionQuery ?? "",
    segment.brollPlan?.visualReason ?? "",
    segment.brollPlan?.generationPrompt ?? "",
  ].join(" ").toLowerCase();
}

function desiredMemeCategories(segment: PlannedSegment): Set<string> {
  const text = sourceText(segment);
  const categories = new Set<string>();
  const hasLanguageConfusion =
    /\b(korean|chinese|vietnamese|telegram|language|translated|translate|speak|foreign)\b/i.test(text) ||
    /\b(english.+translated|translated.+english|don't speak|do not speak)\b/i.test(text);
  const hasRiskWarning = /\b(guaranteed|stops?|leverage|risk|lose|loss|warning|not financial advice|liquidat)\b/i.test(text);
  const hasWinCue = /\b(bet|first|bump|bumps|from last to first|\bw\b|win|winning|print|offer|hired|passed|aced|nailed)\b/i.test(text);

  // Cluely-domain cues: exam/interview stress maps to the same emotion
  // buckets the meme pool is tagged with, instead of collapsing every
  // cluely line into the default confusion bucket.
  if (/\b(exam|interview|blank(ed)?|froze|freeze|screen[- ]?share|stumped|caught off guard|mind went)\b/i.test(text)) {
    categories.add("panic_cooked");
  }
  if (/\b(undetectable|invisible|stealth|cheat|cheating|never get caught)\b/i.test(text)) {
    categories.add("confidence");
    categories.add("absurd_punchline");
  }

  if (/\b(cooked|dead|late|last|already|5x|timeline|exit liquidity|buying the top|missed|move done)\b/i.test(text) || (!hasLanguageConfusion && /\bover for me\b/i.test(text))) {
    categories.add("panic_cooked");
    categories.add("missed_move");
  }
  if (hasLanguageConfusion) {
    categories.add("language_confusion");
  }
  if (/\b(tweet|people tweet|why|how|what|huh|make it make sense|explain|same signal)\b/i.test(text)) {
    categories.add("confusion_disbelief");
    categories.add("skeptical_question");
  }
  if (/\b(no cap|clean the sheets|nuts on|fun|showing up|ridiculous|absurd|bro what|ain't no way)\b/i.test(text)) {
    categories.add("absurd_punchline");
  }
  if (hasWinCue) {
    categories.add("confidence");
    categories.add("bet_response");
    categories.add("celebration");
  }
  if (hasRiskWarning) {
    categories.add("risk_warning");
  }
  if (/\b(coin|buy|market|trade|trading|price|pump|signal|chart|alpha)\b/i.test(text)) {
    categories.add("market_move");
    categories.add("fomo");
  }

  if (categories.size === 0) {
    categories.add("confusion_disbelief");
  }
  return categories;
}

function clipMemeCategories(clip: DapitalLibraryClip): Set<string> {
  const categories = new Set(clip.memeCategories);
  const searchable = [
    clip.clipId,
    clip.localPath,
    clip.summary ?? "",
    clip.group ?? "",
    clip.semanticTags.join(" "),
    clip.memeCategories.join(" "),
    clip.hookUseCases.join(" "),
  ].join(" ").toLowerCase();

  if (/\b(cat-dance|dancing|happy|win|celebrat|confident|bet)\b/i.test(searchable)) {
    categories.add("celebration");
  }
  if (/\b(broken|cooked|bad_news|phatearl|dead|panic|missed)\b/i.test(searchable)) {
    categories.add("panic_cooked");
  }
  if (/\b(stewie|language|speak|korean|translated|skeptical|question)\b/i.test(searchable)) {
    categories.add("language_confusion");
  }
  if (/\b(confus|disbelief|awkward|realization|peter-griffin|bh187)\b/i.test(searchable)) {
    categories.add("confusion_disbelief");
  }
  if (/\b(twirl|chaos|punchline|guitar|absurd)\b/i.test(searchable)) {
    categories.add("absurd_punchline");
  }
  if (/\b(risk|warning|leverage|stops?)\b/i.test(searchable)) {
    categories.add("risk_warning");
  }
  if (/\b(stonk|stock|finance|coin|market|trading|fomo|price)\b/i.test(searchable)) {
    categories.add("market_move");
  }

  return categories;
}

function memeCategoryScore(clip: DapitalLibraryClip, segment: PlannedSegment): number {
  const desired = desiredMemeCategories(segment);
  const actual = clipMemeCategories(clip);
  const matches = Array.from(desired).filter((category) => actual.has(category));
  const hasExplicitCategory = clip.memeCategories.length > 0 || clip.hookUseCases.length > 0;
  let score = matches.length * 22;

  if (hasExplicitCategory && matches.length === 0) {
    score -= 28;
  }
  if (desired.has("language_confusion") && !actual.has("language_confusion")) {
    score -= 14;
  }
  if (desired.has("risk_warning") && !actual.has("risk_warning")) {
    score -= 16;
  }
  if (actual.has("celebration") && (desired.has("panic_cooked") || desired.has("language_confusion")) && !desired.has("celebration")) {
    score -= 18;
  }
  if (actual.has("celebration") && desired.has("risk_warning") && !actual.has("risk_warning")) {
    score -= 24;
  }
  if (actual.has("panic_cooked") && desired.has("celebration")) {
    score -= 14;
  }
  if (actual.has("language_confusion") && desired.has("risk_warning")) {
    score -= 12;
  }

  return score;
}

/** How many content words of the spoken text actually appear in the clip's
 * metadata. This is the only part of the score that measures whether the clip
 * is ABOUT what is being said — the rest is slot/format/officialness. */
function clipSearchableText(clip: DapitalLibraryClip): string {
  return [
    clip.clipId,
    clip.localPath,
    clip.summary ?? "",
    clip.group ?? "",
    clip.creatorHandle ?? "",
    clip.semanticTags.join(" "),
    clip.assetIntents.join(" "),
    clip.memeCategories.join(" "),
    clip.hookUseCases.join(" "),
  ].join(" ").toLowerCase();
}

function claimKeywordOverlap(clip: DapitalLibraryClip, segment: PlannedSegment): number {
  return semanticKeywordRelevance([
    clip.summary ?? "",
    clip.group ?? "",
    clip.semanticTags.join(" "),
    clip.assetIntents.join(" "),
    clip.memeCategories.join(" "),
    clip.hookUseCases.join(" "),
  ].join(" "), segment.text).keywordOverlap;
}

function scoreClip(clip: DapitalLibraryClip, slot: DapitalLibrarySlot, segment: PlannedSegment): number {
  const text = sourceText(segment);
  let score = 50;
  if (new RegExp(`\\bdapital_clip_id:${clip.clipId}\\b`, "i").test(text)) score += 220;
  if (new RegExp(`\\b${clip.clipId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) score += 90;
  if (clip.slotTypes.includes(slot)) score += 24;
  if (slot === "hook_graphic" && clip.hookEligible) score += 24;
  if (slot === "reaction_meme" && clip.hookEligible) score += 6;
  if (slot === "hook_graphic" && clip.selectionPriority === "secondary_hook") score -= 10;
  if ((slot === "product_bridge" || slot === "cta_card") && clip.creatorHandle?.toLowerCase() === "trydapital") score += 24;
  if (slot === "cta_card" && clip.group === "official_drive_brand") score += 42;
  if (slot === "cta_card" && clip.assetIntents.some((intent) => /cta_visual|brand_video|product_ui|app_screenshot/i.test(intent))) score += 28;
  if (slot === "cta_card" && clip.semanticTags.some((tag) => /brand_loop|logo_overlay|trade_button|dapital_official|cta|product_ui/i.test(tag))) score += 24;
  if (slot === "cta_card" && /\.(mp4|mov|webm)$/i.test(clip.localPath)) score += 16;
  if (slot === "cta_card" && clip.width && clip.height && clip.width > clip.height) score += 14;
  if (slot === "product_bridge" && /\.(mp4|mov|webm)$/i.test(clip.localPath)) score += 34;
  if (slot === "product_bridge" && clip.group === "official_drive_product_workflow") score += 30;
  if (slot === "product_bridge" && clip.assetIntents.some((intent) => /screen_recording|trading_dashboard|portfolio_view/i.test(intent))) score += 28;
  if (slot === "product_bridge" && clip.semanticTags.some((tag) => /product_workflow|app_ui|main_account|holdings|perpetuals|watchlist/i.test(tag))) score += 16;
  if (slot === "product_bridge" && clip.assetIntents.some((intent) => /app_screenshot/i.test(intent))) score -= 22;
  if (slot === "product_bridge" && clip.semanticTags.some((tag) => /social_feed|market_discussion|trading_thesis/i.test(tag))) score -= 16;
  if ((slot === "product_bridge" || slot === "cta_card") && clip.assetIntents.some((intent) => /product_ui|screen_recording/i.test(intent))) score += 18;
  if (slot === "proof_source" && clip.semanticTags.some((tag) => /authority_speaker|official_source|x_source/i.test(tag))) score += 16;
  if ((slot === "proof_source" || slot === "concept_visual") && clip.semanticTags.some((tag) => /stock_chart|stock_exchange|trading_screen|trading_chart|market_context|real_market_context|candlestick_chart/i.test(tag))) score += 16;
  if (slot === "proof_source" && clip.semanticTags.some((tag) => /stock_chart|market_context|market_heatmap|order_flow|trading_monitor/i.test(tag))) score += 14;
  if (clip.width && clip.height && clip.width > clip.height) score += slot === "product_bridge" ? 4 : 10;
  if (slot === "reaction_meme" || slot === "hook_graphic") {
    score += memeCategoryScore(clip, segment);
  }

  score += claimKeywordOverlap(clip, segment) * 6;
  if (/\b(feed|copy|watchlist|creator|revenue|rank|performance|private)\b/i.test(`${text} ${clipSearchableText(clip)}`)) {
    score += 8;
  }
  return score;
}

export type DapitalLibraryClipSummary = {
  clipId: string;
  absolutePath: string;
  slotTypes: DapitalLibrarySlot[];
  semanticTags: string[];
  summary?: string;
  durationSec?: number;
  hookEligible: boolean;
  sourceManifest: string;
  rightsStatus: DapitalLibraryClip["rightsStatus"];
  allowedUse: DapitalLibraryClip["allowedUse"];
  qaStatus: DapitalLibraryClip["qaStatus"];
  approvalBasis: DapitalLibraryClip["approvalBasis"];
};

export type BrandLibraryClipAuthority = {
  companyId: string;
  clipId: string;
  canonicalUrl: string;
  cachedAbsolutePath: string;
  sourceAbsolutePath: string;
  sourceManifest: string;
  sourceManifestSha256: string;
  contentSha256: string;
  contentBytes: number;
  rightsStatus: DapitalLibraryClip["rightsStatus"];
  allowedUse: DapitalLibraryClip["allowedUse"];
  qaStatus: DapitalLibraryClip["qaStatus"];
  approvalBasis: DapitalLibraryClip["approvalBasis"];
  librarySlotTypes: DapitalLibrarySlot[];
  semanticTags: string[];
  assetIntents: string[];
  memeCategories: string[];
  hookUseCases: string[];
  summary?: string;
  group?: string;
};

/** Every company with a curated library: playbook companies plus the legacy
 * dapital fallback (which has no dedicated playbook requirement). */
function allLibraryCompanyIds(): BrandLibraryCompanyId[] {
  return Array.from(new Set(["dapital", ...listPlaybookCompanyIds()]));
}

async function loadLibraries(companyIds: BrandLibraryCompanyId[]): Promise<DapitalLibraryClip[]> {
  const results = await Promise.all(companyIds.map(async (companyId) => {
    try {
      return await loadLibrary(companyId);
    } catch (error) {
      console.warn(`[brandLibrary] failed to load "${companyId}" library:`, error instanceof Error ? error.message : error);
      return [];
    }
  }));
  return results.flat();
}

/** Full curated library across all manifests — used by the Twelve Labs
 * B-roll index sync so only approved clips are ever uploaded. */
export async function listAllDapitalLibraryClips(
  companyId?: BrandLibraryCompanyId,
): Promise<DapitalLibraryClipSummary[]> {
  const library = companyId
    ? await loadLibrary(companyId)
    : await loadLibraries(allLibraryCompanyIds());
  return library.map((clip) => ({
    clipId: clip.clipId,
    absolutePath: clip.absolutePath,
    slotTypes: clip.slotTypes,
    semanticTags: clip.semanticTags,
    summary: clip.summary,
    durationSec: clip.durationSec,
    hookEligible: clip.hookEligible,
    sourceManifest: clip.sourceManifest,
    rightsStatus: clip.rightsStatus,
    allowedUse: clip.allowedUse,
    qaStatus: clip.qaStatus,
    approvalBasis: clip.approvalBasis,
  }));
}

/** Resolves a library clip to a served /generated URL (copies on demand). */
export async function cacheDapitalLibraryClipUrl(
  clipId: string,
  companyId: BrandLibraryCompanyId,
): Promise<{
  url: string;
  mediaType: BrollMediaType;
  durationSec?: number;
  libraryClipId: string;
  sourceManifest: string;
  rightsStatus: DapitalLibraryClip["rightsStatus"];
  allowedUse: DapitalLibraryClip["allowedUse"];
  qaStatus: DapitalLibraryClip["qaStatus"];
  approvalBasis: DapitalLibraryClip["approvalBasis"];
  librarySlotTypes: DapitalLibrarySlot[];
} | null> {
  const library = await loadLibrary(companyId);
  const clip = library.find((item) => item.clipId === clipId);
  if (!clip) {
    return null;
  }
  const cached = await cacheClip(clip);
  return {
    ...cached,
    durationSec: clip.durationSec,
    libraryClipId: clip.clipId,
    sourceManifest: clip.sourceManifest,
    rightsStatus: clip.rightsStatus,
    allowedUse: clip.allowedUse,
    qaStatus: clip.qaStatus,
    approvalBasis: clip.approvalBasis,
    librarySlotTypes: clip.slotTypes,
  };
}

const fileDigestCache = new Map<string, {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  sha256: string;
}>();

async function sha256RegularFile(filePath: string): Promise<{
  sha256: string;
  size: number;
}> {
  const fileStat = await lstat(filePath);
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
    throw new Error(`Brand library authority is not a regular file: ${filePath}`);
  }
  const cached = fileDigestCache.get(filePath);
  if (
    cached &&
    cached.size === fileStat.size &&
    cached.mtimeMs === fileStat.mtimeMs &&
    cached.ctimeMs === fileStat.ctimeMs &&
    cached.ino === fileStat.ino
  ) {
    return { sha256: cached.sha256, size: cached.size };
  }
  const digest = await new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
  fileDigestCache.set(filePath, {
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
    ctimeMs: fileStat.ctimeMs,
    ino: fileStat.ino,
    sha256: digest,
  });
  return { sha256: digest, size: fileStat.size };
}

/** Resolves a caller-supplied library clip id back through the server-owned
 * manifest and physical file. Production audits compare against this record
 * instead of trusting the URL/provenance fields carried in render props. */
export async function resolveBrandLibraryClipAuthority(
  companyId: BrandLibraryCompanyId,
  clipId: string,
): Promise<BrandLibraryClipAuthority | null> {
  const normalizedClipId = clipId.trim();
  if (!normalizedClipId) return null;
  const library = await loadLibrary(companyId);
  const clip = library.find((item) => item.clipId === normalizedClipId);
  if (!clip) return null;
  const [cached, sourceDigest, manifestDigest] = await Promise.all([
    cacheClip(clip),
    sha256RegularFile(clip.absolutePath),
    sha256RegularFile(path.join(DAPITAL_BROLL_ROOT, clip.sourceManifest)),
  ]);
  return {
    companyId,
    clipId: clip.clipId,
    canonicalUrl: cached.url,
    cachedAbsolutePath: cached.absolutePath,
    sourceAbsolutePath: clip.absolutePath,
    sourceManifest: clip.sourceManifest,
    sourceManifestSha256: manifestDigest.sha256,
    contentSha256: sourceDigest.sha256,
    contentBytes: sourceDigest.size,
    rightsStatus: clip.rightsStatus,
    allowedUse: clip.allowedUse,
    qaStatus: clip.qaStatus,
    approvalBasis: clip.approvalBasis,
    librarySlotTypes: [...clip.slotTypes],
    semanticTags: [...clip.semanticTags],
    assetIntents: [...clip.assetIntents],
    memeCategories: [...clip.memeCategories],
    hookUseCases: [...clip.hookUseCases],
    summary: clip.summary,
    group: clip.group,
  };
}

export async function listDapitalLibraryCandidatesForSlot(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
  limit?: number;
  companyId?: BrandLibraryCompanyId;
}): Promise<DapitalLibraryCandidateSummary[]> {
  const library = await loadLibrary(params.companyId ?? "dapital");
  const intel = await loadClipIntel();
  const manifestPaths = manifestsBySlotFor(params.companyId ?? "dapital")[params.slot];
  return library
    .filter((clip) => manifestPaths.includes(clip.sourceManifest))
    .filter((clip) => isEligibleForSlot(clip, params.slot))
    .map((clip) => ({
      clip,
      score:
        scoreClip(clip, params.slot, params.segment) +
        scoreClipIntelBoost(intel.get(clip.clipId), params.slot, sourceText(params.segment)),
    }))
    .sort((left, right) => right.score - left.score || left.clip.clipId.localeCompare(right.clip.clipId))
    // Contract preflight needs to authority/relevance-filter *after* this
    // ranking step. Keep the default small for ordinary callers, but honor a
    // larger explicit local-only pool so an official clip ranked below stock
    // metadata is not accidentally hidden from the fail-closed allocator.
    .slice(0, Math.max(1, Math.min(200, params.limit ?? 8)))
    .map(({ clip, score }) => {
      const summary: DapitalLibraryCandidateSummary = {
        clipId: clip.clipId,
        slot: params.slot,
        mediaType: mediaTypeFromPath(clip.localPath),
        width: clip.width,
        height: clip.height,
        durationSec: clip.durationSec,
        score,
        group: clip.group,
        summary: clip.summary,
        semanticTags: clip.semanticTags,
        assetIntents: clip.assetIntents,
        memeCategories: clip.memeCategories,
        hookUseCases: clip.hookUseCases,
        selectionPriority: clip.selectionPriority,
        sourceManifest: clip.sourceManifest,
        rightsStatus: clip.rightsStatus,
        allowedUse: clip.allowedUse,
        qaStatus: clip.qaStatus,
        approvalBasis: clip.approvalBasis,
        librarySlotTypes: clip.slotTypes,
      };
      const reactionCategories = clipMemeCategories(clip);
      const matchedReactionCategories = [...desiredMemeCategories(params.segment)]
        .filter((category) => reactionCategories.has(category));
      return {
        ...summary,
        ...dapitalCandidateSemanticRelevance(summary, params.segment.text),
        matchedReactionCategories,
        reactionCategoryOverlap: matchedReactionCategories.length,
      };
    });
}

// Product/CTA slots demand real brand footage (official account uploads or
// product-UI captures) — stock can never represent the product itself.
// Legacy literals cover the pre-playbook era; every playbook contributes its
// own library.officialHandles on top.
const LEGACY_OFFICIAL_BRAND_HANDLES = ["trydapital", "trycluely", "cluely"];

let officialHandlesCache: Set<string> | null = null;

export function officialBrandHandles(): Set<string> {
  if (!officialHandlesCache) {
    const handles = new Set(LEGACY_OFFICIAL_BRAND_HANDLES);
    for (const companyId of listPlaybookCompanyIds()) {
      try {
        for (const handle of loadBrandPlaybook(companyId)?.library.officialHandles ?? []) {
          handles.add(handle.toLowerCase());
        }
      } catch (error) {
        // One malformed playbook must not break every other company's
        // library path — skip it loudly and keep going.
        console.warn(`[brandLibrary] skipping malformed playbook "${companyId}":`, error instanceof Error ? error.message : error);
      }
    }
    officialHandlesCache = handles;
  }
  return officialHandlesCache;
}

export function clearBrandLibraryCachesForTests(): void {
  officialHandlesCache = null;
  libraryCacheByCompany.clear();
  fileDigestCache.clear();
}

function isEligibleForSlot(clip: DapitalLibraryClip, slot: DapitalLibrarySlot): boolean {
  if (isDapitalStrictSelfMadeClip(clip)) {
    return false;
  }
  if (!clip.slotTypes.includes(slot)) {
    return false;
  }
  if (clip.notFor.includes(slot)) {
    return false;
  }
  if (slot === "hook_graphic") {
    return clip.hookEligible;
  }
  if (slot === "product_bridge" || slot === "cta_card") {
    return officialBrandHandles().has(clip.creatorHandle?.toLowerCase() ?? "") ||
      clip.assetIntents.some((intent) => /product_ui|screen_recording/i.test(intent));
  }
  return true;
}

async function cacheClip(clip: DapitalLibraryClip): Promise<{
  url: string;
  mediaType: BrollMediaType;
  absolutePath: string;
}> {
  const extension = path.extname(clip.absolutePath).toLowerCase() || ".mp4";
  const sourceDigest = await sha256RegularFile(clip.absolutePath);
  const filename = `dapital-${clip.clipId}-${sourceDigest.sha256.slice(0, 16)}${extension}`;
  const targetPath = path.join(GENERATED_BROLL_DIR, filename);
  await mkdir(GENERATED_BROLL_DIR, { recursive: true });
  let targetMatches = false;
  try {
    await access(targetPath);
    targetMatches = (await sha256RegularFile(targetPath)).sha256 === sourceDigest.sha256;
  } catch {
    targetMatches = false;
  }
  if (!targetMatches) {
    const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await copyFile(clip.absolutePath, tempPath);
      await rename(tempPath, targetPath);
    } finally {
      await unlink(tempPath).catch(() => {});
    }
    fileDigestCache.delete(targetPath);
  }
  return {
    url: generatedAssetUrl("broll", filename),
    mediaType: mediaTypeFromPath(filename),
    absolutePath: targetPath,
  };
}

/** Deterministic scoring makes every video pick the same top clip for the
 * same kind of line, so a 60-video batch reuses a handful of clips
 * (operator: cross-video重合度太高). Near-top rotation: candidates within
 * VARIETY_EPSILON of the leader are quality-equivalent — rotate the starting
 * pick among them using the per-video seed. */
const VARIETY_EPSILON = 20;
const VARIETY_POOL_MAX = 6;

export function rotateNearTopCandidates<T>(
  candidates: T[],
  scoreOf: (candidate: T) => number,
  varietySeed: string | undefined,
): T[] {
  if (!varietySeed || candidates.length < 2) {
    return candidates;
  }
  const topScore = scoreOf(candidates[0]);
  let poolSize = 1;
  while (
    poolSize < Math.min(VARIETY_POOL_MAX, candidates.length) &&
    scoreOf(candidates[poolSize]) > topScore - VARIETY_EPSILON
  ) {
    poolSize += 1;
  }
  if (poolSize < 2) {
    return candidates;
  }
  // Seeded Fisher-Yates over the near-top pool: unlike a plain rotation,
  // second/third choices also vary per video, so usedBrollUrls skips do not
  // collapse different videos back onto the same runner-up.
  const pool = candidates.slice(0, poolSize);
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = parseInt(hashValue(`${varietySeed}:${i}`).slice(0, 8), 16) % (i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return [...pool, ...candidates.slice(poolSize)];
}

/**
 * Fail-closed contract filter.  The quality contract is allowed to narrow an
 * already rights/QA/slot-approved candidate list, but it can never add a clip
 * that the normal library safety checks rejected.
 */
export function restrictCandidatesToRequiredClipIds<T extends { clip: { clipId: string } }>(
  candidates: T[],
  requiredClipIds: readonly string[] | undefined,
): T[] {
  if (requiredClipIds === undefined) {
    return candidates;
  }
  const required = new Set(requiredClipIds.map((clipId) => clipId.trim()).filter(Boolean));
  if (required.size === 0) {
    return [];
  }
  return candidates.filter((candidate) => required.has(candidate.clip.clipId));
}

export async function resolveDapitalLibraryBroll(params: {
  slot: DapitalLibrarySlot;
  segment: PlannedSegment;
  usedBrollUrls?: Set<string>;
  companyId?: BrandLibraryCompanyId;
  varietySeed?: string;
  /**
   * When supplied by an approved ExclusiveVisualContract, resolution is
   * restricted to these clip ids. The ids are applied only after the normal
   * manifest, rights, QA, and slot eligibility filters, so a stale or forged
   * contract cannot resurrect an unsafe library item.
   */
  requiredClipIds?: readonly string[];
  /** Require at least this many content words of the spoken claim to appear
   * in the clip's metadata. A generic official card against a specific spoken
   * claim reads as broll_mismatch at the final gate (dominant repair cause,
   * 2026-07-06: 71 of 105 issues); returning null instead lets the caller's
   * script-context AI fallback cover the claim. */
  minClaimKeywordOverlap?: number;
}): Promise<ResolvedDapitalBroll | null> {
  const companyId = params.companyId ?? "dapital";
  const library = await loadLibrary(companyId);
  const intel = await loadClipIntel();
  const manifestPaths = manifestsBySlotFor(companyId)[params.slot];
  const eligibleCandidates = library
      .filter((clip) => manifestPaths.includes(clip.sourceManifest))
      .filter((clip) => isEligibleForSlot(clip, params.slot))
      .map((clip) => ({
        clip,
        score:
          scoreClip(clip, params.slot, params.segment) +
          scoreClipIntelBoost(intel.get(clip.clipId), params.slot, sourceText(params.segment)),
      }))
      .sort((left, right) => right.score - left.score || left.clip.clipId.localeCompare(right.clip.clipId));
  const candidates = rotateNearTopCandidates(
    restrictCandidatesToRequiredClipIds(eligibleCandidates, params.requiredClipIds),
    (candidate) => candidate.score,
    params.varietySeed ? `${params.varietySeed}:${params.slot}:${params.segment.lineNumber}` : undefined,
  );
  let reusableRequired: ResolvedDapitalBroll | null = null;

  for (const { clip } of candidates) {
    if (
      params.minClaimKeywordOverlap !== undefined &&
      claimKeywordOverlap(clip, params.segment) < params.minClaimKeywordOverlap
    ) {
      continue;
    }
    const cached = await cacheClip(clip);
    const resolved: ResolvedDapitalBroll = {
      ...cached,
      source: "manual",
      sourceDurationSec: clip.durationSec,
      title: `${clip.clipId} (${params.slot})`,
      query: [
        "dapital-approved-library",
        params.slot,
        clip.hookEligible ? "hook_eligible" : "",
        clip.selectionPriority ?? "",
        clip.summary ?? "",
      ].filter(Boolean).join(" | "),
      attributionUrl: clip.sourceUrl,
      attributionSource: clip.creatorHandle,
      libraryClipId: clip.clipId,
      sourceManifest: clip.sourceManifest,
      rightsStatus: clip.rightsStatus,
      allowedUse: clip.allowedUse,
      qaStatus: clip.qaStatus,
      approvalBasis: clip.approvalBasis,
      librarySlotTypes: clip.slotTypes,
    };
    if (params.usedBrollUrls?.has(cached.url)) {
      // Legacy selection continues to avoid repeats. A signed contract may
      // explicitly authorize the same safe clip on more than one line (most
      // commonly when product/proof/CTA share a small official pool). Prefer
      // every unused required option first, then reuse only if the required
      // pool is exhausted instead of leaving the later line blank.
      if (params.requiredClipIds !== undefined && !reusableRequired) {
        reusableRequired = resolved;
      }
      continue;
    }
    return resolved;
  }
  return reusableRequired;
}
