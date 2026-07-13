import { readFile, stat } from "node:fs/promises";
import {
  getGeneratedQualityContractPath,
  getGeneratedPropsPath,
  getGeneratedRenderPath,
  type RenderOutputScope,
  writeGeneratedJsonAtomically,
} from "@/lib/generatedPaths";
import type { CompanyId } from "@/config/brand";
import {
  growthCompanySourceFit,
  growthKeywordFromSource,
  growthSourceTakeaway,
  growthTitleFromSource,
  selectGrowthTopic,
} from "@/config/growthContent";
import {
  uploadRenderedVideoToDrive,
  type DriveUploadOutcome,
} from "@/lib/googleDrive";
import { enqueueReadyRenderedVideos } from "@/lib/iphonePublishing";
import { formatSopComplianceNotes } from "@/lib/sopComplianceNotes";
import { gradeSourceQuality } from "@/lib/sourceQuality";
import { sourceMediaToSocialMedia } from "@/lib/sourceMedia";
import { applyExclusiveBeatPipeline } from "@/lib/beatRenderProps";
import { acquireExclusiveGenerationLock } from "@/lib/exclusiveGenerationLock";
import { rebuildExclusiveRenderQualityContract } from "@/lib/exclusiveRenderQuality";
import {
  createExclusiveVisualContractAuthority,
  isExclusiveVisualContractAuthority,
} from "@/lib/exclusiveVisualContract";
import { resolveTwelveLabsGateConfig } from "@/lib/_node/twelveLabsConfig";
import { evaluateTwelveLabsGate, runTwelveLabsFinalGate } from "@/lib/twelveLabsFinalGate";
import {
  evaluateGrowthProductionQa,
  growthNonAdGate,
  type GrowthProductionQaDecision,
} from "@/lib/growthProductionQa";
import { toFrameSegments } from "@/lib/toFrameSegments";
import type { TwelveLabsGateReport } from "@/lib/types";
import type { GenerateResponse } from "@/lib/types";
import type { NeuralViralityReport } from "@/lib/neuralViralityTypes";
import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";
import { getCompanyScopedVariantId } from "@/lib/variant";

export type AutoProduceMode = "fast" | "quality" | "growth";
type RenderFailureKind = "recoverable" | "unrecoverable";
type RenderFailureReason =
  | "props-missing"
  | "asset-missing"
  | "background-timeout"
  | "audio-invalid"
  | "script-invalid"
  | "composition-error"
  | "unknown";

type RenderWarning = {
  code: string;
  message: string;
};

type RenderDonePayload = {
  sizeBytes?: number;
  fps?: number | null;
  warnings?: RenderWarning[];
  postTextUrl?: string;
  renderScope?: RenderOutputScope;
  posterUrl?: string;
  renderFrameQa?: {
    qaScore: number;
    bestCoverFrameId?: string;
    bestCoverTimestampSec?: number;
    issues: string[];
    notes: string;
    sampledFrames?: Array<{
      frameId: string;
      timestampSec: number;
      url?: string;
    }>;
  };
  neuralVirality?: NeuralViralityReport;
  videoFilename?: string;
  keyword?: string;
};

const DRIVE_DISABLED_REASON = "Google Drive upload disabled. Set GOOGLE_DRIVE_UPLOAD_ENABLED=true to enable it.";
const JSON_FETCH_TIMEOUT_MS = Number(process.env.AUTO_PRODUCE_JSON_FETCH_TIMEOUT_MS ?? 120 * 1000);
const SOURCE_SCAN_TIMEOUT_MS = Number(process.env.AUTO_PRODUCE_SOURCE_SCAN_TIMEOUT_MS ?? 180 * 1000);
const QUEUE_FETCH_TIMEOUT_MS = Number(process.env.AUTO_PRODUCE_QUEUE_FETCH_TIMEOUT_MS ?? 30 * 1000);
const PROPS_REPAIR_LOCK_TIMEOUT_MS = 10_000;
const PROPS_REPAIR_LOCK_POLL_MS = 50;
const LOW_ACCESS_AUTO_PRODUCE_HOSTS = [
  "glassdoor.com",
  "igotanoffer.com",
  "udemy.com",
  "youtube.com",
  "techprep.app",
];

type QueueEntryDto = {
  candidate: {
    id: string;
    platform: "linkedin" | "x" | "reddit" | "github" | "web" | "instagram";
    nativeId: string;
    url: string;
    authorHandle: string | null;
    authorDisplayName: string | null;
    postedAt: string | null;
    title: string | null;
    text: string;
    sourceContext?: {
      query?: string;
    };
    media?: unknown;
    metrics: {
      likes: number | null;
      comments: number | null;
      shares: number | null;
      reposts: number | null;
      upvotes: number | null;
      upvoteRatio: number | null;
      views: number | null;
    };
  };
  scores: {
    compositeScore: Record<CompanyId, number>;
    materialGrade?: "A" | "B" | "C" | "D";
    placementTier?: "A" | "B" | "C" | "D";
    brandSafety?: "safe" | "review" | "blocked";
    brandSafetyReason?: string;
  };
};

type ViralRewriteResponse =
  | {
      kind: "accepted";
      recommendedVariantId: string;
      variants: Array<{
        id: string;
        script: string;
        title: string;
        caption?: string;
        dmTemplate?: string;
        score?: number;
        naturalnessScore?: number;
        keyword?: string;
        placementTier?: "A" | "B" | "C" | "D";
        readyToRender?: boolean;
        rejectReason?: string;
        scriptQualityReport?: {
          score: number;
          readyToRender: boolean;
          issues: string[];
          firstThreeSecondsScore?: number;
          socialResponseScore?: number;
          viralPotentialScore?: number;
          viralCandidate?: boolean;
        };
        firstThreeSecondsScore?: number;
        socialResponseScore?: number;
        viralPotentialScore?: number;
        viralCandidate?: boolean;
      }>;
      bridgeWarning?: string;
      sourceQuality?: {
        grade: "A" | "B" | "C" | "REJECT";
        verificationLevel?: "verified" | "weakVerified" | "rejected";
        sourceType?: "news" | "evergreen_advice" | "personal_story" | "brand_review";
        issues: string[];
        warnings: string[];
      };
    }
  | {
      kind: "rejected";
      reason: string;
      bridgePlan?: { judgeReasoning?: string };
      sourceQuality?: {
        grade: "A" | "B" | "C" | "REJECT";
        verificationLevel?: "verified" | "weakVerified" | "rejected";
        sourceType?: "news" | "evergreen_advice" | "personal_story" | "brand_review";
        issues: string[];
        warnings: string[];
      };
    };

export type AutoProduceOptions = {
  baseUrl: string;
  companyId: CompanyId;
  limit?: number;
  variantsPerCandidate?: number;
  maxRenders?: number;
  scanFirst?: boolean;
  renderQuality?: "draft" | "final";
  renderScope?: RenderOutputScope;
  productionMode?: AutoProduceMode;
  scanResetFirst?: boolean;
  abortSignal?: AbortSignal;
  onProgress?: (event: AutoProduceProgress) => void | Promise<void>;
};

export type AutoProduceResult = {
  startedAt: string;
  finishedAt: string;
  companyId: CompanyId;
  scanned: boolean;
  targetRenders: number;
  remainingRenders: number;
  scanRounds: number;
  weakVerifiedCount: number;
  timeoutStage?: "script_pool" | "generate" | "render" | "scan" | "queue" | "unknown";
  preparedButNotRenderedCount?: number;
  timeBudget?: {
    runLimitMinutes: number;
    elapsedMinutes: number;
    scriptMinutes: number;
    generateMinutes: number;
    renderMinutes: number;
    remainingMinutes: number;
  };
  stageEvents: AutoProduceProgress[];
  renderRetries: Array<{
    candidateId?: string;
    variantId: string;
    attempt: number;
    reason: string;
    failureKind?: RenderFailureKind;
    failureReason?: RenderFailureReason;
  }>;
  driveUploads: {
    uploadedCount: number;
    failedCount: number;
    disabled: boolean;
  };
  considered: number;
  rendered: Array<{
    candidateId: string;
    sourceUrl: string;
    variantId: string;
    renderUrl: string;
    postTextUrl?: string;
    renderScope?: RenderOutputScope;
    title?: string;
    caption?: string;
    dmTemplate?: string;
    driveUploadStatus?: "disabled" | "uploaded" | "failed";
    driveFileId?: string;
    driveWebViewLink?: string;
    driveFolderId?: string;
    driveUploadedAt?: string;
    driveUploadError?: string;
    publishScore?: number;
    readyToPost?: boolean;
    publishNotes?: string[];
    growthQa?: Pick<
      GrowthProductionQaDecision,
      "status" | "readyToPost" | "publishScore" | "issues" | "repairActions"
    >;
    renderFps?: number | null;
    renderWarnings?: RenderWarning[];
    posterUrl?: string;
    renderFrameQa?: RenderDonePayload["renderFrameQa"];
    neuralVirality?: NeuralViralityReport;
    keyword?: string;
    scriptScore?: number;
    scriptIssues?: string[];
    firstThreeSecondsScore?: number;
    socialResponseScore?: number;
    viralPotentialScore?: number;
    viralCandidate?: boolean;
    visualBeats?: {
      planned: number;
      resolved: number;
      fallbackCards: number;
      meaningfulVisualBeats?: number;
      genericCardCount?: number;
      entityVisualCount?: number;
      dataVisualCount?: number;
      reactionVisualCount?: number;
      brollQualityScore?: number;
      brollDistribution?: {
        totalDurationSec: number;
        beatStartsSec: number[];
        firstBeatSec?: number;
        lastBeatSec?: number;
        maxGapSeconds: number;
        frontLoaded: boolean;
      };
      maxVisualGapSeconds?: number;
      brollStyleWarnings?: string[];
      openingVisualScore?: number;
      openingVisualWarnings?: string[];
      visualDiversityScore?: number;
      visualDiversityWarnings?: string[];
    };
    captionCoverage?: {
      coveragePercent: number;
      gapFrames: number;
      emptyCaptionSegments: number;
    };
    publishingQueuedStatus?: "not_applicable" | "requested" | "failed";
    profileSlot?: number;
    backgroundId?: string | null;
    creativeFingerprint?: string;
    creativeDiversityScore?: number;
    duplicateRisk?: {
      level: "low" | "medium" | "high";
      reasons: string[];
    };
    captionPreset?: string;
    characterPreset?: string;
    voiceVariation?: string;
    brollStyle?: string;
  }>;
  skipped: Array<{
    candidateId: string;
    reason: string;
    stage?: "source" | "script" | "brand_safety" | "render";
  }>;
  errors: Array<{
    candidateId?: string;
    stage: string;
    message: string;
  }>;
  nextCandidate?: {
    candidateId: string;
    title: string | null;
    sourceUrl: string;
    materialGrade?: "A" | "B" | "C" | "D";
    placementTier?: "A" | "B" | "C" | "D";
    verificationLevel?: "verified" | "weakVerified" | "rejected";
  };
};

