import { readFile } from "node:fs/promises";

import {
  activeBacklogCount,
  appendProductionEvent,
  claimTask,
  completeTask,
  enqueueTask,
  failTask,
  getProductionJob,
  heartbeatTask,
  markVideoProduced,
  recoverStalledRunningJobs,
  skipTask,
  type ProductionStage,
  type ProductionTask,
} from "@/lib/productionQueue";
import {
  growthKeywordFromSource,
  growthCompanySourceFit,
  growthSourceTakeaway,
  growthTitleFromSource,
  selectGrowthTopic,
} from "@/config/growthContent";
import {
  removeProductionWorkerHeartbeat,
  writeProductionWorkerHeartbeat,
} from "@/lib/productionWorkerHeartbeat";
import type { CompanyId } from "@/config/brand";
import {
  evaluateGrowthProductionQa,
  growthNonAdGate,
  type GrowthProductionQaDecision,
} from "@/lib/growthProductionQa";
import type { NeuralViralityReport } from "@/lib/neuralViralityTypes";
import { formatSopComplianceNotes } from "@/lib/sopComplianceNotes";
import { resolveTwelveLabsGateConfig } from "@/lib/_node/twelveLabsConfig";
import { evaluateTwelveLabsGate, runTwelveLabsFinalGate } from "@/lib/twelveLabsFinalGate";
import {
  getGeneratedPropsPath,
  getGeneratedRenderPath,
  writeGeneratedJsonAtomically,
} from "@/lib/generatedPaths";
import { repairGrowthRenderProps, type GrowthRepairPlan } from "@/lib/growthRenderRepair";
import {
  evaluatePublishGate,
  getRenderArtifact,
  markArtifactSuperseded,
  recordArtifactGate,
  upsertRenderArtifact,
} from "@/lib/renderArtifactStore";
import type { GenerateResponse, MainCompositionInputProps, ScriptMode, TwelveLabsGateReport } from "@/lib/types";
import type { DiscoveryPlatform } from "@/lib/discovery/types";
import { internalWorkerProxyHeaders } from "@/lib/workerProxyAccess";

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
  statusByCompany?: Partial<Record<CompanyId, "new" | "bridge-rejected" | "generated" | "rendered" | "published" | "rejected" | "expired">>;
  renderedVideos?: Partial<Record<CompanyId, Array<{ readyToPost?: boolean; publishScore?: number }>>>;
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
        keyword?: string;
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
      sourceQuality?: {
        verificationLevel?: "verified" | "weakVerified" | "rejected";
      };
    }
  | {
      kind: "rejected";
      reason: string;
      bridgePlan?: { judgeReasoning?: string };
      sourceQuality?: {
        grade: "A" | "B" | "C" | "REJECT";
        issues: string[];
      };
    };

type ViralVariant = Extract<ViralRewriteResponse, { kind: "accepted" }>["variants"][number];

type GeneratePayload = {
  qualityReport?: {
    visualBeats?: {
      planned: number;
      resolved: number;
      fallbackCards: number;
      meaningfulVisualBeats?: number;
      genericCardCount?: number;
      brollQualityScore?: number;
      brollDistribution?: {
        totalDurationSec: number;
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
    creativeDiversity?: {
      profileSlot: number;
      creativeFingerprint?: string;
      creativeDiversityScore?: number;
      duplicateRisk?: {
        level: "low" | "medium" | "high";
        reasons: string[];
      };
      backgroundId?: string | null;
      layout?: string;
      characterPreset?: string;
      voiceVariation?: string;
      brollStyle?: string;
    };
    sopCompliance?: NonNullable<GenerateResponse["qualityReport"]>["sopCompliance"];
  };
  visualStyle?: {
    profileSlot: number;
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
  };
};

type RenderDonePayload = {
  fps?: number | null;
  warnings?: Array<{ code: string; message: string }>;
  postTextUrl?: string;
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

type WorkerPayloads = {
  source: { round?: number; resetQueue?: boolean };
  script: { entry: QueueEntryDto };
  prepare: {
    entry: QueueEntryDto;
    variant: ViralVariant;
    variantId: string;
    enableBroll?: boolean;
    retriedNoBroll?: boolean;
  };
  render: {
    entry: QueueEntryDto;
    variant: ViralVariant;
    variantId: string;
    generatePayload: GeneratePayload;
    retriedNoBroll?: boolean;
    repairRound?: number;
    parentVariantId?: string;
    repairPlan?: GrowthRepairPlan;
  };
  repair: {
    entry: QueueEntryDto;
    variant: ViralVariant;
    sourceVariantId: string;
    generatePayload: GeneratePayload;
    gateReport: TwelveLabsGateReport;
    round: number;
  };
  upload: {
    entry: QueueEntryDto;
    variant: ViralVariant;
    variantId: string;
    generatePayload: GeneratePayload;
    renderPayload: RenderDonePayload;
    repairRound?: number;
    parentVariantId?: string;
    repairPlan?: GrowthRepairPlan;
  };
};

const BASE_URL =
  process.env.PRODUCTION_WORKER_BASE_URL ?? process.env.AUTO_PRODUCE_BASE_URL ?? "http://127.0.0.1:3000";
const WORKER_ID = `worker-${process.pid}-${Math.random().toString(36).slice(2, 7)}`;
const POLL_MS = Number(process.env.PRODUCTION_WORKER_POLL_MS ?? 1200);
const HEARTBEAT_MS = Number(process.env.PRODUCTION_WORKER_HEARTBEAT_MS ?? 5000);
const SOURCE_LOW_WATER = Number(process.env.PRODUCTION_SOURCE_LOW_WATER ?? 24);
const SOURCE_REFILL_MS = Number(process.env.PRODUCTION_SOURCE_REFILL_MS ?? 120000);
const SOURCE_SCRIPT_REVISION = process.env.PRODUCTION_SCRIPT_REVISION ?? "v20260512c";
const SOURCE_MIN_SCORE = Number(process.env.PRODUCTION_SOURCE_MIN_SCORE ?? 58);
const SOURCE_SCAN_PROVIDERS = parseSourceScanProviders(process.env.PRODUCTION_SOURCE_SCAN_PROVIDERS);
const JSON_FETCH_TIMEOUT_MS = Number(process.env.PRODUCTION_JSON_FETCH_TIMEOUT_MS ?? 120 * 1000);
const SOURCE_SCAN_TIMEOUT_MS = Number(process.env.PRODUCTION_SOURCE_SCAN_TIMEOUT_MS ?? 180 * 1000);
const QUEUE_FETCH_TIMEOUT_MS = Number(process.env.PRODUCTION_QUEUE_FETCH_TIMEOUT_MS ?? 30 * 1000);
const GENERATE_SSE_TIMEOUT_MS = Number(process.env.PRODUCTION_GENERATE_SSE_TIMEOUT_MS ?? 8 * 60 * 1000);
const RENDER_SSE_TIMEOUT_MS = Number(process.env.PRODUCTION_RENDER_SSE_TIMEOUT_MS ?? 12 * 60 * 1000);
const CONCURRENCY: Record<ProductionStage, number> = {
  source: Number(process.env.PRODUCTION_SOURCE_WORKERS ?? 1),
  script: Number(process.env.PRODUCTION_SCRIPT_WORKERS ?? 1),
  prepare: Number(process.env.PRODUCTION_PREPARE_WORKERS ?? 1),
  render: Number(process.env.PRODUCTION_RENDER_WORKERS ?? 1),
  repair: Number(process.env.PRODUCTION_REPAIR_WORKERS ?? 1),
  upload: Number(process.env.PRODUCTION_UPLOAD_WORKERS ?? 1),
};

function parseSourceScanProviders(value: string | undefined): DiscoveryPlatform[] | undefined {
  if (!value?.trim()) {
    return undefined;
  }
  const allowed = new Set<DiscoveryPlatform>(["web", "instagram", "reddit", "x", "linkedin"]);
  const providers = value
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is DiscoveryPlatform => allowed.has(item as DiscoveryPlatform));
  return providers.length > 0 ? Array.from(new Set(providers)) : undefined;
}

function isTransientFetchFailure(message: string): boolean {
  return (
    /\b(fetch failed|econnreset|econnrefused|socket|network|terminated|aborted|sse stream ended|body timeout)\b/i.test(message) ||
    /esbuild/i.test(message) ||
    /module build failed/i.test(message) ||
    /service (was stopped|is no longer running)/i.test(message)
  );
}

let stopping = false;
const startedAt = new Date().toISOString();

function writeHeartbeat(): void {
  writeProductionWorkerHeartbeat({
    workerId: WORKER_ID,
    pid: process.pid,
    startedAt,
    updatedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    concurrency: CONCURRENCY,
  });
}

process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});

