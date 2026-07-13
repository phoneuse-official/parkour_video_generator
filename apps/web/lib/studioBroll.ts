import "server-only";

import { access, copyFile, mkdir, readFile, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

import { claudeText } from "@/lib/_node/anthropicClient";
import {
  generateImageWithOpenAI,
  generateImageWithOpenAIReferences,
  type ImageReferenceInput,
} from "@/lib/openai";
import { searchBraveImages } from "@/lib/brave";
import {
  cacheToDisk,
  fetchMedia,
  fetchPublicText,
  mimeTypeToExtension,
} from "@/lib/_node/mediaDownload";
import { GENERATED_BROLL_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import { isRasterImageMimeType, validateLocalImageFile } from "@/lib/localImageDecode";
import { searchGiphyGifs } from "@/lib/giphy";
import { searchKlipyGifs } from "@/lib/klipy";
import { parseScript } from "@/lib/parseScript";
import { searchSerpApiImages } from "@/lib/serpapi";
import { loadBrandPlaybook } from "@/lib/brandPlaybook";
import { cacheDapitalLibraryClipUrl } from "@/lib/dapitalBrollLibrary";
import { searchBrollLibrary } from "@/lib/twelveLabsBrollSearch";
import type { CompanyId } from "@/config/brand";
import type { BrollMediaType, ScriptMode } from "@/lib/types";
import type {
  StudioBrollCandidate,
  StudioBrollCandidateType,
  StudioVisualSlot,
} from "@/lib/studioBrollTypes";

type CandidateSearchMode = "proof" | "meme" | "hook_graphic" | "ai_image" | "ai_video";
type CandidateSearchOptions = {
  fastPrefill?: boolean;
  companyId?: CompanyId;
};
type StudioBrollPlanSource = "claude" | "rules";
type LlmTimingHint = StudioVisualSlot["timingHint"];
type LlmPreferredType = StudioBrollCandidateType;

type LlmSlotPlan = {
  lineNumber?: number;
  intent?: string;
  timingHint?: string;
  preferredTypes?: string[];
  query?: string;
};

type LlmBrollPlanResponse = {
  slots?: LlmSlotPlan[];
};

export type StudioProofSearchCandidateInput = {
  title: string;
  pageUrl: string;
  source: string;
};

const REACTION_MANIFEST_PATH = path.join(process.cwd(), "public", "assets", "reactions", "manifest.json");
const REACTION_ASSET_DIR = path.join(process.cwd(), "public", "assets", "reactions");
const DEFAULT_SPEED_MEME_SELECTED_SSD_DIR = "/Volumes/Mac SSD/ParkourForge/broll/speed-meme-selected";
const SPEED_MEME_SELECTED_PUBLIC_DIR = path.join(REACTION_ASSET_DIR, "speed-meme-selected");
const USER_BROLL_MANIFEST_PATH = path.join(process.cwd(), "public", "assets", "user-broll", "manifest.json");
const USER_BROLL_ASSET_DIR = path.join(process.cwd(), "public", "assets", "user-broll");
const BRAND_REFERENCE_ASSET_DIR = path.join(process.cwd(), "public", "assets", "brand-reference");
const SAFE_GENERATED_KEY = /^[a-zA-Z0-9._-]+$/;
const STUDIO_BROLL_PLANNER_TIMEOUT_MS = Number(process.env.STUDIO_BROLL_PLANNER_TIMEOUT_MS ?? 2500);
const PROJECTX_API_BASE =
  process.env.PROJECTX_API_BASE?.trim() ||
  process.env.NEXT_PUBLIC_PROJECTX_API_BASE?.trim() ||
  process.env.NEXT_PUBLIC_STUDIO_WORKER_BASE?.trim() ||
  "http://localhost:8790";

function hashValue(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function compact(value: string, maxLength = 120): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 3).trimEnd()}...` : trimmed;
}

function parseJsonObject<T>(text: string): T | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end < start) {
    return null;
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

function keywordQuery(text: string): string {
  return compact(
    text
      .replace(/\b(Peter|Stewie)\s*:/gi, "")
      .replace(/[^\w\s$%.-]+/g, " ")
      .replace(/\s+/g, " "),
    100,
  );
}

export function hasProofEvidenceSignal(text: string): boolean {
  return /\b(github|linkedin|reddit|x\.com|website|post|repo|tool|dashboard|job board|official|source|report|study|data|salary|revenue|compensation|pricing|price|chart|graph|survey|\$|percent|%)\b/i.test(text);
}

function hasCtaSignal(text: string): boolean {
  return /\b(comment|dm|discount|link|below|coupon|promo|try|download|sign up|before your next|next live round|next coding round)\b|(?:discount|promo)\s+code|code\s+below|interviewpeter/i.test(text);
}

function timingHint(text: string, index: number): StudioVisualSlot["timingHint"] {
  if (index === 0) return "opening";
  if (hasCtaSignal(text)) return "cta";
  if (/\b(wait|what|bro|panic|freeze|cooked|shocked|confused|red flag|ghosted|rejected)\b/i.test(text)) return "meme";
  if (/\b(github|linkedin|reddit|x\.com|website|post|repo|tool|dashboard|leetcode|job board|official|source)\b/i.test(text)) return "proof";
  return "explain";
}

function preferredTypesForHint(hint: StudioVisualSlot["timingHint"], text: string): StudioBrollCandidateType[] {
  if (hint === "opening") {
    return ["hook_graphic", "meme"];
  }
  if (hint === "proof") return ["proof", "web_screenshot", "uploaded", "ai_image"];
  if (hint === "meme" || hint === "reaction") return ["meme", "ai_image"];
  if (hint === "cta") return ["ai_image", "meme"];
  if (/\b(video|motion|walkthrough|scroll|demo)\b/i.test(text)) return ["ai_video", "ai_image", "meme"];
  if (hasProofEvidenceSignal(text)) {
    return ["proof", "ai_image", "meme"];
  }
  return ["ai_image", "meme"];
}

export function planStudioVisualSlots(
  script: string,
  options: { scriptMode?: ScriptMode } = {},
): StudioVisualSlot[] {
  const segments = parseScript(script);
  return segments.map((segment, index) => {
    const hint = timingHint(segment.text, index);
    return {
      id: `slot-${segment.id}`,
      lineNumber: segment.lineNumber,
      scriptMode: options.scriptMode,
      speaker: segment.manualSpeaker ?? (index % 2 === 0 ? "stewie" : "peter"),
      scriptText: segment.text,
      intent: hint === "proof"
        ? "Show real source evidence or a concrete page connected to this claim."
        : hint === "meme"
          ? "Add a fast emotional meme beat that matches the reaction."
          : hint === "opening"
            ? "Open with a concrete high-retention visual."
            : "Support the spoken line with a concrete visual.",
      timingHint: hint,
      preferredTypes: preferredTypesForHint(hint, segment.text),
      query: keywordQuery(segment.text),
      confirmed: false,
      candidates: [],
    };
  });
}

function normalizeTimingHint(value: unknown, fallback: LlmTimingHint): LlmTimingHint {
  return value === "opening" ||
    value === "proof" ||
    value === "meme" ||
    value === "explain" ||
    value === "reaction" ||
    value === "cta"
    ? value
    : fallback;
}

function normalizePreferredTypes(value: unknown, fallback: StudioBrollCandidateType[]): StudioBrollCandidateType[] {
  if (!Array.isArray(value)) {
    return fallback;
  }
  const allowed = new Set<LlmPreferredType>([
    "proof",
    "meme",
    "hook_graphic",
    "ai_image",
    "ai_video",
    "web_screenshot",
    "uploaded",
  ]);
  const normalized = value.filter((item): item is LlmPreferredType =>
    typeof item === "string" && allowed.has(item as LlmPreferredType),
  );
  return normalized.length > 0 ? Array.from(new Set(normalized)).slice(0, 4) : fallback;
}

function mergeLlmPlanWithRuleSlots(
  ruleSlots: StudioVisualSlot[],
  response: LlmBrollPlanResponse | null,
): StudioVisualSlot[] | null {
  if (!response?.slots || response.slots.length === 0) {
    return null;
  }
  const byLine = new Map(
    response.slots
      .filter((slot) => typeof slot.lineNumber === "number")
      .map((slot) => [slot.lineNumber!, slot]),
  );
  let appliedCount = 0;

  const merged = ruleSlots.map((slot) => {
    const planned = byLine.get(slot.lineNumber);
    if (!planned) {
      return slot;
    }
    appliedCount++;
    const timing = normalizeTimingHint(planned.timingHint, slot.timingHint);
    const preferredTypes = timing === "opening"
      ? ["hook_graphic", "meme"] satisfies StudioBrollCandidateType[]
      : normalizePreferredTypes(planned.preferredTypes, preferredTypesForHint(timing, slot.scriptText));
    return {
      ...slot,
      intent: typeof planned.intent === "string" && planned.intent.trim()
        ? compact(planned.intent, 180)
        : slot.intent,
      timingHint: timing,
      preferredTypes,
      query: typeof planned.query === "string" && planned.query.trim()
        ? compact(planned.query, 100)
        : slot.query,
    };
  });

  return appliedCount > 0 ? merged : null;
}

async function planStudioVisualSlotsWithClaude(script: string, ruleSlots: StudioVisualSlot[]): Promise<StudioVisualSlot[] | null> {
  if (!process.env.ANTHROPIC_API_KEY || ruleSlots.length === 0) {
    return null;
  }

  const prompt = [
    "You are a short-form video B-roll director for Minecraft parkour commentary videos.",
    "Plan concrete B-roll for each spoken line. The video already has captions, so do not plan text cards as the main visual.",
    "Prefer proof/screenshots for concrete claims, real tools, URLs, repos, job boards, posts, products, or source evidence.",
    "Prefer meme/reaction clips for Peter disbelief, panic, confusion, or punchline beats.",
    "For opening hooks, use only hook_graphic or a clearly marked speed meme. Never use proof screenshots or ordinary reaction memes for the opening hook.",
    `Script mode: ${ruleSlots[0]?.scriptMode ?? "soft_ad_short"}. Use the mode to choose B-roll density and proof/reaction/product/CTA balance.`,
    "Prefer AI image/video only when no real proof or meme source would be more credible.",
    "Keep every query visual and searchable. Include named tools, platforms, companies, or objects when present.",
    "Return JSON only with key slots. Each slot must include lineNumber, intent, timingHint, preferredTypes, query.",
    "timingHint must be one of: opening, proof, meme, explain, reaction, cta.",
    "preferredTypes items must be from: proof, web_screenshot, uploaded, meme, hook_graphic, ai_image, ai_video.",
    "Script lines:",
    JSON.stringify(
      ruleSlots.map((slot) => ({
        lineNumber: slot.lineNumber,
        speaker: slot.speaker,
        text: slot.scriptText,
        scriptMode: slot.scriptMode,
        ruleTimingHint: slot.timingHint,
        ruleQuery: slot.query,
      })),
      null,
      2,
    ),
  ].join("\n\n");

  const text = await claudeText({
    prompt,
    system: "You are a precise B-roll director. Return valid JSON only.",
    maxTokens: Math.min(3600, Math.max(1400, ruleSlots.length * 260)),
    temperature: 0.35,
    timeoutMs: Number.isFinite(STUDIO_BROLL_PLANNER_TIMEOUT_MS)
      ? Math.max(1000, STUDIO_BROLL_PLANNER_TIMEOUT_MS)
      : 2500,
  });
  return mergeLlmPlanWithRuleSlots(ruleSlots, parseJsonObject<LlmBrollPlanResponse>(text));
}

export async function planStudioVisualSlotsDirected(
  script: string,
  options: { scriptMode?: ScriptMode } = {},
): Promise<{
  slots: StudioVisualSlot[];
  source: StudioBrollPlanSource;
}> {
  const ruleSlots = planStudioVisualSlots(script, options);
  try {
    const claudeSlots = await planStudioVisualSlotsWithClaude(script, ruleSlots);
    if (claudeSlots) {
      return { slots: claudeSlots, source: "claude" };
    }
  } catch (error) {
    console.warn(
      "[studioBroll] Claude B-roll planner failed; using rule planner:",
      error instanceof Error ? error.message : String(error),
    );
  }
  return { slots: ruleSlots, source: "rules" };
}

async function cacheRemoteCandidate(params: {
  url: string;
  key: string;
  maxBytes?: number;
}): Promise<{ url: string; mimeType: string } | null> {
  const media = await fetchMedia(params.url, {
    maxBytes: params.maxBytes ?? 8_000_000,
    accept: "image/*,video/mp4,*/*;q=0.8",
  }).catch(() => null);
  if (!media) return null;
  const extension = mimeTypeToExtension(media.mimeType);
  if (!extension || !SAFE_GENERATED_KEY.test(`${hashValue(params.key)}${extension}`)) {
    return null;
  }
  const filename = `${hashValue(params.key)}${extension}`;
  await cacheToDisk({
    bytes: media.bytes,
    dir: GENERATED_BROLL_DIR,
    filename,
  });
  if (isRasterImageMimeType(media.mimeType)) {
    const filePath = path.join(GENERATED_BROLL_DIR, filename);
    const decodeOk = await validateLocalImageFile(filePath);
    if (decodeOk === false) {
      await unlink(filePath).catch(() => undefined);
      return null;
    }
  }
  return {
    url: generatedAssetUrl("broll", filename),
    mimeType: media.mimeType,
  };
}

function mediaTypeFromMime(mimeType: string): BrollMediaType {
  if (mimeType === "video/mp4") return "video";
  if (mimeType === "image/gif") return "gif";
  return "image";
}

const PROOF_STOP_WORDS = new Set([
  "actual",
  "before",
  "below",
  "candidate",
  "candidates",
  "claim",
  "claims",
  "from",
  "image",
  "official",
  "page",
  "proof",
  "receipt",
  "screenshot",
  "source",
  "that",
  "this",
  "with",
]);
const PROOF_GENERIC_SOURCE_RE = /\b(alamy|canva|depositphotos|dreamstime|freepik|getty|istock|pexels|pixabay|pngtree|shutterstock|stock|stockphoto|unsplash|vecteezy)\b/i;
const PROOF_IRRELEVANT_RE = /\b(coin|numismatic|ruble|rouble|currency symbol|clipart|emoji|icon pack|wallpaper)\b/i;

function proofTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !PROOF_STOP_WORDS.has(token));
}

function hostTokens(url: string): string[] {
  try {
    return proofTokens(new URL(url).hostname.replace(/^www\./, "").replace(/\./g, " "));
  } catch {
    return proofTokens(url.replace(/\./g, " "));
  }
}

export function scoreStudioProofCandidate(
  query: string,
  candidate: StudioProofSearchCandidateInput,
): number {
  const queryTokens = Array.from(new Set(proofTokens(query)));
  if (queryTokens.length === 0) {
    return 60;
  }

  const haystack = `${candidate.title} ${candidate.source} ${candidate.pageUrl}`;
  const candidateTokens = new Set([
    ...proofTokens(haystack),
    ...hostTokens(candidate.pageUrl),
  ]);
  const overlap = queryTokens.filter((token) => candidateTokens.has(token));
  const coverage = overlap.length / queryTokens.length;
  let score = 46 + overlap.length * 11 + Math.round(coverage * 18);

  const normalizedHaystack = haystack.toLowerCase();
  const longQueryTokens = queryTokens.filter((token) => token.length >= 5);
  if (longQueryTokens.length > 0 && longQueryTokens.some((token) => normalizedHaystack.includes(token))) {
    score += 6;
  }
  if (/\b(github|linkedin|reddit|anthropic|openai|google|microsoft|meta|leetcode)\b/i.test(query) &&
    /\b(github|linkedin|reddit|anthropic|openai|google|microsoft|meta|leetcode)\b/i.test(haystack)) {
    score += 8;
  }
  if (PROOF_GENERIC_SOURCE_RE.test(haystack)) {
    score -= 18;
  }
  if (PROOF_IRRELEVANT_RE.test(haystack) && overlap.length <= 1) {
    score -= 24;
  }

  return Math.max(0, Math.min(96, score));
}

type UserBrollManifest = {
  assets?: Array<{
    file?: string;
    title?: string;
    triggers?: string[];
    avoid?: string[];
    priority?: number;
    source?: string;
    sourceUrl?: string;
    autoUse?: boolean;
  }>;
};

function phraseMatchesSource(phrase: string, source: string): boolean {
  const normalizedPhrase = phrase.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const normalizedSource = source.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!normalizedPhrase) return false;
  if (normalizedSource.includes(normalizedPhrase)) return true;
  const phraseTokens = proofTokens(normalizedPhrase);
  if (phraseTokens.length === 0) return false;
  const sourceTokens = new Set(proofTokens(normalizedSource));
  const hits = phraseTokens.filter((token) => sourceTokens.has(token)).length;
  return hits >= Math.min(2, phraseTokens.length);
}

async function localProofSourceCandidates(query: string): Promise<StudioBrollCandidate[]> {
  let manifest: UserBrollManifest = {};
  try {
    manifest = JSON.parse(await readFile(USER_BROLL_MANIFEST_PATH, "utf8")) as UserBrollManifest;
  } catch {
    return [];
  }

  const normalizedQuery = query.toLowerCase();
  const candidates: StudioBrollCandidate[] = [];
  for (const [index, asset] of (manifest.assets ?? []).entries()) {
    if (asset.autoUse === false || asset.source !== "public source screenshot") continue;
    const file = asset.file?.replace(/^\/+/, "").replace(/^assets\/user-broll\//, "").replace(/^user-broll\//, "");
    if (!file || file.includes("..") || path.isAbsolute(file) || /\.svg(?:$|[?#])/i.test(file)) continue;
    if (asset.avoid?.some((avoid) => phraseMatchesSource(avoid, normalizedQuery))) continue;
    const triggers = asset.triggers ?? [];
    const triggerHits = triggers.filter((trigger) => phraseMatchesSource(trigger, normalizedQuery)).length;
    const proofScore = scoreStudioProofCandidate(query, {
      title: asset.title ?? file,
      pageUrl: asset.sourceUrl ?? file,
      source: `${asset.source ?? ""} ${triggers.join(" ")}`,
    });
    const priorityBoost = typeof asset.priority === "number" ? Math.max(0, Math.min(8, Math.round((asset.priority - 80) / 3))) : 0;
    const relevanceScore = Math.max(proofScore, 42 + triggerHits * 18 + priorityBoost);
    if (triggerHits === 0 && relevanceScore < 68) continue;
    if (!(await access(path.join(USER_BROLL_ASSET_DIR, file)).then(() => true).catch(() => false))) continue;

    const mediaType: BrollMediaType = file.toLowerCase().endsWith(".gif")
      ? "gif"
      : file.toLowerCase().endsWith(".mp4")
        ? "video"
        : "image";
    candidates.push({
      id: `local-proof-${index}-${hashValue(file).slice(0, 8)}`,
      type: "proof",
      title: asset.title ?? "Local source proof",
      url: `/assets/user-broll/${file}`,
      thumbnailUrl: `/assets/user-broll/${file}`,
      sourceUrl: asset.sourceUrl,
      evidenceText: `${asset.title ?? ""} ${triggers.join(" ")}`.trim(),
      relevanceScore: Math.min(96, relevanceScore),
      freshnessScore: 68,
      aiGenerated: false,
      provider: "proof",
      mediaType,
      attributionSource: asset.source,
    });
  }
  return candidates.sort((left, right) => right.relevanceScore - left.relevanceScore).slice(0, 6);
}

function sourceHost(sourceUrl?: string): string {
  if (!sourceUrl) {
    return "source";
  }
  try {
    return new URL(sourceUrl).hostname.replace(/^www\./, "");
  } catch {
    return "source";
  }
}

export function extractSourcePreviewImageUrl(html: string, pageUrl: string): string | null {
  const metaTagRe = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaTagRe.exec(html)) !== null) {
    const tag = match[0];
    const property = /\b(?:property|name)=["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    if (
      property !== "og:image" &&
      property !== "og:image:url" &&
      property !== "twitter:image" &&
      property !== "twitter:image:src"
    ) {
      continue;
    }
    const content = /\bcontent=["']([^"']+)["']/i.exec(tag)?.[1]?.trim();
    if (!content) {
      continue;
    }
    try {
      const resolved = new URL(content, pageUrl);
      return resolved.protocol === "https:" || resolved.protocol === "http:" ? resolved.toString() : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function sourcePreviewImageCandidate(query: string, sourceUrl?: string): Promise<StudioBrollCandidate | null> {
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) {
    return null;
  }
  const html = await fetchPublicText(sourceUrl, {
    maxBytes: 650_000,
    timeoutMs: 8_000,
  });
  if (!html) {
    return null;
  }
  const previewImageUrl = extractSourcePreviewImageUrl(html, sourceUrl);
  if (!previewImageUrl) {
    return null;
  }
  const cached = await cacheRemoteCandidate({
    url: previewImageUrl,
    key: `source-preview:${sourceUrl}:${previewImageUrl}`,
  });
  if (!cached) {
    return null;
  }
  const host = sourceHost(sourceUrl);
  return {
    id: `proof-source-preview-${hashValue(`${sourceUrl}:${previewImageUrl}`).slice(0, 10)}`,
    type: "proof",
    title: `Source preview image: ${host}`,
    url: cached.url,
    thumbnailUrl: cached.url,
    sourceUrl,
    evidenceText: `${query} ${host} source preview image`,
    relevanceScore: 89,
    freshnessScore: 70,
    aiGenerated: false,
    provider: "proof",
    mediaType: mediaTypeFromMime(cached.mimeType),
    attributionSource: host,
  };
}

async function searchProofCandidates(query: string, sourceUrl?: string, options: CandidateSearchOptions = {}): Promise<StudioBrollCandidate[]> {
  const searchQuery = `${query} screenshot proof source`.trim();
  const localProofs = await localProofSourceCandidates(query).catch(() => []);
  const results: StudioBrollCandidate[] = [...localProofs];

  if (options.fastPrefill) {
    return results.slice(0, 6);
  }

  const sourcePreview = await sourcePreviewImageCandidate(query, sourceUrl).catch(() => null);
  if (sourcePreview) {
    results.push(sourcePreview);
  }

  const candidates = [
    ...(await searchSerpApiImages(searchQuery, 5).catch(() => [])),
    ...(await searchBraveImages(searchQuery, 5).catch(() => [])),
  ];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (seen.has(candidate.imageUrl)) continue;
    seen.add(candidate.imageUrl);
    const relevanceScore = scoreStudioProofCandidate(query, candidate);
    if (relevanceScore < 58) {
      continue;
    }
    const cached = await cacheRemoteCandidate({
      url: candidate.imageUrl,
      key: `proof:${candidate.imageUrl}`,
    });
    if (!cached) continue;
    results.push({
      id: `proof-${hashValue(candidate.imageUrl).slice(0, 10)}`,
      type: "proof",
      title: compact(candidate.title || candidate.source || "Proof visual", 72),
      url: cached.url,
      thumbnailUrl: cached.url,
      sourceUrl: candidate.pageUrl || sourceUrl,
      evidenceText: candidate.source,
      relevanceScore,
      freshnessScore: 60,
      aiGenerated: false,
      provider: candidate.id.startsWith("serp") ? "google" : "brave",
      mediaType: mediaTypeFromMime(cached.mimeType),
      attributionSource: candidate.source,
    });
    if (results.length >= 6) break;
  }

  return results.sort((left, right) => right.relevanceScore - left.relevanceScore);
}

type LocalReactionManifest = {
  assets?: Array<{
    file?: string;
    category?: string;
    title?: string;
    tags?: string[];
    source?: string;
    sourceUrl?: string;
    priority?: number;
    autoUse?: boolean;
  }>;
};

const MEME_STOP_WORDS = new Set([
  "fast",
  "meme",
  "reaction",
  "speed",
  "viral",
]);

function memeQueryTerms(query: string): string[] {
  const normalized = query.toLowerCase();
  const terms = normalized
    .split(/[^a-z0-9$%]+/)
    .filter((term) => term.length >= 3 && !MEME_STOP_WORDS.has(term));

  const hasMoneyIntent = /\b(\$|dollar|dollars|money|cash|salary|salaries|pay|paid|payout|compensation|bonus|offer|million|thousand|hundreds)\b/i.test(query);
  const hasDataIntent = /\b(percent|%|data|chart|graph|down|up|hiring|jobs|revenue|growth|gap)\b/i.test(query);
  const hasCodeIntent = /\b(panic|crash|error|debug|coding|leetcode|keyboard|typing|deadline)\b/i.test(query);

  if (hasMoneyIntent) {
    terms.push("money", "cash", "salary", "pay", "paid", "dollar");
  }
  if (hasDataIntent) {
    terms.push("data", "chart", "percent", "graph");
  }
  if (!hasMoneyIntent && !hasDataIntent && /\b(wait|what|confused|huh|both|same|question)\b/i.test(query)) {
    terms.push("confused", "what", "question");
  }
  if (hasCodeIntent) {
    terms.push("panic", "coding", "typing", "keyboard");
  }
  if (/\b(trap|patterns?|backup|preparation|structure|plan|checklist|practice|interview|round|call)\b/i.test(query)) {
    terms.push("thinking", "coding", "typing", "panic", "proof", "receipt");
  }
  if (/\b(proof|receipt|source|evidence|official|report|leak|exposed)\b/i.test(query)) {
    terms.push("proof", "receipt", "source", "evidence");
  }

  return Array.from(new Set(terms));
}

function memeTermHitCount(params: {
  query: string;
  title: string;
  category: string;
  tags: string[];
  source?: string;
}): number {
  const terms = memeQueryTerms(params.query);
  const haystack = `${params.title} ${params.category} ${params.tags.join(" ")} ${params.source ?? ""}`.toLowerCase();
  return terms.filter((term) => haystack.includes(term)).length;
}

function scoreLocalMemeCandidate(params: {
  query: string;
  title: string;
  category: string;
  tags: string[];
  source?: string;
  priority?: number;
  autoUse?: boolean;
}): number {
  const directHits = memeTermHitCount(params);
  const priorityBoost = typeof params.priority === "number"
    ? Math.max(0, Math.min(12, Math.round((params.priority - 80) / 2)))
    : 0;
  const projectBoost = /\bproject-owned\b/i.test(params.source ?? "") ? 4 : 0;
  const base = params.autoUse === false ? 24 : 44;
  const score = base + priorityBoost + projectBoost + directHits * 14;
  return Math.max(12, Math.min(95, score));
}

async function localMemeCandidates(
  query: string,
  options: { autoOnly?: boolean } = {},
): Promise<StudioBrollCandidate[]> {
  let manifest: LocalReactionManifest = {};
  try {
    manifest = JSON.parse(await readFile(REACTION_MANIFEST_PATH, "utf8")) as LocalReactionManifest;
  } catch {
    return [];
  }
  const candidates: StudioBrollCandidate[] = [];
  for (const [index, asset] of (manifest.assets ?? []).entries()) {
    if (options.autoOnly && asset.autoUse === false) {
      continue;
    }
    const file = asset.file?.replace(/^\/+/, "").replace(/^assets\/reactions\//, "").replace(/^reactions\//, "");
    if (!file || file.includes("..") || path.isAbsolute(file)) {
      continue;
    }
    if (/\.svg$/i.test(file)) {
      continue;
    }
    if (!(await access(path.join(REACTION_ASSET_DIR, file)).then(() => true).catch(() => false))) {
      continue;
    }
    const tags = asset.tags ?? [];
    const category = asset.category ?? "";
    const title = asset.title ?? category ?? "Local meme";
    const score = scoreLocalMemeCandidate({
      query,
      title,
      category,
      tags,
      source: asset.source,
      priority: asset.priority,
      autoUse: asset.autoUse,
    });
    const mediaType: BrollMediaType = file.toLowerCase().endsWith(".gif")
      ? "gif"
      : file.toLowerCase().endsWith(".mp4")
        ? "video"
        : "image";
    candidates.push({
      id: `local-meme-${index}-${hashValue(file).slice(0, 8)}`,
      type: "meme",
      title,
      url: `/assets/reactions/${file}`,
      thumbnailUrl: `/assets/reactions/${file}`,
      sourceUrl: asset.sourceUrl,
      relevanceScore: Math.min(95, score),
      memeScore: Math.min(95, score + 8),
      aiGenerated: false,
      provider: "manual",
      mediaType,
      evidenceText: `${category} ${tags.join(" ")}`.trim(),
      attributionSource: asset.source,
    });
  }
  return candidates
    .sort((left, right) => right.relevanceScore - left.relevanceScore)
    .slice(0, 8);
}

function selectedSpeedMemeMediaType(file: string): BrollMediaType {
  const lower = file.toLowerCase();
  if (lower.endsWith(".gif")) return "gif";
  if (lower.endsWith(".mp4") || lower.endsWith(".webm") || lower.endsWith(".mov")) return "video";
  return "image";
}

function shouldPreferSelectedHookMeme(query: string): boolean {
  const bucket = Number.parseInt(hashValue(`hook-meme-share:${query}`).slice(0, 8), 16) % 100;
  return bucket >= 80;
}

async function selectedSpeedMemeCandidates(query = "", options: { promote?: boolean } = {}): Promise<StudioBrollCandidate[]> {
  const sourceDir = process.env.SPEED_MEME_SELECTED_DIR || DEFAULT_SPEED_MEME_SELECTED_SSD_DIR;
  const sourceFiles = await readdir(sourceDir).catch(() => []);
  if (sourceFiles.length === 0) {
    return [];
  }
  await mkdir(SPEED_MEME_SELECTED_PUBLIC_DIR, { recursive: true }).catch(() => undefined);

  const candidates: StudioBrollCandidate[] = [];
  for (const file of sourceFiles.sort()) {
    if (file.startsWith(".") || file.includes("..") || path.isAbsolute(file)) continue;
    if (!/\.(?:gif|mp4|webm|mov|png|jpe?g)$/i.test(file)) continue;
    const sourcePath = path.join(sourceDir, file);
    const sourceStat = await stat(sourcePath).catch(() => null);
    if (!sourceStat?.isFile() || sourceStat.size < 10_000 || sourceStat.size > 20_000_000) continue;

    const publicPath = path.join(SPEED_MEME_SELECTED_PUBLIC_DIR, file);
    const publicStat = await stat(publicPath).catch(() => null);
    if (!publicStat || publicStat.size !== sourceStat.size || publicStat.mtimeMs < sourceStat.mtimeMs) {
      await copyFile(sourcePath, publicPath).catch(() => undefined);
    }
    if (!(await access(publicPath).then(() => true).catch(() => false))) continue;

    const title = file
      .replace(/\.[^.]+$/, "")
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "selected hook meme";
    const promoted = options.promote === true;
    candidates.push({
      id: `selected-speed-meme-${hashValue(`${file}:${sourceStat.size}`).slice(0, 10)}`,
      type: "meme",
      title: `Hook meme: ${compact(title, 56)}`,
      url: `/assets/reactions/speed-meme-selected/${file}`,
      thumbnailUrl: `/assets/reactions/speed-meme-selected/${file}`,
      relevanceScore: promoted ? Math.max(88, 96 - candidates.length) : 58,
      memeScore: promoted ? 95 : 70,
      aiGenerated: false,
      provider: "manual",
      mediaType: selectedSpeedMemeMediaType(file),
      evidenceText: `selected hook meme hook meme pool opening reaction ${query}`,
      attributionSource: "SSD hook meme pool",
      note: promoted ? "Auto-eligible selected speed meme for the 20% hook meme lane." : "Selected speed meme available for manual hook replacement.",
    });
  }
  return candidates.slice(0, 12);
}

async function remoteMemeCandidates(query: string): Promise<StudioBrollCandidate[]> {
  const remote = [
    ...(await searchKlipyGifs(query, 4).catch(() => [])),
    ...(await searchGiphyGifs(query, 4).catch(() => [])),
  ];
  const results: StudioBrollCandidate[] = [];
  for (const item of remote) {
    const media = item as { id: string; title: string; mp4Url: string; gifUrl?: string; source: "klipy" | "giphy" };
    const hitCount = memeTermHitCount({
      query,
      title: media.title || "Remote meme reaction",
      category: media.source,
      tags: [],
      source: media.source,
    });
    const rawScore = scoreLocalMemeCandidate({
      query,
      title: media.title || "Remote meme reaction",
      category: media.source,
      tags: [],
      source: media.source,
      autoUse: true,
    });
    const score = hitCount >= 3 ? rawScore : Math.min(rawScore, 60);
    const cached = await cacheRemoteCandidate({
      url: media.mp4Url,
      key: `meme:${media.source}:${media.id}:${media.mp4Url}`,
      maxBytes: 12_000_000,
    });
    if (!cached) continue;
    results.push({
      id: `meme-${media.source}-${media.id}`,
      type: "meme",
      title: compact(media.title || "Meme reaction", 72),
      url: cached.url,
      thumbnailUrl: cached.url,
      sourceUrl: media.gifUrl ?? media.mp4Url,
      relevanceScore: score,
      memeScore: Math.min(90, score + 8),
      aiGenerated: false,
      provider: media.source,
      mediaType: "video",
      attributionSource: media.source,
    });
  }
  return results;
}

async function searchMemeCandidates(query: string, options: CandidateSearchOptions = {}): Promise<StudioBrollCandidate[]> {
  if (options.fastPrefill) {
    return localMemeCandidates(query, { autoOnly: true });
  }

  const [local, remote] = await Promise.all([
    localMemeCandidates(query),
    remoteMemeCandidates(query),
  ]);
  const seen = new Set<string>();
  return [...local, ...remote].filter((candidate) => {
    if (seen.has(candidate.url)) return false;
    seen.add(candidate.url);
    return true;
  }).slice(0, 10);
}

function isSpeedMemeCandidate(candidate: StudioBrollCandidate): boolean {
  const haystack = [
    candidate.title,
    candidate.evidenceText ?? "",
    candidate.attributionSource ?? "",
    candidate.sourceUrl ?? "",
  ].join(" ");
  return /\b(?:selected\s+hook\s+meme|hook\s+meme\s+pool|speed\s*meme|fast\s+reaction\s+speed\s*meme|speed\s+reaction)\b/i.test(haystack);
}

type HookBrandReferenceConfig = {
  brand: "InterviewCoder" | "Cluely" | "levels.fyi" | "Dapital";
  match: RegExp;
  referenceFiles: string[];
  guidance: string;
};

const HOOK_BRAND_REFERENCE_CONFIGS: HookBrandReferenceConfig[] = [
  {
    brand: "InterviewCoder",
    match: /\b(interview\s*coder|interviewcoder)\b/i,
    referenceFiles: ["interviewcoder/homepage.png"],
    guidance:
      "Use the attached InterviewCoder homepage reference for dark/yellow visual language, product category, layout density, and live coding interview context. Do not copy homepage text, website marketing copy, stealth/detection language, rule-breaking language, or claims from the homepage.",
  },
  {
    brand: "Cluely",
    match: /\bcluely\b/i,
    referenceFiles: ["cluely/homepage.png"],
    guidance:
      "Use the attached Cluely homepage reference for the light blue premium assistant visual language, product category, and live meeting context. Do not copy webpage text or invent product claims.",
  },
  {
    brand: "levels.fyi",
    match: /\b(levels?\.?fyi|levels)\b/i,
    referenceFiles: ["levelsfyi/compensation-page.png"],
    guidance:
      "Use the attached levels.fyi page reference for compensation transparency context, salary-card layout language, and clean data-product feel. Do not copy exact salary numbers unless the hook provides them.",
  },
  {
    brand: "Dapital",
    match: /\b(dapital|trydapital|dapital\.xyz)\b/i,
    referenceFiles: ["dapital/homepage.png"],
    guidance:
      "Use the attached Dapital reference for social trading, global feed, and premium fintech visual language. Do not copy webpage text, invent trading performance, fabricate PnL, generate broker UI, or imply guaranteed returns.",
  },
];

function hookBrandReferenceConfig(query: string, companyId?: CompanyId): HookBrandReferenceConfig | null {
  if (companyId === "interviewcoder") {
    return HOOK_BRAND_REFERENCE_CONFIGS.find((config) => config.brand === "InterviewCoder") ?? null;
  }
  if (companyId === "cluely") {
    return HOOK_BRAND_REFERENCE_CONFIGS.find((config) => config.brand === "Cluely") ?? null;
  }
  if (companyId === "levelsfyi") {
    return HOOK_BRAND_REFERENCE_CONFIGS.find((config) => config.brand === "levels.fyi") ?? null;
  }
  if (companyId === "dapital") {
    return HOOK_BRAND_REFERENCE_CONFIGS.find((config) => config.brand === "Dapital") ?? null;
  }
  return HOOK_BRAND_REFERENCE_CONFIGS.find((config) => config.match.test(query)) ?? null;
}

export function hookBrandReferenceAssetPaths(query: string, companyId?: CompanyId): string[] {
  const config = hookBrandReferenceConfig(query, companyId);
  if (!config) return [];
  return config.referenceFiles.map((file) => path.join(BRAND_REFERENCE_ASSET_DIR, file));
}

function mimeTypeForReferencePath(filePath: string): string {
  if (/\.jpe?g$/i.test(filePath)) return "image/jpeg";
  if (/\.webp$/i.test(filePath)) return "image/webp";
  return "image/png";
}

async function hookBrandReferenceImages(query: string, companyId?: CompanyId): Promise<{
  brand: HookBrandReferenceConfig["brand"];
  guidance: string;
  images: ImageReferenceInput[];
} | null> {
  const config = hookBrandReferenceConfig(query, companyId);
  if (!config) return null;

  const images: ImageReferenceInput[] = [];
  for (const filePath of hookBrandReferenceAssetPaths(query, companyId)) {
    try {
      await access(filePath);
      images.push({
        bytes: await readFile(filePath),
        mimeType: mimeTypeForReferencePath(filePath),
        filename: path.basename(filePath),
      });
    } catch {
    }
  }

  return images.length > 0
    ? { brand: config.brand, guidance: config.guidance, images }
    : null;
}

export function hookGraphicPrompt(query: string, companyId?: string): string {
  const brandRules = hookBrandVisualRules(query, companyId);
  const visualBrief = hookGraphicVisualBrief(query, companyId);
  return [
    "Create a horizontal 16:9 viral tech/business YouTube-thumbnail style hook graphic for the opening beat of a vertical commentary video.",
    "The video renderer will place or crop this wide image inside a vertical short, so keep the main subject centered with safe margins on every side.",
    "Reference style: high-budget YouTube evidence collage, dramatic thumbnail, business-news shock visual, not a generic stock photo.",
    "Composition: one huge visual claim, one concrete proof object, and one emotional focal subject. Use bold scale contrast, cinematic lighting, dark premium background, saturated accent colors, and sharp foreground depth.",
    "Use big readable headline typography or a giant number when it materially strengthens the hook. Keep text short, 3 to 7 words, derived from the hook line, with safe margins and no tiny paragraphs.",
    "Build the image from concrete evidence-like elements: public document pages, salary tables, charts, laptops, AI chat phone, server racks, money stacks, puppet strings, warning stamps, arrows, or dramatic portraits when relevant.",
    "If the hook mentions a known company, product, public institution, money amount, percentage, or ranking, make that the visual anchor instead of a generic person at a desk.",
    "Never invent fake brand logos, fake branded company buildings, fake leaked documents, fake placement reports, fake scandal stamps, or negative claims about the featured product.",
    "Avoid boring single-person laptop scenes, podcast rooms, blank offices, flat UI mockups, SVG-style illustrations, simple cards, pastel vector art, and generic stock-photo anxiety.",
    "Do not invent dense small text, fake paragraphs, or unreadable tables. Prefer large headline words, one clear number, icon-like proof marks, and visually legible evidence panels.",
    "Do not imitate copyrighted characters or a specific private person's likeness.",
    "If brand reference images are attached, use them only for visual language, product context, colors, and layout cues; do not copy their text, fabricate official claims, or make a screenshot collage.",
    brandRules,
    `Visual brief to create: ${compact(visualBrief, 260)}`,
  ].join(" ");
}

function hookGraphicVisualBrief(query: string, companyId?: string): string {
  // Playbook companies carry their visual brief as data; the hardcoded
  // branches below stay as the fallback for legacy companies and the
  // keyword-sniffing paths where companyId is undefined.
  const playbook = companyId ? loadBrandPlaybook(companyId) : null;
  if (playbook) {
    return [
      playbook.hooks.visualBrief,
      `Original hook context, not visible text: ${compact(query, 120)}`,
    ].join(" ");
  }
  if (companyId === "interviewcoder" || /\b(interview\s*coder|interviewcoder)\b/i.test(query)) {
    return [
      "Upper-funnel InterviewCoder hook, not a direct product ad.",
      "Live coding interview panic and survival is one valid visual lane when the hook is about interviews.",
      "Make the image about interview/job-market news, candidate pressure, live coding panic, recruiter screens, LeetCode culture, or AI hiring shifts depending on the hook.",
      "If the line is a broad career/news hook, show the concrete news/pain object first, then subtle live-coding pressure cues.",
      "Visible headline must be about the news or viewer pain, not the product name. Make the headline about the viewer pain.",
      "Suggested headline families: LIVE ROUND PANIC, INTERVIEW FREEZE, HIRING GOT HARDER, or THE REAL TEST.",
      `Original hook context, not visible text: ${compact(query, 120)}`,
    ].join(" ");
  }
  if (companyId === "cluely" || /\bcluely\b/i.test(query)) {
    return [
      "Upper-funnel Cluely hook, not a direct product ad.",
      "Make the image about meeting pressure, sales-call nerves, job-interview answers, performance reviews, client calls, negotiation moments, context loss, or freezing while everyone waits.",
      "Use Cluely homepage reference for light blue premium assistant feel and call context, but keep the first visual about the situation.",
      "Visible headline must be about the workplace/call pressure, not the product name.",
      `Original hook context, not visible text: ${compact(query, 120)}`,
    ].join(" ");
  }
  if (companyId === "levelsfyi" || /\b(levels?\.?fyi|levels)\b/i.test(query)) {
    return [
      "Upper-funnel levels.fyi hook, not a direct product ad.",
      "Make the image about salary news, offer shock, under-leveling, equity/base/bonus confusion, recruiter negotiation, public pay data, or salary transparency.",
      "Use levels.fyi reference for clean compensation-data language, but keep the visual anchored on the compensation story.",
      "Visible headline must be about pay clarity, offer leverage, or salary shock, not the product name.",
      `Original hook context, not visible text: ${compact(query, 120)}`,
    ].join(" ");
  }
  if (companyId === "dapital" || /\b(dapital|trydapital|dapital\.xyz)\b/i.test(query)) {
    return [
      "Upper-funnel Dapital hook, not a direct product ad.",
      "Make the image about language arbitrage, global alpha, English Twitter being late, performance-ranked traders, social trading feeds, creator trade ideas, or private-market curiosity.",
      "Use Dapital reference for premium fintech/feed language, but keep the first visual about the information gap or market-signal problem.",
      "Visible headline must be about global alpha, late timelines, or trading-signal noise, not the product name.",
      "Do not show fake PnL, fake brokerage UI, fake charts with numbers, or guaranteed-profit language.",
      `Original hook context, not visible text: ${compact(query, 120)}`,
    ].join(" ");
  }
  return query;
}

function hookBrandVisualRules(query: string, companyId?: string): string {
  // Playbook companies carry their visual rules as data; hardcoded branches
  // remain the fallback for legacy companies and keyword-sniffed queries.
  const playbook = companyId ? loadBrandPlaybook(companyId) : null;
  if (playbook) {
    return playbook.hooks.visualRules;
  }
  if (companyId === "interviewcoder" || /\b(interview\s*coder|interviewcoder)\b/i.test(query)) {
    return [
      "Brand visual system: InterviewCoder.",
      "Show InterviewCoder as live coding interview pressure and invisible real-time help, not as a corporation or scandal.",
      "Allowed InterviewCoder visuals: nervous candidate on a live coding screen, code editor, interviewer silhouette, countdown timer, edge-case checklist, system design board, screen-share frame, subtle invisible assistant overlay, backup-brain glow, pressure meter, cursor freezing.",
      "Forbidden InterviewCoder visuals: company headquarters, exterior building logo, fake logo, hacker hoodie, anonymous cybercriminal, data breach, leaked placement results, exposed/scam framing, academic-honesty slogans, stealth/detection slogans, negative safety claim, fake pricing, fake salary table, fake app UI with readable product copy.",
      "Never write the brand name as the main headline inside the image. Make the headline about the viewer pain, source story, or interview/news conflict.",
      "The thumbnail should feel like interview/job-market content that can naturally bridge to a live-round backup brain, not a product scandal or direct ad.",
    ].join(" ");
  }
  if (companyId === "cluely" || /\bcluely\b/i.test(query)) {
    return [
      "Brand visual system: Cluely.",
      "Show Cluely as live conversation assistance, not a cybersecurity hack or a corporate scandal.",
      "Allowed Cluely visuals: video call grid, interview call, meeting pressure, negotiation moment, person about to answer, subtle real-time prompt overlay, context bubbles, screen-aware assistant glow.",
      "Forbidden Cluely visuals: hacker hoodie, fake HQ/logo building, leaked documents, exposed/scam stamps, spyware visuals, negative safety claims, fake pricing, fake product UI with readable claims.",
      "The thumbnail should feel like workplace/call pressure content that can naturally bridge to real-time answer help, not a product scandal or direct ad.",
      "If the hook directly says Cluely, the thumbnail should feel like real-time answer help during a call, not Cluely leaked.",
    ].join(" ");
  }
  if (companyId === "levelsfyi" || /\b(levels?\.?fyi|levels)\b/i.test(query)) {
    return [
      "Brand visual system: levels.fyi.",
      "Show levels.fyi as compensation transparency, salary benchmarking, offer comparison, and leveling clarity.",
      "Allowed levels.fyi visuals: salary bands, offer letter, compensation dashboard, pay comparison table, equity/base/bonus split, recruiter email, negotiation desk, company logos only as generic blurred context.",
      "Forbidden levels.fyi visuals: hacker hoodie, fake leak/scandal framing, fake exact salary numbers unless the hook itself provides the number, fake branded UI, guaranteed salary increase claim, unrelated interview-assistant or call-assistant imagery.",
      "The thumbnail should feel like salary/offer news that can naturally bridge to a compensation receipt before negotiation, not a product scandal or direct ad.",
      "If the hook directly says levels.fyi, the thumbnail should feel like a salary receipt before negotiation, not levels.fyi exposed.",
    ].join(" ");
  }
  if (companyId === "dapital" || /\b(dapital|trydapital|dapital\.xyz)\b/i.test(query)) {
    return [
      "Brand visual system: Dapital.",
      "Show Dapital as social-first trading discovery, global alpha, language-arbitrage signals, and performance-ranked trading feeds.",
      "Allowed Dapital visuals: split global timelines, Korean/Japanese/Chinese/English feed contrast, trader leaderboard concept without fake ranks, phone feed, abstract trade route map, real source screenshots, private-market name curiosity, creator revenue concept with generic receipts.",
      "Forbidden Dapital visuals: fake PnL, fake brokerage dashboard, fake trade ticket, fake exact chart numbers, guaranteed-profit claim, casino imagery, money rain, Wall Street scandal/exposed stamps, fake SEC/FINRA badges, fake private-market allocation confirmation, leverage hype.",
      "The thumbnail should feel like global market signal content that can naturally bridge to a social-first neobrokerage, not a product scandal or direct ad.",
      "If the hook directly says Dapital, the thumbnail should feel like a trading feed signal layer, not Dapital exposed.",
    ].join(" ");
  }
  return [
    "Brand visual system: source-first hook.",
    "If a product is mentioned, do not invent its logo, office, scandal, leaked report, pricing, or fake UI. Keep the drama attached to the viewer pain or public source, not to a fabricated brand incident.",
  ].join(" ");
}

export function aiBrollPrompt(query: string, media: "image" | "video"): string {
  const medium = media === "image" ? "single horizontal 16:9 still frame" : "short horizontal 16:9 video clip";
  return [
    `Create a ${medium} for a vertical short-form commentary video.`,
    "The renderer will crop or fit the wide asset inside a vertical composition, so the important subject must stay center-safe.",
    "The visual should feel like concrete internet culture B-roll, not a generic stock asset.",
    "Use one clear concrete subject, strong lighting, and no readable text overlays.",
    "Avoid generic creators, people shrugging at desks, podcasts, microphones, empty offices, and vague productivity scenes unless the line specifically requires them.",
    "Do not make a poster, card, infographic, slide, UI mockup, SVG-style illustration, or typography-led thumbnail.",
    "No readable text, captions, labels, numbers, charts, tables, UI copy, headlines, or logo-like marks inside the image.",
    "Do not imitate copyrighted characters, logos, or a specific real person's likeness.",
    `Scene to support: ${compact(query, 220)}`,
  ].join(" ");
}

async function generateOpenAiImageCandidate(params: {
  query: string;
  prompt: string;
  referenceImages?: ImageReferenceInput[];
  idPrefix: string;
  titlePrefix: string;
  type: Extract<StudioBrollCandidateType, "ai_image" | "hook_graphic">;
  note: string;
  referenceFallbackNote?: string;
  relevanceScore: number;
}): Promise<StudioBrollCandidate[]> {
  let usedReferenceImages = false;
  try {
    let bytes: Buffer;
    if (params.referenceImages?.length) {
      try {
        bytes = await generateImageWithOpenAIReferences({
          prompt: params.prompt,
          images: params.referenceImages,
        });
        usedReferenceImages = true;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.warn(`[studioBroll] ${params.type} reference generation failed; falling back to text prompt:`, detail);
        bytes = await generateImageWithOpenAI(params.prompt, { size: "1536x1024" });
      }
    } else {
      bytes = await generateImageWithOpenAI(params.prompt, { size: "1536x1024" });
    }
    const referenceKey = params.referenceImages
      ?.map((image) => `${image.filename ?? "reference"}:${image.bytes.length}`)
      .join("|") ?? "";
    const filename = `${params.idPrefix}-${hashValue(`${params.query}:${params.prompt}:${referenceKey}`).slice(0, 12)}.png`;
    await cacheToDisk({
      bytes,
      dir: GENERATED_BROLL_DIR,
      filename,
    });
    const filePath = path.join(GENERATED_BROLL_DIR, filename);
    const decodeOk = await validateLocalImageFile(filePath);
    if (decodeOk === false) {
      await unlink(filePath).catch(() => undefined);
      throw new Error("Generated image could not be decoded by the local media decoder.");
    }
    const url = generatedAssetUrl("broll", filename);
    return [{
      id: `${params.idPrefix}-${hashValue(`${params.query}:${filename}`).slice(0, 10)}`,
      type: params.type,
      title: `${params.titlePrefix}: ${compact(params.query, 54)}`,
      url,
      thumbnailUrl: url,
      relevanceScore: params.relevanceScore,
      aiGenerated: true,
      provider: "openai",
      mediaType: "image",
      status: "ready",
      note: usedReferenceImages
        ? params.note
        : params.referenceImages?.length
          ? (params.referenceFallbackNote ?? params.note)
          : params.note,
    }];
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn(`[studioBroll] ${params.type} generation failed:`, detail);
    return [];
  }
}

async function searchAiImageCandidates(query: string): Promise<StudioBrollCandidate[]> {
  return generateOpenAiImageCandidate({
    query,
    prompt: aiBrollPrompt(query, "image"),
    idPrefix: "ai-image",
    titlePrefix: "OpenAI image",
    type: "ai_image",
    note: "Generated with the configured OpenAI image model.",
    relevanceScore: 88,
  });
}

async function searchHookGraphicCandidates(query: string, options: CandidateSearchOptions = {}): Promise<StudioBrollCandidate[]> {
  const preferSelectedMeme = shouldPreferSelectedHookMeme(query);
  const selectedSpeedMemes = await selectedSpeedMemeCandidates(query, { promote: preferSelectedMeme }).catch(() => []);
  if (options.fastPrefill) {
    if (!preferSelectedMeme) {
      return [];
    }
    return selectedSpeedMemes
      .filter(isSpeedMemeCandidate)
      .slice(0, 8);
  }

  const brandReference = await hookBrandReferenceImages(query, options.companyId);
  const hookGraphic = await generateOpenAiImageCandidate({
    query,
    prompt: brandReference
      ? `${hookGraphicPrompt(query, options.companyId)} ${brandReference.guidance}`
      : hookGraphicPrompt(query, options.companyId),
    referenceImages: brandReference?.images,
    idPrefix: "hook-graphic",
    titlePrefix: "Hook graphic",
    type: "hook_graphic",
    note: brandReference
      ? `Generated as a horizontal, center-safe hook cutaway using ${brandReference.brand} brand references.`
      : "Generated as a horizontal, center-safe hook cutaway for the opening beat.",
    referenceFallbackNote: brandReference
      ? `Generated with the ${brandReference.brand} brand-safe hook prompt after reference edit fallback.`
      : undefined,
    relevanceScore: 91,
  });

  const renderableHook = hookGraphic.filter((candidate) => candidate.status === "ready");
  const statusCards = hookGraphic.filter((candidate) => candidate.status && candidate.status !== "ready");
  const selectedHookMemes = renderableHook.length > 0
    ? selectedSpeedMemes
    : await selectedSpeedMemeCandidates(query, { promote: true }).catch(() => []);
  return [
    ...renderableHook,
    ...selectedHookMemes.filter(isSpeedMemeCandidate),
    ...statusCards,
  ].slice(0, 8);
}

type ProjectXAssetResponse = {
  ok?: boolean;
  asset?: {
    filename?: string;
    label?: string;
    mediaType?: string;
    previewImageUrl?: string;
    sourceUrl?: string;
    url?: string;
    provider?: string;
  };
  detail?: string;
};

async function fetchLocalMedia(url: string, maxBytes: number): Promise<{ bytes: Buffer; mimeType: string } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180_000);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return null;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > maxBytes) {
      return null;
    }
    return {
      bytes,
      mimeType: response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "video/mp4",
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function searchAiVideoCandidates(query: string): Promise<StudioBrollCandidate[]> {
  let payload: ProjectXAssetResponse;
  try {
    const response = await fetch(`${PROJECTX_API_BASE.replace(/\/+$/, "")}/api/assets/ai-video`, {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.PROJECTX_API_TOKEN ? { "X-ProjectX-Token": process.env.PROJECTX_API_TOKEN } : {}),
      },
      body: JSON.stringify({
        prompt: aiBrollPrompt(query, "video"),
        sceneLine: query,
        scenePurpose: "Studio B-roll slot replacement",
        sceneType: "commentary_broll",
        duration: 4,
      }),
    });
    payload = (await response.json().catch(() => ({}))) as ProjectXAssetResponse;
    if (!response.ok || !payload.ok || !payload.asset?.url) {
      throw new Error(payload.detail || `ProjectX AI video failed with status ${response.status}.`);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn("[studioBroll] AI video generation failed:", detail);
    return [];
  }

  const assetUrl = new URL(payload.asset.url, PROJECTX_API_BASE).toString();
  const media = await fetchLocalMedia(assetUrl, 36_000_000);
  if (!media) {
    console.warn("[studioBroll] ProjectX returned a video asset that could not be cached:", payload.asset.url);
    return [];
  }
  const extension = mimeTypeToExtension(media.mimeType) ?? ".mp4";
  const filename = `ai-video-${hashValue(`${query}:${payload.asset.filename ?? assetUrl}`).slice(0, 12)}${extension}`;
  await cacheToDisk({
    bytes: media.bytes,
    dir: GENERATED_BROLL_DIR,
    filename,
  });
  const url = generatedAssetUrl("broll", filename);
  return [{
    id: `ai-video-${hashValue(`${query}:${filename}`).slice(0, 10)}`,
    type: "ai_video",
    title: payload.asset.label || `Gemini video: ${compact(query, 54)}`,
    url,
    thumbnailUrl: payload.asset.previewImageUrl
      ? new URL(payload.asset.previewImageUrl, PROJECTX_API_BASE).toString()
      : url,
    sourceUrl: payload.asset.sourceUrl,
    relevanceScore: 86,
    aiGenerated: true,
    provider: "gemini",
    mediaType: "video",
    status: "ready",
    note: payload.asset.provider ? `Generated via ProjectX ${payload.asset.provider}.` : "Generated via ProjectX AI video.",
  }];
}

const LIBRARY_SLOT_BY_SEARCH_MODE: Partial<Record<CandidateSearchMode, string>> = {
  proof: "proof_source",
  meme: "reaction_meme",
  hook_graphic: "hook_graphic",
};

/**
 * Semantic hits from the Twelve Labs-indexed curated library, mapped into
 * studio candidates. Inert (returns []) when the index is not configured or
 * the search fails, so keyword search always remains the baseline.
 */
async function searchLibrarySemanticCandidates(params: {
  mode: CandidateSearchMode;
  query: string;
  companyId?: CompanyId;
}): Promise<StudioBrollCandidate[]> {
  if (params.companyId !== "dapital" && params.companyId !== "cluely") {
    return [];
  }
  const slot = LIBRARY_SLOT_BY_SEARCH_MODE[params.mode];
  if (!slot) {
    return [];
  }
  const hits = (await searchBrollLibrary({ query: params.query, limit: 8, brand: params.companyId }))
    .filter((hit) => hit.slotTypes.includes(slot))
    .slice(0, 4);
  const candidates: StudioBrollCandidate[] = [];
  for (const hit of hits) {
    const cached = await cacheDapitalLibraryClipUrl(
      hit.clipId,
      params.companyId,
    ).catch(() => null);
    if (!cached) {
      continue;
    }
    candidates.push({
      id: `tl-library-${hit.clipId}`,
      type: params.mode === "meme" ? "meme" : params.mode === "hook_graphic" ? "hook_graphic" : "proof",
      title: `Library match: ${hit.clipId}`,
      url: cached.url,
      relevanceScore: Math.round(hit.relevance * 100),
      aiGenerated: false,
      provider: "manual",
      mediaType: cached.mediaType,
      attributionSource: "twelvelabs_library_search",
      status: "ready",
      note: `Semantic match ${hit.startSec.toFixed(1)}-${hit.endSec.toFixed(1)}s`,
    });
  }
  return candidates;
}

export async function searchStudioBrollCandidates(params: {
  mode: CandidateSearchMode;
  query: string;
  sourceUrl?: string;
  fastPrefill?: boolean;
  companyId?: CompanyId;
}): Promise<StudioBrollCandidate[]> {
  const query = params.query.trim();
  if (!query) return [];
  const semanticPromise = searchLibrarySemanticCandidates({
    mode: params.mode,
    query,
    companyId: params.companyId,
  }).catch(() => [] as StudioBrollCandidate[]);
  let keyword: StudioBrollCandidate[];
  if (params.mode === "proof") {
    keyword = await searchProofCandidates(query, params.sourceUrl, { fastPrefill: params.fastPrefill });
  } else if (params.mode === "meme") {
    keyword = await searchMemeCandidates(query, { fastPrefill: params.fastPrefill });
  } else if (params.mode === "hook_graphic") {
    keyword = await searchHookGraphicCandidates(query, { fastPrefill: params.fastPrefill, companyId: params.companyId });
  } else if (params.mode === "ai_image") {
    keyword = await searchAiImageCandidates(query);
  } else {
    keyword = await searchAiVideoCandidates(query);
  }
  const semantic = await semanticPromise;
  if (semantic.length === 0) {
    return keyword;
  }
  const semanticUrls = new Set(semantic.map((candidate) => candidate.url));
  return [...semantic, ...keyword.filter((candidate) => !semanticUrls.has(candidate.url))];
}

export async function listLocalReactionFiles(): Promise<string[]> {
  try {
    return (await readdir(path.join(process.cwd(), "public", "assets", "reactions")))
      .filter((file) => /\.(gif|mp4|png|jpg|jpeg|webp)$/i.test(file));
  } catch {
    return [];
  }
}