export type AutoProduceProgress = {
  stage:
    | "scan"
    | "queue"
    | "candidate"
    | "script"
    | "generate"
    | "render"
    | "uploading"
    | "uploaded"
    | "upload_failed"
    | "retrying"
    | "skip"
    | "rendered"
    | "error"
    | "done";
  message: string;
  candidateId?: string;
  title?: string | null;
  variantId?: string;
  index?: number;
  total?: number;
  progress?: number;
};

function joinUrl(baseUrl: string, path: string): string {
  return new URL(path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 3,
  timeoutMs = JSON_FETCH_TIMEOUT_MS,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    timeout.unref?.();
    try {
      return await fetch(url, {
        ...init,
        headers: internalWorkerProxyHeaders(init.headers),
        signal: controller.signal,
      });
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) {
        await sleep(1000 * (attempt + 1));
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function truthy(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test(value?.trim() ?? "");
}

function isDriveUploadEnabled(): boolean {
  return truthy(process.env.GOOGLE_DRIVE_UPLOAD_ENABLED);
}

function disabledDriveUpload(reason = DRIVE_DISABLED_REASON): DriveUploadOutcome {
  return { status: "disabled", reason };
}

async function jsonFetch<T>(
  baseUrl: string,
  path: string,
  init?: RequestInit,
  options?: { attempts?: number; timeoutMs?: number },
): Promise<T> {
  let response: Response;
  try {
    response = await fetchWithRetry(joinUrl(baseUrl, path), {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    }, options?.attempts, options?.timeoutMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${path}: ${message}`);
  }
  const text = await response.text();
  const data = text ? JSON.parse(text) as T & { error?: string } : ({} as T & { error?: string });
  if (!response.ok) {
    throw new Error(data.error ?? `HTTP ${response.status}`);
  }
  return data;
}

async function readSseUntilDone(
  baseUrl: string,
  path: string,
  body: unknown,
  onEvent?: (event: string, payload: unknown) => void | Promise<void>,
) {
  let response: Response;
  try {
    response = await fetchWithRetry(joinUrl(baseUrl, path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${path}: ${message}`);
  }
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    let error = `HTTP ${response.status}`;
    try {
      error = (JSON.parse(text) as { error?: string }).error ?? error;
    } catch {
      if (text) error = text;
    }
    throw new Error(error);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      throw new Error("SSE stream ended before done.");
    }
    buffer += decoder.decode(value, { stream: true });

    let eolIndex: number;
    while ((eolIndex = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, eolIndex);
      buffer = buffer.slice(eolIndex + 2);
      let event = "message";
      let dataLine = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7).trim();
        else if (line.startsWith("data: ")) dataLine += line.slice(6);
      }
      if (!dataLine) continue;
      const payload = JSON.parse(dataLine) as unknown;
      await onEvent?.(event, payload);
      if (event === "done") {
        return payload;
      }
      if (event === "error") {
        throw new Error((payload as { message?: string }).message ?? "SSE route failed.");
      }
    }
  }
}

function isGenerateResponsePayload(value: unknown): value is GenerateResponse {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Partial<GenerateResponse>;
  return (
    candidate.fps === 30 &&
    typeof candidate.companyId === "string" &&
    typeof candidate.companyAssetFolder === "string" &&
    Array.isArray(candidate.segments)
  );
}

async function repairGeneratedPropsFromPayload(params: {
  companyId: CompanyId;
  variantId: string;
  script: string;
  payload: unknown;
  enableBroll: boolean;
  onlyIfMissing?: boolean;
}): Promise<boolean> {
  if (!isGenerateResponsePayload(params.payload)) {
    return false;
  }
  if (params.payload.companyId !== params.companyId) {
    throw new Error("Generate response company does not match the props repair request.");
  }
  const propsPath = getGeneratedPropsPath(params.companyId, params.variantId);
  const payloadAuthority = isExclusiveVisualContractAuthority(
    params.payload.authoritativeQualityContract,
  )
    ? params.payload.authoritativeQualityContract
    : undefined;
  const qualityContract = await rebuildExclusiveRenderQualityContract({
    companyId: params.companyId,
    script: params.script,
    scriptMode: params.payload.scriptMode,
    enableBroll: params.enableBroll,
    submittedContract: payloadAuthority?.contract,
    referenceId: payloadAuthority?.contract.referenceId ?? "auto-produce-props-repair",
  });
  const authority = qualityContract
    ? createExclusiveVisualContractAuthority(qualityContract)
    : undefined;
  const scopedVariantId = getCompanyScopedVariantId(params.companyId, params.variantId);
  const lockDeadline = Date.now() + PROPS_REPAIR_LOCK_TIMEOUT_MS;
  let generationLock: Awaited<ReturnType<typeof acquireExclusiveGenerationLock>>;
  while (true) {
    generationLock = await acquireExclusiveGenerationLock({ scopedVariantId });
    if (generationLock.acquired) break;
    if (Date.now() >= lockDeadline) {
      throw new Error(
        `Generation for ${scopedVariantId} remained in progress; props repair stopped before paid work.`,
      );
    }
    await sleep(PROPS_REPAIR_LOCK_POLL_MS);
  }

  try {
    if (params.onlyIfMissing) {
      // The generate route already persisted beat-pipeline props to this exact
      // path; rewriting them from the payload would strip musicBed/sfxEvents/
      // keyword captions, so only backfill when the file is genuinely missing.
      // Recheck after acquiring the shared lock: the generating POST may have
      // completed between the SSE `done` event and this repair handoff.
      let persistedPropsUseCurrentAuthority = false;
      let propsExist = false;
      try {
        await stat(propsPath);
        propsExist = true;
      } catch (error) {
        if (
          !error || typeof error !== "object" || !("code" in error) ||
          (error as { code?: unknown }).code !== "ENOENT"
        ) {
          throw error;
        }
      }
      if (propsExist && !authority) return true;
      if (propsExist) {
        try {
          const persistedProps = JSON.parse(await readFile(propsPath, "utf8")) as {
            authoritativeQualityContract?: unknown;
          };
          persistedPropsUseCurrentAuthority =
            isExclusiveVisualContractAuthority(persistedProps.authoritativeQualityContract) &&
            persistedProps.authoritativeQualityContract.digest === authority?.digest;
        } catch (error) {
          // Malformed JSON is repairable; filesystem/permission failures are
          // not, and must stop before the paid beat pipeline below.
          if (error && typeof error === "object" && "code" in error) {
            throw error;
          }
        }
      }
      if (persistedPropsUseCurrentAuthority && authority) {
        // Props already reflect current media authority. Repair a missing or
        // stale preflight receipt without re-entering the paid beat pipeline.
        await writeGeneratedJsonAtomically(
          getGeneratedQualityContractPath(params.companyId, params.variantId),
          authority,
        );
        return true;
      }
    }
    const frameProps = toFrameSegments(params.payload);
    if (authority) {
      // This repair can enter the paid Exclusive beat pipeline below. Persist
      // the current server-rebuilt authority first and replace any stale
      // authority carried by the original response payload, so successful
      // media, props, and the pre-spend sidecar all share one digest.
      frameProps.authoritativeQualityContract = authority;
      await writeGeneratedJsonAtomically(
        getGeneratedQualityContractPath(params.companyId, params.variantId),
        authority,
      );
    }
    const props = await applyExclusiveBeatPipeline({
      companyId: params.companyId,
      enableBroll: params.enableBroll,
      scriptMode: params.payload.scriptMode,
      script: params.script,
      segments: params.payload.segments,
      props: frameProps,
      qualityContract,
    });
    if (authority) {
      props.authoritativeQualityContract = authority;
    }
    await writeGeneratedJsonAtomically(propsPath, props);
    return true;
  } finally {
    await generationLock.release();
  }
}

function isMissingPropsError(message: string): boolean {
  return /no props found|ENOENT: no such file or directory.*props/i.test(message);
}

function classifyRenderFailure(message: string): {
  kind: RenderFailureKind;
  reason: RenderFailureReason;
  action: "repair-props" | "retry-without-broll" | "next-candidate";
} {
  const normalized = message.toLowerCase();

  if (isMissingPropsError(message)) {
    return { kind: "recoverable", reason: "props-missing", action: "repair-props" };
  }

  if (
    /enoent: no such file or directory/i.test(message) ||
    normalized.includes("generated asset path is unsafe") ||
    normalized.includes("failed to fetch") ||
    normalized.includes("fetch failed") ||
    normalized.includes("econnreset") ||
    normalized.includes("econnrefused") ||
    normalized.includes("socket") ||
    normalized.includes("network") ||
    normalized.includes("sse stream ended") ||
    normalized.includes("terminated") ||
    normalized.includes("aborted") ||
    normalized.includes("could not load") ||
    normalized.includes("media loading failed")
  ) {
    return { kind: "recoverable", reason: "asset-missing", action: "retry-without-broll" };
  }

  if (
    normalized.includes("delayrender") ||
    normalized.includes("timed out while rendering") ||
    normalized.includes("timeout") ||
    normalized.includes("fetching http://localhost") ||
    normalized.includes("proxy?src=") ||
    normalized.includes("background")
  ) {
    return { kind: "recoverable", reason: "background-timeout", action: "retry-without-broll" };
  }

  if (
    normalized.includes("script parsed to zero segments") ||
    normalized.includes("scriptparseerror") ||
    normalized.includes("speaker") && normalized.includes("invalid")
  ) {
    return { kind: "unrecoverable", reason: "script-invalid", action: "next-candidate" };
  }

  if (
    normalized.includes("audio") ||
    normalized.includes("duration") ||
    normalized.includes("mp3")
  ) {
    return { kind: "unrecoverable", reason: "audio-invalid", action: "next-candidate" };
  }

  if (
    normalized.includes("composition") ||
    normalized.includes("maincomposition") ||
    normalized.includes("react") ||
    normalized.includes("cannot read properties") ||
    normalized.includes("element type is invalid")
  ) {
    return { kind: "unrecoverable", reason: "composition-error", action: "next-candidate" };
  }

  return { kind: "unrecoverable", reason: "unknown", action: "next-candidate" };
}

function candidateToPost(entry: QueueEntryDto) {
  const media = sourceMediaToSocialMedia(entry.candidate.media);
  return {
    sourcePlatform: entry.candidate.platform,
    sourceUrl: entry.candidate.url,
    canonicalUrl: entry.candidate.url,
    authorName: entry.candidate.authorDisplayName ?? entry.candidate.authorHandle,
    authorHeadline: null,
    companyName: null,
    postText: [entry.candidate.title, entry.candidate.text].filter(Boolean).join("\n\n"),
    postDate: entry.candidate.postedAt,
    reactionCount:
      entry.candidate.metrics.likes ?? entry.candidate.metrics.upvotes ?? null,
    commentCount: entry.candidate.metrics.comments,
    shareCount: entry.candidate.metrics.shares ?? entry.candidate.metrics.reposts,
    media,
    raw: {
      candidateId: entry.candidate.id,
      autoProduce: true,
      sourceMedia: entry.candidate.media ?? [],
    },
  };
}

