import "server-only";

import { constants, createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, open, realpath, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  assertDeploymentWritesAllowed,
  deploymentWriteGateMarker,
} from "@/lib/deploymentWriteGate";
import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";
import {
  getRenderArtifact,
  getRenderArtifactAlias,
  getRenderArtifactByFilePath,
  insertRenderArtifactIfMissing,
  listRenderArtifactAliases,
  markArtifactSuperseded,
  repointRenderArtifactAlias,
  type RenderArtifact,
  enqueueRenderCoverJob,
  upsertRenderArtifact,
  withRenderArtifactTransaction,
} from "@/lib/renderArtifactStore";
import type { TwelveLabsGateIssue } from "@/lib/types";
import { compactVideoTitle } from "@/lib/videoTitles";
import { peterAssetIdFromCharacterIds } from "@/lib/remixIdentity";
import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  WORKER_PROXY_TOKEN_HEADER,
} from "@/lib/workerProxyAccess";

export type RemixWorkerJob = {
  id?: string;
  title?: string;
  status?: string;
  parentJobId?: string;
  parent_job_id?: string;
  variantIndex?: number;
  variant_index?: number;
  sourceVideoId?: string;
  source_video_id?: string;
  sourceLabel?: string;
  source_label?: string;
  sourceRef?: string;
  source_ref?: string;
  remixSourceKey?: string;
  remix_source_key?: string;
  deliveryRootId?: string;
  delivery_root_id?: string;
  finalPath?: string;
  final_path?: string;
  pipeline?: string;
  updatedAt?: string;
  updated_at?: string;
  createdAt?: string;
  created_at?: string;
  selectedCharacterIds?: string[];
  selected_character_ids?: string[];
  hardAdId?: string | null;
  hard_ad_id?: string | null;
  brollQa?: {
    version?: number;
    reportPath?: string;
    releaseReady?: boolean;
    issues?: unknown[];
    historicalIssues?: unknown[];
  };
  publishQa?: {
    version?: number;
    status?: string;
    providerReview?: boolean;
    fallback?: boolean;
    reportPath?: string;
    publishScore?: number;
    decision?: string;
    summary?: string;
    issues?: unknown[];
    checks?: Record<string, unknown>;
    artifactBinding?: {
      finalSha256?: string;
      finalBytes?: number;
      finalDurationSec?: number;
    };
    contractBinding?: {
      jobId?: string;
      selectedCharacterIds?: string[];
      hardAdId?: string | null;
    };
  };
};

function selectedCharacterIds(job: RemixWorkerJob): string[] {
  const value = job.selectedCharacterIds ?? job.selected_character_ids;
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? "").trim()).filter(Boolean);
}

function remixIdentityMetadata(job: RemixWorkerJob): Record<string, unknown> {
  const characterIds = selectedCharacterIds(job);
  const hardAdId = stringValue(job.hardAdId, job.hard_ad_id);
  return {
    workerSelectedCharacterIds: characterIds,
    workerPeterAssetId: peterAssetIdFromCharacterIds(characterIds),
    workerHasHardAd: Boolean(hardAdId),
    ...(hardAdId ? { workerHardAdId: hardAdId } : {}),
  };
}

export type RemixArtifactSyncSummary = {
  scanned: number;
  eligible: number;
  indexed: number;
  unchanged: number;
  skipped: number;
  errors: string[];
  artifacts: RenderArtifact[];
};

type InspectedSource = {
  path: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  fingerprint: string;
};

type AuthoritySnapshot = InspectedSource & {
  authorityPath: string;
  contentSha256: string;
};

const VIDEO_WORKER_BASE = (
  process.env.VIDEO_WORKER_BASE ||
  process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE ||
  "http://127.0.0.1:8789"
).replace(/\/+$/, "");
const REMIX_ARTIFACT_DIR = process.env.REMIX_ARTIFACT_DIR?.trim() ||
  path.join(GENERATED_HISTORY_DIR, "remix-artifacts");
const REMIX_AUTO_SYNC_MARKER = path.join(GENERATED_HISTORY_DIR, "remix-artifacts-sync.enabled");

function emptySyncSummary(): RemixArtifactSyncSummary {
  return {
    scanned: 0,
    eligible: 0,
    indexed: 0,
    unchanged: 0,
    skipped: 0,
    errors: [],
    artifacts: [],
  };
}

export async function remixAutoSyncEnabled(): Promise<boolean> {
  const configured = process.env.REMIX_ARTIFACT_AUTO_SYNC_ENABLED?.trim().toLowerCase();
  if (configured) return ["1", "true", "yes", "on"].includes(configured);
  const marker = await lstat(REMIX_AUTO_SYNC_MARKER).catch(() => null);
  return Boolean(marker?.isFile() && !marker.isSymbolicLink());
}