function joinUrl(path: string): string {
  return new URL(path, BASE_URL).toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSqliteBusyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(message);
}

async function recoverStalledRunningJobsWithRetry(): Promise<number> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      return recoverStalledRunningJobs();
    } catch (error) {
      lastError = error;
      if (!isSqliteBusyError(error) || attempt === 9) {
        throw error;
      }
      await sleep(350 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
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
    const parentSignal = init.signal;
    const abortFromParent = () => controller.abort(parentSignal?.reason);
    if (parentSignal?.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    }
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
      parentSignal?.removeEventListener("abort", abortFromParent);
      clearTimeout(timeout);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function jsonFetch<T>(
  path: string,
  init?: RequestInit,
  options?: { attempts?: number; timeoutMs?: number },
): Promise<T> {
  let response: Response;
  try {
    response = await fetchWithRetry(joinUrl(path), {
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
  const data = text ? JSON.parse(text) as T & { error?: string } : {} as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `HTTP ${response.status}`);
  }
  return data;
}

async function readSseUntilDone<T>(
  path: string,
  body: unknown,
  onProgress?: (progress: { progress?: number; stage?: string }) => void,
  options: { timeoutMs?: number; label?: string } = {},
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = options.timeoutMs;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const timeout = timeoutMs && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
        reader?.cancel("SSE timeout").catch(() => undefined);
      }, timeoutMs)
    : null;
  let response: Response;
  try {
    response = await fetchWithRetry(joinUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (timeout) clearTimeout(timeout);
    if (timedOut) {
      throw new Error(`${options.label ?? path} timed out after ${Math.round((timeoutMs ?? 0) / 1000)}s.`);
    }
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
    if (timeout) clearTimeout(timeout);
    throw new Error(error);
  }

  reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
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
        const payload = JSON.parse(dataLine) as T & { message?: string; progress?: number; stage?: string };
        if (event === "progress") {
          onProgress?.(payload);
        }
        if (event === "done") {
          return payload;
        }
        if (event === "error") {
          throw new Error(payload.message ?? "SSE route failed.");
        }
      }
    }
  } catch (error) {
    if (timedOut) {
      throw new Error(`${options.label ?? path} timed out after ${Math.round((timeoutMs ?? 0) / 1000)}s.`);
    }
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "item";
}

function autoVariantId(entry: QueueEntryDto, sourceVariantId: string): string {
  return `auto-${slug(entry.candidate.nativeId)}-${slug(sourceVariantId)}-${slug(SOURCE_SCRIPT_REVISION)}-1`;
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
): Extract<ViralRewriteResponse, { kind: "accepted" }> {
  const built = buildGrowthScript(entry, companyId);
  const gateIssues = growthNonAdGate(built.script, companyId);
  const readyToRender = gateIssues.length === 0;
  const variant: ViralVariant = {
    id: "growth-non-ad",
    script: built.script,
    title: built.title,
    caption: compactSourceText(entry, 220),
    keyword: built.keyword,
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
  };
}

function scriptModeForProductionMode(productionMode: "fast" | "quality" | "growth"): ScriptMode {
  return productionMode === "growth" ? "technical_explainer" : "soft_ad_short";
}

function materialRank(grade: QueueEntryDto["scores"]["materialGrade"]): number {
  if (grade === "A") return 4;
  if (grade === "B") return 3;
  if (grade === "C") return 1;
  if (grade === "D") return -2;
  return 0;
}

function isUsableSourceCandidate(
  entry: QueueEntryDto,
  companyId: CompanyId,
  productionMode: "fast" | "quality" | "growth",
): boolean {
  const status = entry.statusByCompany?.[companyId] ?? "new";
  if (
    status === "bridge-rejected" ||
    status === "rejected" ||
    status === "rendered" ||
    status === "published" ||
    status === "expired"
  ) {
    return false;
  }
  if (entry.scores.brandSafety === "blocked") {
    return false;
  }
  const alreadyReady = entry.renderedVideos?.[companyId]?.some(
    (video) => video.readyToPost === true && (video.publishScore ?? 0) >= 70,
  );
  if (alreadyReady) {
    return false;
  }
  const score = entry.scores.compositeScore[companyId] ?? 0;
  const material = materialRank(entry.scores.materialGrade);
  const text = `${entry.candidate.title ?? ""}\n${entry.candidate.text}`.toLowerCase();
  if (productionMode === "growth") {
    const growthRank = growthSourceRank(entry, companyId);
    return material >= 3 && score >= 25 && growthRank > 0 && growthCompanySourceFit(companyId, text);
  }
  const hasTechCareerAngle =
    /\b(software|developer|engineer|engineering|coding|code|leetcode|algorithm|interview|onsite|online assessment|oa|recruiter|resume|linkedin|faang|google|amazon|meta|microsoft|apple|openai|anthropic|nvidia|ai|startup|tech|cs\b|computer science|intern|internship|new grad|job search|hiring|layoff|offer|salary negotiation|vibecoding|glassdoor|hacker news)\b/i.test(text);
  const obviousNonTechCareer =
    /\b(airline pilot|registered nurse|rn|rpn|retail|warehouse|bartender|server|cook|real estate agent)\b/i.test(text) &&
    !/\b(software|developer|engineer|coding|tech|cs\b|computer science|ai|startup|interview)\b/i.test(text);
  if (!hasTechCareerAngle || obviousNonTechCareer || isInternalWorkplaceOnlyInterviewCoderSource(text, companyId)) {
    return false;
  }
  return score >= SOURCE_MIN_SCORE || (material >= 3 && score >= SOURCE_MIN_SCORE - 8);
}

function isInternalWorkplaceOnlyInterviewCoderSource(text: string, companyId: CompanyId): boolean {
  if (companyId !== "interviewcoder") {
    return false;
  }
  const directInterviewOrHiring =
    /\b(coding interview|technical interview|interview|onsite|phone screen|recruiter screen|online assessment|oa\b|leetcode|hackerrank|codesignal|coderpad|system design|job search|job hunt|job market|applications?|resume|recruiter|hiring|hiring manager|ghost job|ghosted|offer|visa|h1b|internship|new grad|entry level|layoff|laid off|salary|compensation|faang|big tech|linkedin|openai|anthropic|nvidia|google|meta|amazon|microsoft|apple|databricks|stripe|uber|tech hiring|hiring freeze|ai replacing)\b/i.test(text);
  if (directInterviewOrHiring) {
    return false;
  }
  const internalWorkplace =
    /\b(knowledge hoarding|hoard(?:ing)? knowledge|bus factor|tribal knowledge|silo(?:ed|s)?|job security|irreplaceable|team dependency|dependency on one person|manager|boss|coworker|colleague|workplace|office politics|performance review|standup|scrum|onboarding|sop|documentation|training|handoff|handover|off[- ]?clock|work[- ]?life balance|toxic workplace|promotion|promotion cycle|team lead|tech lead)\b/i.test(text);
  return internalWorkplace;
}