function driveMetadataFromUpload(upload: DriveUploadOutcome) {
  if (upload.status === "uploaded") {
    return {
      driveUploadStatus: upload.status,
      driveFileId: upload.driveFileId,
      driveWebViewLink: upload.driveWebViewLink,
      driveFolderId: upload.driveFolderId,
      driveUploadedAt: upload.driveUploadedAt,
      driveUploadError: undefined,
    };
  }
  return {
    driveUploadStatus: upload.status,
    driveUploadError: upload.reason,
  };
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "item";
}

function autoVariantId(entry: QueueEntryDto, sourceVariantId: string, index: number): string {
  return `auto-${slug(entry.candidate.nativeId)}-${slug(sourceVariantId)}-${index + 1}`;
}

function compactSourceText(entry: QueueEntryDto, maxLength = 180): string {
  return [entry.candidate.title, entry.candidate.text]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function buildGrowthScript(entry: QueueEntryDto, companyId: CompanyId): {
  script: string;
  title: string;
  keyword: string;
} {
  const sourceText = compactSourceText(entry);
  const topic = selectGrowthTopic(companyId, sourceText);
  const source = {
    title: entry.candidate.title,
    text: entry.candidate.text,
    platform: entry.candidate.platform,
    query: entry.candidate.sourceContext?.query,
  };
  const takeaway = growthSourceTakeaway(source, topic);
  const script = [
    `Stewie: Quick ${topic.label} rule: ${takeaway}.`,
    `Peter: Great, so my ${topic.pain}.`,
    `Stewie: Exactly. ${topic.hook}.`,
    "Peter: Okay, what do I actually do with that?",
    `Stewie: ${topic.tip}.`,
    "Peter: And what is the dumb version?",
    `Stewie: ${topic.mistake}.`,
    "Peter: Annoying. That was actually useful.",
  ].join("\n");
  return {
    script,
    title: growthTitleFromSource(source, topic),
    keyword: growthKeywordFromSource(source, topic),
  };
}

function buildGrowthRewrite(
  entry: QueueEntryDto,
  companyId: CompanyId,
  sourceQuality: Extract<ViralRewriteResponse, { kind: "accepted" }>["sourceQuality"],
): Extract<ViralRewriteResponse, { kind: "accepted" }> {
  const built = buildGrowthScript(entry, companyId);
  const gateIssues = growthNonAdGate(built.script, companyId);
  const readyToRender = gateIssues.length === 0;
  const variant = {
    id: "growth-non-ad",
    script: built.script,
    title: built.title,
    caption: compactSourceText(entry, 220),
    score: readyToRender ? 90 : 20,
    naturalnessScore: readyToRender ? 86 : 20,
    keyword: built.keyword,
    placementTier: "A" as const,
    readyToRender,
    rejectReason: gateIssues.join(" "),
    scriptQualityReport: {
      score: readyToRender ? 90 : 20,
      readyToRender,
      issues: gateIssues,
      firstThreeSecondsScore: readyToRender ? 86 : 20,
      socialResponseScore: readyToRender ? 74 : 20,
      viralPotentialScore: readyToRender ? 76 : 20,
      viralCandidate: readyToRender,
    },
    firstThreeSecondsScore: readyToRender ? 86 : 20,
    socialResponseScore: readyToRender ? 74 : 20,
    viralPotentialScore: readyToRender ? 76 : 20,
    viralCandidate: readyToRender,
  };
  return {
    kind: "accepted",
    recommendedVariantId: variant.id,
    variants: [variant],
    sourceQuality,
  };
}

function variantsToRender(
  rewrite: Extract<ViralRewriteResponse, { kind: "accepted" }>,
  limit: number,
  requireViralCandidate = false,
) {
  const readyVariants = rewrite.variants.filter(
    (variant) =>
      variant.readyToRender === true &&
      variant.scriptQualityReport?.readyToRender === true &&
      (!requireViralCandidate || variant.viralCandidate === true),
  );
  if (readyVariants.length === 0) {
    return [];
  }
  const recommended =
    readyVariants.find((variant) => variant.id === rewrite.recommendedVariantId) ??
    readyVariants[0];
  const alternates = readyVariants.filter(
    (variant) => variant.id !== recommended?.id,
  );
  return [recommended, ...alternates]
    .filter(Boolean)
    .sort(
      (left, right) =>
        Number(right.viralCandidate === true) - Number(left.viralCandidate === true) ||
        (right.firstThreeSecondsScore ?? right.scriptQualityReport?.firstThreeSecondsScore ?? 0) -
          (left.firstThreeSecondsScore ?? left.scriptQualityReport?.firstThreeSecondsScore ?? 0) ||
        (right.socialResponseScore ?? right.scriptQualityReport?.socialResponseScore ?? 0) -
          (left.socialResponseScore ?? left.scriptQualityReport?.socialResponseScore ?? 0) ||
        (right.viralPotentialScore ?? right.scriptQualityReport?.viralPotentialScore ?? 0) -
          (left.viralPotentialScore ?? left.scriptQualityReport?.viralPotentialScore ?? 0) ||
        (right.scriptQualityReport?.score ?? 0) - (left.scriptQualityReport?.score ?? 0),
    )
    .slice(0, limit);
}

function numericGate(value: number | undefined, threshold: number) {
  return `${typeof value === "number" ? Math.round(value) : "unknown"}/${threshold}`;
}

function variantGateFailureSummary(
  variant: Extract<ViralRewriteResponse, { kind: "accepted" }>["variants"][number],
  requireViralCandidate: boolean,
) {
  const report = variant.scriptQualityReport;
  const firstThreeSecondsScore =
    variant.firstThreeSecondsScore ?? report?.firstThreeSecondsScore;
  const socialResponseScore =
    variant.socialResponseScore ?? report?.socialResponseScore;
  const viralPotentialScore =
    variant.viralPotentialScore ?? report?.viralPotentialScore;
  const issues = [
    variant.readyToRender !== true || report?.readyToRender !== true
      ? variant.rejectReason || report?.issues?.[0] || "not ready to render"
      : "",
    requireViralCandidate && variant.viralCandidate !== true
      ? `viral gate ${numericGate(viralPotentialScore, 68)}, first3 ${numericGate(firstThreeSecondsScore, 65)}, social ${numericGate(socialResponseScore, 55)}`
      : "",
  ].filter(Boolean);
  const score = typeof report?.score === "number" ? `score ${Math.round(report.score)}` : "score unknown";
  return `${variant.id}: ${score}${issues.length ? ` (${issues.join("; ")})` : ""}`;
}

function rewriteGateFailureReason(
  rewrite: Extract<ViralRewriteResponse, { kind: "accepted" }>,
  requireViralCandidate: boolean,
) {
  if (rewrite.variants.length === 0) {
    return "No variants returned by rewrite.";
  }
  return rewrite.variants
    .map((variant) => variantGateFailureSummary(variant, requireViralCandidate))
    .slice(0, 3)
    .join("; ");
}

function qualityBrollGate(payload: GenerateResponse): string[] {
  const visualBeats = payload.qualityReport?.visualBeats;
  const assetQa = payload.qualityReport?.brollAssetQa;
  if (!visualBeats) {
    return ["Missing B-roll quality report."];
  }

  const meaningful = visualBeats.meaningfulVisualBeats ?? visualBeats.resolved;
  const totalDuration = visualBeats.brollDistribution?.totalDurationSec ?? 55;
  const targetMeaningful = Math.max(4, Math.min(9, Math.ceil(totalDuration / 9)));
  return [
    visualBeats.resolved < targetMeaningful
      ? `Quality visual beat gate failed: ${visualBeats.resolved}/${targetMeaningful} resolved.`
      : "",
    meaningful < targetMeaningful
      ? `Quality meaningful visual gate failed: ${meaningful}/${targetMeaningful} meaningful.`
      : "",
    (visualBeats.genericCardCount ?? 0) > 0
      ? `Generic B-roll cards are not allowed: ${visualBeats.genericCardCount}.`
      : "",
    (visualBeats.brollQualityScore ?? 100) < 75
      ? `B-roll quality score too low: ${visualBeats.brollQualityScore}.`
      : "",
    (visualBeats.openingVisualScore ?? 100) < 65
      ? `Opening visual score too low: ${visualBeats.openingVisualScore}.`
      : "",
    (visualBeats.visualDiversityScore ?? 100) < 50
      ? `Visual diversity score too low: ${visualBeats.visualDiversityScore}.`
      : "",
    (visualBeats.maxVisualGapSeconds ?? 0) > 10
      ? `B-roll max visual gap too large: ${visualBeats.maxVisualGapSeconds}s.`
      : "",
    assetQa?.status === "fail"
      ? `Attached B-roll asset QA failed: ${assetQa.issues.slice(0, 2).map((issue) => issue.message).join(" ")}`
      : "",
    assetQa && assetQa.score < 75
      ? `Attached B-roll asset QA score too low: ${assetQa.score}.`
      : "",
  ].filter(Boolean) as string[];
}

function isBlockingBrollStyleWarning(warning: string): boolean {
  return !/^max visual gap\b/i.test(warning) && warning !== "visual beats are front-loaded";
}

function isBlockingRenderFrameQa(renderFrameQa: RenderDonePayload["renderFrameQa"]): boolean {
  if (!renderFrameQa) {
    return false;
  }
  if (renderFrameQa.qaScore < 60) {
    return true;
  }
  const issueText = renderFrameQa.issues.join(" ");
  if (/\b(blank|black|broken|missing|failed|unreadable|illegible)\b/i.test(issueText)) {
    return true;
  }
  if (/\b(caption|captions)\b.{0,40}\b(face|faces)\b/i.test(issueText)) {
    return true;
  }
  return renderFrameQa.qaScore < 65 &&
    (/\b(caption|captions)\b.{0,40}\bb-?roll\b/i.test(issueText) ||
      /\b(tiny|irrelevant)\b.{0,30}\bb-?roll\b/i.test(issueText));
}

function neuralViralityQualityNote(report: NeuralViralityReport | undefined): string {
  if (!report || report.status !== "completed" || typeof report.score !== "number") {
    return "";
  }
  if (report.viralCandidate === false || report.score < report.threshold) {
    const topRecommendation = report.recommendations[0]
      ? ` ${report.recommendations[0]}`
      : "";
    return `Neural virality warning: score ${Math.round(report.score)}/${Math.round(report.threshold)} (${report.viralBand}, backend=${report.backend}).${topRecommendation}`;
  }
  return "";
}

const TOPIC_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "what",
  "why",
  "how",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "about",
  "need",
  "suggestion",
  "suggestions",
  "update",
  "updates",
  "offer",
  "offers",
  "rejection",
  "rejections",
  "interview",
  "interviews",
]);