export async function enableRemixArtifactAutoSync(): Promise<void> {
  assertDeploymentWritesAllowed();
  await mkdir(GENERATED_HISTORY_DIR, { recursive: true, mode: 0o700 });
  const temporaryPath = `${REMIX_AUTO_SYNC_MARKER}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporaryPath, JSON.stringify({ enabledAt: new Date().toISOString() }) + "\n", {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporaryPath, REMIX_AUTO_SYNC_MARKER);
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
  }
}

function workerHeaders(): HeadersInit {
  const result: Record<string, string> = { [WORKER_PROXY_HEADER]: WORKER_PROXY_HEADER_VALUE };
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) result[WORKER_PROXY_TOKEN_HEADER] = token;
  return result;
}

function stringValue(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

const EXTRACTION_ISSUE_TYPES = new Set<TwelveLabsGateIssue["type"]>([
  "background_leak",
  "subtitle_leak",
  "character_leak",
  "creator_identity_leak",
  "wrong_region",
  "overtrimmed",
  "undertrimmed",
  "missing_material",
]);
const PUBLISH_ISSUE_TYPES = new Set<TwelveLabsGateIssue["type"]>([
  "broll_mismatch",
  "generic_visual",
  "caption_unreadable",
  "caption_blocking",
  "hook_weak",
  "cta_missing",
  "cta_unclear",
  "audio_desync",
  "background_distracting",
  "brand_mismatch",
  "other",
]);
const GATE_ACTIONS = new Set<TwelveLabsGateIssue["suggestedAction"]>([
  "replace_broll",
  "rewrite_line",
  "adjust_captions",
  "adjust_music",
  "manual_review",
  "none",
]);

function normalizedExtractionIssues(rawIssues: unknown[]): TwelveLabsGateIssue[] {
  const issues: TwelveLabsGateIssue[] = [];
  for (const raw of rawIssues.slice(0, 64)) {
    if (!raw || typeof raw !== "object") continue;
    const value = raw as Record<string, unknown>;
    const type = String(value.type ?? "").trim().toLowerCase() as TwelveLabsGateIssue["type"];
    if (!EXTRACTION_ISSUE_TYPES.has(type)) continue;
    const startSec = Number(value.startSec ?? 0);
    const endSec = Number(value.endSec ?? startSec);
    const severityValue = String(value.severity ?? "medium").trim().toLowerCase();
    const severity: TwelveLabsGateIssue["severity"] =
      severityValue === "low" || severityValue === "high" ? severityValue : "medium";
    const actionValue = String(value.suggestedAction ?? "manual_review").trim().toLowerCase() as
      TwelveLabsGateIssue["suggestedAction"];
    issues.push({
      startSec: Number.isFinite(startSec) ? Math.max(0, startSec) : 0,
      endSec: Number.isFinite(endSec) ? Math.max(Number.isFinite(startSec) ? startSec : 0, endSec) : Math.max(0, startSec),
      type,
      severity,
      evidence: String(value.evidence ?? "Historical Remix extraction QA issue.").slice(0, 800),
      suggestedAction: GATE_ACTIONS.has(actionValue) ? actionValue : "manual_review",
    });
  }
  return issues;
}

function normalizedWorkerBrollQa(job: RemixWorkerJob): {
  reportPath?: string;
  releaseReady: boolean;
  issues: TwelveLabsGateIssue[];
  historicalIssues: TwelveLabsGateIssue[];
} | undefined {
  if (!job.brollQa || !Array.isArray(job.brollQa.issues)) return undefined;
  return {
    reportPath: stringValue(job.brollQa.reportPath),
    releaseReady: job.brollQa.releaseReady === true,
    issues: normalizedExtractionIssues(job.brollQa.issues),
    historicalIssues: normalizedExtractionIssues(
      Array.isArray(job.brollQa.historicalIssues) ? job.brollQa.historicalIssues : [],
    ),
  };
}

type WorkerPublishQa = {
  reportPath: string;
  publishScore: number;
  decision: "pass" | "repair" | "fail";
  summary: string;
  issues: TwelveLabsGateIssue[];
  checks: {
    hookClearIn2s: boolean;
    scriptMatchesVisuals: boolean;
    captionsReadable: boolean;
    ctaVisible: boolean;
    brandSafe: boolean;
    musicNotOverpowering: boolean;
    backgroundNotDistracting: boolean;
    looksPublishReady: boolean;
  };
  finalDurationSec: number;
};

function normalizedWorkerPublishQa(
  job: RemixWorkerJob,
  snapshot: Pick<AuthoritySnapshot, "contentSha256" | "size">,
): WorkerPublishQa | undefined {
  const qa = job.publishQa;
  const binding = qa?.artifactBinding;
  const contractBinding = qa?.contractBinding;
  const expectedCharacters = selectedCharacterIds(job);
  const expectedHardAdId = stringValue(job.hardAdId, job.hard_ad_id) ?? null;
  if (
    !qa || qa.version !== 1 || qa.status !== "completed" ||
    qa.providerReview !== true || qa.fallback !== false ||
    !binding || binding.finalSha256 !== snapshot.contentSha256 ||
    binding.finalBytes !== snapshot.size ||
    typeof binding.finalDurationSec !== "number" || !Number.isFinite(binding.finalDurationSec) ||
    binding.finalDurationSec <= 0 || !Array.isArray(qa.issues) || !qa.checks ||
    !contractBinding || contractBinding.jobId !== stringValue(job.id) ||
    JSON.stringify(contractBinding.selectedCharacterIds ?? []) !== JSON.stringify(expectedCharacters) ||
    (contractBinding.hardAdId ?? null) !== expectedHardAdId
  ) return undefined;
  const decision = String(qa.decision ?? "") as WorkerPublishQa["decision"];
  const publishScore = Number(qa.publishScore);
  if (
    !["pass", "repair", "fail"].includes(decision) ||
    !Number.isFinite(publishScore) || publishScore < 0 || publishScore > 100
  ) return undefined;
  const checkKeys = [
    "hookClearIn2s",
    "scriptMatchesVisuals",
    "captionsReadable",
    "ctaVisible",
    "brandSafe",
    "musicNotOverpowering",
    "backgroundNotDistracting",
    "looksPublishReady",
  ] as const;
  if (checkKeys.some((key) => typeof qa.checks?.[key] !== "boolean")) return undefined;
  const issues: TwelveLabsGateIssue[] = [];
  for (const raw of qa.issues.slice(0, 64)) {
    if (!raw || typeof raw !== "object") return undefined;
    const value = raw as Record<string, unknown>;
    const type = String(value.type ?? "").trim().toLowerCase() as TwelveLabsGateIssue["type"];
    if (!PUBLISH_ISSUE_TYPES.has(type)) return undefined;
    const severity = String(value.severity ?? "").trim().toLowerCase();
    const action = String(value.suggestedAction ?? "").trim().toLowerCase() as TwelveLabsGateIssue["suggestedAction"];
    const startSec = Number(value.startSec);
    const endSec = Number(value.endSec);
    if (
      !["low", "medium", "high"].includes(severity) || !GATE_ACTIONS.has(action) ||
      !Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec < startSec
    ) return undefined;
    issues.push({
      startSec,
      endSec,
      type,
      severity: severity as TwelveLabsGateIssue["severity"],
      evidence: String(value.evidence ?? "").slice(0, 800),
      suggestedAction: action,
    });
  }
  return {
    reportPath: stringValue(qa.reportPath) ?? "",
    publishScore,
    decision,
    summary: String(qa.summary ?? "").slice(0, 1200),
    issues,
    checks: Object.fromEntries(checkKeys.map((key) => [key, qa.checks![key]])) as WorkerPublishQa["checks"],
    finalDurationSec: binding.finalDurationSec,
  };
}

function remixPublishProjection(
  publishQa: WorkerPublishQa | undefined,
  brollQa: ReturnType<typeof normalizedWorkerBrollQa>,
): {
  qaStatus: "unscored" | "pass" | "repair" | "fail";
  gateScore?: number;
  gateDecision?: "pass" | "repair" | "fail";
  gateIssues: TwelveLabsGateIssue[];
  gateReportPath?: string;
  readyToPost: boolean;
} {
  if (!publishQa) {
    return {
      qaStatus: "unscored",
      gateIssues: brollQa?.issues ?? [],
      gateReportPath: brollQa?.reportPath,
      readyToPost: false,
    };
  }
  const extractionReady = brollQa?.releaseReady === true && brollQa.issues.length === 0;
  const checksReady = Object.values(publishQa.checks).every((value) => value === true);
  const hasHighIssue = publishQa.issues.some((issue) => issue.severity === "high");
  const readyToPost = extractionReady && publishQa.decision === "pass" &&
    publishQa.publishScore >= 85 && checksReady && !hasHighIssue && publishQa.issues.length === 0;
  const qaStatus = readyToPost
    ? "pass"
    : publishQa.decision === "fail"
    ? "fail"
    : "repair";
  return {
    qaStatus,
    gateScore: publishQa.publishScore,
    gateDecision: publishQa.decision,
    gateIssues: [...(brollQa?.issues ?? []), ...publishQa.issues],
    gateReportPath: publishQa.reportPath,
    readyToPost,
  };
}

function parentJobId(job: RemixWorkerJob): string | undefined {
  return stringValue(job.parentJobId, job.parent_job_id);
}

function variantIndex(job: RemixWorkerJob): number | undefined {
  const value = job.variantIndex ?? job.variant_index;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function rootJob(job: RemixWorkerJob, byId: Map<string, RemixWorkerJob>): RemixWorkerJob {
  let current = job;
  const seen = new Set<string>();
  while (parentJobId(current)) {
    const parentId = parentJobId(current)!;
    if (seen.has(parentId)) break;
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    current = parent;
  }
  return current;
}

function lineageDepth(job: RemixWorkerJob, byId: Map<string, RemixWorkerJob>): number {
  let current = job;
  let depth = 0;
  const seen = new Set<string>();
  while (parentJobId(current)) {
    const parentId = parentJobId(current)!;
    if (seen.has(parentId)) break;
    seen.add(parentId);
    depth += 1;
    const parent = byId.get(parentId);
    if (!parent) break;
    current = parent;
  }
  return depth;
}

/**
 * Stable identity of the reel a lineage was cut from. When a source is deleted
 * and re-imported the new lineage gets a fresh root job id, so grouping by root
 * alone splits one reel into two unrelated Library batches. The worker stores
 * this key on the master job; jobs predating that column are recovered from the
 * Instagram shortcode in their source ref, which is the same value the worker
 * derives (services/video-worker/app/db.py:478).
 */
const INSTAGRAM_MEDIA_PATH_RE = /\/(?:reels?|p|tv)\/([^/?#]+)\/?/;

export function rootSourceKey(root: RemixWorkerJob): string | undefined {
  const stored = stringValue(root.remixSourceKey, root.remix_source_key);
  if (stored) return stored;
  const ref = stringValue(root.sourceRef, root.source_ref);
  const match = ref ? INSTAGRAM_MEDIA_PATH_RE.exec(ref) : null;
  return match ? `instagram:${match[1]}` : undefined;
}

function groupTitle(root: RemixWorkerJob, rootId: string): string {
  const source = stringValue(
    root.title,
    root.sourceLabel,
    root.source_label,
    root.sourceRef,
    root.source_ref,
    rootId,
  )!;
  return compactVideoTitle(
    source.replace(/\s+[·-]\s*variant\s+\d+.*$/i, "").trim(),
    rootId,
  );
}

/**
 * Map every remix artifact group id ("remix:<root job>") to the source key of
 * the lineage it belongs to, for the jobs the worker still holds.
 */
/**
 * Which hand-over this lineage belongs to.
 *
 * A run that tops up, repairs or re-renders part of an existing delivery says
 * so by carrying that delivery's id, and its videos rejoin the original card.
 * Everything else is its own delivery — including a fresh cut of a reel that
 * has been delivered before, which is a second hand-over, not a continuation.
 * Grouping on the source reel instead would fold two independent client
 * deliveries together and mix up their download receipts and archive state.
 */
export function deliveryRootId(root: RemixWorkerJob, fallbackBatchId: string): string {
  return stringValue(root.deliveryRootId, root.delivery_root_id) || fallbackBatchId;
}

function validatedDeclaredDeliveryRoot(
  root: RemixWorkerJob,
  byId: Map<string, RemixWorkerJob>,
): string | undefined {
  const declared = stringValue(root.deliveryRootId, root.delivery_root_id);
  if (!declared) return undefined;
  const match = /^remix:(job_[a-zA-Z0-9_-]+)$/.exec(declared);
  if (!match) throw new Error(`Worker supplied an invalid delivery root: ${declared}.`);
  const target = byId.get(match[1]);
  const sourceKey = rootSourceKey(root);

  if (!target) {
    // /api/bootstrap intentionally caps terminal history. Once a delivery has
    // enough variants, its (older) master can fall outside that window while
    // freshly completed children are still eligible for import. The immutable
    // registry is authoritative for an already-indexed delivery root, but it
    // is only safe as a fallback when every stable identity agrees: semantic
    // alias, master variant id, group, delivery root, and source reel.
    const registeredTarget = getRenderArtifact(declared);
    const registeredSourceKey = registeredTarget?.sourceKey;
    if (
      !registeredTarget ||
      registeredTarget.pipeline !== "remix" ||
      registeredTarget.variantId !== match[1] ||
      registeredTarget.groupId !== declared ||
      registeredTarget.deliveryRootId !== declared
    ) {
      throw new Error(`Worker delivery root ${declared} does not identify an existing job or registered delivery.`);
    }
    // Missing source identity must remain fail-closed: without both sides of
    // the comparison, a forged/stale worker root could merge two deliveries.
    if (!sourceKey || !registeredSourceKey || sourceKey !== registeredSourceKey) {
      throw new Error(`Worker delivery root ${declared} belongs to a different or unverifiable source.`);
    }
    return declared;
  }

  const targetSourceKey = rootSourceKey(rootJob(target, byId));
  if (sourceKey && targetSourceKey && sourceKey !== targetSourceKey) {
    throw new Error(`Worker delivery root ${declared} belongs to a different source.`);
  }
  const sourceRef = stringValue(root.sourceRef, root.source_ref);
  const targetSourceRef = stringValue(target.sourceRef, target.source_ref);
  if (!sourceKey && sourceRef && targetSourceRef && sourceRef !== targetSourceRef) {
    throw new Error(`Worker delivery root ${declared} belongs to a different source.`);
  }
  return declared;
}

export function remixGroupSourceKeys(jobs: RemixWorkerJob[]): Map<string, string> {
  const byId = new Map<string, RemixWorkerJob>();
  for (const job of jobs) {
    const id = stringValue(job.id);
    if (id) byId.set(id, job);
  }
  const keys = new Map<string, string>();
  for (const job of jobs) {
    const root = rootJob(job, byId);
    const rootId = stringValue(root.id);
    const key = rootSourceKey(root);
    if (rootId && key) keys.set(`remix:${rootId}`, key);
  }
  return keys;
}

export function remixArtifactId(jobId: string): string {
  return `remix:${jobId}`;
}

function remixVersionId(contentSha256: string): string {
  return `remix-version:${contentSha256}`;
}

function pathInside(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function configuredAllowedRoots(): string[] {
  const explicit = process.env.REMIX_IMPORT_ALLOWED_ROOTS?.trim();
  if (explicit) return explicit.split(path.delimiter).map((item) => item.trim()).filter(Boolean);
  return [
    process.env.VIDEO_WORKER_RUNTIME_DIR,
    path.resolve(process.cwd(), "services/video-worker/.runtime"),
    path.resolve(process.cwd(), "../../services/video-worker/.runtime"),
  ].filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

async function assertAllowedSource(sourcePath: string): Promise<void> {
  const roots = configuredAllowedRoots();
  for (const root of roots) {
    const resolvedRoot = await realpath(root).catch(() => path.resolve(root));
    if (pathInside(sourcePath, resolvedRoot)) return;
  }
  throw new Error(`Remix output is outside REMIX_IMPORT_ALLOWED_ROOTS: ${sourcePath}`);
}

async function assertMp4Signature(sourcePath: string): Promise<void> {
  if (path.extname(sourcePath).toLowerCase() !== ".mp4") {
    throw new Error(`Remix output must use the .mp4 extension: ${sourcePath}`);
  }
  const handle = await open(sourcePath, "r");
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    let offset = 0;
    let found = false;
    while (offset + 8 <= bytesRead) {
      const size = buffer.readUInt32BE(offset);
      const type = buffer.toString("ascii", offset + 4, offset + 8);
      if (type === "ftyp") {
        found = true;
        break;
      }
      if (size < 8 || offset + size > bytesRead) break;
      offset += size;
    }
    if (!found) throw new Error(`Remix output does not contain a valid MP4 ftyp box: ${sourcePath}`);
  } finally {
    await handle.close();
  }
}

async function inspectSource(workerPath: string): Promise<InspectedSource> {
  const sourcePath = await realpath(workerPath);
  await assertAllowedSource(sourcePath);
  const info = await lstat(sourcePath);
  if (info.isSymbolicLink() || !info.isFile() || info.size <= 0) {
    throw new Error(`Remix output is not a non-empty regular file: ${sourcePath}`);
  }
  await assertMp4Signature(sourcePath);
  const fingerprint = createHash("sha256").update([
    sourcePath,
    String(info.dev),
    String(info.ino),
    String(info.size),
    String(info.mtimeMs),
    String(info.ctimeMs),
  ].join("\0")).digest("hex");
  return {
    path: sourcePath,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
    fingerprint,
  };
}

async function sha256File(filePath: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) digest.update(chunk);
  return digest.digest("hex");
}

async function ensureAuthorityDirectory(): Promise<void> {
  await mkdir(REMIX_ARTIFACT_DIR, { recursive: true, mode: 0o700 });
  const info = await lstat(REMIX_ARTIFACT_DIR);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`Remix authority directory must be a real directory: ${REMIX_ARTIFACT_DIR}`);
  }
}

async function validateAuthorityFile(
  targetPath: string,
  expectedSize: number,
  expectedSha256?: string,
): Promise<void> {
  const info = await lstat(targetPath);
  if (info.isSymbolicLink() || !info.isFile() || info.size !== expectedSize || info.size <= 0) {
    throw new Error(`Authority snapshot is missing, symlinked, or has the wrong size: ${targetPath}`);
  }
  if (expectedSha256 && await sha256File(targetPath) !== expectedSha256) {
    throw new Error(`Authority snapshot content hash does not match its filename: ${targetPath}`);
  }
}

async function snapshotSource(source: InspectedSource): Promise<AuthoritySnapshot> {
  await ensureAuthorityDirectory();
  const contentSha256 = await sha256File(source.path);
  const authorityPath = path.join(REMIX_ARTIFACT_DIR, `${contentSha256}.mp4`);
  const existing = await lstat(authorityPath).catch(() => null);
  if (existing) {
    await validateAuthorityFile(authorityPath, source.size, contentSha256);
    return { ...source, authorityPath, contentSha256 };
  }

  const temporaryPath = `${authorityPath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    const cloneFlag = typeof constants.COPYFILE_FICLONE === "number" ? constants.COPYFILE_FICLONE : 0;
    await copyFile(source.path, temporaryPath, constants.COPYFILE_EXCL | cloneFlag);
    await validateAuthorityFile(temporaryPath, source.size, contentSha256);
    const afterCopy = await inspectSource(source.path);
    if (afterCopy.fingerprint !== source.fingerprint) {
      throw new Error(`Remix output changed while the authority snapshot was being created: ${source.path}`);
    }
    // The name is content-addressed. Concurrent writers can safely replace it
    // only with the same verified bytes, and rename keeps publication atomic.
    await rename(temporaryPath, authorityPath);
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
  }
  await validateAuthorityFile(authorityPath, source.size, contentSha256);
  return { ...source, authorityPath, contentSha256 };
}