function growthSourceRank(entry: QueueEntryDto, companyId: CompanyId): number {
  const title = entry.candidate.title ?? "";
  const text = `${entry.candidate.title ?? ""}\n${entry.candidate.text}\n${entry.candidate.sourceContext?.query ?? ""}`;
  const lower = text.toLowerCase();
  let score = 0;
  if (entry.candidate.platform === "x") score += 55;
  if (entry.candidate.platform === "instagram") score += 50;
  if (entry.candidate.platform === "reddit") score += 35;
  if (entry.candidate.platform === "linkedin") score += 20;
  if (/\b(news|report|study|survey|trend|market|hiring|layoff|salary|compensation|rejected|rejecting|thousands|ai replacing|job market|freeze|ghost jobs?)\b/i.test(lower)) {
    score += 30;
  }
  if (/\b(filter:media|video|reel|clip|image|chart|graph|screenshot)\b/i.test(lower)) {
    score += 15;
  }
  if (companyId === "interviewcoder" && /\b(openai|anthropic|google|meta|amazon|microsoft|nvidia|faang|leetcode|coding interview|software engineer)\b/i.test(lower)) {
    score += 12;
  }
  if (companyId === "cluely" && /\b(meeting|zoom|teams|sales call|dating|first date|awkward|panic|froze|what to say)\b/i.test(lower)) {
    score += 12;
  }
  if (companyId === "dapital" && /\b(crypto|trading|market|whale|solana|base|binance|robinhood|copy trading|social trading|private markets?)\b/i.test(lower)) {
    score += 12;
  }
  if (/\b(guide|sample questions?|interview questions?|process|timeline|prep|practice|review|ultimate|best tools?|careers)\b/i.test(title)) {
    score -= 65;
  }
  if (/\b(discovery query:)\b/i.test(lower) && !/\b(news|market|report|trend|salary|hiring|layoff)\b/i.test(lower)) {
    score -= 15;
  }
  return score;
}

function rankSourceCandidate(
  left: QueueEntryDto,
  right: QueueEntryDto,
  companyId: CompanyId,
  productionMode: "fast" | "quality" | "growth",
): number {
  const leftStatus = left.statusByCompany?.[companyId] ?? "new";
  const rightStatus = right.statusByCompany?.[companyId] ?? "new";
  const statusRank = (status: string) => {
    if (status === "new") return 4;
    if (status === "generated") return 3;
    if (status === "bridge-rejected") return 2;
    if (status === "rejected") return 1;
    return 0;
  };
  return (
    (productionMode === "growth" ? growthSourceRank(right, companyId) - growthSourceRank(left, companyId) : 0) ||
    materialRank(right.scores.materialGrade) - materialRank(left.scores.materialGrade) ||
    (right.scores.compositeScore[companyId] ?? 0) - (left.scores.compositeScore[companyId] ?? 0) ||
    statusRank(rightStatus) - statusRank(leftStatus)
  );
}

async function enqueueScriptCandidatesFromQueue(
  task: ProductionTask<WorkerPayloads["source"]>,
  job: NonNullable<ReturnType<typeof getProductionJob>>,
): Promise<number> {
  const queue = await jsonFetch<{ entries: QueueEntryDto[] }>(
    `/api/discovery/queue?company=${job.companyId}&limit=200`,
    undefined,
    { attempts: 2, timeoutMs: QUEUE_FETCH_TIMEOUT_MS },
  );
  const latestJob = getProductionJob(task.jobId);
  if (!latestJob || latestJob.status !== "running") {
    completeTask(task.id, { stoppedBeforeEnqueue: true });
    return 0;
  }
  let enqueued = 0;
  const candidates = queue.entries
    .filter((entry) => isUsableSourceCandidate(entry, latestJob.companyId, latestJob.productionMode))
    .sort((left, right) => rankSourceCandidate(left, right, latestJob.companyId, latestJob.productionMode))
    .slice(0, 100);
  for (const entry of candidates) {
    if (enqueueTask({
      jobId: task.jobId,
      stage: "script",
      payload: { entry },
      uniqueKey: `${task.jobId}:script:${SOURCE_SCRIPT_REVISION}:${entry.candidate.id}`,
      maxAttempts: 6,
    })) {
      enqueued += 1;
    }
  }
  appendProductionEvent(task.jobId, {
    stage: "source",
    message: `Source worker enqueued ${enqueued}/${candidates.length} script candidates.`,
  });
  return enqueued;
}

function candidateToPost(entry: QueueEntryDto) {
  return {
    sourcePlatform: entry.candidate.platform,
    sourceUrl: entry.candidate.url,
    canonicalUrl: entry.candidate.url,
    authorName: entry.candidate.authorDisplayName ?? entry.candidate.authorHandle,
    authorHeadline: null,
    companyName: null,
    postText: [entry.candidate.title, entry.candidate.text].filter(Boolean).join("\n\n"),
    postDate: entry.candidate.postedAt,
    reactionCount: entry.candidate.metrics.likes ?? entry.candidate.metrics.upvotes ?? null,
    commentCount: entry.candidate.metrics.comments,
    shareCount: entry.candidate.metrics.shares ?? entry.candidate.metrics.reposts,
    media: [],
    raw: { candidateId: entry.candidate.id, productionWorker: true },
  };
}

function pickBestVariant(rewrite: Extract<ViralRewriteResponse, { kind: "accepted" }>): ViralVariant | null {
  const ready = rewrite.variants.filter(
    (variant) =>
      variant.readyToRender === true &&
      variant.scriptQualityReport?.readyToRender === true &&
      variant.viralCandidate === true,
  );
  if (ready.length === 0) return null;
  return [...ready].sort(
    (left, right) =>
      Number(right.viralCandidate === true) - Number(left.viralCandidate === true) ||
      (right.firstThreeSecondsScore ?? right.scriptQualityReport?.firstThreeSecondsScore ?? 0) -
        (left.firstThreeSecondsScore ?? left.scriptQualityReport?.firstThreeSecondsScore ?? 0) ||
      (right.socialResponseScore ?? right.scriptQualityReport?.socialResponseScore ?? 0) -
        (left.socialResponseScore ?? left.scriptQualityReport?.socialResponseScore ?? 0) ||
      (right.viralPotentialScore ?? right.scriptQualityReport?.viralPotentialScore ?? 0) -
        (left.viralPotentialScore ?? left.scriptQualityReport?.viralPotentialScore ?? 0) ||
      (right.scriptQualityReport?.score ?? 0) - (left.scriptQualityReport?.score ?? 0),
  )[0];
}

function summarizeVariantIssues(rewrite: Extract<ViralRewriteResponse, { kind: "accepted" }>): string {
  const issues = rewrite.variants.flatMap((variant) => variant.scriptQualityReport?.issues ?? []);
  const counts = new Map<string, number>();
  for (const issue of issues) {
    counts.set(issue, (counts.get(issue) ?? 0) + 1);
  }
  const summary = [...counts.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 4)
    .map(([issue, count]) => (count > 1 ? `${issue} x${count}` : issue));
  return summary.length ? summary.join("; ") : "variants were below viral quality threshold";
}

