import "server-only";

import { constants } from "node:fs";
import {
  appendFile,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { COMPANY_CONFIGS, type CompanyId } from "@/config/brand";
import { evaluateSopGatePolicy } from "@/lib/sopGatePolicy";
import {
  DISCOVERY_BASELINES_PATH,
  DISCOVERY_DATA_DIR,
  DISCOVERY_LAST_SUMMARY_PATH,
  DISCOVERY_LOCK_PATH,
  DISCOVERY_PERFORMANCE_DIR,
  DISCOVERY_PERFORMANCE_PATH,
  DISCOVERY_QUEUE_PATH,
  DISCOVERY_USAGE_LOG_PATH,
  getSeenPath,
} from "./paths";
import type {
  CandidatePost,
  CandidateScores,
  DiscoveryPlatform,
  DiscoveryQueueResponse,
  DiscoveryScanSummary,
  DiscoveryUsageLogLine,
  ProviderSeenState,
  QueueEntry,
  QueueStatus,
  RenderedDriveMetadata,
  RenderedPublishMetadata,
  RenderedQualityMetadata,
  RenderedScriptMetadata,
  VideoPerformance,
} from "./types";

const DISCOVERY_LOCK_STALE_MS = 10 * 60 * 1000;

export class DiscoveryLockError extends Error {
  constructor() {
    super("Discovery scan already in progress.");
  }
}

type BaselineSample = {
  platform: DiscoveryPlatform;
  rawVelocity: number;
  sampledAt: string;
};

type BaselineStore = {
  samples: BaselineSample[];
};

async function ensureDirFor(filePath: string) {
  await mkdir(path.dirname(filePath), { recursive: true });
}

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(filePath: string, value: unknown) {
  await ensureDirFor(filePath);
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, JSON.stringify(value, null, 2));
  await rename(tmpPath, filePath);
}

export async function readQueue(): Promise<QueueEntry[]> {
  const entries = await readJson<QueueEntry[]>(DISCOVERY_QUEUE_PATH, []);
  return entries.map((entry) => {
    const next = { ...entry };
    next.statusByCompany = { ...entry.statusByCompany };
    for (const companyId of Object.keys(COMPANY_CONFIGS) as CompanyId[]) {
      next.scores.topicFit[companyId] ??= 0;
      next.scores.bridgeable[companyId] ??= 0;
      next.scores.compositeScore[companyId] ??= 0;
      next.scores.reasons[companyId] ??= "";
      next.statusByCompany[companyId] ??= "new";
    }
    return next;
  });
}

export async function writeQueueAtomic(entries: QueueEntry[]) {
  await writeJsonAtomic(DISCOVERY_QUEUE_PATH, entries);
}

export async function readLastSummary(): Promise<DiscoveryScanSummary | null> {
  return readJson<DiscoveryScanSummary | null>(DISCOVERY_LAST_SUMMARY_PATH, null);
}

export async function writeLastSummary(summary: DiscoveryScanSummary) {
  await writeJsonAtomic(DISCOVERY_LAST_SUMMARY_PATH, summary);
}

export async function withDiscoveryLock<T>(fn: () => Promise<T>): Promise<T> {
  await mkdir(DISCOVERY_DATA_DIR, { recursive: true });
  let handle;
  try {
    handle = await open(DISCOVERY_LOCK_PATH, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
  } catch {
    try {
      const lockStat = await stat(DISCOVERY_LOCK_PATH);
      if (Date.now() - lockStat.mtimeMs > DISCOVERY_LOCK_STALE_MS) {
        await unlink(DISCOVERY_LOCK_PATH);
        handle = await open(DISCOVERY_LOCK_PATH, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
        await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString(), recoveredStaleLock: true }));
      } else {
        throw new DiscoveryLockError();
      }
    } catch (error) {
      if (error instanceof DiscoveryLockError) {
        throw error;
      }
      throw new DiscoveryLockError();
    }
  } finally {
    await handle?.close().catch(() => undefined);
  }

  try {
    return await fn();
  } finally {
    await unlink(DISCOVERY_LOCK_PATH).catch(() => undefined);
  }
}

export async function readSeenState(platform: DiscoveryPlatform): Promise<ProviderSeenState> {
  return readJson<ProviderSeenState>(getSeenPath(platform), {});
}

export async function writeSeenState(platform: DiscoveryPlatform, state: ProviderSeenState) {
  const next: ProviderSeenState = {
    ...state,
    seenIds: state.seenIds?.slice(-5000),
  };
  await writeJsonAtomic(getSeenPath(platform), next);
}