async function validateExistingArtifact(artifact: RenderArtifact): Promise<void> {
  if (!pathInside(path.resolve(artifact.filePath), path.resolve(REMIX_ARTIFACT_DIR))) {
    throw new Error(`Remix artifact escaped the authority directory: ${artifact.filePath}`);
  }
  // The semantic alias fingerprint already proves the Worker source is
  // unchanged. Keep refreshes cheap while still rejecting missing, symlinked,
  // or non-regular authority targets.
  await validateAuthorityFile(artifact.filePath, artifact.sizeBytes);
}

function activeRemixAliases(artifactId: string): string[] {
  return listRenderArtifactAliases(artifactId)
    .map((item) => item.aliasId)
    .filter((aliasId) => aliasId.startsWith("remix:"));
}

/**
 * Imports completed Remix outputs into immutable content-addressed snapshots.
 * The stable remix:<jobId> semantic alias moves transactionally between
 * versions; a changed byte stream is publishable only when the Worker sends a
 * provider verdict bound to that exact SHA-256 and the extraction gate is
 * independently clean. Missing, malformed, fallback or stale QA stays
 * unscored.
 */
export async function syncRemixArtifactsFromJobs(
  jobs: RemixWorkerJob[],
): Promise<RemixArtifactSyncSummary> {
  const gateMarker = deploymentWriteGateMarker();
  if (gateMarker) {
    return {
      ...emptySyncSummary(),
      scanned: jobs.length,
      skipped: jobs.length,
      errors: [`deployment write gate active: ${gateMarker}`],
    };
  }
  const byId = new Map(jobs.flatMap((job) => {
    const id = stringValue(job.id);
    return id ? [[id, job] as const] : [];
  }));
  const snapshots = new Map<string, AuthoritySnapshot>();
  // Worker bootstrap is newest-first, which commonly puts variants before
  // their parent. Persist roots first so initial lineage never becomes a
  // permanently missing parent on the unchanged-fingerprint fast path.
  const orderedJobs = jobs
    .map((job, index) => ({ job, index, depth: lineageDepth(job, byId) }))
    .sort((left, right) =>
      left.depth - right.depth ||
      (stringValue(left.job.id) ?? "").localeCompare(stringValue(right.job.id) ?? "") ||
      left.index - right.index)
    .map((item) => item.job);
  const summary: RemixArtifactSyncSummary = {
    scanned: jobs.length,
    eligible: 0,
    indexed: 0,
    unchanged: 0,
    skipped: 0,
    errors: [],
    artifacts: [],
  };

  const stagedWrites: Array<{
    job: RemixWorkerJob;
    jobId: string;
    semanticId: string;
    snapshot: AuthoritySnapshot;
    parentId?: string;
    rootId: string;
    aliasGroupId: string;
    aliasGroupTitle: string;
    sourceKey?: string;
    deliveryRoot: string;
    index?: number;
    title: string;
    brollQa?: ReturnType<typeof normalizedWorkerBrollQa>;
    publishQa?: WorkerPublishQa;
  }> = [];

  // Phase 1 is read-only with respect to SQLite. Snapshot files are
  // content-addressed and may remain as harmless orphans if any candidate
  // fails, but a failed preflight can never leave a partial registry import.
  for (const job of orderedJobs) {
    const jobId = stringValue(job.id);
    const finalPath = stringValue(job.finalPath, job.final_path);
    // Exclusive-queue jobs share the worker jobs table but register their
    // artifacts directly at render time; importing them here would both
    // double-register and fail the remix allowed-roots preflight, freezing
    // the whole batch (preflight-all-then-import semantics).
    const pipeline = stringValue(job.pipeline);
    if (!jobId || job.status !== "COMPLETED" || !finalPath || pipeline === "exclusive") {
      summary.skipped += 1;
      continue;
    }
    summary.eligible += 1;
    try {
      const semanticId = remixArtifactId(jobId);
      const brollQa = normalizedWorkerBrollQa(job);
      // A deliverable the retention janitor already reclaimed is a known,
      // benign state — not an import fault. Treating it as an error made the
      // all-or-nothing gate below refuse the whole batch, so a few hundred
      // cleaned-up history rows blocked every freshly rendered variant from
      // ever reaching the Library.
      let source: InspectedSource;
      try {
        source = await inspectSource(finalPath);
      } catch (sourceError) {
        const code = (sourceError as NodeJS.ErrnoException | null)?.code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          summary.eligible -= 1;
          summary.skipped += 1;
          continue;
        }
        throw sourceError;
      }
      const currentAlias = getRenderArtifactAlias(semanticId);
      const root = rootJob(job, byId);
      const parentId = parentJobId(job);
      const resolvedRootId = stringValue(root.id);
      const rootId = resolvedRootId === jobId && parentId ? parentId : resolvedRootId || parentId || jobId;
      const aliasGroupId = `remix:${rootId}`;
      const aliasGroupTitle = groupTitle(root, rootId);
      const sourceKey = rootSourceKey(root);
      const existingArtifact = getRenderArtifact(semanticId);
      // New workers own this identity and validate it before writing the job.
      // Old rows have no value; in that case preserve an already-migrated
      // artifact root so a routine sync cannot split a production delivery
      // back into its pre-migration cards.
      const deliveryRoot = validatedDeclaredDeliveryRoot(root, byId)
        ?? existingArtifact?.deliveryRootId
        ?? aliasGroupId;
      if (
        currentAlias?.sourceFingerprint === source.fingerprint &&
        currentAlias.groupId === aliasGroupId &&
        currentAlias.groupTitle === aliasGroupTitle
      ) {
        let current = getRenderArtifact(semanticId);
        if (!current || current.pipeline !== "remix") throw new Error(`Remix alias ${semanticId} has no valid target.`);
        await validateExistingArtifact(current);
        // Rows indexed before source_key existed still need the key so their
        // lineage merges with any re-import of the same reel. Reconcile in
        // place rather than re-snapshotting an unchanged file.
        if ((sourceKey && current.sourceKey !== sourceKey) || current.deliveryRootId !== deliveryRoot) {
          current = upsertRenderArtifact({ ...current, sourceKey, deliveryRootId: deliveryRoot });
        }
        const identityMetadata = remixIdentityMetadata(job);
        if (
          JSON.stringify(current.metadata.workerSelectedCharacterIds ?? []) !==
            JSON.stringify(identityMetadata.workerSelectedCharacterIds) ||
          current.metadata.workerPeterAssetId !== identityMetadata.workerPeterAssetId ||
          current.metadata.workerHasHardAd !== identityMetadata.workerHasHardAd ||
          current.metadata.workerHardAdId !== identityMetadata.workerHardAdId
        ) {
          const metadata = { ...current.metadata, ...identityMetadata };
          if (!identityMetadata.workerHardAdId) delete metadata.workerHardAdId;
          current = upsertRenderArtifact({ ...current, metadata });
        }
        if (
          brollQa &&
          (
            JSON.stringify(current.metadata.extractionGateIssues ?? []) !== JSON.stringify(brollQa.issues) ||
            JSON.stringify(current.metadata.extractionHistoricalGateIssues ?? []) !== JSON.stringify(brollQa.historicalIssues) ||
            current.metadata.extractionReleaseReady !== brollQa.releaseReady
          )
        ) {
          current = upsertRenderArtifact({
            ...current,
            ...(current.gateScore === undefined
              ? { gateIssues: brollQa.issues, gateReportPath: brollQa.reportPath }
              : {}),
            metadata: {
              ...current.metadata,
              extractionGateIssues: brollQa.issues,
              extractionHistoricalGateIssues: brollQa.historicalIssues,
              extractionGateReportPath: brollQa.reportPath,
              extractionReleaseReady: brollQa.releaseReady,
            },
          });
        }
        const publishQa = normalizedWorkerPublishQa(job, {
          contentSha256: String(current.metadata.contentSha256 ?? ""),
          size: current.sizeBytes,
        });
        if (publishQa) {
          const projection = remixPublishProjection(publishQa, brollQa);
          if (
            current.qaStatus !== projection.qaStatus ||
            current.gateScore !== projection.gateScore ||
            current.gateDecision !== projection.gateDecision ||
            current.readyToPost !== projection.readyToPost ||
            current.gateReportPath !== projection.gateReportPath ||
            JSON.stringify(current.gateIssues) !== JSON.stringify(projection.gateIssues)
          ) {
            current = upsertRenderArtifact({
              ...current,
              ...projection,
              durationSec: publishQa.finalDurationSec,
              metadata: {
                ...current.metadata,
                remixPublishQaVersion: 1,
                remixPublishQaSummary: publishQa.summary,
                remixPublishQaChecks: publishQa.checks,
              },
            });
          }
        }
        enqueueRenderCoverJob({ deliveryId: deliveryRoot, artifactId: current.id, pipeline: "remix", sourceKey });
        summary.artifacts.push(current);
        summary.unchanged += 1;
        continue;
      }

      let snapshot = snapshots.get(source.fingerprint);
      if (!snapshot) {
        snapshot = await snapshotSource(source);
        snapshots.set(source.fingerprint, snapshot);
      }
      const existingAtPath = getRenderArtifactByFilePath(snapshot.authorityPath);
      if (existingAtPath && existingAtPath.pipeline !== "remix") {
        throw new Error(`Authority snapshot is owned by ${existingAtPath.pipeline} artifact ${existingAtPath.id}.`);
      }
      const index = variantIndex(job);
      const title = stringValue(job.title, jobId)!;
      const publishQa = normalizedWorkerPublishQa(job, snapshot);
      stagedWrites.push({
        job,
        jobId,
        semanticId,
        snapshot,
        parentId,
        rootId,
        aliasGroupId,
        aliasGroupTitle,
        sourceKey,
        deliveryRoot,
        index,
        title,
        brollQa,
        publishQa,
      });
    } catch (error) {
      summary.errors.push(`${jobId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (summary.errors.length > 0 || stagedWrites.length === 0) return summary;

  try {
    const writes = withRenderArtifactTransaction(() => stagedWrites.map((staged) => {
      const {
        job,
        jobId,
        semanticId,
        snapshot,
        parentId,
        rootId,
        aliasGroupId,
        aliasGroupTitle,
        sourceKey,
        deliveryRoot,
        index,
        title,
        brollQa,
        publishQa,
      } = staged;
      const projection = remixPublishProjection(publishQa, brollQa);
      const previous = getRenderArtifact(semanticId);
      const parentCurrent = parentId ? getRenderArtifact(remixArtifactId(parentId)) : null;
      const inserted = insertRenderArtifactIfMissing({
        id: remixVersionId(snapshot.contentSha256),
        variantId: jobId,
        pipeline: "remix",
        role: previous ? "repair" : parentId || index ? "variant" : "master",
        sourceId: stringValue(job.sourceVideoId, job.source_video_id, rootId),
        parentArtifactId: previous?.id ?? parentCurrent?.id,
        batchId: rootId,
        groupId: `remix:${rootId}`,
        sourceKey,
        deliveryRootId: deliveryRoot,
        title,
        filePath: snapshot.authorityPath,
        sizeBytes: snapshot.size,
        durationSec: publishQa?.finalDurationSec,
        ...projection,
        repairRound: previous ? previous.repairRound + 1 : 0,
        metadata: {
          artifactSource: "video-worker",
          artifactStorage: "content-addressed-cow-snapshot",
          contentSha256: snapshot.contentSha256,
          sourceFingerprint: snapshot.fingerprint,
          workerJobId: jobId,
          workerFinalPath: snapshot.path,
          workerFinalSize: snapshot.size,
          workerFinalMtimeMs: snapshot.mtimeMs,
          workerFinalCtimeMs: snapshot.ctimeMs,
          workerRootJobId: rootId,
          ...(parentId ? { workerParentJobId: parentId } : {}),
          ...(index ? { workerVariantIndex: index } : {}),
          ...(previous ? {
            previousArtifactId: previous.id,
            previousContentSha256: previous.metadata.contentSha256,
          } : {}),
          ...(stringValue(job.createdAt, job.created_at)
            ? { workerCreatedAt: stringValue(job.createdAt, job.created_at) }
            : {}),
          ...(stringValue(job.updatedAt, job.updated_at)
            ? { workerUpdatedAt: stringValue(job.updatedAt, job.updated_at) }
            : {}),
          remixGroupTitle: aliasGroupTitle,
          ...remixIdentityMetadata(job),
          ...(brollQa ? {
            extractionGateIssues: brollQa.issues,
            extractionHistoricalGateIssues: brollQa.historicalIssues,
            extractionGateReportPath: brollQa.reportPath,
            extractionReleaseReady: brollQa.releaseReady,
          } : {}),
          ...(publishQa ? {
            remixPublishQaVersion: 1,
            remixPublishQaSummary: publishQa.summary,
            remixPublishQaChecks: publishQa.checks,
          } : {}),
        },
      });
      let current = inserted.artifact;
      if (sourceKey && current.sourceKey !== sourceKey) {
        current = upsertRenderArtifact({ ...current, sourceKey });
      }
      if (current.qaStatus === "superseded") {
        current = upsertRenderArtifact({
          ...current,
          ...projection,
          durationSec: publishQa?.finalDurationSec ?? current.durationSec,
          supersededBy: undefined,
          metadata: { ...current.metadata, reactivatedByWorkerJobId: jobId },
        });
      }
      // One cover per delivery, queued not extracted: this is inside the index
      // transaction, so it must stay a single cheap insert.
      enqueueRenderCoverJob({ deliveryId: deliveryRoot, artifactId: current.id, pipeline: "remix", sourceKey });
      const repointed = repointRenderArtifactAlias(semanticId, current.id, {
        sourceFingerprint: snapshot.fingerprint,
        groupId: aliasGroupId,
        groupTitle: aliasGroupTitle,
      });
      if (repointed.previousArtifactId && repointed.previousArtifactId !== current.id) {
        if (activeRemixAliases(repointed.previousArtifactId).length === 0) {
          markArtifactSuperseded(repointed.previousArtifactId, current.id);
        }
      }
      return { artifact: current, inserted: inserted.inserted };
    }));
    for (const write of writes) {
      summary.artifacts.push(write.artifact);
      if (write.inserted) summary.indexed += 1;
      else summary.unchanged += 1;
    }
  } catch (error) {
    summary.errors.push(`registry transaction: ${error instanceof Error ? error.message : String(error)}`);
  }
  return summary;
}

export async function fetchRemixWorkerJobs(): Promise<RemixWorkerJob[]> {
  const response = await fetch(`${VIDEO_WORKER_BASE}/api/bootstrap`, {
    cache: "no-store",
    headers: workerHeaders(),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Video worker bootstrap returned HTTP ${response.status}.`);
  const payload = await response.json() as { jobs?: RemixWorkerJob[] };
  if (!Array.isArray(payload.jobs)) throw new Error("Video worker bootstrap did not return a jobs array.");
  return payload.jobs;
}

export async function syncRemixArtifactsFromWorker(
  options: { force?: boolean } = {},
): Promise<RemixArtifactSyncSummary> {
  const gateMarker = deploymentWriteGateMarker();
  if (gateMarker) {
    const summary = emptySyncSummary();
    summary.errors.push(`deployment write gate active: ${gateMarker}`);
    return summary;
  }
  if (!options.force && !await remixAutoSyncEnabled()) return emptySyncSummary();
  try {
    return await syncRemixArtifactsFromJobs(await fetchRemixWorkerJobs());
  } catch (error) {
    const summary = emptySyncSummary();
    summary.errors.push(`worker bootstrap: ${error instanceof Error ? error.message : String(error)}`);
    return summary;
  }
}

/** Push-triggered import for one completed job. Fetching Worker history here
 * supplies the complete ancestor chain, so a variant-of-a-variant remains in
 * its root group instead of being grouped under only its direct parent. */
export async function syncRemixArtifactFromWorkerJob(
  jobId: string,
): Promise<RemixArtifactSyncSummary> {
  const gateMarker = deploymentWriteGateMarker();
  if (gateMarker) {
    const summary = emptySyncSummary();
    summary.errors.push(`deployment write gate active: ${gateMarker}`);
    return summary;
  }
  if (!await remixAutoSyncEnabled()) return emptySyncSummary();
  try {
    const jobs = await fetchRemixWorkerJobs();
    const byId = new Map(jobs.flatMap((job) => {
      const id = stringValue(job.id);
      return id ? [[id, job] as const] : [];
    }));
    const target = byId.get(jobId);
    if (!target) {
      const summary = emptySyncSummary();
      summary.errors.push(`worker job not found: ${jobId}`);
      return summary;
    }
    const lineage: RemixWorkerJob[] = [];
    const seen = new Set<string>();
    let current: RemixWorkerJob | undefined = target;
    while (current) {
      const currentId = stringValue(current.id);
      if (!currentId || seen.has(currentId)) break;
      seen.add(currentId);
      lineage.push(current);
      const parentId = parentJobId(current);
      current = parentId ? byId.get(parentId) : undefined;
    }
    return await syncRemixArtifactsFromJobs(lineage.reverse());
  } catch (error) {
    const summary = emptySyncSummary();
    summary.errors.push(`worker push sync: ${error instanceof Error ? error.message : String(error)}`);
    return summary;
  }
}