function brollQualityGate(generatePayload: GeneratePayload): string[] {
  const visualBeats = generatePayload.qualityReport?.visualBeats;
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

function classifyRenderFailure(message: string): {
  recoverable: boolean;
  reason: string;
} {
  const normalized = message.toLowerCase();
  if (/no props found|enoent: no such file or directory.*props/i.test(message)) {
    return { recoverable: true, reason: "props-missing" };
  }
  if (
    /enoent: no such file or directory/i.test(message) ||
    normalized.includes("failed to fetch") ||
    normalized.includes("could not load") ||
    normalized.includes("media loading failed") ||
    normalized.includes("timeout") ||
    normalized.includes("terminated") ||
    normalized.includes("aborted") ||
    normalized.includes("sse stream ended") ||
    normalized.includes("background")
  ) {
    return { recoverable: true, reason: "asset-or-background" };
  }
  return { recoverable: false, reason: "unrecoverable-render" };
}

function qualityNotes(generatePayload: GeneratePayload, renderPayload: RenderDonePayload, variant: ViralVariant): string[] {
  const visualBeats = generatePayload.qualityReport?.visualBeats;
  const captionCoverage = generatePayload.qualityReport?.captionCoverage;
  const duplicateRisk = generatePayload.visualStyle?.duplicateRisk ?? generatePayload.qualityReport?.creativeDiversity?.duplicateRisk;
  const blockingBrollStyleWarnings = visualBeats?.brollStyleWarnings?.filter(isBlockingBrollStyleWarning) ?? [];
  const targetVisualBeats = visualBeats
    ? Math.max(4, Math.min(9, Math.ceil((visualBeats.brollDistribution?.totalDurationSec ?? 55) / 9)))
    : 0;
  return [
    ...brollQualityGate(generatePayload),
    visualBeats && (visualBeats.meaningfulVisualBeats ?? visualBeats.resolved) < targetVisualBeats
      ? `Quality meaningful visual warning: ${visualBeats.meaningfulVisualBeats ?? visualBeats.resolved}/${targetVisualBeats} meaningful`
      : "",
    visualBeats && (visualBeats.genericCardCount ?? 0) > 0
      ? `Generic B-roll card warning: ${visualBeats.genericCardCount} weak cards`
      : "",
    visualBeats && (visualBeats.brollQualityScore ?? 100) < 75
      ? `B-roll quality warning: score ${visualBeats.brollQualityScore}`
      : "",
    blockingBrollStyleWarnings.length
      ? `B-roll style warning: ${blockingBrollStyleWarnings.slice(0, 2).join(" ")}`
      : "",
    visualBeats && (visualBeats.openingVisualScore ?? 100) < 65
      ? `Opening visual warning: score ${visualBeats.openingVisualScore}${visualBeats.openingVisualWarnings?.length ? ` (${visualBeats.openingVisualWarnings.slice(0, 2).join(" ")})` : ""}`
      : "",
    visualBeats && (visualBeats.visualDiversityScore ?? 100) < 50
      ? `Visual diversity warning: score ${visualBeats.visualDiversityScore}${visualBeats.visualDiversityWarnings?.length ? ` (${visualBeats.visualDiversityWarnings.slice(0, 2).join(" ")})` : ""}`
      : "",
    isBlockingRenderFrameQa(renderPayload.renderFrameQa)
      ? `Render frame QA warning: score ${renderPayload.renderFrameQa?.qaScore ?? "unknown"}${renderPayload.renderFrameQa?.issues.length ? ` (${renderPayload.renderFrameQa.issues.slice(0, 2).join(" ")})` : ""}`
      : "",
    neuralViralityQualityNote(renderPayload.neuralVirality),
    captionCoverage && (captionCoverage.coveragePercent < 99 || captionCoverage.emptyCaptionSegments > 0)
      ? `Caption coverage warning: ${captionCoverage.coveragePercent}% coverage, ${captionCoverage.gapFrames} gap frames`
      : "",
    duplicateRisk?.level === "high"
      ? `Creative duplicate risk: ${duplicateRisk.reasons.slice(0, 2).join("; ")}`
      : "",
    (variant.firstThreeSecondsScore ?? variant.scriptQualityReport?.firstThreeSecondsScore ?? 100) < 65
      ? `First 3 seconds warning: ${variant.firstThreeSecondsScore ?? variant.scriptQualityReport?.firstThreeSecondsScore}`
      : "",
    (variant.socialResponseScore ?? variant.scriptQualityReport?.socialResponseScore ?? 100) < 55
      ? `Social response warning: ${variant.socialResponseScore ?? variant.scriptQualityReport?.socialResponseScore}`
      : "",
    (renderPayload.warnings?.length ?? 0) > 0
      ? renderPayload.warnings?.map((warning) => warning.message).join(" ")
      : "",
    variant.viralCandidate !== true
      ? `Viral candidate gate: score ${variant.viralPotentialScore ?? variant.scriptQualityReport?.viralPotentialScore ?? "unknown"}`
      : "",
  ].filter(Boolean) as string[];
}

async function handleSource(task: ProductionTask<WorkerPayloads["source"]>): Promise<void> {
  const job = getProductionJob(task.jobId);
  if (!job || job.status !== "running") {
    completeTask(task.id);
    return;
  }
  if (activeBacklogCount(task.jobId) > SOURCE_LOW_WATER) {
    enqueueTask({
      jobId: task.jobId,
      stage: "source",
      payload: { round: (task.payload.round ?? 1) + 1, resetQueue: false },
      uniqueKey: `${task.jobId}:source:${(task.payload.round ?? 1) + 1}`,
      runAfter: new Date(Date.now() + SOURCE_REFILL_MS).toISOString(),
      maxAttempts: 50,
    });
    completeTask(task.id, { skippedScan: "backlog above low water" });
    return;
  }

  appendProductionEvent(task.jobId, {
    stage: "source",
    message: task.payload.resetQueue
      ? "Source worker scanning fresh candidates"
      : "Source worker refilling candidate pool",
  });
  if (task.payload.resetQueue !== true) {
    const enqueuedFromExistingQueue = await enqueueScriptCandidatesFromQueue(task, job);
    if (enqueuedFromExistingQueue > 0) {
      enqueueTask({
        jobId: task.jobId,
        stage: "source",
        payload: { round: (task.payload.round ?? 1) + 1, resetQueue: false },
        uniqueKey: `${task.jobId}:source:${(task.payload.round ?? 1) + 1}`,
        runAfter: new Date(Date.now() + SOURCE_REFILL_MS).toISOString(),
        maxAttempts: 50,
      });
      completeTask(task.id, { enqueued: enqueuedFromExistingQueue, scanSkipped: "used existing queue" });
      return;
    }
  }
  await jsonFetch("/api/discovery/scan", {
    method: "POST",
    body: JSON.stringify({
      companyId: job.companyId,
      providers: SOURCE_SCAN_PROVIDERS?.join(","),
      resetQueue: task.payload.resetQueue === true,
    }),
  }, { attempts: 1, timeoutMs: SOURCE_SCAN_TIMEOUT_MS });
  const latestJob = getProductionJob(task.jobId);
  if (!latestJob || latestJob.status !== "running") {
    completeTask(task.id, { stoppedAfterScan: true });
    return;
  }
  const enqueued = await enqueueScriptCandidatesFromQueue(task, job);
  enqueueTask({
    jobId: task.jobId,
    stage: "source",
    payload: { round: (task.payload.round ?? 1) + 1, resetQueue: false },
    uniqueKey: `${task.jobId}:source:${(task.payload.round ?? 1) + 1}`,
    runAfter: new Date(Date.now() + SOURCE_REFILL_MS).toISOString(),
    maxAttempts: 50,
  });
  completeTask(task.id, { enqueued });
}

async function handleScript(task: ProductionTask<WorkerPayloads["script"]>): Promise<void> {
  const job = getProductionJob(task.jobId);
  const entry = task.payload.entry;
  if (!job || job.status !== "running") {
    completeTask(task.id);
    return;
  }
  appendProductionEvent(task.jobId, {
    stage: "script",
    candidateId: entry.candidate.id,
    title: entry.candidate.title,
    message: `Generating script: ${entry.candidate.title ?? entry.candidate.id}`,
  });
  const rewrite = job.productionMode === "growth"
    ? buildGrowthRewrite(entry, job.companyId)
    : await jsonFetch<ViralRewriteResponse>("/api/social/transform", {
        method: "POST",
        body: JSON.stringify({
          companyId: job.companyId,
          post: candidateToPost(entry),
          candidateId: entry.candidate.id,
          source: "discovery",
          mode: "full",
          intensity: "aggressive",
          scriptMode: "soft_ad_short",
          allowWeakBridge: job.productionMode === "fast",
        }),
      });
  const latestJob = getProductionJob(task.jobId);
  if (!latestJob || latestJob.status !== "running") {
    completeTask(task.id, { stoppedAfterScript: true });
    return;
  }
  if (rewrite.kind === "rejected") {
    const reason =
      rewrite.sourceQuality?.issues?.length
        ? `Source quality ${rewrite.sourceQuality.grade}: ${rewrite.sourceQuality.issues.join("; ")}`
        : rewrite.bridgePlan?.judgeReasoning || rewrite.reason;
    appendProductionEvent(task.jobId, {
      stage: "skip",
      candidateId: entry.candidate.id,
      title: entry.candidate.title,
      message: reason,
    });
    skipTask(task.id, reason);
    return;
  }
  const variant = pickBestVariant(rewrite);
  if (!variant) {
    const reason = `No ready-to-render script passed quality gate: ${summarizeVariantIssues(rewrite)}`;
    appendProductionEvent(task.jobId, {
      stage: "skip",
      candidateId: entry.candidate.id,
      title: entry.candidate.title,
      message: reason,
    });
    skipTask(task.id, reason);
    return;
  }
  const variantId = autoVariantId(entry, variant.id);
  enqueueTask({
    jobId: task.jobId,
    stage: "prepare",
    payload: { entry, variant, variantId, enableBroll: job.productionMode === "quality" || job.productionMode === "growth" },
    uniqueKey: `${task.jobId}:prepare:${variantId}`,
    maxAttempts: 8,
  });
  completeTask(task.id, { variantId, variant });
}

async function handlePrepare(
  task: ProductionTask<WorkerPayloads["prepare"]>,
  workerId: string,
): Promise<void> {
  const { entry, variant, variantId } = task.payload;
  const job = getProductionJob(task.jobId);
  if (!job || job.status !== "running") {
    completeTask(task.id);
    return;
  }
  const enableBroll =
    (job.productionMode === "quality" || job.productionMode === "growth") &&
    task.payload.enableBroll !== false;
  appendProductionEvent(task.jobId, {
    stage: "prepare",
    candidateId: entry.candidate.id,
    title: entry.candidate.title,
    message: `${enableBroll ? "Preparing TTS/B-roll/props" : "Preparing fast no-B-roll props"}: ${variantId}`,
  });
  const heartbeat = setInterval(() => heartbeatTask(task.id, workerId), 60_000);
  try {
    const generatePayload = await readSseUntilDone<GeneratePayload>("/api/generate", {
      companyId: job.companyId,
      script: variant.script,
      sourceUrl: entry.candidate.url,
      postText: [entry.candidate.title, entry.candidate.text].filter(Boolean).join("\n\n"),
      variantId,
      enableBroll,
      sourcePlatform: entry.candidate.platform,
      creativeMode: "diverse",
      scriptMode: scriptModeForProductionMode(job.productionMode),
      brollMode: undefined,
    }, undefined, {
      timeoutMs: GENERATE_SSE_TIMEOUT_MS,
      label: `prepare ${variantId}`,
    });
    const latestJob = getProductionJob(task.jobId);
    if (!latestJob || latestJob.status !== "running") {
      completeTask(task.id, { stoppedAfterGenerate: true, variantId });
      return;
    }
    const brollIssues = enableBroll ? brollQualityGate(generatePayload) : [];
    if (job.productionMode === "quality" && brollIssues.length > 0) {
      const message = `Quality B-roll gate failed for ${variantId}: ${brollIssues.slice(0, 3).join(" ")}`;
      appendProductionEvent(task.jobId, {
        stage: "skip",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        message,
      });
      skipTask(task.id, message);
      return;
    }
    enqueueTask({
      jobId: task.jobId,
      stage: "render",
      payload: {
        entry,
        variant,
        variantId,
        generatePayload,
        retriedNoBroll: task.payload.retriedNoBroll === true,
      },
      uniqueKey: `${task.jobId}:render:${variantId}:${task.payload.retriedNoBroll ? "nobroll" : "main"}`,
      maxAttempts: 12,
    });
    completeTask(task.id, { variantId });
  } finally {
    clearInterval(heartbeat);
  }
}

async function handleRender(task: ProductionTask<WorkerPayloads["render"]>): Promise<void> {
  const { entry, variant, variantId, generatePayload, repairRound, parentVariantId, repairPlan } = task.payload;
  const job = getProductionJob(task.jobId);
  if (!job || job.status !== "running") {
    completeTask(task.id);
    return;
  }
  appendProductionEvent(task.jobId, {
    stage: "render",
    candidateId: entry.candidate.id,
    title: entry.candidate.title,
    message: `Rendering ${variantId}`,
  });
  const heartbeat = setInterval(() => heartbeatTask(task.id, WORKER_ID), 60_000);
  try {
    let lastRenderProgressPercent = -1;
    const renderPayload = await readSseUntilDone<RenderDonePayload>(
      "/api/render",
      {
        companyId: job.companyId,
        variantId,
        quality: job.renderQuality ?? (job.productionMode === "quality" ? "final" : "draft"),
        title: variant.title,
        keyword: variant.keyword,
        script: variant.script,
        caption: variant.caption,
        dmTemplate: variant.dmTemplate,
        sourceUrl: entry.candidate.url,
      },
      (progress) => {
        if (typeof progress.progress === "number" && progress.progress > 0) {
          const progressPercent = Math.round(progress.progress * 100);
          if (
            progressPercent < 100 &&
            progressPercent < lastRenderProgressPercent + 3
          ) {
            return;
          }
          lastRenderProgressPercent = progressPercent;
          appendProductionEvent(task.jobId, {
            stage: "render",
            candidateId: entry.candidate.id,
            title: entry.candidate.title,
            progress: progress.progress,
            message: `Render ${variantId}: ${progressPercent}%`,
          });
        }
      },
      {
        timeoutMs: RENDER_SSE_TIMEOUT_MS,
        label: `render ${variantId}`,
      },
    );
    const latestJob = getProductionJob(task.jobId);
    if (!latestJob || latestJob.status !== "running") {
      completeTask(task.id, { stoppedAfterRender: true, variantId });
      return;
    }
    enqueueTask({
      jobId: task.jobId,
      stage: "upload",
      payload: {
        entry,
        variant,
        variantId,
        generatePayload,
        renderPayload,
        repairRound,
        parentVariantId,
        repairPlan,
      },
      uniqueKey: `${task.jobId}:upload:${variantId}`,
      maxAttempts: 2,
    });
    completeTask(task.id, { variantId, renderPayload });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const classification = classifyRenderFailure(message);
    if (isTransientFetchFailure(message)) {
      throw error;
    }
    if (classification.recoverable && !task.payload.retriedNoBroll) {
      const retryKeepsBroll = true;
      appendProductionEvent(task.jobId, {
        stage: "retrying",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        message: retryKeepsBroll
          ? `${variantId} render failed with ${classification.reason}. Re-preparing with fresh B-roll.`
          : `${variantId} render failed with ${classification.reason}. Re-preparing without B-roll.`,
      });
      enqueueTask({
        jobId: task.jobId,
        stage: "prepare",
        payload: {
          entry,
          variant,
          variantId: `${variantId}-retry`,
          enableBroll: retryKeepsBroll,
          retriedNoBroll: true,
        },
        uniqueKey: `${task.jobId}:prepare:${variantId}:retry`,
        maxAttempts: 3,
      });
      completeTask(task.id, { retryQueued: true, reason: classification.reason });
      return;
    }
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}

function isMissingDiscoveryCandidateError(error: unknown, candidateId: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return new RegExp(`Candidate\\s+${candidateId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+was not found`, "i").test(message);
}

function isNonBlockingDiscoveryDecisionError(error: unknown, candidateId: string): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    isMissingDiscoveryCandidateError(error, candidateId) ||
    /discovery scan already in progress|discovery lock stayed busy|lock stayed busy/i.test(message)
  );
}