export function mergeSeenState(
  current: ProviderSeenState,
  patch: Partial<ProviderSeenState> | undefined,
): ProviderSeenState {
  if (!patch) {
    return current;
  }

  const seenIds = Array.from(
    new Set([...(current.seenIds ?? []), ...(patch.seenIds ?? [])]),
  ).slice(-5000);

  return {
    ...current,
    ...patch,
    seenIds,
    cursors: {
      ...(current.cursors ?? {}),
      ...(patch.cursors ?? {}),
    },
  };
}

export async function readBaselines(): Promise<BaselineStore> {
  return readJson<BaselineStore>(DISCOVERY_BASELINES_PATH, { samples: [] });
}

export async function appendBaselineSamples(samples: BaselineSample[]) {
  const store = await readBaselines();
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let nextSamples = [...store.samples, ...samples].filter(
    (sample) => new Date(sample.sampledAt).getTime() >= cutoff,
  );

  const serializedSize = Buffer.byteLength(JSON.stringify({ samples: nextSamples }));
  if (serializedSize > 5 * 1024 * 1024) {
    const byPlatform = new Map<DiscoveryPlatform, BaselineSample[]>();
    for (const sample of nextSamples) {
      const list = byPlatform.get(sample.platform) ?? [];
      list.push(sample);
      byPlatform.set(sample.platform, list);
    }
    nextSamples = Array.from(byPlatform.values()).flatMap((list) =>
      list
        .sort(
          (left, right) =>
            new Date(right.sampledAt).getTime() - new Date(left.sampledAt).getTime(),
        )
        .slice(0, 1000),
    );
  }

  await writeJsonAtomic(DISCOVERY_BASELINES_PATH, { samples: nextSamples });
}

export async function appendUsage(line: DiscoveryUsageLogLine) {
  await ensureDirFor(DISCOVERY_USAGE_LOG_PATH);
  await appendFile(DISCOVERY_USAGE_LOG_PATH, `${JSON.stringify(line)}\n`);
}

export async function countDailyUsage(kind: DiscoveryUsageLogLine["kind"]): Promise<number> {
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  try {
    const raw = await readFile(DISCOVERY_USAGE_LOG_PATH, "utf8");
    return raw
      .split(/\r?\n/)
      .filter(Boolean)
      .reduce((sum, line) => {
        try {
          const parsed = JSON.parse(line) as DiscoveryUsageLogLine;
          if (parsed.kind !== kind) {
            return sum;
          }
          if (new Date(parsed.timestamp).getTime() < midnight.getTime()) {
            return sum;
          }
          return sum + parsed.count;
        } catch {
          return sum;
        }
      }, 0);
  } catch {
    return 0;
  }
}

export function defaultScores(): CandidateScores {
  const zeroByCompany = Object.fromEntries(
    Object.keys(COMPANY_CONFIGS).map((companyId) => [companyId, 0]),
  ) as Record<CompanyId, number>;
  const reasonByCompany = Object.fromEntries(
    Object.keys(COMPANY_CONFIGS).map((companyId) => [companyId, ""]),
  ) as Record<CompanyId, string>;
  return {
    engagementVelocity: 0,
    hookQuality: 0,
    topicFit: { ...zeroByCompany },
    bridgeable: { ...zeroByCompany },
    compositeScore: { ...zeroByCompany },
    reasons: { ...reasonByCompany },
  };
}

export function expireQueueEntries(entries: QueueEntry[], freshnessHours: number): QueueEntry[] {
  const now = Date.now();
  const freshnessMs = freshnessHours * 60 * 60 * 1000;
  const historyMs = 30 * 24 * 60 * 60 * 1000;

  return entries.flatMap((entry) => {
    const updatedAt = new Date(entry.updatedAt).getTime();
    const ageMs = now - updatedAt;
    const next = { ...entry, statusByCompany: { ...entry.statusByCompany } };

    for (const companyId of Object.keys(next.statusByCompany) as CompanyId[]) {
      const status = next.statusByCompany[companyId];
      if (status === "new" && ageMs > freshnessMs) {
        next.statusByCompany[companyId] = "expired";
      }
    }

    const keepForHistory = Object.values(next.statusByCompany).some(
      (status) =>
        status === "published" ||
        ((status === "bridge-rejected" || status === "rejected" || status === "rendered") &&
          ageMs <= historyMs),
    );
    const keepActive = Object.values(next.statusByCompany).some(
      (status) => status === "new" || status === "generated" || status === "published",
    );

    return keepForHistory || keepActive ? [next] : [];
  });
}

