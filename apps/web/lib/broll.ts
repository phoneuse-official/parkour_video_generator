import "server-only";

import { access, readFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { CHARACTERS } from "@/config/characters";
import type { CompanyConfig } from "@/config/brand";
import {
  cacheToDisk,
  fetchMedia as fetchNodeMedia,
  mimeTypeToExtension,
} from "./_node/mediaDownload";
import { searchBraveImages } from "./brave";
import { searchGiphyGifs } from "./giphy";
import { GENERATED_BROLL_DIR, generatedAssetUrl } from "./generatedPaths";
import { isRasterImageMimeType, validateLocalImageFile } from "./localImageDecode";
import { searchKlipyGifs } from "./klipy";
import { generateImageWithOpenAI, openaiBrollStructuredOutput } from "./openai";
import { normalizeForMatch } from "./parseScript";
import { searchSerpApiImages } from "./serpapi";
import { resolveDapitalLibraryBroll } from "./dapitalBrollLibrary";
import type { SourceMediaItem } from "./sourceMedia";
import type {
  CreativeVisualStyle,
  PlannedBroll,
  PlannedSegment,
  RenderedBroll,
  Word,
} from "./types";

const ASSETS_DIR = path.join(process.cwd(), "public", "assets");
const PRODUCT_IMAGES_DIR = path.join(ASSETS_DIR, "product-images");
const BRAND_REFERENCE_DIR = path.join(ASSETS_DIR, "brand-reference");
const REACTION_MANIFEST_PATH = path.join(ASSETS_DIR, "reactions", "manifest.json");
const USER_BROLL_DIR = path.join(ASSETS_DIR, "user-broll");
const USER_BROLL_MANIFEST_PATH = path.join(USER_BROLL_DIR, "manifest.json");
const MAX_MEDIA_BYTES = 8_000_000;
const SEARCH_CANDIDATE_LIMIT = 12;
const VISION_REVIEW_LIMIT = 6;
const SAFE_ASSET_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

type DownloadedImage = {
  bytes: Buffer;
  mimeType: string;
  dataUrl: string;
};

type VisionCandidate = SearchImageCandidate & {
  downloaded: DownloadedImage;
};

type SearchImageCandidate = {
  id: string;
  title: string;
  pageUrl: string;
  source: string;
  imageUrl: string;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
};

type LocalReactionAsset = {
  file: string;
  category: string;
  title: string;
  tags: string[];
  autoUse?: boolean;
  license?: string;
  source?: string;
  sourceUrl?: string;
  priority?: number;
};

let localReactionAssetsCache: LocalReactionAsset[] | null = null;

type UserBrollAsset = {
  file: string;
  title: string;
  triggers: string[];
  avoid?: string[];
  priority?: number;
  source?: string;
  sourceUrl?: string;
  autoUse?: boolean;
};

let userBrollAssetsCache: UserBrollAsset[] | null = null;

type UserBrollScore = {
  score: number;
  matchedTrigger?: string;
};

function normalizeLooseText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsLoosePhrase(haystack: string, needle: string): boolean {
  const normalizedNeedle = normalizeLooseText(needle);
  if (!normalizedNeedle) {
    return false;
  }
  if (normalizedNeedle.includes(" ")) {
    return haystack.includes(normalizedNeedle);
  }
  return new RegExp(`(^| )${escapeRegExp(normalizedNeedle)}( |$)`).test(haystack);
}

type VisionResult = {
  winnerId: string;
  analyses: Array<{
    id: string;
    usable: boolean;
    relevanceScore: number;
    visualQualityScore: number;
    watermarkRiskScore: number;
    notes: string;
  }>;
};

type GeneratedBrollTextReview = {
  usable: boolean;
  hasVisibleText: boolean;
  hasSpeechBubble: boolean;
  hasReadableLettersOrNumbers: boolean;
  hasLogoOrWatermarkText: boolean;
  notes: string;
};

type CardBrollPayload = {
  kind: "data_card" | "source_receipt" | "playbook_card" | "reaction_card" | "cta_card";
  eyebrow: string;
  title: string;
  lines: string[];
};

const ENABLE_TEXT_CARD_BROLL = false;
const GENERATED_BROLL_MAX_ATTEMPTS = Math.max(
  1,
  Math.min(3, Number(process.env.GENERATED_BROLL_MAX_ATTEMPTS ?? 1) || 1),
);
const MAX_RESOLVED_BROLLS_PER_SEGMENT = 3;
const USER_BROLL_MIN_SCORE = 80;
const NO_TEXT_GENERATED_BROLL_INSTRUCTIONS = [
  "Absolute no-text rule: the final image must contain zero readable words, letters, numbers, captions, subtitles, labels, UI copy, chart labels, signs, speech bubbles, thought bubbles, logo text, or watermark text.",
  "Do not render any phrase from the script. Do not put dialogue in balloons or panels.",
  "If a laptop, phone, whiteboard, document, sticky note, billboard, badge, chart, or sign appears, it must be blank or contain only abstract unreadable shapes.",
  "The app adds captions separately, so this B-roll must be picture-only.",
].join(" ");
const USER_BROLL_GENERIC_MATCH_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "you",
  "your",
  "that",
  "this",
  "from",
  "interview",
  "technical",
  "candidate",
  "software",
  "engineer",
  "job",
  "work",
  "company",
  "screen",
  "call",
  "message",
  "email",
  "chat",
  "manager",
  "recruiter",
]);

const USER_BROLL_SPECIFIC_GATES: Array<[RegExp, RegExp]> = [
  [
    /\bleetcode-coding-screen\b/i,
    /\b(leetcode|live coding|coding round|coding interview screen|code screen|algorithm problem|algorithm|data structure|lru cache|3sum|longest substring|two pointers|run submit|accepted solution|debug code|coderpad|hackerrank)\b/i,
  ],
  [
    /\bvideo-interview-screen-share\b/i,
    /\b(screen share|screen sharing|shared screen|video interview screen share|coding interview screen share|live coding call|technical interview call|system design interview call|interviewer chat|backend engineer interview)\b/i,
  ],
  [
    /\blinkedin-recruiter-dm\b/i,
    /\b(linkedin|connection request|recruiter dm|recruiter message|manager dm|hr message|networking outreach|recruiter outreach|accept request|linkedin outreach)\b/i,
  ],
  [
    /\bats-rejection-application-portal\b/i,
    /\b(ats rejection|application portal|job application rejection|rejection email|thank you for your interest|thank you for your application|move forward with other candidates|resume rejected|other candidates)\b/i,
  ],
  [
    /\boffer-letter-salary-negotiation\b/i,
    /\b(offer letter|salary negotiation|compensation negotiation|recruiter offer|lowball offer|ctc|base salary|stock options|bonus|revised offer)\b/i,
  ],
  [
    /\blayoff-hiring-freeze\b/i,
    /\b(layoff|hiring freeze|job cuts|headcount reduction|reduce headcount|macroeconomic headwinds|difficult news)\b/i,
  ],
  [
    /\bgithub-system-design-whiteboard\b/i,
    /\b(github repo|system design whiteboard|system design primer|architecture diagram|whiteboard diagram|backend system design|repository stars|redis cache|load balancer|message queue|high level design)\b/i,
  ],
  [
    /\bcalendar-interview-invite\b/i,
    /\b(calendar invite|interview invite|google calendar interview|add to calendar|interview on your calendar|join with google meet|interview schedule|video interview invite|calendar event|reschedule)\b/i,
  ],
  [
    /\brecruiter-ghosting-follow-up\b/i,
    /\b(recruiter ghosting|follow up email|following up|checking in|no response|waiting for feedback|hiring manager follow up|any updates|next steps|ghosted|where things stand)\b/i,
  ],
  [
    /\bwebcam-on-meeting-zoom-call\b/i,
    /\b(webcam on meeting|zoom call|camera on|video call|webcam interview|meeting camera|candidate on camera|interviewer call|wave on zoom|live call)\b/i,
  ],
];