async function patchRenderedDecision(params: {
  jobId: string;
  job: NonNullable<ReturnType<typeof getProductionJob>>;
  entry: QueueEntryDto;
  variant: ViralVariant;
  variantId: string;
  generatePayload: GeneratePayload;
  renderPayload: RenderDonePayload;
  readyToPost: boolean;
  publishScore: number;
  publishNotes: string[];
  growthQa?: GrowthProductionQaDecision | null;
  driveMetadata?: Record<string, unknown>;
  publishingQueuedStatus: "not_applicable" | "requested" | "failed";
}): Promise<boolean> {
  try {
    await jsonFetch("/api/discovery/decision", {
      method: "PATCH",
      body: JSON.stringify({
        candidateId: params.entry.candidate.id,
        companyId: params.job.companyId,
        decision: "rendered",
        renderedVariantId: params.variantId,
        renderedTitle: params.variant.title,
        renderedCaption: params.variant.caption,
        renderedDmTemplate: params.variant.dmTemplate,
        publishScore: params.publishScore,
        readyToPost: params.readyToPost,
        publishNotes: params.publishNotes,
        growthQa: params.growthQa
          ? {
              status: params.growthQa.status,
              readyToPost: params.growthQa.readyToPost,
              publishScore: params.growthQa.publishScore,
              issues: params.growthQa.issues,
              repairActions: params.growthQa.repairActions,
            }
          : undefined,
        renderFps: params.renderPayload.fps ?? null,
        renderWarnings: params.renderPayload.warnings ?? [],
        posterUrl: params.renderPayload.posterUrl,
        renderFrameQa: params.renderPayload.renderFrameQa,
        neuralVirality: params.renderPayload.neuralVirality,
        keyword: params.renderPayload.keyword ?? params.variant.keyword,
        scriptScore: params.variant.scriptQualityReport?.score,
        scriptIssues: params.variant.scriptQualityReport?.issues,
        firstThreeSecondsScore: params.variant.firstThreeSecondsScore ?? params.variant.scriptQualityReport?.firstThreeSecondsScore,
        socialResponseScore: params.variant.socialResponseScore ?? params.variant.scriptQualityReport?.socialResponseScore,
        viralPotentialScore: params.variant.viralPotentialScore ?? params.variant.scriptQualityReport?.viralPotentialScore,
        viralCandidate: params.variant.viralCandidate,
        visualBeats: params.generatePayload.qualityReport?.visualBeats,
        captionCoverage: params.generatePayload.qualityReport?.captionCoverage,
        sopCompliance: params.generatePayload.qualityReport?.sopCompliance,
        profileSlot: params.generatePayload.visualStyle?.profileSlot ?? params.generatePayload.qualityReport?.creativeDiversity?.profileSlot,
        backgroundId: params.generatePayload.visualStyle?.backgroundId ?? params.generatePayload.qualityReport?.creativeDiversity?.backgroundId,
        creativeFingerprint: params.generatePayload.visualStyle?.creativeFingerprint ?? params.generatePayload.qualityReport?.creativeDiversity?.creativeFingerprint,
        creativeDiversityScore: params.generatePayload.visualStyle?.creativeDiversityScore ?? params.generatePayload.qualityReport?.creativeDiversity?.creativeDiversityScore,
        duplicateRisk: params.generatePayload.visualStyle?.duplicateRisk ?? params.generatePayload.qualityReport?.creativeDiversity?.duplicateRisk,
        captionPreset: params.generatePayload.visualStyle?.captionPreset ?? params.generatePayload.qualityReport?.creativeDiversity?.layout,
        characterPreset: params.generatePayload.visualStyle?.characterPreset ?? params.generatePayload.qualityReport?.creativeDiversity?.characterPreset,
        voiceVariation: params.generatePayload.visualStyle?.voiceVariation ?? params.generatePayload.qualityReport?.creativeDiversity?.voiceVariation,
        brollStyle: params.generatePayload.visualStyle?.brollStyle ?? params.generatePayload.qualityReport?.creativeDiversity?.brollStyle,
        publishingQueuedStatus: params.publishingQueuedStatus,
        ...(params.driveMetadata ?? {}),
      }),
    });
    return true;
  } catch (error) {
    if (!isNonBlockingDiscoveryDecisionError(error, params.entry.candidate.id)) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    appendProductionEvent(params.jobId, {
      stage: "upload",
      candidateId: params.entry.candidate.id,
      title: params.entry.candidate.title,
      message: `${params.variantId} rendered, but discovery queue metadata was skipped: ${message}`,
    });
    return false;
  }
}