function topicFingerprint(entry: QueueEntryDto): string {
  const source = `${entry.candidate.title ?? ""} ${entry.candidate.text.slice(0, 240)}`;
  const tokens = source
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !TOPIC_STOPWORDS.has(token))
    .slice(0, 10);

  const important = tokens.filter((token) =>
    /amazon|google|meta|microsoft|openai|sde|grad|new|intern|leetcode|salary|ghost|unemployment|remote|faang|coding|recruiter/.test(token),
  );
  return (important.length >= 3 ? important : tokens).slice(0, 6).join("-");
}

function dedupeEntriesByTopic(entries: QueueEntryDto[]): QueueEntryDto[] {
  const seen = new Set<string>();
  const result: QueueEntryDto[] = [];
  for (const entry of entries) {
    const fingerprint = topicFingerprint(entry);
    if (fingerprint && seen.has(fingerprint)) {
      continue;
    }
    if (fingerprint) {
      seen.add(fingerprint);
    }
    result.push(entry);
  }
  return result;
}

function detectBrandReview(entry: QueueEntryDto): string | null {
  const text = `${entry.candidate.title ?? ""} ${entry.candidate.text}`.toLowerCase();
  const namesInterviewCoder = /\b(interview coder|interviewcoder)\b/.test(text);
  const negativeClaim =
    /\b(detectable|detected|caught|flagged|banned|scam|fake|exposed|do not use|don't use|unsafe|doesn't work|does not work|got people caught)\b/.test(text);

  if (namesInterviewCoder && negativeClaim) {
    return "Negative InterviewCoder claim needs human review before auto production.";
  }
  return null;
}

function evaluateVariantPublishability(
  entry: QueueEntryDto,
  variant: Extract<ViralRewriteResponse, { kind: "accepted" }>["variants"][number],
  companyId: CompanyId,
): string | null {
  const script = variant.script.toLowerCase();
  const caption = (variant.caption ?? "").toLowerCase();
  const allText = `${script}\n${caption}`;

  if (
    companyId === "interviewcoder" &&
    (
      /\b(interviewcoder|interview coder)\b.{0,120}\b(detected|detectable|caught|flagged|banned|scam|fake|unsafe|exposed|do not use|don't use|doesn't work|does not work|got people caught)\b/.test(allText) ||
      /\b(detected|detectable|caught|flagged|banned|scam|fake|unsafe|exposed|do not use|don't use|doesn't work|does not work|got people caught)\b.{0,120}\b(interviewcoder|interview coder)\b/.test(allText)
    )
  ) {
    return "Publishability gate: output repeats negative claims about InterviewCoder.";
  }
  if (
    companyId === "luel" &&
    /\b(guaranteed payout|guaranteed income|get rich|easy money|passive income|no work|secret cash|instant cash|scrape private data|bypass copyright|stolen data|stolen content)\b/.test(
      allText,
    )
  ) {
    return "Publishability gate: Luel output sounds spammy or legally unsafe.";
  }
  if (
    companyId === "kled" &&
    /\b(guaranteed payout|guaranteed income|get rich|get rich quick|easy money|passive income|no work|secret cash|instant cash|adult photos|onlyfans|nsfw|stolen data|stolen content|scrape private data|private data bypass)\b/.test(
      allText,
    )
  ) {
    return "Publishability gate: Kled output sounds spammy, adult-coded, or legally unsafe.";
  }
  if (
    companyId === "kled" &&
    /\b(interviewcoder|interview coder|cluely|luel|interviewpeter20|cluelypeter20|discount code)\b/.test(allText)
  ) {
    return "Publishability gate: Kled output leaked another client brand or discount language.";
  }

  const tier = variant.placementTier ?? entry.scores.placementTier;
  const videoMentionsProduct =
    /\b(interviewcoder|interview coder|interviewcoder discount|discount code|interviewpeter20)\b/.test(script) ||
    /\b(interviewcoder|interview coder)\b/.test(caption);
  if (companyId === "interviewcoder" && (tier === "A" || tier === "D") && videoMentionsProduct) {
    return `Publishability gate: placement tier ${tier} should not hard-sell InterviewCoder in the video or caption.`;
  }

  return null;
}

function scoreRenderedPublishability(
  entry: QueueEntryDto,
  variant: Extract<ViralRewriteResponse, { kind: "accepted" }>["variants"][number],
  companyId: CompanyId,
): { publishScore: number; readyToPost: boolean; publishNotes: string[] } {
  const notes: string[] = [];
  let score = 100;
  const tier = variant.placementTier ?? entry.scores.placementTier;
  const grade = entry.scores.materialGrade;
  const script = variant.script.toLowerCase();
  const caption = (variant.caption ?? "").toLowerCase();
  const dm = (variant.dmTemplate ?? "").toLowerCase();
  const source = `${entry.candidate.title ?? ""} ${entry.candidate.text}`.toLowerCase();

  if (grade === "C") {
    score -= 10;
    notes.push("C material source");
  } else if (grade === "A") {
    score += 5;
  }
  const compositeScore = Math.max(...Object.values(entry.scores.compositeScore));
  if (grade === "C" && compositeScore < 75) {
    score -= 12;
    notes.push("Fast fallback candidate below normal auto threshold");
  }

  if (tier === "A" || tier === "D") {
    score -= 10;
    notes.push(`weak product placement tier ${tier}`);
  }

  if (entry.candidate.platform === "web") {
    score += 5;
  }

  if (!variant.caption || variant.caption.length < 40) {
    score -= 8;
    notes.push("caption may be too thin");
  }
  if (!variant.dmTemplate || variant.dmTemplate.length < 80) {
    score -= 8;
    notes.push("DM may be too thin");
  }

  const firstThreeSecondsScore =
    variant.firstThreeSecondsScore ?? variant.scriptQualityReport?.firstThreeSecondsScore;
  if (typeof firstThreeSecondsScore === "number" && firstThreeSecondsScore < 65) {
    score -= 12;
    notes.push(`first 3 seconds are weak (${firstThreeSecondsScore})`);
  }

  const socialResponseScore =
    variant.socialResponseScore ?? variant.scriptQualityReport?.socialResponseScore;
  if (typeof socialResponseScore === "number" && socialResponseScore < 55) {
    score -= 10;
    notes.push(`social response is weak (${socialResponseScore})`);
  }

  if (companyId === "interviewcoder" && /\b(interviewcoder|interview coder)\b/.test(caption)) {
    score -= 5;
    notes.push("caption mentions product");
  }

  if (
    companyId === "interviewcoder" &&
    /\b(remote work|loneliness|unemployment|labor misalignment|career decision|physical job|fedex)\b/.test(
      source,
    )
  ) {
    score -= 12;
    notes.push("source pain is not directly interview-specific");
  }
  if (
    companyId === "luel" &&
    !/\b(data|dataset|datasets|training data|rights|license|licensed|cleared|creator|contributor|multimodal|scraping|copyright|model training|ai model|enterprise procurement)\b/.test(
      `${source}\n${script}\n${dm}`,
    )
  ) {
    score -= 15;
    notes.push("source is not clearly tied to the AI data supply chain");
  }
  if (
    companyId === "kled" &&
    !/\b(kled|camera roll|photos?|videos?|files?|upload|payout|paypal|venmo|bank|paid|phone|side hustle|ai training data|data marketplace|normal photos?)\b/.test(
      `${source}\n${script}\n${dm}`,
    )
  ) {
    score -= 15;
    notes.push("source is not clearly tied to Kled camera-roll payout content");
  }

  const hasProductPath =
    companyId === "luel"
      ? /\b(luel|rights-cleared|dataset checklist|training data marketplace|https:\/\/www\.luel\.ai)\b/.test(dm) ||
        /\b(luel|rights-cleared|dataset marketplace|training data marketplace)\b/.test(script)
      : companyId === "kled"
        ? /\b(kled|camera-roll payout|camera roll payout|paid photos|photo upload|https:\/\/www\.kled\.ai)\b/.test(dm) ||
          /\b(kled|camera roll|paid photos|payout|upload photos)\b/.test(script)
      : /\b(interviewcoder|interview coder|interviewpeter20|discount)\b/.test(dm) ||
        /\b(interviewcoder|interview coder|interviewpeter20|discount)\b/.test(script);
  if (!hasProductPath) {
    score -= 10;
    notes.push(`no ${companyId === "luel" ? "Luel" : companyId === "kled" ? "Kled" : "InterviewCoder"} conversion path`);
  }

  const publishScore = Math.max(0, Math.min(100, Math.round(score)));
  return {
    publishScore,
    readyToPost:
      publishScore >= 75 &&
      !notes.some((note) => (
        note.includes("unsafe") ||
        note.includes("below normal auto threshold") ||
        note.includes("not directly interview-specific") ||
        note.includes("not clearly tied") ||
        note.includes("first 3 seconds are weak") ||
        note.includes("social response is weak")
      )),
    publishNotes: notes,
  };
}

