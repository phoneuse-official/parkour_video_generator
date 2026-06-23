import "server-only";

import { access, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

import { claudeText } from "@/lib/_node/anthropicClient";
import { generateImageWithOpenAI } from "@/lib/openai";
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
import type { BrollMediaType } from "@/lib/types";
import type {
  StudioBrollCandidate,
  StudioBrollCandidateType,
  StudioVisualSlot,
} from "@/lib/studioBrollTypes";

type CandidateSearchMode = "proof" | "meme" | "hook_graphic" | "ai_image" | "ai_video";
type CandidateSearchOptions = {
  fastPrefill?: boolean;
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
  return /\b(comment|dm|discount|link|below|coupon|promo)\b|(?:discount|promo)\s+code|code\s+below|interviewpeter/i.test(text);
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
    return /\b(github|linkedin|reddit|x\.com|website|post|repo|tool|dashboard|job board|official|source|report|study|data|salary|revenue|\$|percent|%)\b/i.test(text)
      ? ["proof", "hook_graphic", "meme", "ai_image"]
      : ["hook_graphic", "proof", "meme", "ai_image"];
  }
  if (hint === "proof") return ["proof", "web_screenshot", "uploaded", "ai_image"];
  if (hint === "meme" || hint === "reaction") return ["meme", "ai_image"];
  if (hint === "cta") return ["meme", "ai_image", "proof"];
  if (/\b(video|motion|walkthrough|scroll|demo)\b/i.test(text)) return ["proof", "ai_video", "ai_image", "meme"];
  if (hasProofEvidenceSignal(text)) {
    return ["proof", "meme", "ai_image"];
  }
  return ["meme", "ai_image", "proof"];
}

