import "server-only";

import { access, readFile, readdir } from "node:fs/promises";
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
import { searchKlipyGifs } from "./klipy";
import { generateImageWithOpenAI, openaiStructuredOutput } from "./openai";
import { normalizeForMatch } from "./parseScript";
import { searchSerpApiImages } from "./serpapi";
import type {
  CreativeVisualStyle,
  PlannedBroll,
  PlannedSegment,
  RenderedBroll,
  Word,
} from "./types";

const ASSETS_DIR = path.join(process.cwd(), "public", "assets");
const PRODUCT_IMAGES_DIR = path.join(ASSETS_DIR, "product-images");
const REACTION_MANIFEST_PATH = path.join(ASSETS_DIR, "reactions", "manifest.json");
const MAX_MEDIA_BYTES = 8_000_000;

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

type CardBrollPayload = {
  kind: "data_card" | "source_receipt" | "playbook_card" | "reaction_card";
  eyebrow: string;
  title: string;
  lines: string[];
};

const ENABLE_TEXT_CARD_BROLL = false;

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
      Object.values(CHARACTERS).map((character) => character.imageFile.toLowerCase()),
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
  usedBrollUrls?: Set<string>,
): Promise<{ url: string; source: "manual"; mediaType: "image"; title?: string } | null> {
  const all = await listProductScreenshots(companyId);
  if (all.length === 0) return null;

  const toUrl = (name: string) => `/assets/product-images/${companyId}/${name}`;
  const unused = all.filter((name) => !usedBrollUrls?.has(toUrl(name)));
  const pool = unused.length > 0 ? unused : all;

  const pick = pool[Math.floor(Math.random() * pool.length)];
  return {
    url: toUrl(pick),
    source: "manual",
    mediaType: "image",
    title: pick,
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
  if (company.id === "luel") {
    // The Luel folder mostly contains explanatory SVG diagrams. Those read like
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

function looksLikeGenericStockCandidate(candidate: SearchImageCandidate): boolean {
  const text = `${candidate.title} ${candidate.pageUrl} ${candidate.source}`.toLowerCase();
  const genericStock =
    /\b(stock|istock|shutterstock|getty|alamy|dreamstime|freepik|vecteezy|depositphotos|123rf|canva|pexels|unsplash|pixabay)\b/.test(text);
  const genericPortrait =
    /\b(headache|stress|stressed|anxiety|worried|confused|frustrated|tired|businessman|office worker|man holding head|woman holding head)\b/.test(text);
  const isProofLike =
    /\b(github|repo|chart|graph|report|news|company|website|screenshot|ranking|salary|data|study|survey|market|linkedin|google|amazon|openai|microsoft|meta)\b/.test(text);

  return (genericStock && !isProofLike) || genericPortrait;
}

function mentionsProductUiOrPricing(text: string, company: CompanyConfig): boolean {
  const lower = text.toLowerCase();
  const mentionsBrand =
    lower.includes(company.name.toLowerCase()) ||
    /\b(interviewcoder|interview coder|cluely|luel ai|luel\.ai)\b/.test(lower);
  const pricingOrOffer =
    /\b(pricing table|choose plan|checkout|subscribe|subscription|basic plan|pro plan|premium plan|limited-time offer|discount code|plans?|monthly|per month)\b/.test(lower);
  const explicitProductUi =
    /\b(branded app|product ui|product screenshot|pricing screenshot|website screenshot|homepage|landing page|login|checkout|dashboard ui|interface mockup)\b/.test(lower);
  return pricingOrOffer || (mentionsBrand && explicitProductUi);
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
      return "adult animated sitcom-style still, flat readable shapes, funny expressions, grounded everyday setting, not surreal";
    case "meme-reaction":
      return "short-form reaction meme still, expressive face, simple readable composition, playful but not psychedelic";
    case "data-heavy":
      return "data-driven visual cutaway, real objects, phones, money, people, job boards, expressive composition, no charts or readable text";
    case "mixed-fast":
      return "fast-cut social video still, clear subject, punchy color accents, realistic or sitcom-adjacent, not chaotic";
    default:
      return "balanced short-form B-roll still, realistic tech-news editorial or adult animated sitcom style";
  }
}

function buildSyntheticBrollPrompt(segment: PlannedSegment, visualStyle?: CreativeVisualStyle): string {
  const plan = segment.brollPlan;
  const basePrompt = plan?.generationPrompt.trim();
  if (basePrompt) {
    return `${brollStyleDescriptor(visualStyle)}. ${basePrompt}`;
  }

  const visualType = plan?.visualType ?? "generated";
  const subject = [
    plan?.searchQuery ?? "",
    segment.text,
  ].join(" ").replace(/\s+/g, " ").trim();

  const style =
    `${brollStyleDescriptor(visualStyle)}, vertical split-screen friendly cutaway, clear image-first composition, natural colors with punchy blue green yellow or pink accents, funny but not surreal, not a corporate slide, not a text card, not a chart card, not an icon board, not a stock photo, not horror, not doom, not psychedelic, not acid-trip, not toxic gas, not poison fog, not emoji mascot, not giant smiley face, not demonic, avoid red and orange dominated palettes`;

  if (visualType === "company_visual") {
    return `${style}. A tech-company scene inspired by: ${subject}. Use offices, laptops, recruiters, engineers, money, hiring boards, layoff notices, or city buildings. Keep it semi-realistic or adult animated sitcom style. No real logos and no readable text.`;
  }
  if (visualType === "person_visual") {
    return `${style}. A symbolic scene about a famous tech person or executive moment: ${subject}. Use an office, stage, interview, or press-conference vibe. Make it generic and caricature-like, not a photorealistic fake portrait. No readable text.`;
  }
  if (visualType === "data_visual") {
    return `${style}. A visual metaphor for shocking numbers: ${subject}. Use human reaction, money, phones, office props, job boards, or physical scale contrast. Avoid charts, graphs, dashboards, numbers as text, and infographic layouts. No readable text.`;
  }
  if (visualType === "reaction_meme") {
    return `${style}. A reaction image for this line: ${segment.text}. Confused, shocked, panicking, or mind-blown adult animated sitcom expression. No readable text.`;
  }
  if (visualType === "playbook_visual") {
    return `${style}. A visual metaphor for a broken process or confusing playbook: ${subject}. Use a waiting room, maze, door hallway, messy desk, inbox chaos, or adult animated sitcom reaction. Avoid flowcharts, checklists, labels, and readable text.`;
  }

  return `${style}. Visualize this spoken line as a comedic but grounded meme scene: ${segment.text}. No readable text.`;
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
  return /\b(microsoft|nvidia|amazon|google|meta|openai|anthropic|atlassian|luel|scale ai|hugging face|databricks|apple|tesla|salesforce|oracle|bloomberg|visa|bny|github|linkedin|leetcode|faang)\b/i.test(text);
}

function extractSourceReceiptLines(text: string, query: string): string[] {
  const source = `${text} ${query}`;
  const hasReceiptSignal =
    /\b(github|repo|article|news|report|posting|posted|job posting|website|site|linkedin|glassdoor|reuters|bloomberg|axios|wsj|techcrunch|fortune|usatoday|usa today|microsoft|nvidia|amazon|google|meta|openai|anthropic|atlassian|luel|scale ai|hugging face|databricks|dataset|training data|sam altman|andrew ng|jensen huang|satya nadella)\b/i.test(source);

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

function unsafeGeneratedOrSearchVisual(
  resolved: {
    url: string;
    source: "manual" | "brave" | "generated" | "klipy" | "giphy";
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
    /\binterviewcoder\.(it|com|ai|io|net)\b|\binterview\s+coder\b/.test(visualText);
  const fakePricing =
    /\$(9|12|15)\b|\b(9|12|15)\s*(dollars|per month|\/month|month)\b|\b(basic|premium|choose plan|pricing table|limited-time offer|50 percent off)\b/.test(
      visualText,
    );
  const wantsProductUi = mentionsProductUiOrPricing(visualText, company);

  if (fakeBrandOrDomain || fakePricing) {
    return "visual contains unsafe fake InterviewCoder branding or pricing";
  }
  if (resolved.source !== "manual" && wantsProductUi) {
    return "product UI or pricing visuals must use a real manual screenshot, not generated/search B-roll";
  }
  return null;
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
): { start: number; end: number } {
  const animatedBonus = isAnimated ? 0.5 : 0;

  if (durationSec <= 1.1) {
    return { start: 0, end: durationSec };
  }

  const phraseBounds =
    anchorPhrase && words.length > 0
      ? findPhraseBounds(words, anchorPhrase)
      : null;

  if (phraseBounds) {
    const start = clamp(phraseBounds.start - 0.15, 0, durationSec);
    const uncappedEnd = Math.max(phraseBounds.end + 1.2 + animatedBonus, start + 1.5);
    const end = clamp(
      uncappedEnd,
      start + 0.3,
      Math.min(durationSec, start + 4.0),
    );
    return { start, end };
  }

  const defaultStart = clamp(durationSec * 0.1, 0, durationSec - 1.5);
  const defaultEnd = clamp(
    Math.max(defaultStart + 1.5, durationSec * 0.88 + animatedBonus),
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

  for (const candidate of candidates) {
    if (usedBrollUrls?.has(candidate.imageUrl)) {
      continue;
    }
    if (looksLikeGenericStockCandidate(candidate)) {
      continue;
    }

    const downloaded = await fetchImage(candidate.imageUrl);
    if (!downloaded) {
      continue;
    }

    prepared.push({ ...candidate, downloaded });
    if (prepared.length >= 3) {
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
    "Reject generic stock portraits, headache/stress photos, white-background square photos, fake UI, fake pricing, chart-only images, text-only images, icon boards, and anything that looks AI-generated.",
    "Prefer image-first brainrot-native cutaways: real company photos, real person photos, phone camera-roll screens, payout/phone screenshots, Family-Guy-adjacent reaction stills, GIF-like reactions, job posting screenshots, or concrete human scenes.",
    "If the visual role is company_visual, the winner must clearly relate to the named company.",
    "If the visual role is person_visual, the winner must clearly show or identify the named real person.",
    "If the visual role is data_visual, prefer human/money/job-market visuals or real screenshots with context. Do not choose abstract charts unless the screenshot itself is the source.",
    "If none are good enough, return an empty winnerId.",
  ].join("\n");

  try {
    const result = await openaiStructuredOutput<VisionResult>({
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

async function resolveManualBroll(
  fileName: string,
): Promise<{ url: string; source: "manual"; mediaType: "image" | "gif" | "video" }> {
  const assetPath = path.join(ASSETS_DIR, fileName);
  await access(assetPath);
  const mediaType = fileName.toLowerCase().endsWith(".mp4")
    ? "video"
    : fileName.toLowerCase().endsWith(".gif")
      ? "gif"
      : "image";
  return {
    url: `/assets/${fileName}`,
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
  const haystack = normalizeForMatch(
    [
      asset.category,
      asset.title,
      ...asset.tags,
    ].join(" "),
  );
  const query = normalizeForMatch(queryText);
  const queryWords = query.split(/\s+/).filter((word) => word.length >= 3);
  let score = Math.max(0, Math.min(10, ((asset.priority ?? 0) - 80) / 2));
  for (const word of queryWords) {
    if (haystack.includes(word)) {
      score += 3;
    }
  }

  const categoryBoosts: Array<[RegExp, string[]]> = [
    [/\b(wait|waiting|slow|timeout|deadline|timer|clock|stuck|queue)\b/i, ["waiting", "loading"]],
    [/\b(confused|what|question|huh|math|lost|side eye|suspicious|fishy|calculation|numbers?)\b/i, ["confused", "confusion", "confused_math", "thinking", "side_eye", "shocked", "comment_chaos"]],
    [/\b(facepalm|mistake|dumb|stupid|again|brutal|diabolical)\b/i, ["facepalm", "side_eye", "shocked", "cooked"]],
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
    [/\b(phone|camera roll|scroll|feed|creator|record|recording|video data|voice data|dataset|training data|contributor|luel)\b/i, ["doomscroll", "main_character", "empty_wallet", "receipt_leak"]],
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
): Promise<{
  url: string;
  source: "manual";
  mediaType: "image" | "gif" | "video";
  title?: string;
  query?: string;
  attributionUrl?: string;
  attributionSource?: string;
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
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      const hashA = hashValue(`${queryText}:${a.asset.file}`);
      const hashB = hashValue(`${queryText}:${b.asset.file}`);
      return hashA.localeCompare(hashB);
    });

  const winner = candidates[0];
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
  };
}

async function resolveReactionClipBroll(
  segment: PlannedSegment,
  usedBrollUrls?: Set<string>,
): Promise<{
  url: string;
  source: "manual" | "klipy" | "giphy";
  mediaType: "image" | "gif" | "video";
  title?: string;
  query?: string;
  attributionUrl?: string;
  attributionSource?: string;
} | null> {
  const reactionQuery = segment.brollPlan?.reactionQuery?.trim();
  if (!reactionQuery) {
    return null;
  }

  const klipyCandidates = await searchKlipyGifs(reactionQuery, 8);
  for (const candidate of klipyCandidates.slice(0, 4)) {
    if (usedBrollUrls?.has(candidate.mp4Url)) continue;
    const aspectRatio = candidate.width > 0 && candidate.height > 0 ? candidate.width / candidate.height : 1;
    if (aspectRatio > 2.2 || aspectRatio < 0.35 || candidate.duration < 0.5) continue;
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

  const giphyCandidates = await searchGiphyGifs(reactionQuery, 8);
  for (const candidate of giphyCandidates.slice(0, 4)) {
    if (usedBrollUrls?.has(candidate.mp4Url)) continue;
    const aspectRatio = candidate.width > 0 && candidate.height > 0 ? candidate.width / candidate.height : 1;
    if (aspectRatio > 2.2 || aspectRatio < 0.35) continue;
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

  return resolveLocalReactionBroll(segment, usedBrollUrls);
}

async function resolveAutoBroll(
  company: CompanyConfig,
  segment: PlannedSegment,
  usedBrollUrls?: Set<string>,
  visualStyle?: CreativeVisualStyle,
): Promise<{
  url: string;
  source: "manual" | "brave" | "generated" | "klipy" | "giphy";
  mediaType: "image" | "gif" | "video";
  title?: string;
  attributionUrl?: string;
  attributionSource?: string;
  query?: string;
} | null> {
  const plan = segment.brollPlan;
  if (!plan) {
    return null;
  }
  if (plan.confidence < 0.45 || plan.visualType === "none") {
    return null;
  }

  const normalizedVisualType = normalizeVisualType(plan.visualType);
  const isReactionVisual = normalizedVisualType === "reaction_card";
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
  const preferSearchFirst = !isReactionVisual && shouldPreferSearchBroll(segment);

  if (!preferSearchFirst) {
    const reactionClip = await resolveReactionClipBroll(segment, usedBrollUrls);
    if (reactionClip) {
      return reactionClip;
    }
  }

  if (plan.searchQuery.trim() !== "" && !isReactionVisual) {
    try {
      const serpCandidates = await searchSerpApiImages(plan.searchQuery, 6);
      const braveCandidates = await searchBraveImages(plan.searchQuery, 6);
      const candidates: SearchImageCandidate[] = [
        ...serpCandidates,
        ...braveCandidates,
      ];
      const winner = await chooseBestImageCandidate(segment, candidates, usedBrollUrls);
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
            query: plan.searchQuery,
          };
        }
      }
    } catch (error) {
      console.warn(
        "[broll] Search fallback failed:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  if (preferSearchFirst) {
    const reactionClip = await resolveReactionClipBroll(segment, usedBrollUrls);
    if (reactionClip) {
      return reactionClip;
    }
  }

  if (!canGenerateSyntheticBroll(segment, company)) {
    return null;
  }
  if (isDataOrChartVisual && !hasNonYearNumber(contextText)) {
    return null;
  }
  if (isReceiptLikeVisual) {
    return null;
  }

  try {
    const syntheticPrompt = buildSyntheticBrollPrompt(segment, visualStyle);
    const safePrompt = [
      syntheticPrompt,
      "Use balanced colors: realistic office neutrals with tasteful blues, greens, yellows, or pink accents. Keep it readable and grounded. Visuals may show generic unbranded phones, camera rolls, creators recording, microphones, laptops, payout moments, or everyday life footage. Avoid text cards, source receipt boards, charts, graphs, icon boards, infographics, psychedelic backgrounds, hallucination visuals, poison gas vibes, toxic smoke, giant emoji characters, huge smiley faces, doom, horror, hell, gore, demonic imagery, nightmare expressions, and red/orange dominant palettes. Do not include real logos, brand offer graphics, product pricing tables, branded website screenshots, or fake branded app screens.",
    ].join(" ");
    const bytes = await generateImageWithOpenAI(safePrompt);
    if (!validateImageBytes(bytes, "image/png")) {
      console.warn(`[broll] DALL-E image failed validation (${bytes.length}B), skipping B-roll for this segment.`);
      return null;
    }
    const url = await cacheImageBytes(safePrompt, bytes, "image/png");
    return {
      url,
      source: "generated",
      mediaType: "image",
      query: plan.searchQuery || undefined,
      title: "Generated B-roll",
    };
  } catch (error) {
    console.warn(
      "[broll] Generated-image fallback failed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}

function shouldPreferSearchBroll(segment: PlannedSegment): boolean {
  const text = `${segment.text} ${segment.brollPlan?.searchQuery ?? ""}`.toLowerCase();
  return /\b(github|repo|roadmap|certification|certificate|resume|site|website|platform|tool|app|dashboard|leetcode|system design|algorithm|code|terminal|salary|ranking|market|growth|percent|job board|linkedin|google|openai|anthropic|claude|gemini|startup|crunchbase|angel list)\b/.test(text) ||
    /\b\d+(\.\d+)?\s*(x|%|percent|million|billion|k)\b/.test(text);
}

export async function resolveBrollForSegment(params: {
  company: CompanyConfig;
  segment: PlannedSegment;
  words: Word[];
  durationSec: number;
  usedBrollUrls?: Set<string>;
  visualStyle?: CreativeVisualStyle;
}): Promise<RenderedBroll | null> {
  const { company, segment, words, durationSec, usedBrollUrls, visualStyle } = params;

  let resolved:
    | {
        url: string;
        source: "manual" | "brave" | "generated" | "klipy" | "giphy";
        mediaType: "image" | "gif" | "video";
        title?: string;
        attributionUrl?: string;
        attributionSource?: string;
        query?: string;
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

  if (!resolved) {
    const candidate = await resolveBrandBroll(segment, company, usedBrollUrls);
    if (candidate && !usedBrollUrls?.has(candidate.url)) {
      resolved = { ...candidate, mediaType: "image" };
    }
  }

  if (!resolved && segment.brollPlan && explicitlyWantsProductScreenshot(segment, company)) {
    const screenshot = await resolveProductScreenshotBroll(company.id, usedBrollUrls);
    if (screenshot) {
      resolved = screenshot;
    }
  }

  if (!resolved && segment.brollPlan) {
    resolved = await resolveAutoBroll(company, segment, usedBrollUrls, visualStyle);
  }

  if (!resolved && segment.brollPlan && ENABLE_TEXT_CARD_BROLL) {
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

  const window = resolveBrollWindow(
    words,
    durationSec,
    segment.brollPlan?.anchorPhrase ?? null,
    resolved.mediaType === "video" || resolved.mediaType === "gif",
  );

  return {
    url: resolved.url,
    start: window.start,
    end: window.end,
    source: resolved.source,
    mediaType: resolved.mediaType,
    query: resolved.query,
    title: resolved.title,
    anchorPhrase: segment.brollPlan?.anchorPhrase ?? null,
    attributionUrl: resolved.attributionUrl,
    attributionSource: resolved.attributionSource,
  };
}