export function mergeCandidates(
  existing: QueueEntry[],
  candidates: Array<{ candidate: CandidatePost; scores: CandidateScores }>,
  freshnessHours: number,
): { entries: QueueEntry[]; newCount: number } {
  const now = new Date().toISOString();
  const byId = new Map(existing.map((entry) => [entry.candidate.id, entry]));
  let newCount = 0;

  for (const item of candidates) {
    const existingEntry = byId.get(item.candidate.id);
    if (existingEntry) {
      byId.set(item.candidate.id, {
        ...existingEntry,
        candidate: item.candidate,
        scores: item.scores,
        scoredAt: now,
        updatedAt: now,
      });
      continue;
    }

    newCount += 1;
    byId.set(item.candidate.id, {
      candidate: item.candidate,
      scores: item.scores,
      statusByCompany: Object.fromEntries(
        Object.keys(COMPANY_CONFIGS).map((companyId) => [companyId, "new"]),
      ) as QueueEntry["statusByCompany"],
      scoredAt: now,
      updatedAt: now,
    });
  }

  const entries = expireQueueEntries(Array.from(byId.values()), freshnessHours)
    .sort((left, right) => {
      const leftScore = Math.max(...Object.values(left.scores.compositeScore));
      const rightScore = Math.max(...Object.values(right.scores.compositeScore));
      return rightScore - leftScore || right.updatedAt.localeCompare(left.updatedAt);
    })
    .slice(0, 500);

  return { entries, newCount };
}

export async function markDecision(params: {
  candidateId: string;
  companyId: CompanyId;
  decision: Exclude<QueueStatus, "new" | "expired">;
  reason?: string;
  variantIds?: string[];
  renderedVariantId?: string;
  renderedFilePath?: string;
  renderedMetadata?: {
    title?: string;
    caption?: string;
    dmTemplate?: string;
  } & RenderedDriveMetadata &
    RenderedPublishMetadata &
    RenderedQualityMetadata &
    RenderedScriptMetadata;
}) {
  const entries = await readQueue();
  const entry = entries.find((item) => item.candidate.id === params.candidateId);
  if (!entry) {
    throw new Error(`Candidate ${params.candidateId} was not found.`);
  }

  entry.statusByCompany[params.companyId] = params.decision;
  entry.updatedAt = new Date().toISOString();
  if (params.reason) {
    entry.rejectedReason = params.reason;
  }
  if (params.variantIds?.length) {
    entry.generatedVariantIds = {
      ...(entry.generatedVariantIds ?? {}),
      [params.companyId]: params.variantIds,
    };
  }
  if (params.renderedVariantId && params.renderedFilePath) {
    entry.renderedFiles = {
      ...(entry.renderedFiles ?? {}),
      [params.companyId]: {
        ...(entry.renderedFiles?.[params.companyId] ?? {}),
        [params.renderedVariantId]: params.renderedFilePath,
      },
    };
    entry.renderedMetadata = {
      ...(entry.renderedMetadata ?? {}),
      [params.companyId]: {
        ...(entry.renderedMetadata?.[params.companyId] ?? {}),
        [params.renderedVariantId]: {
          ...(entry.renderedMetadata?.[params.companyId]?.[params.renderedVariantId] ?? {}),
          ...params.renderedMetadata,
          renderedAt: new Date().toISOString(),
        },
      },
    };
  }

  await writeQueueAtomic(entries);
}

export async function updateRenderedDriveMetadata(params: {
  candidateId?: string;
  companyId: CompanyId;
  renderedVariantId: string;
  driveMetadata: RenderedDriveMetadata;
}) {
  const entries = await readQueue();
  const entry = entries.find((item) => {
    if (params.candidateId) {
      return item.candidate.id === params.candidateId;
    }
    return Boolean(
      item.renderedFiles?.[params.companyId]?.[params.renderedVariantId] ||
        item.renderedMetadata?.[params.companyId]?.[params.renderedVariantId],
    );
  });

  if (!entry) {
    throw new Error(`Rendered variant ${params.renderedVariantId} was not found.`);
  }

  const existing = entry.renderedMetadata?.[params.companyId]?.[params.renderedVariantId];
  if (!existing) {
    throw new Error(`Rendered metadata for ${params.renderedVariantId} was not found.`);
  }

  entry.renderedMetadata = {
    ...(entry.renderedMetadata ?? {}),
    [params.companyId]: {
      ...(entry.renderedMetadata?.[params.companyId] ?? {}),
      [params.renderedVariantId]: {
        ...existing,
        ...params.driveMetadata,
      },
    },
  };
  entry.updatedAt = new Date().toISOString();

  await writeQueueAtomic(entries);
}

