/**
 * Topic cards — proof screenshot intake (receipt_grade "screenshot").
 *
 * Screenshots of the fact's source_url are first-party captures ingested in
 * the SAME manifest-block format the brand b-roll library parses
 * (dapitalBrollLibrary.ts): explicit per-clip qa.status pass +
 * rights.allowed_use production + asset_intents source_screenshot, so the
 * clip satisfies both prongs of the literal-proof gate once the manifest is
 * registered for slot proof_source in the company playbook (a rollout config
 * step — no gate code changes).
 *
 * qaStatus=pass is auto-granted only on a deterministic check: real PNG,
 * >50KB, ≥1000px wide. Anything else degrades that fact to text_only (L2).
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { TopicCompanyId } from "@/lib/topicCards/topicCardSchema";

export const PROOF_MIN_BYTES = 50_000;
export const PROOF_MIN_WIDTH = 1_000;

const PROOF_TEXT_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "over",
  "after", "before", "says", "said", "while", "about", "their", "has",
  "have", "was", "were", "are", "will", "its", "but", "not",
]);

function proofTextTokens(text: string): Set<string> {
  return new Set(
    text
      .normalize("NFKC")
      .toLowerCase()
      .split(/[^a-z0-9.%$]+/)
      .filter((token) => token.length > 2 && !PROOF_TEXT_STOP_WORDS.has(token)),
  );
}

/** A large PNG can still be a Cloudflare/cookie/error page. Require the
 * rendered page text to overlap the exact topic headline/fact receipt before
 * granting screenshot-grade authority. Failure merely degrades to text_only. */
export function proofPageSupportsFact(params: {
  pageText: string;
  headline: string;
  claim: string;
  excerpt: string;
}): boolean {
  const page = proofTextTokens(params.pageText);
  const expected = proofTextTokens(`${params.headline} ${params.claim} ${params.excerpt}`);
  let overlap = 0;
  for (const token of expected) {
    if (page.has(token)) overlap += 1;
  }
  const expectedNumbers = [...expected].filter((token) => /\d/.test(token));
  const numberSupported = expectedNumbers.length === 0 ||
    expectedNumbers.every((token) => page.has(token));
  return numberSupported && overlap >= Math.min(3, expected.size);
}

export type ProofScreenshotCheck =
  | { ok: true; width: number; height: number; bytes: number }
  | { ok: false; reason: string };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function pngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buffer.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

export function validateProofScreenshot(buffer: Buffer): ProofScreenshotCheck {
  const dimensions = pngDimensions(buffer);
  if (!dimensions) return { ok: false, reason: "not a valid PNG" };
  if (buffer.length <= PROOF_MIN_BYTES) {
    return { ok: false, reason: `PNG is ${buffer.length} bytes; needs > ${PROOF_MIN_BYTES}` };
  }
  if (dimensions.width < PROOF_MIN_WIDTH) {
    return { ok: false, reason: `PNG is ${dimensions.width}px wide; needs >= ${PROOF_MIN_WIDTH}` };
  }
  return { ok: true, width: dimensions.width, height: dimensions.height, bytes: buffer.length };
}

export function topicProofAssetId(companyId: TopicCompanyId, factId: string): string {
  const digest = createHash("sha1").update(`${companyId}\n${factId}`).digest("hex").slice(0, 12);
  return `topicproof-${companyId}-${digest}`;
}

export function proofAssetRelativePath(companyId: TopicCompanyId, dateKey: string, assetId: string): string {
  return path.posix.join("topic-proof", companyId, dateKey, `${assetId}.png`);
}

export function proofManifestRelativePath(companyId: TopicCompanyId): string {
  return path.posix.join("manifests", `topic-proof-${companyId}.yaml`);
}