async function handleRepair(task: ProductionTask<WorkerPayloads["repair"]>): Promise<void> {
  const { entry, variant, sourceVariantId, generatePayload, gateReport, round } = task.payload;
  const job = getProductionJob(task.jobId);
  if (!job || job.status !== "running") {
    completeTask(task.id);
    return;
  }
  if (round < 1 || round > 2) {
    skipTask(task.id, `Repair round ${round} is outside the allowed 1-2 range.`);
    return;
  }
  const rootVariantId = sourceVariantId.replace(/-repair\d+$/i, "");
  const repairVariantId = `${rootVariantId}-repair${round}`;
  appendProductionEvent(task.jobId, {
    stage: "repair",
    candidateId: entry.candidate.id,
    title: entry.candidate.title,
    message: `Planning targeted QA repair ${round}/2 for ${sourceVariantId}.`,
  });
  const sourceProps = JSON.parse(
    await readFile(getGeneratedPropsPath(job.companyId, sourceVariantId), "utf8"),
  ) as MainCompositionInputProps;
  const repaired = await repairGrowthRenderProps({
    props: sourceProps,
    report: gateReport,
    sourceVariantId,
    repairVariantId,
    round,
  });
  const latestJob = getProductionJob(task.jobId);
  if (!latestJob || latestJob.status !== "running") {
    completeTask(task.id, { stoppedAfterRepairPlanning: true, plan: repaired.plan });
    return;
  }
  if (repaired.applied === 0) {
    const artifact = getRenderArtifact(`production:${task.jobId}:${sourceVariantId}`);
    if (artifact) {
      upsertRenderArtifact({
        ...artifact,
        qaStatus: "manual_review",
        readyToPost: false,
        metadata: { ...artifact.metadata, repairPlan: repaired.plan, repairStopReason: "no_safe_auto_patch" },
      });
    }
    appendProductionEvent(task.jobId, {
      stage: "repair",
      candidateId: entry.candidate.id,
      title: entry.candidate.title,
      message: `${sourceVariantId} has no safe automatic props-only repair; sent to manual review.`,
    });
    completeTask(task.id, { repairQueued: false, manualReview: true, plan: repaired.plan });
    return;
  }
  await writeGeneratedJsonAtomically(
    getGeneratedPropsPath(job.companyId, repairVariantId),
    repaired.props,
  );
  await writeGeneratedJsonAtomically(
    getGeneratedRenderPath(job.companyId, repairVariantId).replace(/\.mp4$/i, ".repair-plan.json"),
    repaired.plan,
  );
  enqueueTask({
    jobId: task.jobId,
    stage: "render",
    payload: {
      entry,
      variant,
      variantId: repairVariantId,
      generatePayload,
      repairRound: round,
      parentVariantId: sourceVariantId,
      repairPlan: repaired.plan,
    },
    uniqueKey: `${task.jobId}:render:${repairVariantId}`,
    maxAttempts: 8,
  });
  appendProductionEvent(task.jobId, {
    stage: "repair",
    candidateId: entry.candidate.id,
    title: entry.candidate.title,
    message: `${repairVariantId} queued with ${repaired.applied} targeted props patch(es); script and TTS preserved.`,
  });
  completeTask(task.id, { repairQueued: true, repairVariantId, plan: repaired.plan });
}