function hashValue(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function encodeCardBroll(payload: CardBrollPayload): string {
  return `card://${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

async function listBrandAssets(company: CompanyConfig): Promise<string[]> {
  try {
    const brandAssetsDir = path.join(ASSETS_DIR, company.assetFolder);
  const characterImageFiles = new Set(
      [
        ...Object.values(CHARACTERS).map((character) => character.imageFile.toLowerCase()),
        "peter.png",
        "peter.webp",
        "peter.jpg",
        "peter.jpeg",
        "stewie.png",
        "stewie.webp",
        "stewie.jpg",
        "stewie.jpeg",
      ],
    );
    const entries = await readdir(brandAssetsDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => !characterImageFiles.has(name.toLowerCase()))
      .filter((name) => /\.(png|jpg|jpeg|webp|svg)$/i.test(name));
  } catch {
    return [];
  }
}

function scoreBrandAsset(assetName: string, segment: PlannedSegment): number {
  const assetLower = assetName.toLowerCase();
  const sourceText = `${segment.text} ${segment.brollPlan?.searchQuery ?? ""}`.toLowerCase();
  const keywords = sourceText
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4);

  let score = keywords.reduce((sum, keyword) => sum + (assetLower.includes(keyword) ? 1 : 0), 0);
  const semanticMatches: Array<[RegExp, RegExp, number]> = [
    [/luel-(logo|mark)/, /\bluel\b/, 5],
    [/kled-(logo|mark)/, /\bkled\b/, 5],
    [/camera|photo|roll|phone/, /\b(camera|camera roll|photos?|phone|upload|files?)\b/, 7],
    [/paypal|venmo|bank|payout|paid|cash/, /\b(paypal|venmo|bank|payout|paid|cash|money|300|1000)\b/, 7],
    [/rights|license|cleared|copyright/, /\b(rights?|licensed?|license|cleared|copyright|lawsuit|permission|legal)\b/, 7],
    [/verified|contributor|creator|upload/, /\b(verified|contributors?|creators?|upload|earn|monetize|recording)\b/, 7],
    [/multimodal|video|audio|image|text/, /\b(multimodal|video|audio|image|text|domain-specific|dataset types?)\b/, 7],
    [/enterprise|procurement|deal|buyer/, /\b(enterprise|procurement|buyer|buy|sourcing|teams?|customers?)\b/, 7],
    [/pipeline|quality|review|marketplace|package/, /\b(pipeline|quality|review|marketplace|package|curated|train|training|model)\b/, 6],
    [/payout|cash|earn/, /\b(payout|cash|earn|monetize|contributors?)\b/, 5],
  ];
  for (const [assetPattern, textPattern, bonus] of semanticMatches) {
    if (assetPattern.test(assetLower) && textPattern.test(sourceText)) {
      score += bonus;
    }
  }
  return score;
}

async function listProductScreenshots(companyId: string): Promise<string[]> {
  try {
    const dir = path.join(PRODUCT_IMAGES_DIR, companyId);
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => /\.(png|jpg|jpeg|webp)$/i.test(name));
  } catch {
    return [];
  }
}

async function resolveProductScreenshotBroll(
  companyId: string,
  segment: PlannedSegment,
  usedBrollUrls?: Set<string>,
): Promise<{ url: string; source: "manual"; mediaType: "image"; title?: string } | null> {
  const all = await listProductScreenshots(companyId);
  if (all.length === 0) return null;

  const toUrl = (name: string) => `/assets/product-images/${companyId}/${name}`;
  const unused = all.filter((name) => !usedBrollUrls?.has(toUrl(name)));
  const pool = unused.length > 0 ? unused : all;
  const sourceText = normalizeForMatch(
    `${segment.text} ${segment.brollPlan?.searchQuery ?? ""} ${segment.brollPlan?.visualReason ?? ""}`,
  );
  const sourceWords = Array.from(new Set(sourceText.split(/\s+/).filter((word) => word.length >= 4)));
  const pick = pool
    .map((name) => {
      const normalizedName = normalizeForMatch(name);
      const score = sourceWords.reduce(
        (sum, word) => sum + (normalizedName.includes(word) ? 2 : 0),
        0,
      );
      return { name, score };
    })
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))[0]?.name ?? pool[0];
  return {
    url: toUrl(pick),
    source: "manual",
    mediaType: "image",
    title: pick,
  };
}

async function loadUserBrollAssets(): Promise<UserBrollAsset[]> {
  if (userBrollAssetsCache) {
    return userBrollAssetsCache;
  }

  try {
    const raw = await readFile(USER_BROLL_MANIFEST_PATH, "utf8");
    const parsed = JSON.parse(raw) as { assets?: unknown };
    const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
    const normalized: UserBrollAsset[] = [];
    for (const asset of assets) {
      const item = asset as Partial<UserBrollAsset>;
      if (typeof item.file !== "string" || item.file.includes("..") || path.isAbsolute(item.file)) {
        continue;
      }
      const parts = item.file.split(/[\\/]+/).filter(Boolean);
      if (
        parts.length === 0 ||
        parts.some((part) => !SAFE_ASSET_SEGMENT.test(part)) ||
        !/\.(png|jpg|jpeg|webp|gif|mp4|webm|mov)$/i.test(item.file)
      ) {
        continue;
      }
      normalized.push({
        file: parts.join("/"),
        title: typeof item.title === "string" ? item.title : parts.at(-1) ?? item.file,
        triggers: Array.isArray(item.triggers)
          ? item.triggers.filter((trigger): trigger is string => typeof trigger === "string" && trigger.trim().length > 0)
          : [],
        avoid: Array.isArray(item.avoid)
          ? item.avoid.filter((avoid): avoid is string => typeof avoid === "string" && avoid.trim().length > 0)
          : [],
        priority: typeof item.priority === "number" ? item.priority : 50,
        source: typeof item.source === "string" ? item.source : undefined,
        sourceUrl: typeof item.sourceUrl === "string" ? item.sourceUrl : undefined,
        autoUse: item.autoUse !== false,
      });
    }
    userBrollAssetsCache = normalized;
  } catch {
    userBrollAssetsCache = [];
  }

  return userBrollAssetsCache;
}

function userBrollSourceText(segment: PlannedSegment): {
  spoken: string;
  plan: string;
  combined: string;
} {
  const spoken = normalizeLooseText(segment.text);
  const plan = normalizeLooseText(
    [
      segment.brollPlan?.searchQuery ?? "",
      segment.brollPlan?.reactionQuery ?? "",
      segment.brollPlan?.visualReason ?? "",
      segment.brollPlan?.generationPrompt ?? "",
    ].join(" "),
  );
  return {
    spoken,
    plan,
    combined: `${spoken} ${plan}`.trim(),
  };
}

function meaningfulTriggerWords(normalizedTrigger: string): string[] {
  return normalizedTrigger
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !USER_BROLL_GENERIC_MATCH_WORDS.has(word));
}

function triggerMatchScore(trigger: string, source: ReturnType<typeof userBrollSourceText>): number {
  const normalizedTrigger = normalizeLooseText(trigger);
  if (!normalizedTrigger) {
    return 0;
  }

  const hasSpecificPlan = source.plan.length >= 8;
  if (containsLoosePhrase(source.plan, normalizedTrigger)) {
    return Math.max(96, normalizedTrigger.length * 2);
  }
  if (containsLoosePhrase(source.spoken, normalizedTrigger)) {
    return hasSpecificPlan
      ? Math.max(42, normalizedTrigger.length)
      : Math.max(90, normalizedTrigger.length * 2);
  }

  const words = meaningfulTriggerWords(normalizedTrigger);
  if (words.length < 2) {
    return 0;
  }

  const requiredHits = Math.max(2, Math.ceil(words.length * 0.75));
  const planWords = new Set(source.plan.split(/\s+/).filter(Boolean));
  const planHits = words.filter((word) => planWords.has(word)).length;
  if (planHits >= requiredHits) {
    return 78 + planHits * 8;
  }

  const spokenWords = new Set(source.spoken.split(/\s+/).filter(Boolean));
  const spokenHits = words.filter((word) => spokenWords.has(word)).length;
  if (spokenHits >= requiredHits) {
    return hasSpecificPlan
      ? 45 + spokenHits * 4
      : 68 + spokenHits * 8;
  }

  return 0;
}

function passesUserBrollSpecificGate(asset: UserBrollAsset, combinedSource: string): boolean {
  const assetKey = `${asset.file} ${asset.title}`.toLowerCase();
  for (const [assetPattern, requiredPattern] of USER_BROLL_SPECIFIC_GATES) {
    if (assetPattern.test(assetKey)) {
      return requiredPattern.test(combinedSource);
    }
  }
  return true;
}

function scoreUserBrollAsset(asset: UserBrollAsset, segment: PlannedSegment): UserBrollScore {
  if (asset.autoUse === false || asset.triggers.length === 0) {
    return { score: -Infinity };
  }
  const source = userBrollSourceText(segment);
  if (asset.avoid?.some((avoid) => containsLoosePhrase(source.combined, avoid))) {
    return { score: -Infinity };
  }
  if (!passesUserBrollSpecificGate(asset, source.combined)) {
    return { score: -Infinity };
  }

  let bestScore = 0;
  let matchedTrigger: string | undefined;
  for (const trigger of asset.triggers) {
    const score = triggerMatchScore(trigger, source);
    if (score > bestScore) {
      bestScore = score;
      matchedTrigger = trigger;
    }
  }
  if (bestScore <= 0) {
    return { score: -Infinity };
  }

  return {
    score: bestScore + Math.min(12, Math.max(0, asset.priority ?? 0) / 10),
    matchedTrigger,
  };
}

async function resolveUserBrollAsset(
  segment: PlannedSegment,
  usedBrollUrls?: Set<string>,
): Promise<{
  url: string;
  source: "manual";
  mediaType: "image" | "gif" | "video";
  title?: string;
  query?: string;
  attributionUrl?: string;
  attributionSource?: string;
} | null> {
  const assets = await loadUserBrollAssets();
  if (assets.length === 0) {
    return null;
  }

  const ranked = assets
    .map((asset) => {
      const url = `/assets/user-broll/${asset.file}`;
      const result = scoreUserBrollAsset(asset, segment);
      return {
        asset,
        url,
        score: result.score,
        matchedTrigger: result.matchedTrigger,
      };
    })
    .filter((candidate) =>
      candidate.score >= USER_BROLL_MIN_SCORE &&
      !usedBrollUrls?.has(candidate.url)
    )
    .sort((left, right) => right.score - left.score);

  const winner = ranked[0];
  if (!winner) {
    return null;
  }

  const assetPath = path.resolve(USER_BROLL_DIR, ...winner.asset.file.split("/"));
  if (!assetPath.startsWith(`${path.resolve(USER_BROLL_DIR)}${path.sep}`)) {
    return null;
  }
  try {
    await access(assetPath);
  } catch {
    return null;
  }

  return {
    url: winner.url,
    source: "manual",
    mediaType: localReactionMediaType(winner.asset.file),
    title: winner.asset.title,
    query: winner.matchedTrigger ?? winner.asset.triggers.join(", "),
    attributionUrl: winner.asset.sourceUrl,
    attributionSource: winner.asset.source,
  };
}

async function resolveBrandBroll(
  segment: PlannedSegment,
  company: CompanyConfig,
  usedBrollUrls?: Set<string>,
): Promise<{
  url: string;
  source: "manual";
  title?: string;
  query?: string;
} | null> {
  const assets = await listBrandAssets(company);
  if (assets.length === 0) {
    return null;
  }
  if (company.id === "luel" || company.id === "kled") {
    // The Luel/Kled folders are character/product brand asset folders. Those read like
    // text/PPT B-roll, so production should prefer photo/GIF/generated cutaways.
    return null;
  }

  const winner = assets
    .filter((assetName) => !usedBrollUrls?.has(`/assets/${company.assetFolder}/${assetName}`))
    .map((assetName) => ({ assetName, score: scoreBrandAsset(assetName, segment) }))
    .sort((left, right) => right.score - left.score)[0];

  if (!winner || winner.score < 5) {
    return null;
  }

  return {
    url: `/assets/${company.assetFolder}/${winner.assetName}`,
    source: "manual",
    title: winner.assetName,
    query: segment.brollPlan?.searchQuery ?? segment.text,
  };
}

async function listBrandReferenceAssets(company: CompanyConfig): Promise<string[]> {
  try {
    const dir = path.join(BRAND_REFERENCE_DIR, company.id);
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => /\.(png|jpg|jpeg|webp)$/i.test(name));
  } catch {
    return [];
  }
}

async function resolveBrandReferenceBroll(
  segment: PlannedSegment,
  company: CompanyConfig,
  usedBrollUrls?: Set<string>,
): Promise<{
  url: string;
  source: "manual";
  title?: string;
  query?: string;
} | null> {
  const assets = await listBrandReferenceAssets(company);
  if (assets.length === 0) {
    return null;
  }
  const toUrl = (assetName: string) => `/assets/brand-reference/${company.id}/${assetName}`;
  const winner = assets
    .filter((assetName) => !usedBrollUrls?.has(toUrl(assetName)))
    .map((assetName) => ({ assetName, score: scoreBrandAsset(assetName, segment) }))
    .sort((left, right) => right.score - left.score || left.assetName.localeCompare(right.assetName))[0] ??
    assets.map((assetName) => ({ assetName, score: scoreBrandAsset(assetName, segment) }))
      .sort((left, right) => right.score - left.score || left.assetName.localeCompare(right.assetName))[0];

  if (!winner) {
    return null;
  }

  return {
    url: toUrl(winner.assetName),
    source: "manual",
    title: winner.assetName,
    query: segment.brollPlan?.searchQuery ?? segment.text,
  };
}

async function fetchImage(url: string): Promise<DownloadedImage | null> {
  return fetchNodeMedia(url, {
    accept: "image/*,*/*;q=0.8",
    includeDataUrl: true,
    maxBytes: MAX_MEDIA_BYTES,
  });
}

async function fetchMedia(url: string): Promise<DownloadedImage | null> {
  return fetchNodeMedia(url, { maxBytes: MAX_MEDIA_BYTES });
}

async function cacheImageBytes(
  key: string,
  bytes: Buffer,
  mimeType: string,
): Promise<string> {
  const extension = mimeTypeToExtension(mimeType) ?? ".png";
  const fileName = `${hashValue(key)}${extension}`;
  await cacheToDisk({ bytes, dir: GENERATED_BROLL_DIR, filename: fileName });
  if (isRasterImageMimeType(mimeType)) {
    const filePath = path.join(GENERATED_BROLL_DIR, fileName);
    const decodeOk = await validateLocalImageFile(filePath);
    if (decodeOk === false) {
      await unlink(filePath).catch(() => undefined);
      throw new Error(`Cached B-roll image cannot be decoded by the local media decoder: ${fileName}`);
    }
  }

  return generatedAssetUrl("broll", fileName);
}

function validateImageBytes(bytes: Buffer, mimeType: string): boolean {
  if (bytes.length === 0) return false;
  if (mimeType.includes("png")) {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType.includes("webp")) {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    );
  }
  return bytes.length > 100;
}

function sourceMediaPlaybackUrl(item: SourceMediaItem): { url: string; mediaType: "image" | "gif" | "video" } | null {
  const url = item.url.trim();
  const previewUrl = item.previewUrl?.trim() || null;
  if (item.type === "video") {
    if (/\.m3u8($|\?)/i.test(url)) {
      return previewUrl ? { url: previewUrl, mediaType: "image" } : null;
    }
    if (/\.(mp4|mov|webm)($|\?)/i.test(url)) {
      return { url, mediaType: "video" };
    }
    return previewUrl ? { url: previewUrl, mediaType: "image" } : null;
  }
  if (item.type === "gif") {
    return { url, mediaType: "gif" };
  }
  if (item.type === "image" || item.type === "unknown") {
    return { url, mediaType: item.type === "image" ? "image" : "image" };
  }
  return null;
}

function shouldUseSourceMediaForSegment(
  segment: PlannedSegment,
  slotType: ReturnType<typeof inferProtectedSlotTypeForResolver>,
  forceOpening: boolean,
): boolean {
  if (slotType === "product_bridge" || slotType === "cta_card") {
    return false;
  }
  if (slotType === "proof_source") {
    return true;
  }
  if (forceOpening && segment.lineNumber === 1) {
    return true;
  }
  const signal = normalizeForMatch(
    `${segment.text} ${segment.brollPlan?.visualType ?? ""} ${segment.brollPlan?.searchQuery ?? ""} ${segment.brollPlan?.visualReason ?? ""}`,
  );
  return /\b(source|tweet|post|clip|video|screenshot|article|news|report|data|launch|trend|viral|founder|ceo)\b/.test(signal);
}

async function resolveSourceMediaBroll(params: {
  sourceMedia?: SourceMediaItem[];
  segment: PlannedSegment;
  usedBrollUrls?: Set<string>;
}): Promise<{
  url: string;
  source: "manual";
  mediaType: "image" | "gif" | "video";
  title: string;
  attributionUrl: string;
  attributionSource: string;
  query?: string;
} | null> {
  const { sourceMedia, segment, usedBrollUrls } = params;
  if (!sourceMedia?.length) {
    return null;
  }

  for (const item of sourceMedia) {
    const playable = sourceMediaPlaybackUrl(item);
    if (!playable || usedBrollUrls?.has(playable.url)) {
      continue;
    }
    try {
      const downloaded = await fetchMedia(playable.url);
      if (!downloaded) {
        continue;
      }
      if (playable.mediaType === "image" && !validateImageBytes(downloaded.bytes, downloaded.mimeType)) {
        continue;
      }
      const cachedUrl = await cacheImageBytes(playable.url, downloaded.bytes, downloaded.mimeType);
      if (usedBrollUrls?.has(cachedUrl)) {
        continue;
      }
      const resolvedMediaType =
        downloaded.mimeType.includes("gif")
          ? "gif"
          : downloaded.mimeType.startsWith("video/")
            ? "video"
            : playable.mediaType;
      return {
        url: cachedUrl,
        source: "manual",
        mediaType: resolvedMediaType,
        title: "Source media",
        attributionUrl: item.url,
        attributionSource: item.source ?? "source media",
        query: segment.brollPlan?.searchQuery ?? segment.text,
      };
    } catch (error) {
      console.warn(
        `[broll] Source media failed for line ${segment.lineNumber}:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  return null;
}

function looksLikeGenericStockCandidate(candidate: SearchImageCandidate): boolean {
  const text = `${candidate.title} ${candidate.pageUrl} ${candidate.source}`.toLowerCase();
  const irrelevantCoinOrCurrency =
    /\b(bank rossii|банк россии|russian coin|ruble|rouble|numismatic|coin animation|commemorative coin|silver coin|currency symbol|central bank coin)\b/.test(text);
  const genericStock =
    /\b(stock|istock|shutterstock|getty|alamy|dreamstime|freepik|vecteezy|depositphotos|123rf|canva|pexels|unsplash|pixabay)\b/.test(text);
  const genericPortrait =
    /\b(headache|stress|stressed|anxiety|worried|confused|frustrated|tired|businessman|office worker|man holding head|woman holding head)\b/.test(text);
  const isProofLike =
    /\b(github|repo|chart|graph|report|news|company|website|screenshot|ranking|salary|data|study|survey|market|linkedin|google|amazon|openai|microsoft|meta)\b/.test(text);

  return irrelevantCoinOrCurrency || (genericStock && !isProofLike) || genericPortrait;
}

function scoreSearchImageCandidate(candidate: SearchImageCandidate, segment: PlannedSegment): number {
  const text = `${candidate.title} ${candidate.pageUrl} ${candidate.source}`.toLowerCase();
  const queryWords = normalizeForMatch(
    `${segment.text} ${segment.brollPlan?.searchQuery ?? ""}`,
  )
    .split(/\s+/)
    .filter((word) => word.length >= 4);
  const uniqueQueryWords = Array.from(new Set(queryWords));
  let score = uniqueQueryWords.reduce(
    (sum, word) => sum + (text.includes(word) ? 2 : 0),
    0,
  );

  const sourceBoosts: Array<[RegExp, number]> = [
    [/\b(linkedin|github|leetcode|levels\.fyi|teamblind|reddit|hackernews|news\.ycombinator|medium|substack|reuters|bloomberg|techcrunch|fortune|cnbc|wsj|theverge|official|careers?|jobs?)\b/i, 8],
    [/\b(company|blog|press|newsroom|report|study|survey|filing|pdf|dataset|docs?)\b/i, 5],
    [/\b(screenshot|screen|dashboard|repo|job posting|career page|profile|post|thread)\b/i, 6],
  ];
  for (const [pattern, boost] of sourceBoosts) {
    if (pattern.test(text)) {
      score += boost;
    }
  }

  const width = candidate.width ?? 0;
  const height = candidate.height ?? 0;
  if (width >= 640 && height >= 360) score += 5;
  if (width >= 900 || height >= 900) score += 3;
  if (width > 0 && height > 0) {
    const aspectRatio = width / height;
    if (aspectRatio >= 0.45 && aspectRatio <= 2.4) score += 4;
    if (aspectRatio > 3.2 || aspectRatio < 0.25) score -= 8;
  }

  if (looksLikeGenericStockCandidate(candidate)) score -= 25;
  if (/\b(bank rossii|банк россии|russian coin|ruble|rouble|numismatic|commemorative coin|silver coin|central bank coin|coin animation)\b/i.test(text)) {
    score -= 120;
  }
  if (/\b(pinterest|facebook|instagram|x\.com|twitter|quora|alamy|shutterstock|getty|istock|dreamstime|depositphotos|freepik|vecteezy|canva|unsplash|pexels|pixabay)\b/i.test(text)) {
    score -= 8;
  }
  if (/\b(logo|icon|transparent|clipart|vector|template|mockup|wallpaper)\b/i.test(text)) {
    score -= 6;
  }

  const visualType = segment.brollPlan?.visualType;
  if (
    (visualType === "source_receipt" || visualType === "screenshot") &&
    /\b(screenshot|screen|post|thread|repo|github|linkedin|career|job posting|dashboard|website)\b/i.test(text)
  ) {
    score += 12;
  }
  if (
    visualType === "company_visual" &&
    /\b(office|headquarters|logo|building|employees|event|conference|news|layoff|hiring)\b/i.test(text)
  ) {
    score += 8;
  }
  if (
    visualType === "data_visual" &&
    /\b(report|study|survey|chart|graph|market|salary|ranking|jobs|headcount|percent)\b/i.test(text)
  ) {
    score += 8;
  }

  return score;
}

function rankSearchImageCandidates(
  candidates: SearchImageCandidate[],
  segment: PlannedSegment,
  usedBrollUrls?: Set<string>,
): SearchImageCandidate[] {
  const seen = new Set<string>();
  return candidates
    .filter((candidate) => {
      if (usedBrollUrls?.has(candidate.imageUrl)) return false;
      if (seen.has(candidate.imageUrl)) return false;
      seen.add(candidate.imageUrl);
      return true;
    })
    .map((candidate) => ({
      candidate,
      score: scoreSearchImageCandidate(candidate, segment),
    }))
    .sort((left, right) => right.score - left.score)
    .map((item) => item.candidate);
}

function mentionsProductUiOrPricing(text: string, company: CompanyConfig): boolean {
  const lower = text.toLowerCase();
  const mentionsBrand =
    lower.includes(company.name.toLowerCase()) ||
    /\b(interviewcoder|interview coder|cluely|luel ai|luel\.ai|kled ai|kled\.ai)\b/.test(lower);
  const pricingOrOffer =
    /\b(pricing table|choose plan|checkout|subscribe|subscription|basic plan|pro plan|premium plan|limited-time offer|plans?|monthly|per month)\b/.test(lower);
  const explicitProductUi =
    /\b(branded app|product ui|product screenshot|pricing screenshot|website screenshot|homepage|landing page|login|checkout|dashboard ui|interface mockup)\b/.test(lower);
  return explicitProductUi || (mentionsBrand && pricingOrOffer);
}

function requiresRealScreenshot(text: string): boolean {
  return /\b(screenshot|website|site|pricing|plans?|dashboard|app|tool|platform|homepage|landing page|ui|interface|login|checkout)\b/i.test(text);
}

function explicitlyWantsProductScreenshot(segment: PlannedSegment, company: CompanyConfig): boolean {
  const text = [
    segment.text,
    segment.brollPlan?.searchQuery ?? "",
    segment.brollPlan?.visualReason ?? "",
  ].join(" ").toLowerCase();
  return (
    segment.brollPlan?.visualType === "screenshot" &&
    text.includes(company.name.toLowerCase()) &&
    requiresRealScreenshot(text)
  );
}

function canGenerateSyntheticBroll(segment: PlannedSegment, company: CompanyConfig): boolean {
  const text = [
    segment.text,
    segment.brollPlan?.searchQuery ?? "",
    segment.brollPlan?.generationPrompt ?? "",
  ].join(" ");

  if (mentionsProductUiOrPricing(text, company)) {
    return false;
  }
  return true;
}

function brollStyleDescriptor(visualStyle?: CreativeVisualStyle): string {
  switch (visualStyle?.brollStyle) {
    case "editorial-real":
      return "realistic tech-news editorial still, clean lens, office or city context, grounded human scene, restrained color";
    case "familyguy-cartoon":
      return "clean character-driven cartoon still, flat readable shapes, funny expressions, grounded everyday setting, not surreal";
    case "meme-reaction":
      return "short-form reaction meme still, expressive face, simple readable composition, playful but not psychedelic";
    case "data-heavy":
      return "data-driven visual cutaway, real objects, phones, money, people, job boards, expressive composition, no charts or readable text";
    case "mixed-fast":
      return "fast-cut social video still, clear subject, punchy color accents, realistic or sitcom-adjacent, not chaotic";
    default:
      return "balanced short-form B-roll still, realistic tech-news editorial or clean character-driven cartoon style";
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function bufferToDataUrl(bytes: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

function compactPromptText(value: string): string {
  return value
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\b[\w.-]+\.(?:com|co|ai|io|net|org)\b/gi, "")
    .replace(/[{}\[\]"'`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function visualThemeFromText(text: string): string {
  const lower = text.toLowerCase();
  const themes: string[] = [];
  const addTheme = (theme: string) => {
    if (!themes.includes(theme)) {
      themes.push(theme);
    }
  };

  if (/\b(azure|docker|kubernetes|aws|gcp|cloud|devops|server|infrastructure)\b/i.test(lower)) {
    addTheme("cloud-skills pressure");
  }
  if (/\b(linkedin|connection request|manager|hr|recruiter|outreach|networking)\b/i.test(lower)) {
    addTheme("professional networking outreach pressure");
  }
  if (/\b(layoff|laid off|job cuts|fired|headcount)\b/i.test(lower)) {
    addTheme("office job-cuts anxiety");
  }
  if (/\b(live coding|coding round|code screen|technical round|leetcode|algorithm|debug|terminal|ide|whiteboard|interviewer)\b/i.test(lower)) {
    addTheme("coding interview pressure");
  }
  if (/\b(camera|call|meeting|screen share|live call|interview call|zero warning|freeze|blank|choke)\b/i.test(lower)) {
    addTheme("sudden camera-on interview panic");
  }
  if (/\b(resume|application|job board|ghosted|no reply|waiting|hiring manager|ats)\b/i.test(lower)) {
    addTheme("job-search silence and confusion");
  }
  if (/\b(salary|pay|offer|bonus|money|comp|tc|discount|coupon)\b/i.test(lower)) {
    addTheme("money and offer pressure");
  }
  if (/\b(peter|stewie)\b/i.test(lower)) {
    addTheme("Peter shocked while Stewie looks smug");
  }

  if (themes.length > 0) {
    return themes.slice(0, 4).join(", ");
  }

  const stopWords = new Set([
    "the",
    "and",
    "that",
    "this",
    "with",
    "from",
    "your",
    "you",
    "are",
    "was",
    "were",
    "for",
    "but",
    "not",
    "wait",
    "dude",
    "bro",
    "peter",
    "stewie",
    "picture",
    "imagine",
    "line",
    "spoken",
    "moment",
  ]);
  const keywords = compactPromptText(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4 && !stopWords.has(word))
    .slice(0, 8);
  return keywords.length > 0 ? `${keywords.join(" ")} pressure` : "job-market pressure";
}

function replaceExactDialogue(prompt: string, spokenText: string, replacement: string): string {
  const compactText = compactPromptText(spokenText);
  if (compactText.length < 12) {
    return prompt;
  }
  const pattern = escapeRegExp(compactText).replace(/\\ /g, "\\s+");
  return prompt.replace(new RegExp(pattern, "gi"), replacement);
}

function sanitizeSyntheticGenerationPrompt(
  prompt: string,
  segment: PlannedSegment,
): string {
  const theme = visualThemeFromText(
    [
      segment.text,
      segment.brollPlan?.searchQuery ?? "",
      segment.brollPlan?.visualReason ?? "",
    ].join(" "),
  );
  let cleaned = compactPromptText(prompt);
  cleaned = replaceExactDialogue(cleaned, segment.text, theme)
    .replace(/\b(?:for|from|about|in)\s+this\s+(?:spoken\s+)?line\s*:\s*[^.]+/gi, `for this visual theme: ${theme}`)
    .replace(/\breact to this moment\s*:\s*[^.]+/gi, `react to this visual theme: ${theme}`)
    .replace(/\bspoken line\b/gi, "visual beat")
    .replace(/\bline text\b/gi, "visual theme")
    .replace(/\blayoff notices?\b/gi, "office job-cuts anxiety")
    .replace(/\bhiring boards?\b/gi, "hiring-room scene")
    .replace(/\bjob boards?\b/gi, "blank job-search screens")
    .replace(/\bcode editor\b/gi, "laptop with abstract unreadable interface blocks")
    .replace(/\bterminal\b/gi, "laptop with abstract unreadable interface blocks")
    .replace(/\bgithub repo\b/gi, "generic code-collaboration screen made of abstract blocks")
    .replace(/\b(?:venmo|paypal|cash app|bank account|payout notification|payment notification)\b/gi, "abstract phone with a blank colored notification rectangle")
    .replace(/\$\s*\d+(?:[,.]\d+)?(?:\s*[kmb])?/gi, "abstract payment pressure with no currency and no visible numbers")
    .replace(/\b\d+(?:[,.]\d+)?\s*(?:dollars?|usd|per hour|an hour|\/hr|hr)\b/gi, "abstract payment pressure with no currency and no visible numbers")
    .replace(/\b(?:cash|dollar bills?|banknotes?|currency|money bills?)\b/gi, "abstract colored tokens")
    .replace(/\b(?:payout|payment|payday|paid)\b/gi, "abstract reward moment")
    .replace(/\bcamera roll\b/gi, "phone gallery grid of tiny blank photo thumbnails")
    .replace(/\bphoto grid\b/gi, "grid of tiny blank photo thumbnails")
    .replace(/\bui\b/gi, "abstract unreadable interface")
    .replace(/\bwhiteboard\b/gi, "blank whiteboard")
    .replace(/\bcharts?\b/gi, "physical contrast")
    .replace(/\bgraphs?\b/gi, "physical contrast")
    .replace(/\breadable text\b/gi, "visible text")
    .replace(/\s+/g, " ")
    .trim();

  return [
    cleaned,
    `Visual theme only: ${theme}.`,
    NO_TEXT_GENERATED_BROLL_INSTRUCTIONS,
  ].join(" ");
}

function characterReactionDescriptor(): string {
  const peter = CHARACTERS.peter;
  const stewie = CHARACTERS.stewie;
  return [
    "Use the recurring characters by name, without adding logos, captions, speech bubbles, or readable text.",
    peter ? `Peter: ${peter.visualDescription}` : "Peter: a round cartoon suburban dad in a white shirt with round glasses and a goofy expression.",
    stewie ? `Stewie: ${stewie.visualDescription}` : "Stewie: a small cartoon baby with an oval head, overalls, and a smug expression.",
    "Keep them expressive, cleanly outlined, bright, and fully visible with safe margins: no cropped faces, no cut-off heads, no cut-off hands, no cut-off bodies.",
  ].join(" ");
}

function buildSyntheticBrollPrompt(segment: PlannedSegment, visualStyle?: CreativeVisualStyle): string {
  const plan = segment.brollPlan;
  const basePrompt = plan?.generationPrompt.trim();
  if (basePrompt) {
    const characterContext =
      plan?.visualType === "reaction_meme" || /\b(peter|stewie)\b/i.test(basePrompt)
        ? `${characterReactionDescriptor()} `
        : "";
    const characterOnlyGuard =
      characterContext && hasSyntheticTextRisk(segment)
        ? "Make this a clean character reaction only: faces, posture, simple blank background, no props, no devices, no money, no documents, no keyboards, no screens. "
        : "";
    const prompt = `${brollStyleDescriptor(visualStyle)}. ${characterContext}${characterOnlyGuard}${basePrompt}`;
    return sanitizeSyntheticGenerationPrompt(prompt, segment);
  }

  const visualType = plan?.visualType ?? "generated";
  const subject = visualThemeFromText([
    plan?.searchQuery ?? "",
    segment.text,
    plan?.visualReason ?? "",
  ].join(" "));

  const style =
    `${brollStyleDescriptor(visualStyle)}, vertical split-screen friendly cutaway, clear image-first composition, natural colors with punchy blue green yellow or pink accents, funny but not surreal, not a corporate slide, not a text card, not a chart card, not an icon board, not a stock photo, not horror, not doom, not psychedelic, not acid-trip, not toxic gas, not poison fog, not emoji mascot, not giant smiley face, not demonic, avoid red and orange dominated palettes`;

  if (visualType === "company_visual") {
    return sanitizeSyntheticGenerationPrompt(`${style}. A tech-company scene inspired by this visual theme: ${subject}. Use offices, blank devices, recruiters, engineers, hiring-room tension, office job-cuts anxiety, or city buildings. Keep it semi-realistic or clean character-driven cartoon style. No real logos, labels, signs, letters, or numbers.`, segment);
  }
  if (visualType === "person_visual") {
    return sanitizeSyntheticGenerationPrompt(`${style}. A symbolic scene about a famous tech person or executive moment: ${subject}. Use an office, stage, interview, or press-conference vibe. Make it generic and caricature-like, not a photorealistic fake portrait. No labels, captions, letters, or numbers.`, segment);
  }
  if (visualType === "data_visual") {
    return sanitizeSyntheticGenerationPrompt(`${style}. A visual metaphor for a data shock: ${subject}. Use human reaction, abstract colored tokens, blank phones, office props, blank screens, or physical scale contrast. Avoid charts, graphs, dashboards, numbers as text, currency, and infographic layouts.`, segment);
  }
  if (visualType === "reaction_meme") {
    return sanitizeSyntheticGenerationPrompt(`${style}. ${characterReactionDescriptor()} A reaction image for this visual theme: ${subject}. Show Peter and Stewie reacting in the same scene, with Peter confused, shocked, panicking, excited, or mind-blown, and Stewie looking smug, skeptical, or sharply unimpressed.`, segment);
  }
  if (visualType === "playbook_visual") {
    return sanitizeSyntheticGenerationPrompt(`${style}. A visual metaphor for a broken process or confusing playbook: ${subject}. Use a waiting room, maze, door hallway, messy desk, inbox chaos, or Peter and Stewie reacting to the broken process. Avoid flowcharts, checklists, and labels.`, segment);
  }

  return sanitizeSyntheticGenerationPrompt(`${style}. Visualize this theme as a comedic but grounded meme scene: ${subject}.`, segment);
}

function generatedBrollTitle(plan: PlannedBroll): string {
  switch (plan.visualType) {
    case "reaction_meme":
    case "reaction":
      return "Generated Peter and Stewie reaction";
    case "data_visual":
    case "chart":
      return "Generated data-shock visual";
    case "company_visual":
    case "person_visual":
      return "Generated news/entity visual";
    case "playbook_visual":
      return "Generated process-chaos visual";
    case "screenshot":
    case "source_receipt":
    case "proof":
      return "Generated proof-style visual";
    default:
      return "Generated scene B-roll";
  }
}

function generatedBrollQuery(segment: PlannedSegment): string | undefined {
  const plan = segment.brollPlan;
  if (!plan) {
    return undefined;
  }
  const query = [
    plan.searchQuery,
    plan.reactionQuery,
    plan.visualType === "reaction_meme" ? "Peter Stewie reaction" : "",
    segment.text,
  ]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" | ");
  return query ? query.slice(0, 220) : undefined;
}

const GENERIC_CARD_LINE_RE =
  /^(picture|it|this|that|there|here|peter|stewie|comment|wait|hold on|bro|dude|indeed|precisely|how quaint|pay attention|try not|source proof|data check|the proof|the data|202[0-9])$/i;

function normalizeVisualType(visualType: PlannedBroll["visualType"] | undefined): string {
  switch (visualType) {
    case "data_visual":
    case "chart":
      return "data_card";
    case "source_receipt":
    case "proof":
    case "proof_card":
    case "screenshot":
      return "source_receipt";
    case "playbook_visual":
      return "playbook_card";
    case "reaction_meme":
      return "reaction_card";
    default:
      return String(visualType ?? "none");
  }
}

function cleanCardLine(value: string): string | null {
  const line = value
    .replace(/^((Peter|Stewie):\s*)/i, "")
    .replace(/\s+/g, " ")
    .replace(/[“”"]/g, "")
    .trim()
    .replace(/[.!?]+$/g, "");

  if (line.length < 4 || GENERIC_CARD_LINE_RE.test(line)) {
    return null;
  }
  return line.length > 58 ? `${line.slice(0, 55).trim()}...` : line;
}

function extractSentences(text: string): string[] {
  return text
    .replace(/^((Peter|Stewie):\s*)/i, "")
    .split(/[.!?]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function numericTokens(text: string): string[] {
  return Array.from(text.matchAll(/\b\d+(?:\.\d+)?\b/g)).map((match) => match[0]);
}

function hasNonYearNumber(text: string): boolean {
  return numericTokens(text).some((token) => !/^20\d{2}$/.test(token) && !/^19\d{2}$/.test(token));
}

function extractDataCardLines(text: string): string[] {
  if (!hasNonYearNumber(text)) {
    return [];
  }

  const sentenceLines = extractSentences(text)
    .filter((sentence) => /\b\d+(?:\.\d+)?\b/.test(sentence))
    .map(cleanCardLine)
    .filter((line): line is string => Boolean(line));

  if (sentenceLines.length > 0) {
    return Array.from(new Set(sentenceLines)).slice(0, 3);
  }

  const phraseLines = Array.from(
    text.matchAll(/\b\d+(?:\.\d+)?\s*(?:thousand|million|billion|percent|dollars|jobs|people|employees|engineers|users|candidates|roles|offers|interviews|applications)?\b/gi),
  )
    .map((match) => cleanCardLine(match[0]))
    .filter((line): line is string => typeof line === "string" && hasNonYearNumber(line));

  return Array.from(new Set(phraseLines)).slice(0, 3);
}

function extractPlaybookCardLines(text: string): string[] {
  const lines = extractSentences(text)
    .filter((sentence) =>
      /\b(step\s*[1-5]|first|second|third|fourth|fifth|playbook|rule|sequence|process|stage|order|checklist|tracker|reminder|team matching|hiring committee|candidate packet|packet|limbo|matched|interview loop)\b/i.test(sentence),
    )
    .map(cleanCardLine)
    .filter((line): line is string => Boolean(line));

  return Array.from(new Set(lines)).slice(0, 4);
}

function hasProcessSignal(text: string): boolean {
  return /\b(sequence|process|stage|order|checklist|tracker|reminder|team matching|hiring committee|candidate packet|packet|limbo|matched|interview loop|onsite|screen|rounds?)\b/i.test(text);
}

function hasCompanySignal(text: string): boolean {
  return /\b(microsoft|nvidia|amazon|google|meta|openai|anthropic|atlassian|luel|kled|paypal|venmo|solana|scale ai|hugging face|databricks|apple|tesla|salesforce|oracle|bloomberg|visa|bny|github|linkedin|leetcode|faang)\b/i.test(text);
}

function extractSourceReceiptLines(text: string, query: string): string[] {
  const source = `${text} ${query}`;
  const hasReceiptSignal =
    /\b(github|repo|article|news|report|posting|posted|job posting|website|site|linkedin|glassdoor|reuters|bloomberg|axios|wsj|techcrunch|fortune|usatoday|usa today|microsoft|nvidia|amazon|google|meta|openai|anthropic|atlassian|luel|kled|paypal|venmo|scale ai|hugging face|databricks|dataset|training data|sam altman|andrew ng|jensen huang|satya nadella)\b/i.test(source);

  if (!hasReceiptSignal) {
    return [];
  }

  const queryLine = cleanCardLine(query);
  const textLine = extractSentences(text)
    .map(cleanCardLine)
    .find((line): line is string => typeof line === "string" && !GENERIC_CARD_LINE_RE.test(line));
  const lines = [queryLine, textLine].filter((line): line is string => typeof line === "string");
  return Array.from(new Set(lines)).slice(0, 3);
}

function resolveCardBroll(segment: PlannedSegment, company: CompanyConfig): {
  url: string;
  source: "generated";
  mediaType: "image";
  title: string;
  query?: string;
} | null {
  const rawVisualType = segment.brollPlan?.visualType;
  const source = `${segment.text} ${segment.brollPlan?.searchQuery ?? ""} ${segment.brollPlan?.visualReason ?? ""}`;
  const visualType =
    (rawVisualType === "company_visual" || rawVisualType === "person_visual") && hasNonYearNumber(source)
      ? "data_card"
    : rawVisualType === "company_visual" || rawVisualType === "person_visual"
        ? "none"
    : rawVisualType === "source_receipt" && hasNonYearNumber(source)
      ? "data_card"
    : rawVisualType === "reaction_meme"
        ? "none"
    : rawVisualType === "source_receipt" && hasProcessSignal(source)
        ? "playbook_card"
    : rawVisualType === "source_receipt"
      ? "none"
    : normalizeVisualType(rawVisualType);
  if (
    visualType !== "data_card" &&
    visualType !== "source_receipt" &&
    visualType !== "playbook_card" &&
    visualType !== "chart"
  ) {
    return null;
  }

  if (mentionsProductUiOrPricing(source, company)) {
    return null;
  }

  const kind =
    visualType === "playbook_card"
      ? "playbook_card"
      : visualType === "source_receipt"
        ? "source_receipt"
        : "data_card";
  const title =
    kind === "playbook_card"
      ? "THE PLAYBOOK"
      : kind === "source_receipt"
        ? "SOURCE RECEIPT"
        : "DATA SHOCK";
  const lines =
    kind === "playbook_card"
      ? extractPlaybookCardLines(segment.text)
      : kind === "source_receipt"
        ? extractSourceReceiptLines(segment.text, segment.brollPlan?.searchQuery ?? "")
        : extractDataCardLines(segment.text);
  const fallbackLines =
    lines.length > 0
      ? lines
      : kind === "playbook_card" && hasProcessSignal(source)
        ? extractSentences(segment.text).map(cleanCardLine).filter((line): line is string => Boolean(line)).slice(0, 3)
        : kind === "source_receipt" && hasCompanySignal(source)
          ? [
              cleanCardLine(segment.brollPlan?.searchQuery ?? ""),
              cleanCardLine(segment.text),
            ].filter((line): line is string => Boolean(line)).slice(0, 3)
          : [];
  if (fallbackLines.length === 0) {
    return null;
  }

  return {
    url: encodeCardBroll({
      kind,
      eyebrow: company.followHandle.toUpperCase(),
      title,
      lines: fallbackLines,
    }),
    source: "generated",
    mediaType: "image",
    title,
    query: segment.brollPlan?.searchQuery || segment.text,
  };
}

function resolveCtaCardBroll(segment: PlannedSegment, company: CompanyConfig): {
  url: string;
  source: "generated";
  mediaType: "image";
  title: string;
  query?: string;
} {
  const source = `${segment.text} ${segment.brollPlan?.searchQuery ?? ""}`.trim();
  const commentKeyword = /\bcomment\s+([A-Z0-9]{2,16})\b/i.exec(source)?.[1]?.toUpperCase();
  const codeKeyword = /\b(?:use|code)\s+([A-Z0-9][A-Z0-9_-]{2,24})\b/i.exec(source)?.[1]?.toUpperCase();
  const keyword = commentKeyword ?? codeKeyword ?? "INFO";
  const title = commentKeyword ? `COMMENT ${keyword}` : codeKeyword ? `USE CODE ${keyword}` : "COMMENT FOR THE LIST";
  const promise = cleanCardLine(source) ?? "I will send the checklist";
  return {
    url: encodeCardBroll({
      kind: "cta_card",
      eyebrow: company.followHandle.toUpperCase(),
      title,
      lines: [promise].filter(Boolean).slice(0, 2),
    }),
    source: "generated",
    mediaType: "image",
    title,
    query: segment.brollPlan?.searchQuery || segment.text,
  };
}

function unsafeGeneratedOrSearchVisual(
  resolved: {
    url: string;
    source: "manual" | "google" | "brave" | "generated" | "klipy" | "giphy";
    title?: string;
    query?: string;
  },
  segment: PlannedSegment,
  company: CompanyConfig,
): string | null {
  const visualText = [
    resolved.url,
    resolved.title ?? "",
    resolved.query ?? "",
    segment.text,
    segment.brollPlan?.searchQuery ?? "",
    segment.brollPlan?.generationPrompt ?? "",
  ].join(" ").toLowerCase();

  const fakeBrandOrDomain =
    /\binterviewcoder\.(it|com|ai|io|net)\b/.test(visualText);
  const fakePricing =
    /\$(9|12|15)\b|\b(9|12|15)\s*(dollars|per month|\/month|month)\b|\b(basic|premium|choose plan|pricing table|limited-time offer|50 percent off)\b/.test(
      visualText,
    );
  const wantsProductUi = mentionsProductUiOrPricing(visualText, company);
  const irrelevantCoinOrCurrency =
    /\b(money-coin\.gif|bank rossii|банк россии|russian coin|ruble|rouble|numismatic|commemorative coin|silver coin|central bank coin|coin animation)\b/.test(
      visualText,
    );

  if (fakeBrandOrDomain || fakePricing) {
    return "visual contains unsafe fake InterviewCoder branding or pricing";
  }
  if (irrelevantCoinOrCurrency) {
    return "visual is irrelevant coin/currency imagery";
  }
  if (resolved.source !== "manual" && wantsProductUi) {
    return "product UI or pricing visuals must use a real manual screenshot, not generated/search B-roll";
  }
  return null;
}

function unsafeDapitalResolvedBroll(
  resolved: {
    url: string;
    source: "manual" | "google" | "brave" | "generated" | "klipy" | "giphy";
    title?: string;
    query?: string;
  },
  segment: PlannedSegment,
  sopSlotType: PlannedBroll["sopSlotType"] | undefined,
): string | null {
  const text = [
    resolved.url,
    resolved.title ?? "",
    resolved.query ?? "",
    segment.brollPlan?.sopSlotType ?? "",
    segment.brollPlan?.visualType ?? "",
  ].join(" ");
  const approvedLibrary = /\bdapital-approved-library\b/i.test(text);
  const hasSlotMarker = (slot: string) => new RegExp(`\\b${slot}\\b`, "i").test(text);

  if (
    resolved.url.startsWith("card://") ||
    /\b(generated:\/\/|parkourforge_generated|clean_market_context|vgs|self[-_ ]?made|generic_explainer_card|vgs_self_made_card)\b/i.test(text)
  ) {
    return "Dapital strict B-roll forbids VGS cards or self-made B-roll";
  }
  if (sopSlotType === "hook_graphic") {
    return approvedLibrary && hasSlotMarker("hook_graphic") && hasSlotMarker("hook_eligible")
      ? null
      : "Dapital hook slots must use the approved hook library";
  }
  if (sopSlotType === "reaction_meme") {
    return approvedLibrary && hasSlotMarker("reaction_meme")
      ? null
      : "Dapital reaction meme slots must use the approved user-provided meme pool";
  }
  if (sopSlotType === "product_bridge" || sopSlotType === "cta_card" || sopSlotType === "proof_source") {
    return approvedLibrary && hasSlotMarker(sopSlotType)
      ? null
      : "Dapital protected slots must use approved Dapital library assets";
  }
  if (resolved.source === "generated") {
    return /\bhorizontal\b|\b16:9\b|\bwidescreen\b/i.test(text) && !resolved.url.startsWith("card://")
      ? null
      : "Dapital AI generated mid-roll B-roll must be horizontal 16:9 imagery";
  }
  if (resolved.source === "manual" && approvedLibrary) {
    return null;
  }
  return "Dapital mid-roll B-roll must not fall back to generic search, Klipy, Giphy, or VGS cards";
}

function shouldPreferCuratedProofAsset(segment: PlannedSegment): boolean {
  const plan = segment.brollPlan;
  if (!plan) {
    return false;
  }
  const source = `${plan.visualType} ${plan.searchQuery} ${plan.reactionQuery} ${plan.visualReason} ${segment.text}`.toLowerCase();
  const curatedDomain =
    /\b(linkedin|connection request|recruiter dm|ats|application portal|rejection|offer letter|salary negotiation|layoff|hiring freeze|github repo|system design|calendar invite|interview invite|leetcode|coding interview|screen share|screen sharing|webcam|zoom|follow up|ghosting|technical interview|algorithm problem|code screen|live coding)\b/i.test(source);
  return curatedDomain && (
    plan.visualType === "screenshot" ||
    plan.visualType === "playbook_visual" ||
    normalizeVisualType(plan.visualType) === "source_receipt" ||
    hasCodingWorkflowText(source) ||
    requiresRealScreenshot(source)
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function findPhraseBounds(
  words: Word[],
  phrase: string,
): { start: number; end: number } | null {
  const normalizedPhrase = phrase
    .split(/\s+/)
    .map((token) => normalizeForMatch(token))
    .filter(Boolean);
  if (normalizedPhrase.length === 0) {
    return null;
  }

  const normalizedWords = words.map((word) => normalizeForMatch(word.text));
  for (
    let startIndex = 0;
    startIndex <= normalizedWords.length - normalizedPhrase.length;
    startIndex++
  ) {
    let matches = true;
    for (let offset = 0; offset < normalizedPhrase.length; offset++) {
      if (normalizedWords[startIndex + offset] !== normalizedPhrase[offset]) {
        matches = false;
        break;
      }
    }

    if (matches) {
      const endIndex = startIndex + normalizedPhrase.length - 1;
      return {
        start: words[startIndex].start,
        end: words[endIndex].end,
      };
    }
  }

  if (normalizedPhrase.length === 1) {
    const matchIndex = normalizedWords.findIndex(
      (token) => token === normalizedPhrase[0],
    );
    if (matchIndex !== -1) {
      return {
        start: words[matchIndex].start,
        end: words[matchIndex].end,
      };
    }
  }

  return null;
}

function resolveBrollWindow(
  words: Word[],
  durationSec: number,
  anchorPhrase: string | null,
  isAnimated = false,
  forceOpening = false,
  targetWindow?: { startSec?: number; durationSec?: number },
): { start: number; end: number } {
  const animatedBonus = isAnimated ? 0.5 : 0;

  if (durationSec <= 1.1) {
    return { start: 0, end: durationSec };
  }

  if (targetWindow && typeof targetWindow.startSec === "number") {
    const start = clamp(targetWindow.startSec, 0, Math.max(0, durationSec - 0.75));
    const requestedHold =
      typeof targetWindow.durationSec === "number"
        ? targetWindow.durationSec
        : isAnimated
          ? 3.0
          : 2.4;
    const maxHold = isAnimated ? 3.6 : 3.0;
    const hold = clamp(requestedHold + animatedBonus * 0.35, 0.9, maxHold);
    return {
      start,
      end: clamp(start + hold, Math.min(durationSec, start + 0.75), durationSec),
    };
  }

  if (forceOpening) {
    const targetEnd = Math.min(durationSec, 3.2 + animatedBonus);
    return {
      start: 0,
      end: Math.max(Math.min(durationSec, 1.25), targetEnd),
    };
  }

  const phraseBounds =
    anchorPhrase && words.length > 0
      ? findPhraseBounds(words, anchorPhrase)
      : null;

  if (phraseBounds) {
    const start = clamp(phraseBounds.start - 0.15, 0, durationSec);
    const maxHold = isAnimated ? 3.2 : 2.6;
    const uncappedEnd = Math.max(phraseBounds.end + 0.75 + animatedBonus, start + 1.2);
    const end = clamp(
      uncappedEnd,
      start + 0.3,
      Math.min(durationSec, start + maxHold),
    );
    return { start, end };
  }

  const defaultStart = clamp(durationSec * 0.08, 0, durationSec - 1.2);
  const maxDefaultHold = isAnimated ? 3.0 : 2.35;
  const defaultEnd = clamp(
    Math.max(defaultStart + 1.2, defaultStart + Math.min(maxDefaultHold, durationSec * 0.58 + animatedBonus)),
    defaultStart + 0.3,
    durationSec,
  );
  return { start: defaultStart, end: defaultEnd };
}

async function chooseBestImageCandidate(
  segment: PlannedSegment,
  candidates: SearchImageCandidate[],
  usedBrollUrls?: Set<string>,
): Promise<SearchImageCandidate | null> {
  const prepared: VisionCandidate[] = [];
  const rankedCandidates = rankSearchImageCandidates(candidates, segment, usedBrollUrls);

  for (const candidate of rankedCandidates) {
    if (looksLikeGenericStockCandidate(candidate)) {
      continue;
    }

    const downloaded = await fetchImage(candidate.imageUrl);
    if (!downloaded) {
      continue;
    }

    prepared.push({ ...candidate, downloaded });
    if (prepared.length >= VISION_REVIEW_LIMIT) {
      break;
    }
  }

  if (prepared.length === 0) {
    return null;
  }

  const prompt = [
    "Choose the single best B-roll image for this spoken line.",
    `Line text: ${segment.text}`,
    `Search query: ${segment.brollPlan?.searchQuery ?? ""}`,
    `Visual role: ${segment.brollPlan?.visualType ?? "none"}`,
    "The image will appear briefly in the top half of a vertical video.",
    "Accept screenshots only when the line is about apps, phones, websites, messages, camera rolls, or real source pages.",
    "Reject blurry, low-quality, heavily watermarked, collaged, or unrelated images.",
    "Reject generic stock portraits, headache/stress photos, white-background square photos, fake UI, fake pricing, chart-only images, text-only images, icon boards, meme captions, speech bubbles, dialogue panels, and anything that looks AI-generated.",
    "The winner must be instantly understandable in under 2 seconds and make the line feel more viral, not merely relevant.",
    "Prefer images that create curiosity, proof, or emotional contrast: real screenshots, recognizable source context, absurd job-market evidence, concrete product/resource pages, or a visually funny human situation.",
    "Prefer image-first brainrot-native cutaways: real company photos, real person photos, phone camera-roll screens, payout/phone screenshots, generated Peter/Stewie reaction stills, GIF-like reactions, job posting screenshots, or concrete human scenes.",
    "If the visual role is company_visual, the winner must clearly relate to the named company.",
    "If the visual role is person_visual, the winner must clearly show or identify the named real person.",
    "If the visual role is data_visual, prefer human/money/job-market visuals or real screenshots with context. Do not choose abstract charts unless the screenshot itself is the source.",
    "If none are good enough, return an empty winnerId.",
  ].join("\n");

  try {
    const result = await openaiBrollStructuredOutput<VisionResult>({
      prompt,
      schemaName: "broll_candidate_choice",
      maxOutputTokens: 1400,
      imageInputs: prepared.map((candidate) => ({
        label:
          `Candidate ${candidate.id}\n` +
          `Title: ${candidate.title}\n` +
          `Source: ${candidate.source}\n` +
          `Page URL: ${candidate.pageUrl}`,
        dataUrl: candidate.downloaded.dataUrl,
      })),
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          winnerId: { type: "string" },
          analyses: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                id: { type: "string" },
                usable: { type: "boolean" },
                relevanceScore: { type: "number" },
                visualQualityScore: { type: "number" },
                watermarkRiskScore: { type: "number" },
                notes: { type: "string" },
              },
              required: [
                "id",
                "usable",
                "relevanceScore",
                "visualQualityScore",
                "watermarkRiskScore",
                "notes",
              ],
            },
          },
        },
        required: ["winnerId", "analyses"],
      },
    });

    const winner = prepared.find((candidate) => candidate.id === result.winnerId);
    const winnerAnalysis = result.analyses.find(
      (analysis) => analysis.id === result.winnerId,
    );

    if (
      !winner ||
      !winnerAnalysis ||
      !winnerAnalysis.usable ||
      winnerAnalysis.relevanceScore < 72 ||
      winnerAnalysis.visualQualityScore < 62 ||
      winnerAnalysis.watermarkRiskScore > 35
    ) {
      return null;
    }

    return winner;
  } catch (error) {
    console.warn(
      "[broll] OpenAI verification failed, skipping image search candidate:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

async function reviewGeneratedBrollForText(
  bytes: Buffer,
  prompt: string,
): Promise<GeneratedBrollTextReview> {
  try {
    return await openaiBrollStructuredOutput<GeneratedBrollTextReview>({
      prompt: [
        "Review this generated B-roll candidate for visible text.",
        "Return usable=false if the image contains any readable or pseudo-readable words, letters, numbers, subtitles, captions, labels, UI copy, chart labels, sign text, speech bubbles, thought bubbles, logo text, or watermark text.",
        "Be strict: reject comic panels with dialogue balloons, meme captions, posters, sticky notes, whiteboard writing, screen text, job-board text, badges, or any letters/numbers even if the content is only partly readable.",
        "Accept only picture-only B-roll: people, objects, blank screens, abstract unreadable interface blocks, expressions, and physical scenes.",
        "Generation prompt, for context only:",
        prompt,
      ].join("\n"),
      schemaName: "generated_broll_text_review",
      maxOutputTokens: 700,
      imageInputs: [
        {
          label: "Generated B-roll candidate",
          dataUrl: bufferToDataUrl(bytes, "image/png"),
        },
      ],
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          usable: { type: "boolean" },
          hasVisibleText: { type: "boolean" },
          hasSpeechBubble: { type: "boolean" },
          hasReadableLettersOrNumbers: { type: "boolean" },
          hasLogoOrWatermarkText: { type: "boolean" },
          notes: { type: "string" },
        },
        required: [
          "usable",
          "hasVisibleText",
          "hasSpeechBubble",
          "hasReadableLettersOrNumbers",
          "hasLogoOrWatermarkText",
          "notes",
        ],
      },
    });
  } catch (error) {
    console.warn(
      "[broll] Generated-image text review failed:",
      error instanceof Error ? error.message : String(error),
    );
    return {
      usable: false,
      hasVisibleText: true,
      hasSpeechBubble: false,
      hasReadableLettersOrNumbers: true,
      hasLogoOrWatermarkText: false,
      notes: "Text review failed; rejecting generated B-roll to avoid text-on-image artifacts.",
    };
  }
}

async function resolveManualBroll(
  fileName: string,
): Promise<{ url: string; source: "manual"; mediaType: "image" | "gif" | "video" }> {
  const parts = fileName.split(/[\\/]+/).filter(Boolean);
  if (
    path.isAbsolute(fileName) ||
    parts.length === 0 ||
    parts.some((part) => !SAFE_ASSET_SEGMENT.test(part))
  ) {
    throw new Error("Manual B-roll path must be a safe path inside public/assets.");
  }

  const root = path.resolve(ASSETS_DIR);
  const assetPath = path.resolve(root, ...parts);
  if (assetPath === root || !assetPath.startsWith(`${root}${path.sep}`)) {
    throw new Error("Manual B-roll path must stay inside public/assets.");
  }

  const assetUrlPath = parts.join("/");
  const lowerUrlPath = assetUrlPath.toLowerCase();
  await access(assetPath);
  const mediaType = lowerUrlPath.endsWith(".mp4")
    ? "video"
    : lowerUrlPath.endsWith(".gif")
      ? "gif"
      : "image";
  return {
    url: `/assets/${assetUrlPath}`,
    source: "manual",
    mediaType,
  };
}

async function loadLocalReactionAssets(): Promise<LocalReactionAsset[]> {
  if (localReactionAssetsCache) {
    return localReactionAssetsCache;
  }

  try {
    const raw = await readFile(REACTION_MANIFEST_PATH, "utf8");
    const parsed = JSON.parse(raw) as { assets?: unknown };
    const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
    const normalizedAssets: LocalReactionAsset[] = [];
    for (const asset of assets) {
      const item = asset as Partial<LocalReactionAsset>;
      if (typeof item.file !== "string" || !item.file.startsWith("reactions/")) {
        continue;
      }
      normalizedAssets.push({
        file: item.file,
        category: typeof item.category === "string" ? item.category : "reaction",
        title: typeof item.title === "string" ? item.title : item.file,
        tags: Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string") : [],
        autoUse: item.autoUse !== false,
        license: typeof item.license === "string" ? item.license : undefined,
        source: typeof item.source === "string" ? item.source : undefined,
        sourceUrl: typeof item.sourceUrl === "string" ? item.sourceUrl : undefined,
        priority: typeof item.priority === "number" ? item.priority : undefined,
      });
    }
    localReactionAssetsCache = normalizedAssets;
  } catch {
    localReactionAssetsCache = [];
  }

  return localReactionAssetsCache ?? [];
}

function localReactionMediaType(file: string): "image" | "gif" | "video" {
  const lower = file.toLowerCase();
  if (lower.endsWith(".mp4") || lower.endsWith(".webm") || lower.endsWith(".mov")) {
    return "video";
  }
  if (lower.endsWith(".gif")) {
    return "gif";
  }
  return "image";
}

function canAutoUseLocalReactionAsset(asset: LocalReactionAsset): boolean {
  if (asset.autoUse === false) {
    return false;
  }
  const license = asset.license ?? "";
  return !/\bGPL\b|CC BY-SA/i.test(license);
}

function scoreLocalReactionAsset(queryText: string, asset: LocalReactionAsset): number {
  const haystack = normalizeLooseText(
    [
      asset.category,
      asset.title,
      ...asset.tags,
    ].join(" "),
  );
  const query = normalizeLooseText(queryText);
  const queryWords = query.split(/\s+/).filter((word) => word.length >= 3);
  let score = Math.max(0, Math.min(10, ((asset.priority ?? 0) - 80) / 2));
  if (/\.(mp4|webm|mov)$/i.test(asset.file)) {
    score += 2.5;
  } else if (/\.gif$/i.test(asset.file)) {
    score -= 3;
  } else if (/\.svg$/i.test(asset.file)) {
    score += 1.5;
  }
  for (const word of queryWords) {
    if (haystack.includes(word)) {
      score += 3;
    }
  }

  const categoryBoosts: Array<[RegExp, string[]]> = [
    [/\b(wait|waiting|slow|timeout|deadline|timer|clock|stuck|queue)\b/i, ["waiting", "loading"]],
    [/\b(confused|what|question|huh|math|lost|side eye|suspicious|fishy|calculation|numbers?|awkward|dude|bro|stage|chewing)\b/i, ["confused", "confusion", "confused_math", "thinking", "side_eye", "shocked", "comment_chaos"]],
    [/\b(facepalm|mistake|dumb|stupid|again|brutal|diabolical|awkward|stage|chewing)\b/i, ["facepalm", "side_eye", "shocked", "cooked"]],
    [/\b(cooked|over|doomed|rip|dead|destroyed|wrecked|damage|brutal|job market)\b/i, ["cooked", "facepalm", "shocked"]],
    [/\b(brain|mind|freeze|blank|think|thinking|forgot|choke|processing|buffering|mind blown|realization|wild|insane)\b/i, ["brain", "thinking", "confusion", "mind_blown", "brain_freeze", "brain_buffering"]],
    [/\b(panic|crash|error|bug|fail|failed|meltdown|code|leetcode|typing|keyboard|debug|computer|terminal)\b/i, ["panic", "computer_reaction", "computer_meltdown", "loading", "typing", "typing_fast", "typing_panic", "error_meltdown"]],
    [/\b(money|salary|pay|paid|cash|dollar|offer|comp|tc|bonus|payout|venmo|side hustle|hour)\b/i, ["money", "celebration", "money_rain", "offer", "empty_wallet"]],
    [/\b(win|finally|success|celebrate|offer|hired|accepted|opportunity|moment)\b/i, ["celebration", "money", "offer", "main_character"]],
    [/\b(ghosted|ghost|recruiter|reply|response|invisible|resume|application|ats)\b/i, ["ghosted", "facepalm", "waiting", "npc_loop"]],
    [/\b(chart|graph|percent|percentage|up|down|layoff|laid off|hiring|jobs|headcount|data|metric)\b/i, ["money", "confusion", "confused_math", "mind_blown", "shocked", "receipt_leak"]],
    [/\b(receipt|proof|caught|screenshot|source|leak|exposed|posted|evidence|called out)\b/i, ["proof", "receipt_leak", "shocked", "popcorn_drama"]],
    [/\b(red flag|warning|risk|risky|reject|rejected|blocked|bad sign|unsafe)\b/i, ["red_flag", "facepalm", "side_eye"]],
    [/\b(comment section|comments?|replies|ratio|no way|bro what|internet|viral|timeline)\b/i, ["comment_chaos", "doomscroll", "popcorn_drama"]],
    [/\b(delulu|cope|copium|denial|fantasy|manifest|dream|believe|wishful)\b/i, ["copium", "side_eye"]],
    [/\b(npc|loop|automated|robotic|copy paste|same answer|same thing|repetitive)\b/i, ["npc_loop", "typing_panic"]],
    [/\b(drama|controversy|fight|watching|popcorn|messy|called out)\b/i, ["popcorn_drama", "comment_chaos"]],
    [/\b(phone|camera roll|scroll|feed|creator|record|recording|video data|voice data|dataset|training data|contributor|luel|kled|photos?|upload)\b/i, ["doomscroll", "main_character", "empty_wallet", "receipt_leak"]],
  ];

  for (const [pattern, categories] of categoryBoosts) {
    if (pattern.test(queryText) && categories.includes(asset.category)) {
      score += 8;
    }
  }

  return score;
}

async function resolveLocalReactionBroll(
  segment: PlannedSegment,
  usedBrollUrls?: Set<string>,
  usedReactionCategories?: Set<string>,
): Promise<{
  url: string;
  source: "manual";
  mediaType: "image" | "gif" | "video";
  title?: string;
  query?: string;
  attributionUrl?: string;
  attributionSource?: string;
  category?: string;
} | null> {
  const assets = await loadLocalReactionAssets();
  if (assets.length === 0) {
    return null;
  }

  const queryText = [
    segment.brollPlan?.reactionQuery ?? "",
    segment.brollPlan?.searchQuery ?? "",
    segment.text,
  ].join(" ");
  const candidates = assets
    .filter(canAutoUseLocalReactionAsset)
    .map((asset) => {
      const url = `/assets/${asset.file}`;
      return {
        asset,
        url,
        score: scoreLocalReactionAsset(queryText, asset),
      };
    })
    .filter((candidate) => !usedBrollUrls?.has(candidate.url))
    .filter((candidate) => !usedReactionCategories?.has(candidate.asset.category))
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      const hashA = hashValue(`${queryText}:${a.asset.file}`);
      const hashB = hashValue(`${queryText}:${b.asset.file}`);
      return hashA.localeCompare(hashB);
    });

  const bestScore = candidates[0]?.score ?? 0;
  const strongPool = candidates
    .filter((candidate) => candidate.score >= Math.max(5, bestScore - 3))
    .slice(0, 3);
  const winner =
    strongPool.length > 0
      ? strongPool[
          Number.parseInt(hashValue(`${segment.id}:${queryText}:local-reaction`).slice(0, 8), 16) %
            strongPool.length
        ]
      : candidates[0];
  if (!winner || winner.score < 5) {
    return null;
  }

  return {
    url: winner.url,
    source: "manual",
    mediaType: localReactionMediaType(winner.asset.file),
    title: winner.asset.title,
    query: segment.brollPlan?.reactionQuery || segment.brollPlan?.searchQuery || segment.text,
    attributionUrl: winner.asset.sourceUrl,
    attributionSource: [winner.asset.source, winner.asset.license].filter(Boolean).join(" · ") || undefined,
    category: winner.asset.category,
  };
}

async function resolveReactionClipBroll(
  segment: PlannedSegment,
  usedBrollUrls?: Set<string>,
  usedReactionCategories?: Set<string>,
): Promise<{
  url: string;
  source: "manual" | "klipy" | "giphy";
  mediaType: "image" | "gif" | "video";
  title?: string;
  query?: string;
  attributionUrl?: string;
  attributionSource?: string;
  category?: string;
} | null> {
  const reactionQuery = segment.brollPlan?.reactionQuery?.trim();
  if (!reactionQuery) {
    return null;
  }

  const localReaction = await resolveLocalReactionBroll(
    segment,
    usedBrollUrls,
    usedReactionCategories,
  );
  if (localReaction) {
    return localReaction;
  }

  let klipyCandidates: Awaited<ReturnType<typeof searchKlipyGifs>> = [];
  try {
    klipyCandidates = await searchKlipyGifs(reactionQuery, 8);
  } catch (error) {
    console.warn(
      "[broll] Klipy reaction search failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
  const klipyPool = klipyCandidates
    .slice(0, 8)
    .filter((candidate) => {
      if (usedBrollUrls?.has(candidate.mp4Url)) return false;
      const aspectRatio = candidate.width > 0 && candidate.height > 0 ? candidate.width / candidate.height : 1;
      // Klipy does not report duration (<= 0 means unknown); only drop clips we know are too short.
      const durationOk = candidate.duration <= 0 || candidate.duration >= 0.5;
      return aspectRatio <= 2.2 && aspectRatio >= 0.35 && durationOk;
    })
    .sort((left, right) =>
      hashValue(`${segment.id}:${reactionQuery}:${left.mp4Url}`).localeCompare(
        hashValue(`${segment.id}:${reactionQuery}:${right.mp4Url}`),
      ),
    )
    .slice(0, 4);
  for (const candidate of klipyPool) {
    const downloaded = await fetchMedia(candidate.mp4Url);
    if (!downloaded) continue;
    const url = await cacheImageBytes(candidate.mp4Url, downloaded.bytes, downloaded.mimeType);
    return {
      url,
      source: "klipy",
      mediaType: "video",
      title: candidate.title,
      query: reactionQuery,
    };
  }

  let giphyCandidates: Awaited<ReturnType<typeof searchGiphyGifs>> = [];
  try {
    giphyCandidates = await searchGiphyGifs(reactionQuery, 8);
  } catch (error) {
    console.warn(
      "[broll] Giphy reaction search failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
  const giphyPool = giphyCandidates
    .slice(0, 8)
    .filter((candidate) => {
      if (usedBrollUrls?.has(candidate.mp4Url)) return false;
      const aspectRatio = candidate.width > 0 && candidate.height > 0 ? candidate.width / candidate.height : 1;
      return aspectRatio <= 2.2 && aspectRatio >= 0.35;
    })
    .sort((left, right) =>
      hashValue(`${segment.id}:${reactionQuery}:${left.mp4Url}`).localeCompare(
        hashValue(`${segment.id}:${reactionQuery}:${right.mp4Url}`),
      ),
    )
    .slice(0, 4);
  for (const candidate of giphyPool) {
    const downloaded = await fetchMedia(candidate.mp4Url);
    if (!downloaded) continue;
    const url = await cacheImageBytes(candidate.mp4Url, downloaded.bytes, downloaded.mimeType);
    return {
      url,
      source: "giphy",
      mediaType: "video",
      title: candidate.title,
      query: reactionQuery,
    };
  }

  return null;
}

function isProductBridgeText(text: string): boolean {
  return /\b(interviewcoder|interview coder|discount|interviewpeter20|coupon|promo code|use code|dm you|comment below)\b/i.test(text);
}

function hasCompanyMention(text: string, company: CompanyConfig): boolean {
  const aliases = [company.name, ...company.mentionAliases, company.id]
    .filter(Boolean)
    .map((value) => escapeRegExp(value));
  return new RegExp(`\\b(?:${aliases.join("|")})\\b`, "i").test(text);
}

function isCtaText(text: string): boolean {
  return /\b(comment|dm|send|checklist|template|download|link)\b/i.test(text) ||
    /\b(?:use|with|enter|promo|discount)\s+code\b/i.test(text);
}

function inferProtectedSlotTypeForResolver(
  segment: PlannedSegment,
  company: CompanyConfig,
): PlannedBroll["sopSlotType"] | undefined {
  const plan = segment.brollPlan;
  if (isCtaText(segment.text)) {
    return "cta_card";
  }
  if (hasCompanyMention(segment.text, company)) {
    return "product_bridge";
  }
  if (!plan) {
    return undefined;
  }
  if (plan.sopSlotType) {
    return plan.sopSlotType;
  }
  const source = `${segment.text} ${plan.searchQuery ?? ""} ${plan.visualReason ?? ""}`;
  if (
    plan.visualType === "screenshot" ||
    plan.visualType === "source_receipt" ||
    plan.visualType === "proof" ||
    plan.visualType === "chart" ||
    plan.visualType === "data_card" ||
    plan.visualType === "proof_card" ||
    /\b(github|repo|source|article|news|salary|compensation|data|report|official|website|site|linkedin|levels\.? ?fyi)\b/i.test(source)
  ) {
    return "proof_source";
  }
  return undefined;
}

function protectedTextBrollPlan(
  segment: PlannedSegment,
  company: CompanyConfig,
  slotType: PlannedBroll["sopSlotType"],
): PlannedBroll | null {
  if (slotType === "product_bridge") {
    return {
      decisionSource: "inferred",
      sopSlotType: "product_bridge",
      visualType: "company_visual",
      searchQuery: `${company.name} product homepage app UI`,
      reactionQuery: "",
      generationPrompt: "",
      anchorPhrase: segment.text,
      confidence: 0.82,
      visualReason: "Resolver inferred product bridge from a direct brand mention without a planner B-roll slot.",
      targetStartSec: 0,
      targetDurationSec: 2.4,
    };
  }
  if (slotType === "cta_card") {
    return {
      decisionSource: "inferred",
      sopSlotType: "cta_card",
      visualType: "playbook_card",
      searchQuery: "",
      reactionQuery: "",
      generationPrompt: "",
      anchorPhrase: segment.text,
      confidence: 0.8,
      visualReason: "Resolver inferred CTA card from comment, DM, checklist, template, download, link, or discount-code wording.",
      targetStartSec: 0,
      targetDurationSec: 2.4,
    };
  }
  return null;
}

function shouldUseBrandReferenceForProof(company: CompanyConfig, segment: PlannedSegment): boolean {
  const text = `${segment.text} ${segment.brollPlan?.searchQuery ?? ""} ${segment.brollPlan?.visualReason ?? ""}`;
  if (company.mentionAliases.some((alias) => new RegExp(`\\b${escapeRegExp(alias)}\\b`, "i").test(text))) {
    return true;
  }
  return company.id === "levelsfyi" && /\b(salary|compensation|offer|pay|level|equity|tc|total comp)\b/i.test(text);
}

function hasConcreteCompanyText(text: string): boolean {
  return /\b(google|openai|microsoft|amazon|meta|apple|nvidia|anthropic|claude|gemini|xai|tesla|linkedin|reddit|github|leetcode|hacker ?rank|coderpad|atlassian|databricks|salesforce|oracle|bloomberg|netflix|stripe|coinbase|uber|airbnb)\b/i.test(text);
}

function hasConcreteDataText(text: string): boolean {
  return /\b\d+(?:\.\d+)?\s*(?:%|percent|k|m|million|billion|x|jobs|roles|offers|interviews|applications|candidates|people|employees|engineers|dollars|usd)?\b/i.test(text) ||
    /\b(salary|pay|tc|comp|bonus|offer|layoff|laid off|hiring|headcount|ranking|ranked|market|growth|drop|increase|decrease)\b/i.test(text);
}

function shouldTryReactionBeforeGenerated(segment: PlannedSegment): boolean {
  const plan = segment.brollPlan;
  if (!plan || requiresGeneratedCharacterReaction(segment)) {
    return false;
  }
  const source = `${segment.text} ${plan.searchQuery ?? ""} ${plan.reactionQuery ?? ""} ${plan.visualReason ?? ""}`;
  const dataOrMoneyBeat =
    plan.visualType === "data_visual" ||
    plan.visualType === "chart" ||
    hasConcreteDataText(source);
  const memeEmotion =
    /\b(shock|shocked|wild|insane|confused|what|huh|panic|meltdown|cooked|lost|vanish|cheap|money|salary|pay|offer|freeze|awkward)\b/i.test(
      source,
    );
  return dataOrMoneyBeat && memeEmotion;
}

function shouldPreferReactionBroll(segment: PlannedSegment): boolean {
  const plan = segment.brollPlan;
  if (!plan) {
    return false;
  }
  const source = `${segment.text} ${plan.searchQuery ?? ""} ${plan.reactionQuery ?? ""} ${plan.visualReason ?? ""}`;
  return (
    normalizeVisualType(plan.visualType) === "reaction_card" ||
    /\b(wait|dude|bro|huh|what|no way|sounds like|that sounds|that is like|that's like|how do i|so how|freeze|panic|awkward|brutal|dragged|stage|chewing|statue|office furniture)\b/i.test(source)
  );
}

function hasCodingWorkflowText(text: string): boolean {
  return /\b(live coding|coding round|code screen|technical round|two pointers?|algorithm|system design|whiteboard|leetcode|debug|terminal|ide|complexity|edge cases?|screen share|interviewer)\b/i.test(text);
}

function requiresGeneratedCharacterReaction(segment: PlannedSegment): boolean {
  const text = `${segment.text} ${segment.brollPlan?.searchQuery ?? ""} ${segment.brollPlan?.visualReason ?? ""}`;
  return /\b(peter|stewie)\b/i.test(text);
}

function hasSyntheticTextRisk(segment: PlannedSegment): boolean {
  const plan = segment.brollPlan;
  const source = `${segment.text} ${plan?.searchQuery ?? ""} ${plan?.reactionQuery ?? ""} ${plan?.generationPrompt ?? ""} ${plan?.visualReason ?? ""}`;
  return /\b(cash|dollar|money|banknote|currency|paycheck|salary|offer letter|letter|document|resume|paper|notebook|receipt|whiteboard|keyboard|code|terminal|github|repo|screen|ui|dashboard|website|site|phone|camera roll|gallery|notification|comment|dm|linkedin|profile|settings|chart|graph)\b/i.test(source);
}

function googleImageFallbackQuery(segment: PlannedSegment): string {
  const text = `${segment.text} ${segment.brollPlan?.visualReason ?? ""}`.toLowerCase();
  const entity = (segment.text.match(/\b(Google|Amazon|Meta|Microsoft|OpenAI|Anthropic|Apple|Nvidia|LinkedIn|Reddit|GitHub|LeetCode|Oracle|Salesforce|Atlassian|Databricks|Stripe|Uber|Airbnb)\b/i)?.[0] ?? "").trim();
  if (/\b(linkedin|connection request|recruiter|hiring manager|outreach|networking)\b/i.test(text)) {
    return "LinkedIn connection request screenshot recruiter";
  }
  if (/\b(resume|application|ats|job board|job portal|ghosted|no reply)\b/i.test(text)) {
    return "job application portal screenshot resume ATS";
  }
  if (/\b(live coding|coding round|leetcode|algorithm|debug|terminal|ide|whiteboard|code screen|technical round)\b/i.test(text)) {
    return `${entity} coding interview laptop whiteboard screenshot`.trim();
  }
  if (/\b(camera|zoom|video call|live call|screen share|interview call)\b/i.test(text)) {
    return "video interview call screenshot candidate";
  }
  if (/\b(salary|offer|pay|comp|bonus|tc|lowball|negotiat)\b/i.test(text)) {
    return "salary negotiation offer letter blurred screenshot";
  }
  if (/\b(layoff|laid off|job cuts|headcount|severance)\b/i.test(text)) {
    return `${entity} layoff news screenshot`.trim();
  }
  if (entity) {
    return `${entity} news screenshot jobs hiring`;
  }
  return segment.text
    .replace(/^(Peter|Stewie):\s*/i, "")
    .split(/\s+/)
    .filter((word) => word.length >= 4)
    .slice(0, 8)
    .join(" ");
}

function shouldUseGoogleImageFallback(segment: PlannedSegment): boolean {
  const plan = segment.brollPlan;
  if (!plan) {
    return false;
  }
  const source = `${segment.text} ${plan.searchQuery ?? ""} ${plan.visualReason ?? ""} ${plan.generationPrompt ?? ""}`;
  return (
    hasSyntheticTextRisk(segment) ||
    hasConcreteCompanyText(source) ||
    hasConcreteDataText(source) ||
    hasCodingWorkflowText(source) ||
    requiresRealScreenshot(source)
  );
}

function shouldUseReactionClipFallback(segment: PlannedSegment): boolean {
  const plan = segment.brollPlan;
  if (!plan || requiresGeneratedCharacterReaction(segment)) {
    return false;
  }

  const normalizedVisualType = normalizeVisualType(plan.visualType);
  const source = `${segment.text} ${plan.searchQuery ?? ""} ${plan.reactionQuery ?? ""} ${plan.visualReason ?? ""}`;
  const explicitReactionNeed =
    /\b(reaction|meme|gif|shock|shocked|confused|confusion|panic|panicking|facepalm|huh|what the|no way|realization|realize|stunned|blank stare|side ?eye|smug|disbelief|cooked|freeze|meltdown|awkward|brutal|ridiculous|absurd|laugh|crying|sweating|scream|angry)\b/i.test(
      source,
    );
  return (
    normalizedVisualType === "reaction_card" ||
    plan.visualType === "reaction" ||
    plan.visualType === "reaction_meme" ||
    shouldTryReactionBeforeGenerated(segment) ||
    ((plan.visualType === "generated" || plan.visualType === "playbook_visual") && explicitReactionNeed)
  );
}

function concreteOverridePlan(segment: PlannedSegment): PlannedBroll | null {
  const original = segment.brollPlan;
  if (!original || original.decisionSource === "manual") {
    return null;
  }
  const text = segment.text.replace(/\s+/g, " ").trim();
  if (!text || isProductBridgeText(text)) {
    return null;
  }
  const reactionLike =
    original.visualType === "reaction_meme" ||
    original.visualType === "reaction" ||
    original.visualType === "generated";
  if (!reactionLike) {
    return null;
  }

  const searchQuery = original.searchQuery || text.slice(0, 120);
  const base = {
    decisionSource: "inferred" as const,
    reactionQuery: original.reactionQuery || "smart realization",
    anchorPhrase: original.anchorPhrase,
    targetStartSec: original.targetStartSec,
    targetDurationSec: original.targetDurationSec,
  };
  if (hasConcreteCompanyText(text)) {
    return {
      ...base,
      visualType: "company_visual",
      searchQuery,
      generationPrompt: "",
      confidence: Math.max(original.confidence, 0.8),
      visualReason: "Resolver override: named entity should use a concrete news/entity visual, not reaction filler.",
    };
  }
  if (hasConcreteDataText(text)) {
    return {
      ...base,
      visualType: "data_visual",
      searchQuery,
      generationPrompt: "A grounded short-form visual metaphor for a data or job-market claim. Show people reacting, blank phones, office contrast, abstract colored tokens, or blank abstract job-search screens. No charts, text cards, fake UI, cash, currency, logos, speech bubbles, labels, letters, or numbers.",
      confidence: Math.max(original.confidence, 0.78),
      visualReason: "Resolver override: data/job-market claim should become an image-first cutaway.",
    };
  }
  if (hasCodingWorkflowText(text)) {
    return {
      ...base,
      visualType: "playbook_visual",
      searchQuery,
      reactionQuery: "panic typing",
      generationPrompt: "A grounded coding-interview cutaway about pressure and problem solving. Show a blank laptop screen, blank whiteboard, abstract object props, timer-like prop without numbers, or a candidate explaining under pressure. No readable text, fake product UI, charts, keyboard letters, logos, speech bubbles, letters, or numbers.",
      confidence: Math.max(original.confidence, 0.78),
      visualReason: "Resolver override: coding workflow should become an interview scene, not another reaction.",
    };
  }
  return null;
}

async function resolveGeneratedBroll(
  company: CompanyConfig,
  segment: PlannedSegment,
  visualStyle?: CreativeVisualStyle,
): Promise<{
  url: string;
  source: "generated";
  mediaType: "image";
  title: string;
  query?: string;
} | null> {
  const plan = segment.brollPlan;
  if (!plan || !canGenerateSyntheticBroll(segment, company)) {
    return null;
  }

  const normalizedVisualType = normalizeVisualType(plan.visualType);
  const contextText = `${segment.text} ${plan.searchQuery} ${plan.visualReason}`.trim();
  const isDataOrChartVisual =
    plan.visualType === "data_visual" ||
    plan.visualType === "chart" ||
    normalizedVisualType === "data_card";
  const isReceiptLikeVisual =
    plan.visualType === "source_receipt" ||
    plan.visualType === "proof" ||
    plan.visualType === "proof_card" ||
    plan.visualType === "screenshot";

  if (isDataOrChartVisual && !hasNonYearNumber(contextText)) {
    return null;
  }
  if (isReceiptLikeVisual) {
    return null;
  }

	  try {
	    const syntheticPrompt = buildSyntheticBrollPrompt(segment, visualStyle);
    const kledVisualInstruction =
      company.id === "kled"
        ? "For Kled, favor creator-side phone visuals: camera-roll grids with tiny unreadable thumbnails, hands holding a phone, generic payout notification shapes with no readable words or numbers, creator showing a purchase, food/activity/vacation thumbnails, or upload-progress motion implied with abstract blank UI blocks. Keep it clean, realistic, and side-hustle native."
        : "";
	    const basePrompt = [
	      syntheticPrompt,
      kledVisualInstruction,
      company.id === "dapital"
        ? "For Dapital mid-video concept B-roll, generate a horizontal 16:9 widescreen image for the top B-roll panel. Use picture-only physical metaphors for market speed and language arbitrage: glowing signal beams crossing a world map, runners carrying colored signal batons between city skylines, a trader surrounded by unlabeled colored alert lights, or clean abstract signal/noise contrast with no screens. Avoid phones, laptops, monitors, chat bubbles, documents, sticky notes, charts, graph lines, UI panels, broker screens, trade tickets, PnL, leverage results, fake account balances, fake product UI, readable financial advice, logos, letters, numbers, labels, and any pseudo-text."
        : "",
      "Use balanced colors: realistic office neutrals with tasteful blues, greens, yellows, or pink accents. Keep the composition visually clear, grounded, and fully framed with safe margins. Main subjects must be complete and centered enough for vertical short-form display: no cropped faces, no cut-off heads, no cut-off hands, no cut-off bodies, and no cut-off key objects. Visuals may show generic unbranded blank phones, camera rolls without text, creators recording, microphones, blank laptops with abstract unreadable blocks, abstract reward moments without currency, everyday life footage, or Peter and Stewie reacting. Avoid text cards, source receipt boards, charts, graphs, icon boards, infographics, cash, currency, banknotes, keyboards with lettered keys, documents with writing, psychedelic backgrounds, hallucination visuals, poison gas vibes, toxic smoke, giant emoji characters, huge smiley faces, doom, horror, hell, gore, demonic imagery, nightmare expressions, and red/orange dominant palettes. Do not include real logos, brand offer graphics, product pricing tables, branded website screenshots, fake branded app screens, speech bubbles, captions, labels, letters, or numbers.",
      NO_TEXT_GENERATED_BROLL_INSTRUCTIONS,
    ].join(" ");

    const maxAttempts = GENERATED_BROLL_MAX_ATTEMPTS;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const safePrompt =
        attempt === 1
          ? basePrompt
          : [
              basePrompt,
              "STRICT RETRY: previous generated B-roll may have included text or poor framing. Make a fresh picture-only version using simple physical emotion, blank props, clear faces, and a single readable action. Avoid phones, laptops, keyboards, documents, cash, signs, charts, screens, panels, bubbles, labels, letters, numbers, UI text, whiteboard writing, and watermark text unless the object is completely blank and unreadable.",
            ].join(" ");
      const bytes = await generateImageWithOpenAI(safePrompt);
      if (!validateImageBytes(bytes, "image/png")) {
        console.warn(`[broll] Generated image failed validation (${bytes.length}B), retrying or skipping.`);
        continue;
      }

      const textReview = await reviewGeneratedBrollForText(bytes, safePrompt);
      const rejectForText = company.id === "dapital"
        ? textReview.hasSpeechBubble ||
          textReview.hasLogoOrWatermarkText
        : !textReview.usable ||
          textReview.hasVisibleText ||
          textReview.hasSpeechBubble ||
          textReview.hasReadableLettersOrNumbers ||
          textReview.hasLogoOrWatermarkText;
      if (rejectForText) {
        console.warn(
          `[broll] Generated image rejected for visible text on attempt ${attempt}: ${textReview.notes}`,
        );
        continue;
      }

      let url: string;
      try {
        url = await cacheImageBytes(`${safePrompt}:attempt-${attempt}`, bytes, "image/png");
      } catch (error) {
        console.warn(
          "[broll] Generated image failed local decode validation:",
          error instanceof Error ? error.message : String(error),
        );
        continue;
      }
      return {
        url,
        source: "generated",
        mediaType: "image",
        query: company.id === "dapital"
          ? `horizontal 16:9 Dapital concept visual | ${generatedBrollQuery(segment)}`
          : generatedBrollQuery(segment),
        title: generatedBrollTitle(plan),
      };
    }

    console.warn(`[broll] Generated-image fallback rejected after ${maxAttempts} no-text attempts.`);
    return null;
  } catch (error) {
    console.warn(
      "[broll] Generated-image fallback failed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

async function resolveAutoBroll(
  company: CompanyConfig,
  segment: PlannedSegment,
  usedBrollUrls?: Set<string>,
  visualStyle?: CreativeVisualStyle,
): Promise<{
  url: string;
  source: "manual" | "google" | "brave" | "generated" | "klipy" | "giphy";
  mediaType: "image" | "gif" | "video";
  title?: string;
  attributionUrl?: string;
  attributionSource?: string;
  query?: string;
} | null> {
  const overridePlan = concreteOverridePlan(segment);
  const activeSegment = overridePlan ? { ...segment, brollPlan: overridePlan } : segment;
  const plan = activeSegment.brollPlan;
  if (!plan) {
    return null;
  }
  if (plan.confidence < 0.45 || plan.visualType === "none") {
    return null;
  }

  const normalizedVisualType = normalizeVisualType(plan.visualType);
  const isReactionVisual = normalizedVisualType === "reaction_card";
  const inferredSlotType = inferProtectedSlotTypeForResolver(activeSegment, company);
  const protectedSourceSlot =
    inferredSlotType === "proof_source" ||
    inferredSlotType === "product_bridge" ||
    inferredSlotType === "cta_card";

  if (!isReactionVisual && !protectedSourceSlot) {
    const generated = await resolveGeneratedBroll(company, activeSegment, visualStyle);
    if (generated) {
      return generated;
    }
  }

  const searchQuery =
    plan.searchQuery.trim() ||
    (shouldUseGoogleImageFallback(activeSegment) ? googleImageFallbackQuery(activeSegment) : "");

  if (searchQuery.trim() !== "" && !isReactionVisual) {
    try {
      const searchSegment =
        searchQuery === plan.searchQuery.trim()
          ? activeSegment
          : {
              ...activeSegment,
              brollPlan: {
                ...plan,
                searchQuery,
                visualReason: `${plan.visualReason} Search fallback query inferred from line content.`,
              },
            };
      try {
        const serpCandidates = await searchSerpApiImages(searchQuery, SEARCH_CANDIDATE_LIMIT);
        const winner = await chooseBestImageCandidate(searchSegment, serpCandidates, usedBrollUrls);
        if (winner) {
          const downloaded = await fetchImage(winner.imageUrl);
          if (downloaded && !validateImageBytes(downloaded.bytes, downloaded.mimeType)) {
            console.warn(`[broll] Google image failed magic-byte validation (${downloaded.mimeType}, ${downloaded.bytes.length}B), skipping.`);
          } else if (downloaded) {
            const url = await cacheImageBytes(
              winner.imageUrl,
              downloaded.bytes,
              downloaded.mimeType,
            );
            return {
              url,
              source: "google",
              mediaType: "image",
              title: winner.title,
              attributionUrl: winner.pageUrl || undefined,
              attributionSource: winner.source || undefined,
              query: searchQuery,
            };
          }
        }
      } catch (error) {
        console.warn(
          "[broll] Google image search failed:",
          error instanceof Error ? error.message : String(error),
        );
      }
      try {
        const braveCandidates = await searchBraveImages(searchQuery, SEARCH_CANDIDATE_LIMIT);
        const winner = await chooseBestImageCandidate(searchSegment, braveCandidates, usedBrollUrls);
        if (winner) {
          const downloaded = await fetchImage(winner.imageUrl);
          if (downloaded && !validateImageBytes(downloaded.bytes, downloaded.mimeType)) {
            console.warn(`[broll] Brave image failed magic-byte validation (${downloaded.mimeType}, ${downloaded.bytes.length}B), skipping.`);
          } else if (downloaded) {
            const url = await cacheImageBytes(
              winner.imageUrl,
              downloaded.bytes,
              downloaded.mimeType,
            );
            return {
              url,
              source: "brave",
              mediaType: "image",
              title: winner.title,
              attributionUrl: winner.pageUrl || undefined,
              attributionSource: winner.source || undefined,
              query: searchQuery,
            };
          }
        }
      } catch (error) {
        console.warn(
          "[broll] Brave image search failed:",
          error instanceof Error ? error.message : String(error),
        );
      }
    } catch (error) {
      console.warn(
        "[broll] Search fallback failed:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  return null;
}

export async function resolveBrollForSegment(params: {
  company: CompanyConfig;
  segment: PlannedSegment;
  words: Word[];
  durationSec: number;
  usedBrollUrls?: Set<string>;
  usedReactionCategories?: Set<string>;
  visualStyle?: CreativeVisualStyle;
  forceOpening?: boolean;
  sourceMedia?: SourceMediaItem[];
}): Promise<RenderedBroll | null> {
  const {
    company,
    segment,
    words,
    durationSec,
    usedBrollUrls,
    usedReactionCategories,
    visualStyle,
    forceOpening = false,
    sourceMedia,
  } = params;
  const sopSlotType = inferProtectedSlotTypeForResolver(segment, company);
  const protectedSlot =
    sopSlotType === "proof_source" ||
    sopSlotType === "product_bridge" ||
    sopSlotType === "cta_card";

  let resolved:
    | {
        url: string;
        source: "manual" | "google" | "brave" | "generated" | "klipy" | "giphy";
        mediaType: "image" | "gif" | "video";
        sourceDurationSec?: number;
        title?: string;
        attributionUrl?: string;
        attributionSource?: string;
        query?: string;
        category?: string;
        libraryClipId?: string;
        sourceManifest?: string;
        rightsStatus?: string;
        allowedUse?: string;
        qaStatus?: string;
        approvalBasis?: RenderedBroll["approvalBasis"];
        librarySlotTypes?: RenderedBroll["librarySlotTypes"];
      }
    | null = null;

  if (segment.manualBroll) {
    try {
      resolved = await resolveManualBroll(segment.manualBroll);
    } catch (error) {
      console.warn(
        `[broll] Manual asset missing for line ${segment.lineNumber}:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  if (!resolved && company.id === "dapital" && sopSlotType === "hook_graphic" && segment.brollPlan) {
    resolved = await resolveDapitalLibraryBroll({
      slot: "hook_graphic",
      segment,
      usedBrollUrls,
    });
  }

  if (!resolved && sopSlotType === "product_bridge" && segment.brollPlan) {
    if (company.id === "dapital") {
      resolved = await resolveDapitalLibraryBroll({
        slot: "product_bridge",
        segment,
        usedBrollUrls,
      });
    }
    const screenshot = !resolved
      ? await resolveProductScreenshotBroll(company.id, segment, usedBrollUrls)
      : null;
    if (screenshot) {
      resolved = screenshot;
    }
    if (!resolved && company.id !== "dapital") {
      const reference = await resolveBrandReferenceBroll(segment, company, usedBrollUrls);
      if (reference) {
        resolved = { ...reference, mediaType: "image" };
      }
    }
    if (!resolved && company.id !== "dapital") {
      const candidate = await resolveBrandBroll(segment, company, usedBrollUrls);
      if (candidate) {
        resolved = { ...candidate, mediaType: "image" };
      }
    }
  }

  if (!resolved && sopSlotType === "cta_card" && segment.brollPlan) {
    if (company.id === "dapital") {
      resolved = await resolveDapitalLibraryBroll({
        slot: "cta_card",
        segment,
      });
    } else {
      resolved = resolveCtaCardBroll(segment, company);
    }
  }

  if (!resolved && sopSlotType === "proof_source" && segment.brollPlan) {
    if (company.id === "dapital") {
      resolved = await resolveDapitalLibraryBroll({
        slot: "proof_source",
        segment,
        usedBrollUrls,
      });
    }
    if (!resolved && shouldUseSourceMediaForSegment(segment, sopSlotType, forceOpening)) {
      resolved = await resolveSourceMediaBroll({
        sourceMedia,
        segment,
        usedBrollUrls,
      });
    }
    const userAsset = await resolveUserBrollAsset(segment, usedBrollUrls);
    if (!resolved && userAsset) {
      resolved = userAsset;
    }
    if (!resolved && company.id !== "dapital" && shouldUseBrandReferenceForProof(company, segment)) {
      const reference = await resolveBrandReferenceBroll(segment, company, usedBrollUrls);
      if (reference && !usedBrollUrls?.has(reference.url)) {
        resolved = { ...reference, mediaType: "image" };
      }
    }
    if (!resolved && company.id !== "dapital") {
      resolved = await resolveAutoBroll(company, segment, usedBrollUrls, visualStyle);
    }
    if (
      resolved &&
      (resolved.source === "generated" ||
        resolved.source === "klipy" ||
        resolved.source === "giphy" ||
        resolved.url.startsWith("card://"))
    ) {
      resolved = null;
    }
  }

  if (!resolved && !protectedSlot && segment.brollPlan && explicitlyWantsProductScreenshot(segment, company)) {
    const screenshot = await resolveProductScreenshotBroll(company.id, segment, usedBrollUrls);
    if (screenshot) {
      resolved = screenshot;
    }
  }

  if (!resolved && !protectedSlot && company.id === "dapital" && sopSlotType === "reaction_meme" && segment.brollPlan) {
    resolved = await resolveDapitalLibraryBroll({
      slot: "reaction_meme",
      segment,
      usedBrollUrls,
    });
  }

  if (!resolved && !protectedSlot && segment.brollPlan && shouldPreferCuratedProofAsset(segment)) {
    const userAsset = await resolveUserBrollAsset(segment, usedBrollUrls);
    if (userAsset) {
      resolved = userAsset;
    }
  }

  if (
    !resolved &&
    !protectedSlot &&
    segment.brollPlan &&
    shouldUseSourceMediaForSegment(segment, sopSlotType, forceOpening)
  ) {
    resolved = await resolveSourceMediaBroll({
      sourceMedia,
      segment,
      usedBrollUrls,
    });
  }

  if (!resolved && !protectedSlot && segment.brollPlan && isProductBridgeText(segment.text)) {
    const reactionClip = await resolveReactionClipBroll(
      {
        ...segment,
        brollPlan: {
          ...segment.brollPlan,
          visualType: "reaction_meme",
          searchQuery: "",
          reactionQuery: "comment section replies dm notification coupon",
          generationPrompt: "",
          visualReason: `${segment.brollPlan.visualReason} CTA bridge should use a comment/DM reaction visual instead of generated text UI.`,
        },
      },
      usedBrollUrls,
      usedReactionCategories,
    );
    if (reactionClip) {
      resolved = reactionClip;
    }
  }

  if (!resolved && !protectedSlot && segment.brollPlan && shouldPreferReactionBroll(segment)) {
    const reactionClip = await resolveReactionClipBroll(
      {
        ...segment,
        brollPlan: {
          ...segment.brollPlan,
          visualType: "reaction_meme",
          searchQuery: "",
          reactionQuery: segment.brollPlan.reactionQuery || "confused shocked awkward reaction",
          generationPrompt: "",
          visualReason: `${segment.brollPlan.visualReason} Conversational reaction beats should use meme/reaction B-roll before generated scenes.`,
        },
      },
      usedBrollUrls,
      usedReactionCategories,
    );
    if (reactionClip) {
      resolved = reactionClip;
    }
  }

  if (
    !resolved &&
    !protectedSlot &&
    company.id === "dapital" &&
    sopSlotType === "concept_visual" &&
    segment.brollPlan &&
    normalizeVisualType(segment.brollPlan.visualType) !== "generated"
  ) {
    resolved = await resolveDapitalLibraryBroll({
      slot: "concept_visual",
      segment,
      usedBrollUrls,
    });
  }

  if (!resolved && !protectedSlot && segment.brollPlan) {
    resolved = await resolveAutoBroll(company, segment, usedBrollUrls, visualStyle);
  }

  if (!resolved && !protectedSlot && company.id === "dapital" && sopSlotType === "concept_visual" && segment.brollPlan) {
    resolved = await resolveDapitalLibraryBroll({
      slot: "reaction_meme",
      segment,
      usedBrollUrls,
    });
  }

  if (!resolved && !protectedSlot && segment.brollPlan) {
    const userAsset = await resolveUserBrollAsset(segment, usedBrollUrls);
    if (userAsset) {
      resolved = userAsset;
    }
  }

  if (!resolved && !protectedSlot && company.id !== "dapital") {
    const reference = await resolveBrandReferenceBroll(segment, company, usedBrollUrls);
    const candidate = reference ?? await resolveBrandBroll(segment, company, usedBrollUrls);
    if (candidate && !usedBrollUrls?.has(candidate.url)) {
      resolved = { ...candidate, mediaType: "image" };
    }
  }

  if (!resolved && !protectedSlot && segment.brollPlan && shouldUseReactionClipFallback(segment)) {
    const reactionClip = await resolveReactionClipBroll(segment, usedBrollUrls, usedReactionCategories);
    if (reactionClip) {
      resolved = reactionClip;
    }
  }

  if (!resolved && !protectedSlot && company.id !== "dapital" && segment.brollPlan && ENABLE_TEXT_CARD_BROLL) {
    resolved = resolveCardBroll(segment, company);
  }

  if (!resolved) {
    return null;
  }

  const unsafeReason = unsafeGeneratedOrSearchVisual(resolved, segment, company);
  if (unsafeReason) {
    console.warn(`[broll] ${unsafeReason}; skipping B-roll for line ${segment.lineNumber}.`);
    return null;
  }
  if (company.id === "dapital") {
    const dapitalUnsafeReason = unsafeDapitalResolvedBroll(resolved, segment, sopSlotType);
    if (dapitalUnsafeReason) {
      console.warn(`[broll] ${dapitalUnsafeReason}; skipping B-roll for line ${segment.lineNumber}.`);
      return null;
    }
  }

  const inferredAnchorPhrase =
    segment.brollPlan?.anchorPhrase ??
    inferResolvedBrollAnchorPhrase(segment, resolved);
  const inferredAnchorFromResolved =
    !segment.brollPlan?.anchorPhrase && Boolean(inferredAnchorPhrase);
  const targetWindow = inferredAnchorFromResolved
    ? {
        durationSec: segment.brollPlan?.targetDurationSec,
      }
    : {
        startSec: segment.brollPlan?.targetStartSec,
        durationSec: segment.brollPlan?.targetDurationSec,
      };

  const window = resolveBrollWindow(
    words,
    durationSec,
    inferredAnchorPhrase,
    resolved.mediaType === "video" || resolved.mediaType === "gif",
    forceOpening,
    targetWindow,
  );

  return {
    url: resolved.url,
    start: window.start,
    end: window.end,
    source: resolved.source,
    mediaType: resolved.mediaType,
    sourceDurationSec: resolved.sourceDurationSec,
    query: resolved.query,
    title: resolved.title,
    anchorPhrase: inferredAnchorPhrase,
    attributionUrl: resolved.attributionUrl,
    attributionSource: resolved.attributionSource,
    libraryClipId: resolved.libraryClipId,
    sourceManifest: resolved.sourceManifest,
    rightsStatus: resolved.rightsStatus,
    allowedUse: resolved.allowedUse,
    qaStatus: resolved.qaStatus,
    approvalBasis: resolved.approvalBasis,
    librarySlotTypes: resolved.librarySlotTypes,
    sopSlotType: segment.brollPlan?.sopSlotType,
    reactionCategory: resolved.category,
  };
}

function inferResolvedBrollAnchorPhrase(
  segment: PlannedSegment,
  resolved: {
    title?: string;
    query?: string;
  },
): string | null {
  const source = `${segment.brollPlan?.searchQuery ?? ""} ${segment.brollPlan?.visualReason ?? ""} ${resolved.query ?? ""} ${resolved.title ?? ""}`.toLowerCase();
  const text = normalizeForMatch(segment.text);
  const candidates: Array<{ signal: RegExp; phrases: string[] }> = [
    {
      signal: /\b(linkedin|connection request|recruiter dm|recruiter message|outreach)\b/i,
      phrases: ["LinkedIn request", "connection request", "recruiter accepts"],
    },
    {
      signal: /\b(live coding|coding call|screen share|screen sharing|video interview)\b/i,
      phrases: ["live coding call", "live coding", "sharing my screen", "screen share"],
    },
    {
      signal: /\b(algorithm problem|leetcode|lru cache|coding screen)\b/i,
      phrases: ["algorithm problem", "live coding", "coding call"],
    },
    {
      signal: /\b(interviewer|webcam|zoom|video call|meeting)\b/i,
      phrases: ["interviewer watches", "every tiny pause", "video call"],
    },
    {
      signal: /\b(comment|dm|discount|interviewpeter20)\b/i,
      phrases: ["Comment LOOP below", "discount code", "DM you"],
    },
  ];

  for (const candidate of candidates) {
    if (!candidate.signal.test(source)) {
      continue;
    }
    const phrase = candidate.phrases.find((item) => text.includes(normalizeForMatch(item)));
    if (phrase) {
      return phrase;
    }
  }

  return null;
}

function trimOverlappingBrolls(
  brolls: RenderedBroll[],
  durationSec: number,
  options: { denseCoverage?: boolean } = {},
): RenderedBroll[] {
  const sorted = [...brolls].sort((left, right) => left.start - right.start);
  const trimmed: RenderedBroll[] = [];
  let cursor = 0;
  const maxDenseGapSec = 0.2;

  for (const broll of sorted) {
    const rawStart = Math.max(broll.start, cursor);
    const denseStart = trimmed.length === 0
      ? broll.start <= 0.4 ? 0 : Math.max(0, broll.start - 0.45)
      : Math.max(cursor, Math.min(rawStart, cursor + maxDenseGapSec));
    const start = clamp(options.denseCoverage ? denseStart : rawStart, 0, durationSec);
    const denseEnd = options.denseCoverage
      ? Math.max(broll.end, start + Math.min(6.8, Math.max(3.8, durationSec * 0.66)))
      : broll.end;
    const end = clamp(denseEnd, start, durationSec);
    if (end - start < 0.75) {
      continue;
    }
    trimmed.push({
      ...broll,
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
    });
    cursor = end;
  }

  const capped = trimmed.slice(0, 4);
  if (options.denseCoverage && capped.length > 0) {
    const lastIndex = capped.length - 1;
    const last = capped[lastIndex];
    const targetEnd = durationSec <= 2.2
      ? durationSec
      : Math.min(durationSec, Math.max(durationSec * 0.92, durationSec - 0.28));
    if (targetEnd - last.end > 0.25) {
      capped[lastIndex] = {
        ...last,
        end: Math.round(targetEnd * 100) / 100,
      };
    }
  }

  return capped;
}

function rescueGeneratedBrollPlan(segment: PlannedSegment, failedPlan?: PlannedBroll): PlannedBroll {
  const cleanText = segment.text.replace(/^(Peter|Stewie):\s*/i, "").replace(/\s+/g, " ").trim();
  const planText = [
    failedPlan?.searchQuery ?? "",
    failedPlan?.reactionQuery ?? "",
    failedPlan?.visualReason ?? "",
    failedPlan?.generationPrompt ?? "",
  ].join(" ");
  const rescueSource = `${cleanText} ${planText}`;
  const isCta = /\b(comment|dm|discount|interviewpeter20|promo|coupon|link|below|he'll dm|he will dm)\b/i.test(rescueSource);
  const isCoding = hasCodingWorkflowText(rescueSource);
  const isReaction =
    /\b(wait|what|huh|no way|panic|freeze|confused|facepalm|realize|realization|shocked|cooked|brutal|ridiculous|absurd|insane)\b/i.test(
      rescueSource,
    );
  const visualType: PlannedBroll["visualType"] = isCta || isReaction
    ? "reaction_meme"
    : isCoding
      ? "playbook_visual"
      : "generated";
  const generationPrompt = isCta
    ? "A close-up of a hand holding a blank phone with a blank notification shape, Peter pointing at it and Stewie looking smug nearby. Picture-only, fully framed, no readable text, no letters, no numbers, no logos, no captions, no speech bubbles."
    : isReaction
      ? "Peter and Stewie reacting to the current line: Peter is confused or suddenly worried, Stewie looks smug and unimpressed. Clean bright character reaction still, fully framed, no readable text, no letters, no numbers, no logos, no captions, no speech bubbles."
      : isCoding
        ? "A coding interview pressure scene: a candidate on a webcam call gestures at a completely blank laptop screen while an interviewer waits calmly; Peter looks overwhelmed and Stewie looks unimpressed. No readable text, no letters, no numbers, no code, no logos, no UI text, no captions."
        : `A literal, concrete picture-only cutaway for this spoken line: ${cleanText}. Show one clear human action or emotional contrast in an office, interview room, job-search desk, or blank-device scene. No readable text, no letters, no numbers, no logos, no UI text, no charts, no captions, no speech bubbles.`;

  return {
    decisionSource: "inferred",
    visualType,
    searchQuery: (failedPlan?.searchQuery || cleanText).slice(0, 140),
    reactionQuery: isCta
      ? "comment section replies dm notification coupon"
      : isReaction ? "confused shocked realization" : "job search realization",
    generationPrompt,
    anchorPhrase: failedPlan?.anchorPhrase ?? null,
    confidence: 0.86,
    visualReason: "Resolver rescue: previous B-roll options failed, so generate a line-specific picture-only cutaway instead of leaving a visual gap.",
    targetStartSec: failedPlan?.targetStartSec ?? (failedPlan?.anchorPhrase ? undefined : 0),
    targetDurationSec: failedPlan?.targetDurationSec ?? (segment.lineNumber === 1 ? 2.8 : 2.4),
  };
}

function shouldRescueFailedPlan(
  segment: PlannedSegment,
  company: CompanyConfig,
  plan: PlannedBroll | null | undefined,
): boolean {
  if (company.id === "dapital") {
    return false;
  }
  const slotType = inferProtectedSlotTypeForResolver({ ...segment, brollPlan: plan ?? null }, company);
  return slotType !== "proof_source" &&
    slotType !== "product_bridge" &&
    slotType !== "cta_card";
}

export async function resolveBrollsForSegment(params: {
  company: CompanyConfig;
  segment: PlannedSegment;
  words: Word[];
  durationSec: number;
  usedBrollUrls?: Set<string>;
  usedReactionCategories?: Set<string>;
  visualStyle?: CreativeVisualStyle;
  sourceMedia?: SourceMediaItem[];
}): Promise<RenderedBroll[]> {
  const plannedSlots = params.segment.brollPlans?.length
    ? params.segment.brollPlans
    : params.segment.brollPlan
      ? [params.segment.brollPlan]
      : [];
  const inferredProtectedSlot = plannedSlots.length === 0
    ? inferProtectedSlotTypeForResolver(params.segment, params.company)
    : undefined;
  const inferredPlan = inferredProtectedSlot
    ? protectedTextBrollPlan(params.segment, params.company, inferredProtectedSlot)
    : null;
  const plans = plannedSlots.length > 0
    ? plannedSlots
    : inferredPlan
      ? [inferredPlan]
      : [];

  const usedForSegment = new Set(params.usedBrollUrls ?? []);
  const resolved: RenderedBroll[] = [];

  for (const [planIndex, plan] of plans.slice(0, MAX_RESOLVED_BROLLS_PER_SEGMENT).entries()) {
    const planSlotType = inferProtectedSlotTypeForResolver(
      {
        ...params.segment,
        brollPlan: plan,
      },
      params.company,
    );
    const allowPlannedReuse = planSlotType === "product_bridge" || planSlotType === "cta_card";
    let broll = await resolveBrollForSegment({
      ...params,
      segment: {
        ...params.segment,
        brollPlan: plan,
      },
      usedBrollUrls: usedForSegment,
      forceOpening: params.segment.lineNumber === 1 && planIndex === 0 && resolved.length === 0,
    });

    if ((!broll || usedForSegment.has(broll.url)) && shouldRescueFailedPlan(params.segment, params.company, plan)) {
      const rescuePlan = rescueGeneratedBrollPlan(params.segment, plan);
      broll = await resolveBrollForSegment({
        ...params,
        segment: {
          ...params.segment,
          brollPlan: rescuePlan,
        },
        usedBrollUrls: usedForSegment,
        forceOpening: params.segment.lineNumber === 1 && planIndex === 0 && resolved.length === 0,
      });
    }

    if (!broll || (usedForSegment.has(broll.url) && !allowPlannedReuse)) {
      continue;
    }
    usedForSegment.add(broll.url);
    resolved.push(broll);
  }

  if (resolved.length === 0 && shouldRescueFailedPlan(params.segment, params.company, params.segment.brollPlan)) {
    const rescuePlan = rescueGeneratedBrollPlan(params.segment);
    const rescueBroll = await resolveBrollForSegment({
      ...params,
      segment: {
        ...params.segment,
        brollPlan: rescuePlan,
      },
      usedBrollUrls: usedForSegment,
      forceOpening: params.segment.lineNumber === 1,
    });
    if (rescueBroll && !usedForSegment.has(rescueBroll.url)) {
      usedForSegment.add(rescueBroll.url);
      resolved.push(rescueBroll);
    }
  }

  if (
    resolved.length === 0 &&
    params.company.id === "dapital" &&
    plans.some((plan) => plan.sopSlotType === "concept_visual")
  ) {
    const firstPlan = plans[0] ?? params.segment.brollPlan;
    const reactionPlan: PlannedBroll = {
      ...(firstPlan ?? rescueGeneratedBrollPlan(params.segment)),
      sopSlotType: "reaction_meme",
      visualType: "reaction_meme",
      searchQuery: "",
      reactionQuery: firstPlan?.reactionQuery || "trading confusion panic facepalm",
      generationPrompt: "",
      anchorPhrase: firstPlan?.anchorPhrase ?? null,
      targetStartSec: 0,
      targetDurationSec: Math.min(5.8, Math.max(3.8, params.durationSec - 0.1)),
      visualReason:
        "Dapital concept fallback: generated image/search failed strict no-text review, so use an approved reaction meme instead of leaving the line without B-roll.",
    };
    const reactionBroll = await resolveBrollForSegment({
      ...params,
      segment: {
        ...params.segment,
        brollPlan: reactionPlan,
      },
      usedBrollUrls: usedForSegment,
      forceOpening: params.segment.lineNumber === 1,
    });
    if (reactionBroll && !usedForSegment.has(reactionBroll.url)) {
      usedForSegment.add(reactionBroll.url);
      resolved.push(reactionBroll);
    }
  }

  return trimOverlappingBrolls(resolved, params.durationSec, {
    denseCoverage: params.company.id === "dapital",
  }).slice(0, MAX_RESOLVED_BROLLS_PER_SEGMENT);
}