export function planStudioVisualSlots(script: string): StudioVisualSlot[] {
  const segments = parseScript(script);
  return segments.map((segment, index) => {
    const hint = timingHint(segment.text, index);
    return {
      id: `slot-${segment.id}`,
      lineNumber: segment.lineNumber,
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
    return {
      ...slot,
      intent: typeof planned.intent === "string" && planned.intent.trim()
        ? compact(planned.intent, 180)
        : slot.intent,
      timingHint: timing,
      preferredTypes: normalizePreferredTypes(planned.preferredTypes, preferredTypesForHint(timing, slot.scriptText)),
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
    "For opening hooks, prefer hook_graphic when the line needs a thumbnail-style human/portrait plus large claim text, or meme when a speed reaction is stronger.",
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

export async function planStudioVisualSlotsDirected(script: string): Promise<{
  slots: StudioVisualSlot[];
  source: StudioBrollPlanSource;
}> {
  const ruleSlots = planStudioVisualSlots(script);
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

function candidateStatusCard(params: {
  mode: "ai_image" | "ai_video" | "hook_graphic";
  query: string;
  title: string;
  lines: string[];
  status: StudioBrollCandidate["status"];
  note: string;
}): StudioBrollCandidate[] {
  return [{
    id: `${params.mode}-${params.status}-${hashValue(`${params.query}:${params.note}`).slice(0, 8)}`,
    type: params.mode,
    title: params.title,
    url: `card://${Buffer.from(JSON.stringify({
      kind: "playbook_card",
      eyebrow: params.mode === "ai_video" ? "AI VIDEO" : params.mode === "hook_graphic" ? "HOOK" : "AI IMAGE",
      title: params.title,
      lines: params.lines.map((line) => compact(line, 64)),
    }), "utf8").toString("base64url")}`,
    relevanceScore: 35,
    aiGenerated: true,
    provider: params.mode === "ai_video" ? "gemini" : "openai",
    mediaType: "image",
    status: params.status,
    note: params.note,
  }];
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

function sourceReceiptCandidate(sourceUrl: string): StudioBrollCandidate {
  return {
    id: `proof-source-${hashValue(sourceUrl).slice(0, 10)}`,
    type: "proof",
    title: "Original source link",
    url: `card://${Buffer.from(JSON.stringify({
      kind: "source_receipt",
      eyebrow: "SOURCE",
      title: "Original source",
      lines: [new URL(sourceUrl).hostname.replace(/^www\./, ""), "Open link for evidence"],
    }), "utf8").toString("base64url")}`,
    sourceUrl,
    evidenceText: "Source link is attached for fact-checking and proof gathering.",
    relevanceScore: 78,
    aiGenerated: false,
    provider: "proof",
    mediaType: "image",
    attributionSource: "source",
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrapSvgText(value: string, maxChars: number, maxLines: number): string[] {
  const words = compact(value, maxChars * maxLines).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
    if (lines.length >= maxLines) {
      break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines.length > 0 ? lines : ["Evidence visual"];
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

function canUseLocalEvidenceGraphic(query: string, sourceUrl?: string): boolean {
  if (sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
    return true;
  }
  return /\b(official|source|report|study|data|salary|revenue|compensation|\$|percent|%|pricing|price|chart|graph|survey)\b/i.test(query);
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

async function localEvidenceGraphicCandidate(query: string, sourceUrl?: string): Promise<StudioBrollCandidate> {
  const key = hashValue(`evidence:${query}:${sourceUrl ?? ""}`).slice(0, 12);
  const filename = `evidence-${key}.svg`;
  const filePath = path.join(GENERATED_BROLL_DIR, filename);
  const host = sourceHost(sourceUrl);
  const lines = wrapSvgText(query, 18, 5);
  const svgLines = lines.map((line, index) =>
    `<text x="82" y="${210 + index * 78}" font-family="Inter, Arial, sans-serif" font-size="${index === 0 ? 62 : 58}" font-weight="900" fill="#f8fafc">${escapeXml(line.toUpperCase())}</text>`,
  ).join("\n");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <defs>
    <linearGradient id="bg" x1="0" x2="1" y1="0" y2="1">
      <stop offset="0" stop-color="#07111f"/>
      <stop offset="0.52" stop-color="#111827"/>
      <stop offset="1" stop-color="#172554"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" x2="1">
      <stop offset="0" stop-color="#22c55e"/>
      <stop offset="1" stop-color="#38bdf8"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="18" stdDeviation="22" flood-color="#000" flood-opacity="0.45"/>
    </filter>
  </defs>
  <rect width="1080" height="1920" fill="url(#bg)"/>
  <circle cx="912" cy="228" r="340" fill="#2563eb" opacity="0.18"/>
  <circle cx="178" cy="1626" r="420" fill="#16a34a" opacity="0.16"/>
  <rect x="58" y="108" width="964" height="1064" rx="54" fill="#020617" opacity="0.78" stroke="#334155" stroke-width="3" filter="url(#shadow)"/>
  <rect x="82" y="132" width="286" height="62" rx="31" fill="url(#accent)"/>
  <text x="112" y="174" font-family="Inter, Arial, sans-serif" font-size="30" font-weight="900" fill="#02111f" letter-spacing="3">EVIDENCE</text>
  ${svgLines}
  <g transform="translate(104 1228)" filter="url(#shadow)">
    <rect width="872" height="472" rx="42" fill="#f8fafc"/>
    <rect x="54" y="58" width="478" height="38" rx="19" fill="#cbd5e1"/>
    <rect x="54" y="128" width="760" height="34" rx="17" fill="#94a3b8"/>
    <rect x="54" y="200" width="684" height="34" rx="17" fill="#cbd5e1"/>
    <rect x="54" y="272" width="732" height="34" rx="17" fill="#94a3b8"/>
    <rect x="54" y="354" width="290" height="58" rx="12" fill="#16a34a"/>
    <text x="84" y="393" font-family="Inter, Arial, sans-serif" font-size="28" font-weight="900" fill="#ecfdf5">SOURCE</text>
  </g>
  <text x="92" y="1794" font-family="Inter, Arial, sans-serif" font-size="34" font-weight="800" fill="#93c5fd">${escapeXml(host.toUpperCase())}</text>
  <text x="92" y="1844" font-family="Inter, Arial, sans-serif" font-size="28" font-weight="700" fill="#cbd5e1">Generated local proof graphic for the B-roll slot</text>
</svg>`;

  await mkdir(GENERATED_BROLL_DIR, { recursive: true });
  await writeFile(filePath, svg, "utf8");

  const url = generatedAssetUrl("broll", filename);
  return {
    id: `proof-evidence-${key}`,
    type: "proof",
    title: `Evidence graphic: ${compact(query, 54)}`,
    url,
    thumbnailUrl: url,
    sourceUrl,
    evidenceText: `${query} ${host}`,
    relevanceScore: 84,
    freshnessScore: 55,
    aiGenerated: false,
    provider: "proof",
    mediaType: "image",
    attributionSource: sourceUrl ? host : "local evidence graphic",
  };
}

async function searchProofCandidates(query: string, sourceUrl?: string, options: CandidateSearchOptions = {}): Promise<StudioBrollCandidate[]> {
  const searchQuery = `${query} screenshot proof source`.trim();
  const results: StudioBrollCandidate[] = [];

  if (sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
    results.push(sourceReceiptCandidate(sourceUrl));
  }
  const evidenceGraphic = canUseLocalEvidenceGraphic(query, sourceUrl)
    ? await localEvidenceGraphicCandidate(query, sourceUrl)
    : null;

  if (options.fastPrefill) {
    return evidenceGraphic ? [evidenceGraphic, ...results] : results;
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

  if (evidenceGraphic && !results.some((candidate) => !candidate.url.startsWith("card://"))) {
    results.push(evidenceGraphic);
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

function hookGraphicPrompt(query: string): string {
  return [
    "Create a high-retention YouTube-short hook B-roll still for a vertical commentary video.",
    "Style: dramatic editorial thumbnail, one expressive human portrait or hand/object focal point, huge clean headline typography, bold number if present, cinematic lighting, sharp contrast.",
    "Composition: 9:16 mobile-first, readable at phone size, subject on one side and large stacked text on the other, similar to viral AI/business explainer thumbnails.",
    "The graphic should look like a custom news/evidence hook, not a generic stock photo.",
    "Avoid copyrighted characters, real person likenesses, and exact brand logos unless the prompt only asks for generic company context.",
    `Hook line to visualize: ${compact(query, 220)}`,
  ].join(" ");
}

function aiBrollPrompt(query: string, media: "image" | "video"): string {
  const medium = media === "image" ? "single still frame" : "short vertical video clip";
  return [
    `Create a ${medium} for a vertical short-form commentary video.`,
    "The visual should feel like concrete internet culture B-roll, not a generic stock asset.",
    "Use a 9:16 mobile-first composition with one clear subject, strong lighting, and no readable text overlays.",
    "Do not imitate copyrighted characters, logos, or a specific real person's likeness.",
    `Scene to support: ${compact(query, 220)}`,
  ].join(" ");
}

async function generateOpenAiImageCandidate(params: {
  query: string;
  prompt: string;
  idPrefix: string;
  titlePrefix: string;
  type: Extract<StudioBrollCandidateType, "ai_image" | "hook_graphic">;
  note: string;
  relevanceScore: number;
}): Promise<StudioBrollCandidate[]> {
  try {
    const bytes = await generateImageWithOpenAI(params.prompt);
    const filename = `${params.idPrefix}-${hashValue(params.query).slice(0, 12)}.png`;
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
      note: params.note,
    }];
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return candidateStatusCard({
      mode: params.type,
      query: params.query,
      title: params.type === "hook_graphic" ? "Hook graphic unavailable" : "OpenAI image unavailable",
      lines: ["Check OPENAI_API_KEY and image model access.", params.query],
      status: "provider_required",
      note: detail,
    });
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
  const speedMemeQuery = `${query} fast reaction speed meme`;
  if (options.fastPrefill) {
    return (await localMemeCandidates(speedMemeQuery, { autoOnly: true })).slice(0, 4);
  }

  const [hookGraphic, speedMemes] = await Promise.all([
    generateOpenAiImageCandidate({
      query,
      prompt: hookGraphicPrompt(query),
      idPrefix: "hook-graphic",
      titlePrefix: "Hook graphic",
      type: "hook_graphic",
      note: "Generated as a portrait-plus-headline hook graphic for the opening beat.",
      relevanceScore: 91,
    }),
    searchMemeCandidates(speedMemeQuery).catch(() => []),
  ]);

  const renderableHook = hookGraphic.filter((candidate) => candidate.status === "ready");
  const statusCards = hookGraphic.filter((candidate) => candidate.status && candidate.status !== "ready");
  return [
    ...renderableHook,
    ...speedMemes.slice(0, 6),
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
    return candidateStatusCard({
      mode: "ai_video",
      query,
      title: "Gemini video unavailable",
      lines: [`Start ProjectX at ${PROJECTX_API_BASE}.`, "Check Gemini/VectorEngine video provider keys.", query],
      status: "provider_required",
      note: detail,
    });
  }

  const assetUrl = new URL(payload.asset.url, PROJECTX_API_BASE).toString();
  const media = await fetchLocalMedia(assetUrl, 36_000_000);
  if (!media) {
    return candidateStatusCard({
      mode: "ai_video",
      query,
      title: "Generated video could not be cached",
      lines: [payload.asset.url, query],
      status: "failed",
      note: "ProjectX returned a video asset, but the dashboard could not download it into generated B-roll.",
    });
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

export async function searchStudioBrollCandidates(params: {
  mode: CandidateSearchMode;
  query: string;
  sourceUrl?: string;
  fastPrefill?: boolean;
}): Promise<StudioBrollCandidate[]> {
  const query = params.query.trim();
  if (!query) return [];
  if (params.mode === "proof") {
    return searchProofCandidates(query, params.sourceUrl, { fastPrefill: params.fastPrefill });
  }
  if (params.mode === "meme") {
    return searchMemeCandidates(query, { fastPrefill: params.fastPrefill });
  }
  if (params.mode === "hook_graphic") {
    return searchHookGraphicCandidates(query, { fastPrefill: params.fastPrefill });
  }
  if (params.mode === "ai_image") {
    return searchAiImageCandidates(query);
  }
  return searchAiVideoCandidates(query);
}

export async function listLocalReactionFiles(): Promise<string[]> {
  try {
    return (await readdir(path.join(process.cwd(), "public", "assets", "reactions")))
      .filter((file) => /\.(gif|mp4|png|jpg|jpeg|webp|svg)$/i.test(file));
  } catch {
    return [];
  }
}