function manifestSafe(text: string): string {
  return text.replace(/\s+/g, " ").replace(/["\\]/g, "'").trim().slice(0, 160);
}

export type ProofManifestBlockParams = {
  clipId: string;
  localPath: string;
  sourceUrl: string;
  sourceName: string;
  headline: string;
  retrievedAt: string;
  width: number;
  height: number;
};

/** Block shape must keep parsing under dapitalBrollLibrary's regex parser:
 * 2-space scalars, `key:` + 4-space `- item` sequences, 4-space nested
 * scalars, 6-space nested sequence items. */
export function renderProofManifestBlock(params: ProofManifestBlockParams): string {
  return [
    `- clip_id: ${params.clipId}`,
    `  local_path: ${params.localPath}`,
    `  source_url: ${manifestSafe(params.sourceUrl)}`,
    "  creator_handle: parkourforge_harvester",
    `  summary: Source screenshot receipt (${manifestSafe(params.sourceName)}) for "${manifestSafe(params.headline)}"`,
    "  group: topic_proof",
    "  slot_types:",
    "    - proof_source",
    "  semantic_tags:",
    "    - source_screenshot",
    "    - news_receipt",
    "  asset_intents:",
    "    - source_screenshot",
    "  qa:",
    "    status: pass",
    "  rights:",
    "    rights_status: user_supplied_approved",
    "    allowed_use:",
    "      - production",
    "  review_status: approved_production",
    `  retrieved_at: ${params.retrievedAt}`,
    `  width: ${params.width}`,
    `  height: ${params.height}`,
    "",
  ].join("\n");
}

export function proofManifestHeader(companyId: TopicCompanyId): string {
  return [
    `manifest: topic-proof-${companyId}`,
    "status: topic_proof_pool",
    "notes: Auto-generated first-party source-screenshot receipts from scripts/harvest-topic-cards.ts. Production use; per-clip rights are explicit.",
    "clips:",
    "",
  ].join("\n");
}

/** Idempotent per clip_id — a re-run after a partial failure never writes a
 * duplicate block. */
export function appendProofManifestBlock(existing: string | null, companyId: TopicCompanyId, block: string): string {
  const clipId = /^- clip_id:\s*(.+)$/m.exec(block)?.[1]?.trim();
  const base = existing && existing.trim().length > 0 ? existing : proofManifestHeader(companyId);
  if (clipId && new RegExp(`^- clip_id:\\s*${clipId}\\s*$`, "m").test(base)) {
    return base;
  }
  return `${base.replace(/\n*$/, "\n")}${block}`;
}

export type ProofIngestResult =
  | { ok: true; proofAssetId: string; localPath: string }
  | { ok: false; reason: string };

/** Writes the PNG under the library root and appends its manifest block.
 * Deterministic-validation failure returns ok:false (fact stays text_only). */
export async function ingestProofScreenshot(params: {
  brollRoot: string;
  companyId: TopicCompanyId;
  dateKey: string;
  factId: string;
  sourceUrl: string;
  sourceName: string;
  headline: string;
  retrievedAt: string;
  png: Buffer;
}): Promise<ProofIngestResult> {
  const check = validateProofScreenshot(params.png);
  if (!check.ok) return { ok: false, reason: check.reason };
  const assetId = topicProofAssetId(params.companyId, params.factId);
  const localPath = proofAssetRelativePath(params.companyId, params.dateKey, assetId);
  const absolutePath = path.join(params.brollRoot, localPath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, params.png);

  const manifestPath = path.join(params.brollRoot, proofManifestRelativePath(params.companyId));
  await mkdir(path.dirname(manifestPath), { recursive: true });
  let existing: string | null = null;
  try {
    existing = await readFile(manifestPath, "utf8");
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
  }
  const block = renderProofManifestBlock({
    clipId: assetId,
    localPath,
    sourceUrl: params.sourceUrl,
    sourceName: params.sourceName,
    headline: params.headline,
    retrievedAt: params.retrievedAt,
    width: check.width,
    height: check.height,
  });
  const nextManifest = appendProofManifestBlock(existing, params.companyId, block);
  if (nextManifest !== existing) {
    const tmpPath = `${manifestPath}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmpPath, nextManifest, "utf8");
    await rename(tmpPath, manifestPath);
  }
  return { ok: true, proofAssetId: assetId, localPath };
}