export function queueEntryToDto(entry: QueueEntry): DiscoveryQueueResponse["entries"][number] {
  const renderedVariantIds: QueueEntry["generatedVariantIds"] = {};
  const renderUrls: NonNullable<DiscoveryQueueResponse["entries"][number]["renderUrls"]> = {};
  const renderedVideos: NonNullable<DiscoveryQueueResponse["entries"][number]["renderedVideos"]> = {};
  const candidate = {
    id: entry.candidate.id,
    platform: entry.candidate.platform,
    nativeId: entry.candidate.nativeId,
    url: entry.candidate.url,
    authorHandle: entry.candidate.authorHandle,
    authorDisplayName: entry.candidate.authorDisplayName,
    postedAt: entry.candidate.postedAt,
    fetchedAt: entry.candidate.fetchedAt,
    title: entry.candidate.title,
    text: entry.candidate.text,
    metrics: entry.candidate.metrics,
    media: entry.candidate.media,
    sourceContext: entry.candidate.sourceContext,
    flags: entry.candidate.flags,
  };

  for (const [companyId, files] of Object.entries(entry.renderedFiles ?? {}) as Array<
    [CompanyId, Record<string, string>]
  >) {
    renderedVariantIds[companyId] = Object.keys(files);
    renderUrls[companyId] = Object.fromEntries(
      Object.keys(files).map((variantId) => [
        variantId,
        `/api/render/file?companyId=${companyId}&variantId=${encodeURIComponent(variantId)}`,
      ]),
    );
    renderedVideos[companyId] = Object.keys(files).map((variantId) => {
      const metadata = entry.renderedMetadata?.[companyId]?.[variantId];
      return {
        variantId,
        renderUrl: `/api/render/file?companyId=${companyId}&variantId=${encodeURIComponent(variantId)}`,
        postTextUrl: `/api/render/file?companyId=${companyId}&variantId=${encodeURIComponent(variantId)}&format=text`,
        title: metadata?.title,
        caption: metadata?.caption,
        dmTemplate: metadata?.dmTemplate,
        renderedAt: metadata?.renderedAt,
        driveUploadStatus: metadata?.driveUploadStatus,
        driveFileId: metadata?.driveFileId,
        driveWebViewLink: metadata?.driveWebViewLink,
        driveFolderId: metadata?.driveFolderId,
        driveUploadedAt: metadata?.driveUploadedAt,
        driveUploadError: metadata?.driveUploadError,
        // Legacy queue QA is an execution cache and can drift from the
        // authoritative artifact registry. Ideas reads QA through the
        // artifact-projection endpoint instead of exposing these stale fields.
        renderFps: metadata?.renderFps,
        renderWarnings: metadata?.renderWarnings,
        posterUrl: metadata?.posterUrl,
        renderFrameQa: metadata?.renderFrameQa,
        neuralVirality: metadata?.neuralVirality,
        keyword: metadata?.keyword,
        scriptScore: metadata?.scriptScore,
        scriptIssues: metadata?.scriptIssues,
        viralPotentialScore: metadata?.viralPotentialScore,
        viralCandidate: metadata?.viralCandidate,
        visualBeats: metadata?.visualBeats,
        captionCoverage: metadata?.captionCoverage,
        sopCompliance: metadata?.sopCompliance,
        sopGate: evaluateSopGatePolicy(metadata?.sopCompliance, companyId),
        publishingQueuedStatus: metadata?.publishingQueuedStatus,
        profileSlot: metadata?.profileSlot,
        backgroundId: metadata?.backgroundId,
        creativeFingerprint: metadata?.creativeFingerprint,
        creativeDiversityScore: metadata?.creativeDiversityScore,
        duplicateRisk: metadata?.duplicateRisk,
        captionPreset: metadata?.captionPreset,
        characterPreset: metadata?.characterPreset,
        voiceVariation: metadata?.voiceVariation,
        brollStyle: metadata?.brollStyle,
      };
    });
  }

  return {
    scores: entry.scores,
    bridgePlans: entry.bridgePlans,
    statusByCompany: entry.statusByCompany,
    generatedVariantIds: entry.generatedVariantIds,
    rejectedReason: entry.rejectedReason,
    scoredAt: entry.scoredAt,
    updatedAt: entry.updatedAt,
    candidate,
    renderedVariantIds,
    renderUrls,
    renderedVideos,
  };
}

export async function readPerformance(): Promise<VideoPerformance[]> {
  return readJson<VideoPerformance[]>(DISCOVERY_PERFORMANCE_PATH, []);
}

export async function upsertPerformance(entry: VideoPerformance) {
  await mkdir(DISCOVERY_PERFORMANCE_DIR, { recursive: true });
  const entries = await readPerformance();
  const index = entries.findIndex(
    (item) =>
      item.sourcePostId === entry.sourcePostId &&
      item.variantId === entry.variantId &&
      item.publishedTo === entry.publishedTo,
  );
  if (index >= 0) {
    entries[index] = entry;
  } else {
    entries.unshift(entry);
  }
  await writeJsonAtomic(DISCOVERY_PERFORMANCE_PATH, entries);
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}