function detectLowAccessSource(entry: QueueEntryDto): string | null {
  if (entry.candidate.platform !== "web") {
    return null;
  }
  let hostname = "";
  try {
    hostname = new URL(entry.candidate.url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
  const lowAccessHost = LOW_ACCESS_AUTO_PRODUCE_HOSTS.find(
    (host) => hostname === host || hostname.endsWith(`.${host}`),
  );
  if (!lowAccessHost) {
    return null;
  }
  return `Skipped ${lowAccessHost} in auto produce because recent runs repeatedly failed source verification or returned HTTP 403.`;
}

function isAutoProduceEligible(entry: QueueEntryDto, companyId: CompanyId): boolean {
  const grade = entry.scores.materialGrade;
  if (grade === "D") {
    return false;
  }
  if (grade === "A" || grade === "B" || grade === undefined) {
    return true;
  }

  const score = entry.scores.compositeScore[companyId] ?? 0;
  const tier = entry.scores.placementTier;
  return grade === "C" && score >= 75 && (tier === "B" || tier === "C");
}

function isFastFallbackEligible(entry: QueueEntryDto, companyId: CompanyId): boolean {
  const grade = entry.scores.materialGrade;
  if (grade === "D") {
    return false;
  }
  if (isAutoProduceEligible(entry, companyId)) {
    return true;
  }
  const score = entry.scores.compositeScore[companyId] ?? 0;
  const tier = entry.scores.placementTier;
  return grade === "C" && score >= 55 && (tier === "B" || tier === "C" || tier === undefined);
}

function platformRank(platform: QueueEntryDto["candidate"]["platform"]): number {
  if (platform === "web") return 4;
  if (platform === "instagram") return 4;
  if (platform === "linkedin") return 3;
  if (platform === "x") return 2;
  if (platform === "reddit") return 1;
  return 0;
}

function materialRank(grade: QueueEntryDto["scores"]["materialGrade"]): number {
  if (grade === "A") return 4;
  if (grade === "B") return 3;
  if (grade === "C") return 1;
  if (grade === "D") return -2;
  return 0;
}

function seriesPotentialRank(entry: QueueEntryDto): number {
  const text = `${entry.candidate.title ?? ""} ${entry.candidate.text}`.toLowerCase();
  let score = 0;
  if (/\b(layoff|laid off|retirement|hiring|new grad|salary|compensation|job posting|posted|opened|ai jobs?|skills?|market|quarter|same week|same month)\b/.test(text)) {
    score += 2;
  }
  if (/\b(microsoft|nvidia|google|meta|amazon|openai|anthropic|atlassian|salesforce|apple|tesla|linkedin)\b/.test(text)) {
    score += 2;
  }
  if (/\b\d+(?:\.\d+)?\b/.test(text)) {
    score += 1;
  }
  if (/\b(versus|vs|while|but|same week|same quarter|meanwhile|instead|different|swap|gap|higher|lower)\b/.test(text)) {
    score += 2;
  }
  if (/\b(tell me about yourself|leetcode tips|how to prepare|minimum requirements|roadmap)\b/.test(text)) {
    score -= 2;
  }
  return score;
}

function sortProductionEntries(entries: QueueEntryDto[], companyId: CompanyId): QueueEntryDto[] {
  return [...entries].sort((left, right) => {
    const leftScore = left.scores.compositeScore[companyId] ?? 0;
    const rightScore = right.scores.compositeScore[companyId] ?? 0;
    return (
      materialRank(right.scores.materialGrade) - materialRank(left.scores.materialGrade) ||
      seriesPotentialRank(right) - seriesPotentialRank(left) ||
      platformRank(right.candidate.platform) - platformRank(left.candidate.platform) ||
      rightScore - leftScore
    );
  });
}

export async function runAutoProduce(options: AutoProduceOptions): Promise<AutoProduceResult> {
  const assertNotAborted = () => {
    if (options.abortSignal?.aborted) {
      throw new Error("Auto produce request aborted.");
    }
  };
  assertNotAborted();
  const startedAt = new Date().toISOString();
  const productionMode: AutoProduceMode =
    options.productionMode === "quality" || options.productionMode === "growth"
      ? options.productionMode
      : "fast";
  const isQualityMode = productionMode === "quality";
  const isGrowthMode = productionMode === "growth";
  const renderScope: RenderOutputScope =
    options.renderScope === "smoke" ? "smoke" : "production";
  const isSmokeRender = renderScope === "smoke";
  const runLimitMs = isQualityMode || isGrowthMode ? 75 * 60 * 1000 : 40 * 60 * 1000;
  const startedMs = Date.now();
  const deadlineAt = startedMs + runLimitMs;
  let scriptMs = 0;
  let generateMs = 0;
  let renderMs = 0;
  const limit = Math.max(1, Math.min(40, options.limit ?? 40));
  const variantsPerCandidate = Math.max(1, Math.min(4, options.variantsPerCandidate ?? 1));
  const maxRenders = Math.max(1, Math.min(5, options.maxRenders ?? 5));
  const effectiveRenderQuality =
    productionMode === "fast" ? "draft" : options.renderQuality ?? "final";
  const scriptConcurrency = isQualityMode || isGrowthMode ? 3 : 2;
  const backupJobTarget =
    isQualityMode || isGrowthMode
      ? Math.min(maxRenders + 2, limit * variantsPerCandidate)
      : Math.min(maxRenders + 1, limit * variantsPerCandidate);
  const result: AutoProduceResult = {
    startedAt,
    finishedAt: startedAt,
    companyId: options.companyId,
    scanned: false,
    targetRenders: maxRenders,
    remainingRenders: maxRenders,
    scanRounds: 0,
    weakVerifiedCount: 0,
    preparedButNotRenderedCount: 0,
    stageEvents: [],
    renderRetries: [],
    driveUploads: {
      uploadedCount: 0,
      failedCount: 0,
      disabled: false,
    },
    considered: 0,
    rendered: [],
    skipped: [],
    errors: [],
  };
  const setTimeoutStage = (stage: NonNullable<AutoProduceResult["timeoutStage"]>) => {
    result.timeoutStage ??= stage;
  };
  const refreshTimeBudget = () => {
    const elapsedMs = Date.now() - startedMs;
    result.timeBudget = {
      runLimitMinutes: Math.round(runLimitMs / 60000),
      elapsedMinutes: Math.round((elapsedMs / 60000) * 10) / 10,
      scriptMinutes: Math.round((scriptMs / 60000) * 10) / 10,
      generateMinutes: Math.round((generateMs / 60000) * 10) / 10,
      renderMinutes: Math.round((renderMs / 60000) * 10) / 10,
      remainingMinutes: Math.max(0, Math.round(((deadlineAt - Date.now()) / 60000) * 10) / 10),
    };
  };
  const emit = async (event: AutoProduceProgress) => {
    assertNotAborted();
    result.stageEvents.push(event);
    if (result.stageEvents.length > 80) {
      result.stageEvents = result.stageEvents.slice(-80);
    }
    await options.onProgress?.(event);
  };
  const skippedKeys = new Set<string>();
  const pushSkipped = (
    candidateId: string,
    reason: string,
    stage: "source" | "script" | "brand_safety" | "render" = "script",
  ) => {
    const key = `${candidateId}:${reason}`;
    if (skippedKeys.has(key)) {
      return;
    }
    skippedKeys.add(key);
    result.skipped.push({ candidateId, reason, stage });
  };

  async function scanFresh(resetQueue: boolean) {
    assertNotAborted();
    result.scanRounds += 1;
    await emit({
      stage: "scan",
      index: result.scanRounds,
      total: 3,
      message: resetQueue
        ? "Scanning fresh candidates and clearing the active queue"
        : "Scanning one more round to fill the backup pool",
    });
    await jsonFetch(options.baseUrl, "/api/discovery/scan", {
      method: "POST",
      body: JSON.stringify({ resetQueue, companyId: options.companyId }),
    }, { attempts: 1, timeoutMs: SOURCE_SCAN_TIMEOUT_MS });
    result.scanned = true;
  }

  if (options.scanFirst !== false) {
    await scanFresh(options.scanResetFirst !== false);
  }

  const queueLimit =
    productionMode === "fast"
      ? Math.max(150, limit * 4, maxRenders * 30)
      : Math.max(50, limit);
  const loadProductionEntries = async () => {
    assertNotAborted();
    await emit({ stage: "queue", message: `Loading up to ${queueLimit} queued candidates` });
    const queue = await jsonFetch<{ entries: QueueEntryDto[] }>(
      options.baseUrl,
      `/api/discovery/queue?company=${options.companyId}&status=new&limit=${queueLimit}`,
      undefined,
      { attempts: 2, timeoutMs: QUEUE_FETCH_TIMEOUT_MS },
    );
    const productionEntries = queue.entries.filter((entry) => {
      const runtimeReviewReason = detectBrandReview(entry);
      if (runtimeReviewReason) {
        pushSkipped(entry.candidate.id, runtimeReviewReason, "brand_safety");
        void emit({
          stage: "skip",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          message: runtimeReviewReason,
        });
        return false;
      }
      if (productionMode === "fast") {
        const lowAccessReason = detectLowAccessSource(entry);
        if (lowAccessReason) {
          pushSkipped(entry.candidate.id, lowAccessReason, "source");
          void emit({
            stage: "skip",
            candidateId: entry.candidate.id,
            title: entry.candidate.title,
            message: lowAccessReason,
          });
          return false;
        }
      }
      if (entry.scores.brandSafety && entry.scores.brandSafety !== "safe") {
        const reason = entry.scores.brandSafetyReason ?? `Brand safety ${entry.scores.brandSafety}`;
        pushSkipped(entry.candidate.id, reason, "brand_safety");
        void emit({
          stage: "skip",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          message: reason,
        });
        return false;
      }
      if (isGrowthMode) {
        const text = `${entry.candidate.title ?? ""}\n${entry.candidate.text}\n${entry.candidate.sourceContext?.query ?? ""}`;
        if (!growthCompanySourceFit(options.companyId, text)) {
          const reason = `Growth source does not match ${options.companyId} topic lanes.`;
          pushSkipped(entry.candidate.id, reason, "source");
          void emit({
            stage: "skip",
            candidateId: entry.candidate.id,
            title: entry.candidate.title,
            message: reason,
          });
          return false;
        }
      }
      return productionMode === "fast"
        ? isFastFallbackEligible(entry, options.companyId)
        : isAutoProduceEligible(entry, options.companyId);
    });
    return dedupeEntriesByTopic(sortProductionEntries(productionEntries, options.companyId));
  };

  let productionEntries = await loadProductionEntries();
  while (
    options.scanFirst !== false &&
    result.scanRounds < 3 &&
    productionEntries.length < maxRenders * 2 &&
    Date.now() < deadlineAt
  ) {
    await scanFresh(false);
    productionEntries = await loadProductionEntries();
  }
  let selectedEntries = productionEntries.slice(0, Math.min(limit, 40));
  const renderJobs: Array<{
    entry: QueueEntryDto;
    entryIndex: number;
    variant: Extract<ViralRewriteResponse, { kind: "accepted" }>["variants"][number];
    variantIndex: number;
    rankScore: number;
  }> = [];
  const attemptedRenderJobs = new Set<string>();
  const renderJobKey = (job: {
    entry: QueueEntryDto;
    variant: Extract<ViralRewriteResponse, { kind: "accepted" }>["variants"][number];
    variantIndex: number;
  }) => `${job.entry.candidate.id}:${job.variant.id}:${job.variantIndex}`;
  const unattemptedRenderJobs = () =>
    renderJobs
      .filter((job) => !attemptedRenderJobs.has(renderJobKey(job)))
      .sort((left, right) => right.rankScore - left.rankScore);
  const unattemptedRenderJobCount = () => unattemptedRenderJobs().length;

  let nextEntryIndex = 0;
  async function processEntry(entry: QueueEntryDto, entryIndex: number) {
    assertNotAborted();
    result.considered += 1;
    const scriptStartedAt = Date.now();
    try {
      await emit({
        stage: "candidate",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        index: entryIndex + 1,
        total: selectedEntries.length,
        message: `Trying candidate ${entryIndex + 1}/${selectedEntries.length} with ${scriptConcurrency} script workers: ${entry.candidate.title ?? entry.candidate.id}`,
      });
      const sourceQuality = await gradeSourceQuality(candidateToPost(entry));
      if (sourceQuality.grade === "REJECT") {
        const reason = `Source preflight ${sourceQuality.grade}: ${sourceQuality.issues.join("; ")}`;
        pushSkipped(entry.candidate.id, reason, "source");
        await emit({
          stage: "skip",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          index: entryIndex + 1,
          total: selectedEntries.length,
          message: reason,
        });
        return;
      }
      if (sourceQuality.verificationLevel === "weakVerified") {
        result.weakVerifiedCount += 1;
      }

      await emit({
        stage: "script",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        index: entryIndex + 1,
        total: selectedEntries.length,
        message: `Generating and judging script. Backup pool ${renderJobs.length}/${backupJobTarget}`,
      });
      const rewrite = isGrowthMode
        ? buildGrowthRewrite(entry, options.companyId, sourceQuality)
        : await jsonFetch<ViralRewriteResponse>(
            options.baseUrl,
            "/api/social/transform",
            {
              method: "POST",
              body: JSON.stringify({
                companyId: options.companyId,
                post: candidateToPost(entry),
                candidateId: entry.candidate.id,
                source: "discovery",
                mode: "full",
                intensity: "aggressive",
                scriptMode: "soft_ad_short",
                allowWeakBridge: productionMode === "fast",
              }),
            },
          );

      if (rewrite.kind === "rejected") {
        const sourceQualityReason =
          rewrite.sourceQuality?.issues.length
            ? `Source quality ${rewrite.sourceQuality.grade}: ${rewrite.sourceQuality.issues.join("; ")}`
            : "";
        const reason = sourceQualityReason || rewrite.bridgePlan?.judgeReasoning || rewrite.reason;
        pushSkipped(entry.candidate.id, reason, sourceQualityReason ? "source" : "script");
        await emit({
          stage: "skip",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          index: entryIndex + 1,
          total: selectedEntries.length,
          message: reason,
        });
        return;
      }
      if (rewrite.sourceQuality?.verificationLevel === "weakVerified") {
        result.weakVerifiedCount += 1;
      }

      const renderableVariants = variantsToRender(
        rewrite,
        variantsPerCandidate,
        isQualityMode || isGrowthMode,
      );
      if (renderableVariants.length === 0) {
        const reason =
          `No ready-to-render script passed quality gate: ${rewriteGateFailureReason(
            rewrite,
            isQualityMode || isGrowthMode,
          )}`;
        pushSkipped(entry.candidate.id, reason, "script");
        await emit({
          stage: "skip",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          index: entryIndex + 1,
          total: selectedEntries.length,
          message: reason,
        });
        return;
      }

      for (const [index, variant] of renderableVariants.entries()) {
        const publishabilityReason = evaluateVariantPublishability(entry, variant, options.companyId);
        if (publishabilityReason) {
          pushSkipped(entry.candidate.id, publishabilityReason, "brand_safety");
          await emit({
            stage: "skip",
            candidateId: entry.candidate.id,
            title: entry.candidate.title,
            index: entryIndex + 1,
            total: selectedEntries.length,
            message: publishabilityReason,
          });
          continue;
        }
        await emit({
          stage: "script",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          index: entryIndex + 1,
          total: selectedEntries.length,
          message: `Backup script ready ${renderJobs.length + 1}/${backupJobTarget}: ${variant.title}`,
        });
        const materialBoost = { A: 25, B: 15, C: 5, D: -20, undefined: 0 }[
          entry.scores.materialGrade ?? "undefined"
        ];
        const sourceTypeBoost = { news: 20, personal_story: 12, evergreen_advice: -8, brand_review: -30 }[
          rewrite.sourceQuality?.sourceType ?? "news"
        ];
        renderJobs.push({
          entry,
          entryIndex,
          variant,
          variantIndex: index,
          rankScore:
            entry.scores.compositeScore[options.companyId] +
            materialBoost +
            sourceTypeBoost +
            (variant.viralCandidate ? 45 : 0) +
            (variant.firstThreeSecondsScore ?? variant.scriptQualityReport?.firstThreeSecondsScore ?? 0) * 0.4 +
            (variant.socialResponseScore ?? variant.scriptQualityReport?.socialResponseScore ?? 0) * 0.3 +
            (variant.viralPotentialScore ?? variant.scriptQualityReport?.viralPotentialScore ?? 0) +
            (variant.scriptQualityReport?.score ?? 0) +
            (variant.score ?? 0) * 10 +
            (variant.naturalnessScore ?? 0) * 2,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push({
        candidateId: entry.candidate.id,
        stage: "produce",
        message,
      });
      await emit({
        stage: "error",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        index: entryIndex + 1,
        total: selectedEntries.length,
        message,
      });
    } finally {
      scriptMs += Date.now() - scriptStartedAt;
    }
  }

  async function buildBackupPool() {
    assertNotAborted();
    const workerCount = Math.min(scriptConcurrency, Math.max(0, selectedEntries.length - nextEntryIndex));
    if (workerCount <= 0) {
      return;
    }
    await emit({
      stage: "script",
      total: selectedEntries.length,
      message: `${isQualityMode ? "Quality 5" : isGrowthMode ? "Growth 5" : "Fast 5"} mode. Generating scripts ${scriptConcurrency} at a time until ${backupJobTarget} unrendered backups are ready`,
    });
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextEntryIndex < selectedEntries.length && unattemptedRenderJobCount() < backupJobTarget) {
          const entryIndex = nextEntryIndex;
          nextEntryIndex += 1;
          const entry = selectedEntries[entryIndex];
          if (!entry) {
            continue;
          }
          await processEntry(entry, entryIndex);
        }
      }),
    );
  }

  await buildBackupPool();

  while (
    options.scanFirst !== false &&
    result.scanRounds < 3 &&
    renderJobs.length < maxRenders &&
    Date.now() < deadlineAt
  ) {
    const beforeCount = selectedEntries.length;
    const seenCandidateIds = new Set(selectedEntries.map((entry) => entry.candidate.id));
    await scanFresh(false);
    productionEntries = await loadProductionEntries();
    const additions = productionEntries.filter(
      (entry) => !seenCandidateIds.has(entry.candidate.id),
    );
    if (additions.length === 0) {
      await emit({
        stage: "queue",
        total: selectedEntries.length,
        message: `No new auto-produce candidates found after scan round ${result.scanRounds}. Rendering ${renderJobs.length}/${maxRenders} prepared videos.`,
      });
      break;
    }
    selectedEntries = selectedEntries.concat(additions).slice(0, 40);
    await emit({
      stage: "queue",
      total: selectedEntries.length,
      message: `Added ${selectedEntries.length - beforeCount} fresh candidates to fill missing video slots. Backup pool ${renderJobs.length}/${maxRenders}.`,
    });
    await buildBackupPool();
  }

  const nextAfterRun = selectedEntries[nextEntryIndex] ?? productionEntries.find(
    (entry) => !selectedEntries.some((selected) => selected.candidate.id === entry.candidate.id),
  );
  if (nextAfterRun) {
    result.nextCandidate = {
      candidateId: nextAfterRun.candidate.id,
      title: nextAfterRun.candidate.title,
      sourceUrl: nextAfterRun.candidate.url,
      materialGrade: nextAfterRun.scores.materialGrade,
      placementTier: nextAfterRun.scores.placementTier,
    };
  }

  const refillRenderPool = async () => {
    assertNotAborted();
    const beforePrepared = unattemptedRenderJobCount();
    if (nextEntryIndex < selectedEntries.length) {
      await buildBackupPool();
      return unattemptedRenderJobCount() > beforePrepared;
    }
    if (options.scanFirst === false || result.scanRounds >= 3 || Date.now() >= deadlineAt) {
      return false;
    }
    const beforeCount = selectedEntries.length;
    const seenCandidateIds = new Set(selectedEntries.map((entry) => entry.candidate.id));
    await scanFresh(false);
    productionEntries = await loadProductionEntries();
    const additions = productionEntries.filter(
      (entry) => !seenCandidateIds.has(entry.candidate.id),
    );
    if (additions.length === 0) {
      await emit({
        stage: "queue",
        total: selectedEntries.length,
        message: `No new auto-produce candidates found after scan round ${result.scanRounds}. Rendered ${result.rendered.length}/${maxRenders}.`,
      });
      return false;
    }
    selectedEntries = selectedEntries.concat(additions).slice(0, 40);
    await emit({
      stage: "queue",
      total: selectedEntries.length,
      message: `Added ${selectedEntries.length - beforeCount} fresh candidates after render failures. Prepared backups ${unattemptedRenderJobCount()}/${backupJobTarget}.`,
    });
    await buildBackupPool();
    return unattemptedRenderJobCount() > beforePrepared;
  };

  let reportedEmptyPool = false;
  while (result.rendered.length < maxRenders) {
    assertNotAborted();
    if (Date.now() >= deadlineAt) {
      setTimeoutStage("render");
      result.errors.push({
        stage: "timeout",
        message: `Auto produce reached the ${Math.round(runLimitMs / 60000)} minute run limit during render before filling every video slot.`,
      });
      break;
    }
    let job = unattemptedRenderJobs()[0];
    if (!job) {
      if (!reportedEmptyPool && renderJobs.length === 0) {
        reportedEmptyPool = true;
        await emit({ stage: "done", message: "No acceptable scripts found to render yet. Trying to refill the script pool." });
      }
      const refilled = await refillRenderPool();
      job = unattemptedRenderJobs()[0];
      if (!refilled && !job) {
        break;
      }
      if (!job) {
        continue;
      }
    }
    attemptedRenderJobs.add(renderJobKey(job));
    const { entry, variant, variantIndex } = job;
    const slotIndex = result.rendered.length + 1;
    let renderedVariantId: string | null = null;
    let lastError: string | null = null;
    let lastRenderPayload: RenderDonePayload = {};
    let lastGeneratePayload: GenerateResponse | null = null;
    let skippedRenderJob = false;

    for (let attempt = 0; attempt < 2 && !renderedVariantId; attempt++) {
      assertNotAborted();
      const baseVariantId = autoVariantId(entry, variant.id, variantIndex);
      const variantId = attempt === 0 ? baseVariantId : `${baseVariantId}-retry`;
      const enableBroll = isQualityMode || isGrowthMode;
      let retrySameRenderAfterPropsRepair = false;

      await emit({
        stage: attempt === 0 ? "generate" : "retrying",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        variantId,
        index: slotIndex,
        total: maxRenders,
        progress: 0,
        message: attempt === 0
          ? `Filling video slot ${slotIndex}/${maxRenders}. ${enableBroll ? "Generating audio and selected B-roll" : "Fast mode: 30fps render with B-roll off"} for ${variantId}`
          : enableBroll
            ? `Retrying slot ${slotIndex}/${maxRenders} with fresh B-roll and background`
            : `Retrying slot ${slotIndex}/${maxRenders} without B-roll and with a fresh background`,
      });
      try {
        let lastGenerateProgressPct = -1;
        const generateStartedAt = Date.now();
        const generatePayload = await readSseUntilDone(options.baseUrl, "/api/generate", {
          companyId: options.companyId,
          script: variant.script,
          sourceUrl: entry.candidate.url,
          postText: entry.candidate.text,
          variantId,
          enableBroll,
          sourcePlatform: entry.candidate.platform,
          sourceMedia: entry.candidate.media ?? [],
          creativeMode: "diverse",
          scope: renderScope,
          recordCreativeUsage: !isSmokeRender,
        }, async (_event, payload) => {
          const progress = payload as Partial<{ progress: number; stage: string }>;
          if (typeof progress.progress === "number") {
            const pct = Math.round(progress.progress * 100);
            if (pct < 100 && pct < lastGenerateProgressPct + 5) {
              return;
            }
            lastGenerateProgressPct = pct;
            await emit({
              stage: "generate",
              candidateId: entry.candidate.id,
              title: entry.candidate.title,
              variantId,
              index: slotIndex,
              total: maxRenders,
              progress: progress.progress,
              message: `Generate: ${progress.stage ?? "working"} (${pct}%)`,
            });
          }
        }) as GenerateResponse;
        generateMs += Date.now() - generateStartedAt;
        lastGeneratePayload = generatePayload;
        if (isQualityMode) {
          const brollIssues = qualityBrollGate(generatePayload);
          if (brollIssues.length > 0) {
            const reason = `Quality B-roll gate failed: ${brollIssues.slice(0, 3).join(" ")}`;
            lastError = reason;
            skippedRenderJob = true;
            pushSkipped(entry.candidate.id, reason, "render");
            await emit({
              stage: "skip",
              candidateId: entry.candidate.id,
              title: entry.candidate.title,
              variantId,
              index: slotIndex,
              total: maxRenders,
              message: reason,
            });
            break;
          }
        }
        const repairedProps = await repairGeneratedPropsFromPayload({
          companyId: options.companyId,
          variantId,
          script: variant.script,
          payload: generatePayload,
          enableBroll,
          onlyIfMissing: true,
        });
        if (repairedProps) {
          await emit({
            stage: "generate",
            candidateId: entry.candidate.id,
            title: entry.candidate.title,
            variantId,
            index: slotIndex,
            total: maxRenders,
            progress: 0.98,
            message: `Generate complete. Render props verified for ${variantId}`,
          });
        }

        await emit({
          stage: "render",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          variantId,
          index: slotIndex,
          total: maxRenders,
          progress: 0,
          message: `Rendering video slot ${slotIndex}/${maxRenders}: ${variantId}`,
        });
        let lastRenderProgressPct = -1;
        const renderOnce = async () => {
          const renderStartedAt = Date.now();
          const payload = await readSseUntilDone(options.baseUrl, "/api/render", {
            companyId: options.companyId,
            variantId,
            quality: effectiveRenderQuality,
            scope: renderScope,
            title: variant.title,
            keyword: variant.keyword,
            script: variant.script,
            caption: variant.caption,
            dmTemplate: variant.dmTemplate,
            sourceUrl: entry.candidate.url,
          }, async (_event, payload) => {
            const progress = payload as Partial<{ progress: number; stage: string }>;
            if (typeof progress.progress === "number") {
              const pct = Math.round(progress.progress * 100);
              if (pct < 100 && pct < lastRenderProgressPct + 5) {
                return;
              }
              lastRenderProgressPct = pct;
              await emit({
                stage: "render",
                candidateId: entry.candidate.id,
                title: entry.candidate.title,
                variantId,
                index: slotIndex,
                total: maxRenders,
                progress: progress.progress,
                message: `Render: ${progress.stage ?? "working"} (${pct}%)`,
              });
            }
          });
          renderMs += Date.now() - renderStartedAt;
          lastRenderPayload = payload as RenderDonePayload;
          return lastRenderPayload;
        };
        try {
          await renderOnce();
        } catch (renderError) {
          const renderMessage = renderError instanceof Error ? renderError.message : String(renderError);
          const classification = classifyRenderFailure(renderMessage);
          if (classification.action !== "repair-props" || !generatePayload) {
            throw renderError;
          }
          const repaired = await repairGeneratedPropsFromPayload({
            companyId: options.companyId,
            variantId,
            script: variant.script,
            payload: generatePayload,
            enableBroll,
          });
          if (!repaired) {
            throw renderError;
          }
          await emit({
            stage: "retrying",
            candidateId: entry.candidate.id,
            title: entry.candidate.title,
            variantId,
            index: slotIndex,
            total: maxRenders,
            message: "Render could not find props, so auto produce rewrote props from the completed generate payload and retried render once.",
          });
          lastRenderProgressPct = -1;
          retrySameRenderAfterPropsRepair = true;
          await renderOnce();
        }
        const renderWarnings = lastRenderPayload.warnings ?? [];
        for (const warning of renderWarnings) {
          await emit({
            stage: "render",
            candidateId: entry.candidate.id,
            title: entry.candidate.title,
            variantId,
            index: slotIndex,
            total: maxRenders,
            message: `Render quality warning: ${warning.message}`,
          });
        }
        await stat(getGeneratedRenderPath(options.companyId, variantId, renderScope));
        renderedVariantId = variantId;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        if (Date.now() >= deadlineAt) {
          setTimeoutStage(lastGeneratePayload ? "render" : "generate");
        }
        const classification = classifyRenderFailure(lastError);
        result.renderRetries.push({
          candidateId: entry.candidate.id,
          variantId,
          attempt: attempt + 1,
          reason: lastError,
          failureKind: classification.kind,
          failureReason: classification.reason,
        });
        if (classification.kind === "unrecoverable") {
          await emit({
            stage: "error",
            candidateId: entry.candidate.id,
            title: entry.candidate.title,
            variantId,
            index: slotIndex,
            total: maxRenders,
            message: `${lastError}. Classified as ${classification.reason}; switching to the next candidate instead of retrying.`,
          });
          break;
        }
        await emit({
          stage: attempt === 0 ? "retrying" : "error",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          variantId,
          index: slotIndex,
          total: maxRenders,
          message: attempt === 0
            ? productionMode !== "fast"
              ? `${lastError}. Classified as ${classification.reason}; retrying once with fresh B-roll.`
              : `${lastError}. Classified as ${classification.reason}; retrying once without B-roll.`
            : `${lastError}. Classified as ${classification.reason}; trying the next acceptable script if one is available.`,
        });
        if (retrySameRenderAfterPropsRepair) {
          break;
        }
      }
    }

    if (!renderedVariantId) {
      if (skippedRenderJob) {
        continue;
      }
      result.errors.push({
        candidateId: entry.candidate.id,
        stage: "render",
        message: lastError ?? "Render failed after retry.",
      });
      continue;
    }

    try {
      const renderedAt = new Date().toISOString();
      const localRenderPath = getGeneratedRenderPath(
        options.companyId,
        renderedVariantId,
        renderScope,
      );
      const resolvedKeyword = lastRenderPayload.keyword ?? variant.keyword;
      const driveUpload = !isSmokeRender && isDriveUploadEnabled()
        ? await (async () => {
            await emit({
              stage: "uploading",
              candidateId: entry.candidate.id,
              title: entry.candidate.title,
              variantId: renderedVariantId,
              index: result.rendered.length + 1,
              total: maxRenders,
              message: `Uploading ${renderedVariantId} to Google Drive`,
            });
            return uploadRenderedVideoToDrive({
              companyId: options.companyId,
              variantId: renderedVariantId,
              filePath: localRenderPath,
              sourceUrl: entry.candidate.url,
              title: variant.title,
              keyword: resolvedKeyword,
              caption: variant.caption,
              dmTemplate: variant.dmTemplate,
              createdAt: renderedAt,
            });
          })()
        : disabledDriveUpload(
            isSmokeRender
              ? "Smoke render: Google Drive upload skipped."
              : undefined,
          );
      const driveMetadata = driveMetadataFromUpload(driveUpload);
      if (driveUpload.status === "uploaded") {
        result.driveUploads.uploadedCount += 1;
        await emit({
          stage: "uploaded",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          variantId: renderedVariantId,
          index: result.rendered.length + 1,
          total: maxRenders,
          message: `Uploaded ${renderedVariantId} to Google Drive`,
        });
      } else if (driveUpload.status === "disabled") {
        result.driveUploads.disabled = true;
      } else {
        result.driveUploads.failedCount += 1;
        await emit({
          stage: "upload_failed",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          variantId: renderedVariantId,
          index: result.rendered.length + 1,
          total: maxRenders,
          message: `Google Drive upload failed: ${driveUpload.reason}`,
        });
      }

      const publishability = scoreRenderedPublishability(entry, variant, options.companyId);
      const renderWarnings = lastRenderPayload.warnings ?? [];
      const generateQuality = (lastGeneratePayload as GenerateResponse | undefined)?.qualityReport;
      const visualStyle = (lastGeneratePayload as GenerateResponse | undefined)?.visualStyle;
      const visualBeats = generateQuality?.visualBeats;
      const brollAssetQa = generateQuality?.brollAssetQa;
      const captionCoverage = generateQuality?.captionCoverage;
      const duplicateRisk = visualStyle?.duplicateRisk ?? generateQuality?.creativeDiversity?.duplicateRisk;
      const brollStyleWarnings = (visualBeats?.brollStyleWarnings ?? []).filter(isBlockingBrollStyleWarning);
      const openingVisualWarnings = visualBeats?.openingVisualWarnings ?? [];
      const targetVisualBeats = visualBeats
        ? Math.max(4, Math.min(9, Math.ceil((visualBeats.brollDistribution?.totalDurationSec ?? 55) / 9)))
        : 0;
      const qualityNotes = [
        ...(isQualityMode ? qualityBrollGate(lastGeneratePayload as GenerateResponse) : []),
        isQualityMode && visualBeats && visualBeats.resolved < targetVisualBeats
          ? `Quality visual beat warning: ${visualBeats.resolved}/${targetVisualBeats} resolved`
          : "",
        isQualityMode && visualBeats && (visualBeats.meaningfulVisualBeats ?? visualBeats.resolved) < targetVisualBeats
          ? `Quality meaningful visual warning: ${visualBeats.meaningfulVisualBeats ?? visualBeats.resolved}/${targetVisualBeats} meaningful`
          : "",
        isQualityMode && visualBeats && (visualBeats.genericCardCount ?? 0) > 0
          ? `Generic B-roll card warning: ${visualBeats.genericCardCount} weak cards`
          : "",
        isQualityMode && visualBeats && (visualBeats.brollQualityScore ?? 100) < 75
          ? `B-roll quality warning: score ${visualBeats.brollQualityScore}`
          : "",
        isQualityMode && brollStyleWarnings.length > 0
          ? `B-roll style warning: ${brollStyleWarnings.slice(0, 2).join(" ")}`
          : "",
        isQualityMode && visualBeats && (visualBeats.openingVisualScore ?? 100) < 65
          ? `Opening visual warning: score ${visualBeats.openingVisualScore}${openingVisualWarnings.length ? ` (${openingVisualWarnings.slice(0, 2).join(" ")})` : ""}`
          : "",
        isQualityMode && visualBeats && (visualBeats.visualDiversityScore ?? 100) < 50
          ? `Visual diversity warning: score ${visualBeats.visualDiversityScore}${visualBeats.visualDiversityWarnings?.length ? ` (${visualBeats.visualDiversityWarnings.slice(0, 2).join(" ")})` : ""}`
          : "",
        isQualityMode && brollAssetQa && brollAssetQa.status !== "pass"
          ? `Attached B-roll asset QA: ${brollAssetQa.status}, score ${brollAssetQa.score}${brollAssetQa.issues.length ? ` (${brollAssetQa.issues.slice(0, 2).map((issue) => issue.message).join(" ")})` : ""}`
          : "",
        isBlockingRenderFrameQa(lastRenderPayload.renderFrameQa)
          ? `Render frame QA warning: score ${lastRenderPayload.renderFrameQa?.qaScore ?? "unknown"}${lastRenderPayload.renderFrameQa?.issues.length ? ` (${lastRenderPayload.renderFrameQa.issues.slice(0, 2).join(" ")})` : ""}`
          : "",
        neuralViralityQualityNote(lastRenderPayload.neuralVirality),
        captionCoverage && (
          captionCoverage.coveragePercent < 100 ||
          captionCoverage.gapFrames > 0 ||
          captionCoverage.emptyCaptionSegments > 0
        )
          ? `Caption coverage warning: ${captionCoverage.coveragePercent}% coverage, ${captionCoverage.gapFrames} gap frames`
          : "",
        duplicateRisk?.level === "high"
          ? `Creative duplicate risk: ${duplicateRisk.reasons.slice(0, 2).join("; ")}`
          : "",
        variant.viralCandidate !== true
          ? `Viral candidate gate: score ${variant.viralPotentialScore ?? variant.scriptQualityReport?.viralPotentialScore ?? "unknown"}`
          : "",
      ].filter(Boolean);
      if (isQualityMode && qualityNotes.length > 0) {
        const reason = `Quality gate rejected rendered video: ${qualityNotes.slice(0, 3).join(" ")}`;
        pushSkipped(entry.candidate.id, reason, "render");
        await emit({
          stage: "skip",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          variantId: renderedVariantId,
          index: slotIndex,
          total: maxRenders,
          message: reason,
        });
        continue;
      }
      const sopNotes = formatSopComplianceNotes(generateQuality?.sopCompliance);
      // The render route already scheduled the gate asynchronously; this call
      // joins that in-flight run (or the sidecar cache) rather than paying for
      // a second analysis. In observe mode the verdict is informational, so
      // the batch loop waits at most 90s and moves on — the analysis keeps
      // running and lands in the sidecar for the UI. Enforce mode and Growth
      // final mode must have the verdict before deciding readyToPost.
      const twelveLabsGateConfig = resolveTwelveLabsGateConfig();
      let twelveLabsGate: TwelveLabsGateReport | null = null;
      if (!isSmokeRender) {
        const gatePromise = runTwelveLabsFinalGate({
          companyId: options.companyId,
          variantId: renderedVariantId,
          scope: renderScope,
        }).catch(() => null);
        twelveLabsGate =
          twelveLabsGateConfig.mode === "enforce" || isGrowthMode
            ? await gatePromise
            : await Promise.race([
                gatePromise,
                new Promise<null>((resolve) => {
                  const timer = setTimeout(() => resolve(null), 90_000);
                  timer.unref?.();
                }),
              ]);
      }
      const twelveLabsEval = evaluateTwelveLabsGate(twelveLabsGate, twelveLabsGateConfig);
      const growthQa = isGrowthMode
        ? evaluateGrowthProductionQa({
            companyId: options.companyId,
            renderQuality: isSmokeRender ? "draft" : effectiveRenderQuality,
            variant,
            generatePayload: lastGeneratePayload as GenerateResponse,
            renderPayload: lastRenderPayload,
            twelveLabsGate,
          })
        : null;
      const publishNotes = [
        ...(isGrowthMode ? [] : publishability.publishNotes),
        ...renderWarnings.map((warning) => warning.message),
        ...qualityNotes,
        ...sopNotes,
        ...twelveLabsEval.notes,
        ...(growthQa?.notes ?? []),
      ];
      const readyToPost =
        !isSmokeRender &&
        (isGrowthMode ? growthQa?.readyToPost === true : publishability.readyToPost) &&
        renderWarnings.length === 0 &&
        qualityNotes.length === 0 &&
        variant.viralCandidate === true &&
        !twelveLabsEval.veto;
      const publishScore = growthQa?.publishScore ?? publishability.publishScore;
      if (!isSmokeRender) {
        await jsonFetch(options.baseUrl, "/api/discovery/decision", {
          method: "PATCH",
          body: JSON.stringify({
            candidateId: entry.candidate.id,
            companyId: options.companyId,
            decision: "rendered",
            renderedVariantId,
            renderedTitle: variant.title,
            renderedCaption: variant.caption,
            renderedDmTemplate: variant.dmTemplate,
            publishScore,
            readyToPost,
            publishNotes,
            growthQa: growthQa
              ? {
                  status: growthQa.status,
                  readyToPost: growthQa.readyToPost,
                  publishScore: growthQa.publishScore,
                  issues: growthQa.issues,
                  repairActions: growthQa.repairActions,
                }
              : undefined,
            renderFps: lastRenderPayload.fps ?? null,
            renderWarnings,
            posterUrl: lastRenderPayload.posterUrl,
            renderFrameQa: lastRenderPayload.renderFrameQa,
            neuralVirality: lastRenderPayload.neuralVirality,
            keyword: resolvedKeyword,
            scriptScore: variant.scriptQualityReport?.score,
            scriptIssues: variant.scriptQualityReport?.issues,
            firstThreeSecondsScore: variant.firstThreeSecondsScore ?? variant.scriptQualityReport?.firstThreeSecondsScore,
            socialResponseScore: variant.socialResponseScore ?? variant.scriptQualityReport?.socialResponseScore,
            viralPotentialScore: variant.viralPotentialScore ?? variant.scriptQualityReport?.viralPotentialScore,
            viralCandidate: variant.viralCandidate,
            visualBeats,
            captionCoverage,
            sopCompliance: generateQuality?.sopCompliance,
            profileSlot: visualStyle?.profileSlot,
            backgroundId: visualStyle?.backgroundId,
            creativeFingerprint: visualStyle?.creativeFingerprint,
            creativeDiversityScore: visualStyle?.creativeDiversityScore,
            duplicateRisk: visualStyle?.duplicateRisk,
            captionPreset: visualStyle?.captionPreset,
            characterPreset: visualStyle?.characterPreset,
            voiceVariation: visualStyle?.voiceVariation,
            brollStyle: visualStyle?.brollStyle,
            publishingQueuedStatus:
              readyToPost && driveUpload.status === "uploaded" ? "requested" : "not_applicable",
            ...driveMetadata,
          }),
        });
      }

      const publishingQueuedStatus: "not_applicable" | "requested" | "failed" =
        readyToPost && driveUpload.status === "uploaded" ? "requested" : "not_applicable";
      if (readyToPost && driveUpload.status === "uploaded") {
        void enqueueReadyRenderedVideos({
          companyId: options.companyId,
          limit: 15,
        }).catch((error) => {
          console.warn(
            "[autoProduce] iPhone publishing enqueue failed:",
            error instanceof Error ? error.message : String(error),
          );
        });
      }

      result.rendered.push({
        candidateId: entry.candidate.id,
        sourceUrl: entry.candidate.url,
        variantId: renderedVariantId,
        renderUrl: `/api/render/file?companyId=${options.companyId}&variantId=${renderedVariantId}${
          isSmokeRender ? "&scope=smoke" : ""
        }`,
        postTextUrl:
          lastRenderPayload.postTextUrl ??
          `/api/render/file?companyId=${options.companyId}&variantId=${renderedVariantId}&format=text${
            isSmokeRender ? "&scope=smoke" : ""
          }`,
        renderScope,
        title: variant.title,
        caption: variant.caption,
        dmTemplate: variant.dmTemplate,
        publishScore,
        readyToPost,
        publishNotes,
        growthQa: growthQa
          ? {
              status: growthQa.status,
              readyToPost: growthQa.readyToPost,
              publishScore: growthQa.publishScore,
              issues: growthQa.issues,
              repairActions: growthQa.repairActions,
            }
          : undefined,
        renderFps: lastRenderPayload.fps ?? null,
        renderWarnings,
        posterUrl: lastRenderPayload.posterUrl,
        renderFrameQa: lastRenderPayload.renderFrameQa,
        neuralVirality: lastRenderPayload.neuralVirality,
        keyword: resolvedKeyword,
        scriptScore: variant.scriptQualityReport?.score,
        scriptIssues: variant.scriptQualityReport?.issues,
        firstThreeSecondsScore: variant.firstThreeSecondsScore ?? variant.scriptQualityReport?.firstThreeSecondsScore,
        socialResponseScore: variant.socialResponseScore ?? variant.scriptQualityReport?.socialResponseScore,
        viralPotentialScore: variant.viralPotentialScore ?? variant.scriptQualityReport?.viralPotentialScore,
        viralCandidate: variant.viralCandidate,
        visualBeats,
        captionCoverage,
        profileSlot: visualStyle?.profileSlot,
        backgroundId: visualStyle?.backgroundId,
        creativeFingerprint: visualStyle?.creativeFingerprint,
        creativeDiversityScore: visualStyle?.creativeDiversityScore,
        duplicateRisk: visualStyle?.duplicateRisk,
        captionPreset: visualStyle?.captionPreset,
        characterPreset: visualStyle?.characterPreset,
        voiceVariation: visualStyle?.voiceVariation,
        brollStyle: visualStyle?.brollStyle,
        publishingQueuedStatus,
        ...driveMetadata,
      });
      result.remainingRenders = Math.max(0, maxRenders - result.rendered.length);
      await emit({
        stage: "rendered",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        variantId: renderedVariantId,
        index: result.rendered.length,
        total: maxRenders,
        progress: 1,
        message: `Rendered ${result.rendered.length}/${maxRenders}: ${renderedVariantId}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push({
        candidateId: entry.candidate.id,
        stage: "decision",
        message,
      });
      await emit({
        stage: "error",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        variantId: renderedVariantId,
        index: slotIndex,
        total: maxRenders,
        message: `${message}. The video file rendered, but the queue metadata was not saved.`,
      });
    }
  }

  result.finishedAt = new Date().toISOString();
  result.remainingRenders = Math.max(0, maxRenders - result.rendered.length);
  result.preparedButNotRenderedCount = unattemptedRenderJobCount();
  if (result.remainingRenders > 0 && Date.now() >= deadlineAt) {
    result.timeoutStage ??= result.rendered.length > 0 ? "render" : "script_pool";
  }
  refreshTimeBudget();
  const viralCount = result.rendered.filter((item) => item.viralCandidate === true).length;
  await emit({
    stage: "done",
    message:
      result.rendered.length >= maxRenders
        ? `Auto produce finished with ${result.rendered.length}/${maxRenders} videos. ${viralCount}/${result.rendered.length} passed the viral-candidate gate.`
        : `Auto produce finished with ${result.rendered.length}/${maxRenders} videos. ${result.remainingRenders} slots still need better sources or successful renders. ${viralCount}/${result.rendered.length} passed the viral-candidate gate.`,
  });
  return result;
}