async function handleUpload(task: ProductionTask<WorkerPayloads["upload"]>): Promise<void> {
  const {
    entry,
    variant,
    variantId,
    generatePayload,
    renderPayload,
    repairRound = 0,
    parentVariantId,
    repairPlan,
  } = task.payload;
  const job = getProductionJob(task.jobId);
  if (!job || job.status !== "running") {
    completeTask(task.id);
    return;
  }
  const renderQuality = job.renderQuality ?? (job.productionMode === "quality" ? "final" : "draft");
  const renderPath = getGeneratedRenderPath(job.companyId, variantId);
  const artifactId = `production:${task.jobId}:${variantId}`;
  upsertRenderArtifact({
    id: artifactId,
    variantId,
    companyId: job.companyId,
    pipeline: "production",
    role: variantId.includes("-repair") ? "repair" : "render",
    sourceId: entry.candidate.id,
    parentArtifactId: parentVariantId ? `production:${task.jobId}:${parentVariantId}` : undefined,
    batchId: task.jobId,
    groupId: task.jobId,
    title: variant.title,
    filePath: renderPath,
    href: `/api/render/file?companyId=${job.companyId}&variantId=${encodeURIComponent(variantId)}`,
    qaStatus: renderQuality === "final" ? "gate_running" : "unscored",
    readyToPost: false,
    repairRound,
    metadata: {
      candidateId: entry.candidate.id,
      sourceUrl: entry.candidate.url,
      productionMode: job.productionMode,
      renderQuality,
      repairPlan,
    },
  });
  const gateNotes = job.productionMode === "quality" ? qualityNotes(generatePayload, renderPayload, variant) : [];
  const sopNotes = formatSopComplianceNotes(generatePayload.qualityReport?.sopCompliance);
  // Same semantics as autoProduceClient: observe mode annotates and waits at
  // most 90s for ad/quality runs. Growth final runs wait for the verdict
  // because readyToPost requires a completed non-ad semantic gate.
  const twelveLabsGateConfig = resolveTwelveLabsGateConfig();
  let twelveLabsGate: TwelveLabsGateReport | null = null;
  if (renderQuality === "final") {
    const gatePromise = runTwelveLabsFinalGate({
      companyId: job.companyId,
      variantId,
      scope: "production",
    }).catch(() => null);
    twelveLabsGate =
      twelveLabsGateConfig.mode === "enforce" || job.productionMode === "growth"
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
  const publishGate = evaluatePublishGate(twelveLabsGate);
  const growthQa = job.productionMode === "growth"
    ? evaluateGrowthProductionQa({
        companyId: job.companyId,
        renderQuality,
        variant,
        generatePayload,
        renderPayload,
        twelveLabsGate,
      })
    : null;
  const publishNotes = [
    ...gateNotes,
    ...sopNotes,
    ...twelveLabsEval.notes,
    ...publishGate.reasons,
    ...(growthQa?.notes ?? []),
  ];
  const resolvedKeyword = renderPayload.keyword ?? variant.keyword;
  const additionalReadyCondition = job.productionMode === "growth"
    ? growthQa?.status === "pass" && growthQa.readyToPost === true && variant.viralCandidate === true
    : renderQuality === "final" && gateNotes.length === 0 && variant.viralCandidate === true;
  const readyToPost =
    renderQuality === "final" && publishGate.readyToPost && additionalReadyCondition;
  const gatedArtifact = recordArtifactGate({
    artifactId,
    report: twelveLabsGate,
    additionalReadyCondition,
    additionalFailureStatus: growthQa?.status === "repair" ? "repair" : "manual_review",
    metadata: {
      growthQaStatus: growthQa?.status,
      publishNotes,
      viralCandidate: variant.viralCandidate === true,
    },
  });
  if (readyToPost && parentVariantId) {
    markArtifactSuperseded(`production:${task.jobId}:${parentVariantId}`, artifactId);
  }
  const shouldCountProduced = renderQuality === "draft" || readyToPost;
  const publishScore = readyToPost
    ? (growthQa?.publishScore ?? publishGate.score ?? 90)
    : (growthQa?.publishScore ?? publishGate.score ?? Math.max(35, 72 - gateNotes.length * 5 - (variant.viralCandidate === true ? 0 : 10)));
  if (!shouldCountProduced) {
    let repairSourceVariantId = variantId;
    if (parentVariantId) {
      const parentArtifactId = `production:${task.jobId}:${parentVariantId}`;
      const parentArtifact = getRenderArtifact(parentArtifactId);
      if (
        parentArtifact &&
        (gatedArtifact.gateScore ?? -1) <= (parentArtifact.gateScore ?? -1)
      ) {
        markArtifactSuperseded(artifactId, parentArtifactId);
        repairSourceVariantId = parentVariantId;
        appendProductionEvent(task.jobId, {
          stage: "repair",
          candidateId: entry.candidate.id,
          title: entry.candidate.title,
          message: `${variantId} did not improve the gate score; rolled back to ${parentVariantId}.`,
        });
      }
    }
    const repairableIssues = twelveLabsGate?.status === "completed"
      ? twelveLabsGate.issues.filter((issue) =>
          issue.type === "broll_mismatch" ||
          issue.type === "generic_visual" ||
          issue.type === "hook_weak" ||
          issue.type === "caption_unreadable" ||
          issue.type === "caption_blocking" ||
          issue.suggestedAction === "replace_broll" ||
          issue.suggestedAction === "adjust_captions",
        )
      : [];
    const nextRepairRound = repairRound + 1;
    const canAutoRepair =
      job.productionMode === "growth" &&
      renderQuality === "final" &&
      Boolean(twelveLabsGate && twelveLabsGate.status === "completed") &&
      repairableIssues.length > 0 &&
      nextRepairRound <= 2;
    await patchRenderedDecision({
      jobId: task.jobId,
      job,
      entry,
      variant,
      variantId,
      generatePayload,
      renderPayload,
      readyToPost: false,
      publishScore,
      publishNotes,
      growthQa,
      publishingQueuedStatus: "not_applicable",
    });
    if (canAutoRepair && twelveLabsGate) {
      enqueueTask({
        jobId: task.jobId,
        stage: "repair",
        payload: {
          entry,
          variant,
          sourceVariantId: repairSourceVariantId,
          generatePayload,
          gateReport: twelveLabsGate,
          round: nextRepairRound,
        },
        uniqueKey: `${task.jobId}:repair:${variantId}:round${nextRepairRound}`,
        maxAttempts: 2,
      });
      appendProductionEvent(task.jobId, {
        stage: "repair",
        candidateId: entry.candidate.id,
        title: entry.candidate.title,
        message: `${variantId} queued for targeted repair ${nextRepairRound}/2 (${repairableIssues.length} repairable issue(s)).`,
      });
      completeTask(task.id, {
        readyToPost: false,
        repairQueued: true,
        repairRound: nextRepairRound,
        notes: publishNotes,
      });
      return;
    }
    if (repairRound >= 2 || repairableIssues.length === 0) {
      const currentArtifact = getRenderArtifact(artifactId);
      if (currentArtifact && currentArtifact.qaStatus !== "superseded") {
        upsertRenderArtifact({
          ...currentArtifact,
          qaStatus: "manual_review",
          readyToPost: false,
          metadata: {
            ...currentArtifact.metadata,
            repairStopReason: repairRound >= 2 ? "max_rounds_reached" : "no_safe_auto_patch",
          },
        });
      }
    }
    appendProductionEvent(task.jobId, {
      stage: "skip",
      candidateId: entry.candidate.id,
      title: entry.candidate.title,
      message: `${variantId} failed production quality gate and was not counted: ${publishNotes.slice(0, 3).join(" ")}`,
    });
    completeTask(task.id, {
      readyToPost: false,
      qualityRejected: true,
      notes: publishNotes,
      growthQa: growthQa
        ? { status: growthQa.status, repairActions: growthQa.repairActions }
        : undefined,
    });
    return;
  }

  await patchRenderedDecision({
    jobId: task.jobId,
    job,
    entry,
    variant,
    variantId,
    generatePayload,
    renderPayload,
    readyToPost,
    publishScore,
    publishNotes,
    growthQa,
    publishingQueuedStatus: "not_applicable",
  });

  let driveMetadata: Record<string, unknown> = {};
  let publishingQueuedStatus: "not_applicable" | "requested" | "failed" = "not_applicable";
  try {
    const driveResult = await jsonFetch<{
      upload?: {
        status: "disabled" | "uploaded" | "failed";
        driveFileId?: string;
        driveWebViewLink?: string;
        driveFolderId?: string;
        driveUploadedAt?: string;
        reason?: string;
      };
    }>("/api/drive/upload", {
      method: "POST",
      body: JSON.stringify({
        companyId: job.companyId,
        variantId,
        candidateId: entry.candidate.id,
        sourceUrl: entry.candidate.url,
        title: variant.title,
        keyword: resolvedKeyword,
        caption: variant.caption,
        dmTemplate: variant.dmTemplate,
      }),
    });
    const upload = driveResult.upload;
    if (upload?.status === "uploaded") {
      driveMetadata = {
        driveUploadStatus: "uploaded",
        driveFileId: upload.driveFileId,
        driveWebViewLink: upload.driveWebViewLink,
        driveFolderId: upload.driveFolderId,
        driveUploadedAt: upload.driveUploadedAt,
      };
      if (readyToPost) {
        await jsonFetch("/api/publishing/iphone", {
          method: "POST",
          body: JSON.stringify({ action: "enqueue", companyId: job.companyId, limit: 15 }),
        });
        publishingQueuedStatus = "requested";
      }
    } else {
      driveMetadata = {
        driveUploadStatus: upload?.status ?? "failed",
        driveUploadError: upload?.reason ?? "Drive upload did not return a result.",
      };
    }
  } catch (error) {
    driveMetadata = {
      driveUploadStatus: "failed",
      driveUploadError: error instanceof Error ? error.message : String(error),
    };
  }

  await patchRenderedDecision({
    jobId: task.jobId,
    job,
    entry,
    variant,
    variantId,
    generatePayload,
    renderPayload,
    readyToPost,
    publishScore,
    publishNotes,
    growthQa,
    driveMetadata,
    publishingQueuedStatus,
  });
  markVideoProduced(task.jobId, {
    readyToPost,
    viralCandidate: variant.viralCandidate === true,
    variantId,
  });
  appendProductionEvent(task.jobId, {
    stage: publishingQueuedStatus === "requested" ? "uploaded" : "upload",
    candidateId: entry.candidate.id,
    title: entry.candidate.title,
    message: `${variantId} finished. readyToPost=${readyToPost}.${sopNotes[0] ? ` ${sopNotes[0]}` : ""}`,
  });
  completeTask(task.id, { readyToPost, publishingQueuedStatus });
}

const handlers: {
  [K in ProductionStage]: (task: ProductionTask<WorkerPayloads[K]>, workerId: string) => Promise<void>;
} = {
  source: handleSource,
  script: handleScript,
  prepare: handlePrepare,
  render: handleRender,
  repair: handleRepair,
  upload: handleUpload,
};

async function workerLoop(stage: ProductionStage, workerNumber: number): Promise<void> {
  const workerId = `${WORKER_ID}-${stage}-${workerNumber}`;
  while (!stopping) {
    const task = claimTask(stage, workerId);
    if (!task) {
      await sleep(POLL_MS);
      continue;
    }
    try {
      await handlers[stage](task as never, workerId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      appendProductionEvent(task.jobId, {
        stage: "error",
        message: `${stage} worker failed: ${message}`,
      });
      failTask(task, message, {
        retryDelayMs: isTransientFetchFailure(message) ? 180_000 : 45_000,
      });
    }
  }
}

async function main() {
  if (process.argv.includes("--check")) {
    console.log(`[workers] check ok. sqlite queue loaded. baseUrl=${BASE_URL}`);
    return;
  }
  const recovered = await recoverStalledRunningJobsWithRetry();
  if (process.argv.includes("--recover")) {
    console.log(`[workers] recovered ${recovered} stalled/transient tasks.`);
    return;
  }
  if (recovered > 0) {
    console.log(`[workers] recovered ${recovered} stalled/transient tasks before starting loops.`);
  }
  writeHeartbeat();
  const heartbeatTimer = setInterval(writeHeartbeat, HEARTBEAT_MS);

  const loops: Promise<void>[] = [];
  for (const stage of Object.keys(CONCURRENCY) as ProductionStage[]) {
    for (let index = 0; index < Math.max(0, CONCURRENCY[stage]); index += 1) {
      loops.push(workerLoop(stage, index + 1));
    }
  }
  console.log(
    `[workers] started ${loops.length} workers against ${BASE_URL}. ` +
      `source=${CONCURRENCY.source} script=${CONCURRENCY.script} prepare=${CONCURRENCY.prepare} render=${CONCURRENCY.render} repair=${CONCURRENCY.repair} upload=${CONCURRENCY.upload}`,
  );
  try {
    await Promise.all(loops);
    console.log("[workers] stopped.");
  } finally {
    clearInterval(heartbeatTimer);
    removeProductionWorkerHeartbeat(WORKER_ID);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
