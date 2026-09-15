import { buildBrowserVideoWorkerMediaUrl } from "@/lib/videoWorkerApi";
import { compactVideoTitle } from "@/lib/videoTitles";
import type {
  Character,
  HardAd,
  Job,
  JobStatus,
  ProjectMode,
  ScriptInputMode,
  SourceVideo,
  SubtitleTemplate,
} from "@/types";

type ApiRecord = Record<string, unknown>;
const JOB_STATUSES: JobStatus[] = [
  "QUEUED",
  "PROCESSING",
  "PAUSED",
  "COMPLETED",
  "FAILED",
];
const PROJECT_MODES: ProjectMode[] = ["growth", "ad"];
const SCRIPT_INPUT_MODES: ScriptInputMode[] = [
  "topic",
  "script",
  "reference",
  "remix",
];

function isRecord(value: unknown): value is ApiRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): ApiRecord {
  return isRecord(value) ? value : {};
}

function field(record: ApiRecord, camel: string, snake?: string): unknown {
  return record[camel] ?? (snake ? record[snake] : undefined);
}

function stringValue(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return fallback;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => stringValue(item)).filter(Boolean)
    : [];
}

export function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function sourceTypeValue(value: unknown): SourceVideo["sourceType"] {
  return value === "upload" || value === "profile" ? value : "video";
}

function jobStatusValue(value: unknown): JobStatus {
  return JOB_STATUSES.includes(value as JobStatus)
    ? (value as JobStatus)
    : "QUEUED";
}

function subtitlePositionValue(value: unknown): Job["subtitlePosition"] {
  return value === "bottom" ||
    value === "center" ||
    value === "safe" ||
    value === "none"
    ? value
    : "safe";
}

function projectModeValue(value: unknown): ProjectMode {
  return PROJECT_MODES.includes(value as ProjectMode)
    ? (value as ProjectMode)
    : "growth";
}

function scriptInputModeValue(value: unknown): ScriptInputMode {
  return SCRIPT_INPUT_MODES.includes(value as ScriptInputMode)
    ? (value as ScriptInputMode)
    : "topic";
}

export function normalizeSourceVideo(raw: unknown): SourceVideo {
  const source = asRecord(raw);
  const metrics = asRecord(source.metrics);
  return {
    id: stringValue(source.id ?? source.shortcode, `source_${Date.now()}`),
    shortcode: optionalString(source.shortcode),
    caption: stringValue(source.caption ?? source.title),
    posterUrl: buildBrowserVideoWorkerMediaUrl(
      stringValue(field(source, "posterUrl", "poster_url")),
    ),
    previewUrl: buildBrowserVideoWorkerMediaUrl(
      stringValue(field(source, "previewUrl", "preview_url")),
    ),
    sourceType: sourceTypeValue(field(source, "sourceType", "source_type")),
    sourceLabel: stringValue(
      field(source, "sourceLabel", "source_label"),
      "Source video",
    ),
    sourceRef: stringValue(field(source, "sourceRef", "source_ref")),
    durationLabel: stringValue(
      field(source, "durationLabel", "duration_label"),
    ),
    durationSec: numberValue(field(source, "durationSec", "duration_sec")),
    timestamp: stringValue(source.timestamp, new Date().toISOString()),
    publishedAt: stringValue(field(source, "publishedAt", "published_at")),
    sourceKey: optionalString(field(source, "sourceKey", "source_key")),
    authorHandle: optionalString(
      field(source, "authorHandle", "author_handle"),
    ),
    forbiddenCreatorTerms: stringArray(
      field(source, "forbiddenCreatorTerms", "forbidden_creator_terms"),
    ),
    autoDiscovered: Boolean(field(source, "autoDiscovered", "auto_discovered")),
    primaryMetric: optionalNumber(
      field(source, "primaryMetric", "primary_metric"),
    ),
    plays: optionalNumber(source.plays ?? metrics.plays),
    views: optionalNumber(source.views ?? metrics.views),
    likes: optionalNumber(source.likes ?? metrics.likes),
    comments: optionalNumber(source.comments ?? metrics.comments),
  };
}

function sourceVideoIdentity(video: SourceVideo): string {
  const reelMatch = video.sourceRef?.match(/\/(?:reels?|p|tv)\/([^/?#]+)/i);
  return (
    video.sourceKey ||
    (reelMatch?.[1] ? `instagram:${reelMatch[1]}` : "") ||
    video.sourceRef ||
    video.id
  );
}

export function mergeSourceVideos(
  existing: SourceVideo[],
  incoming: SourceVideo[],
): SourceVideo[] {
  const merged = new Map(
    existing.map((video) => [sourceVideoIdentity(video), video]),
  );
  for (const video of incoming) {
    const key = sourceVideoIdentity(video);
    merged.set(key, { ...merged.get(key), ...video });
  }
  return [...merged.values()];
}

export function replaceAutomaticSourceVideos(
  existing: SourceVideo[],
  incoming: SourceVideo[],
): SourceVideo[] {
  return mergeSourceVideos(
    existing.filter((video) => !video.autoDiscovered),
    incoming,
  );
}

export function compactMetric(value: number | undefined): string {
  if (!value || value < 1) return "";
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

export function defaultPopularSourceIds(
  videos: SourceVideo[],
  limit = 6,
): string[] {
  const selected: SourceVideo[] = [];
  const authors = new Set<string>();
  for (const video of videos) {
    const author = video.authorHandle?.toLowerCase();
    if (!author || authors.has(author)) continue;
    authors.add(author);
    selected.push(video);
    if (selected.length >= limit) break;
  }
  for (const video of videos) {
    if (selected.length >= limit) break;
    if (!selected.some((item) => item.id === video.id)) selected.push(video);
  }
  return selected.map((video) => video.id);
}

export function normalizeCharacters(raw: unknown[]): Character[] {
  return raw.map((item) => {
    const character = asRecord(item);
    const id = stringValue(character.id);
    const previewUrl = buildBrowserVideoWorkerMediaUrl(
      stringValue(field(character, "previewUrl", "preview_url")),
    );
    return {
      id,
      label: stringValue(character.label ?? character.name ?? character.id),
      slot: character.slot === "right" ? "right" : "left",
      assetPath: stringValue(field(character, "assetPath", "asset_path")),
      previewUrl: previewUrl
        ? `${previewUrl}${previewUrl.includes("?") ? "&" : "?"}character=${encodeURIComponent(id)}`
        : "",
      voiceId: stringValue(field(character, "voiceId", "voice_id")),
      description: stringValue(character.description),
      brandName: optionalString(field(character, "brandName", "brand_name")),
      kitId: optionalString(field(character, "kitId", "kit_id")),
      uploaded: Boolean(character.uploaded),
    };
  });
}

export function normalizeSubtitleTemplate(raw: unknown): SubtitleTemplate {
  const template = asRecord(raw);
  const category =
    template.category === "karaoke" || template.category === "karaoke-solo"
      ? template.category
      : "static";
  return {
    id: stringValue(template.id),
    label: stringValue(template.label ?? template.name ?? template.id),
    category,
  };
}

export function normalizeHardAd(raw: unknown): HardAd {
  const ad = asRecord(raw);
  return {
    id: stringValue(ad.id),
    label: stringValue(ad.label ?? ad.name ?? ad.id, "Hard Ad"),
    brand: optionalString(ad.brand),
    variant: optionalString(ad.variant),
    filename: optionalString(ad.filename),
    originalName: optionalString(ad.originalName),
    videoUrl: buildBrowserVideoWorkerMediaUrl(
      stringValue(field(ad, "videoUrl", "video_url")),
    ),
    enabled: ad.enabled !== false,
    durationSec: optionalNumber(ad.durationSec),
    width: optionalNumber(ad.width),
    height: optionalNumber(ad.height),
    size: optionalNumber(ad.size),
    createdAt: optionalString(ad.createdAt),
    updatedAt: optionalString(ad.updatedAt),
  };
}

export function normalizeJob(raw: unknown): Job {
  const job = asRecord(raw);
  return {
    id: stringValue(job.id),
    title: compactVideoTitle(stringValue(job.title ?? job.id, "Video job"), "Video job"),
    status: jobStatusValue(job.status),
    phase: stringValue(job.phase),
    progress: numberValue(job.progress),
    sourceVideoId: optionalString(job.sourceVideoId),
    sourceType: optionalString(job.sourceType),
    sourceLabel: optionalString(job.sourceLabel),
    sourceRef: optionalString(job.sourceRef),
    posterSeed: optionalString(job.posterSeed),
    originalPath: optionalString(job.originalPath),
    workDir: optionalString(job.workDir),
    finalPath: optionalString(job.finalPath),
    previewUrl: optionalString(job.previewUrl),
    outputLabel: optionalString(job.outputLabel),
    errorMessage: optionalString(job.errorMessage),
    selectedCharacterIds: stringArray(job.selectedCharacterIds),
    subtitleTemplateId: stringValue(job.subtitleTemplateId, "signal-yellow"),
    subtitlePosition: subtitlePositionValue(job.subtitlePosition),
    resolution: stringValue(job.resolution, "1080x1920"),
    projectMode: projectModeValue(job.projectMode),
    videoStyleId: optionalString(job.videoStyleId),
    scriptInputMode: scriptInputModeValue(job.scriptInputMode),
    productName: optionalString(job.productName),
    productSummary: optionalString(job.productSummary),
    productUrl: optionalString(job.productUrl),
    targetAudience: optionalString(job.targetAudience),
    ctaText: optionalString(job.ctaText),
    editorStateJson: isRecord(job.editorState)
      ? JSON.stringify(job.editorState)
      : optionalString(job.editorStateJson),
    fixStateJson: isRecord(job.fixState)
      ? JSON.stringify(job.fixState)
      : optionalString(job.fixStateJson),
    hardAdId: optionalString(job.hardAdId),
    parentJobId: optionalString(job.parentJobId),
    variantIndex: optionalNumber(job.variantIndex),
    batchVariantTarget: optionalNumber(
      field(job, "batchVariantTarget", "batch_variant_target"),
    ),
    batchVariantCanary: optionalNumber(
      field(job, "batchVariantCanary", "batch_variant_canary"),
    ),
    fanoutState: optionalString(field(job, "fanoutState", "fanout_state")),
    fanoutBlockedReason: optionalString(
      field(job, "fanoutBlockedReason", "fanout_blocked_reason"),
    ),
    durationLabel: optionalString(job.durationLabel),
    pipeline: optionalString(field(job, "pipeline")),
    companyId: optionalString(field(job, "companyId", "company_id")),
    batchDayKey: optionalString(field(job, "batchDayKey", "batch_day_key")),
    requestKey: optionalString(field(job, "requestKey", "request_key")),
    goalTarget: optionalNumber(field(job, "goalTarget", "goal_target")),
    goalStatus:
      field(job, "goalStatus", "goal_status") === "active" ||
      field(job, "goalStatus", "goal_status") === "completed" ||
      field(job, "goalStatus", "goal_status") === "circuit_open"
        ? (field(job, "goalStatus", "goal_status") as Job["goalStatus"])
        : undefined,
    goalCircuitReason: optionalString(
      field(job, "goalCircuitReason", "goal_circuit_reason"),
    ),
    replacementForJobId: optionalString(
      field(job, "replacementForJobId", "replacement_for_job_id"),
    ),
    createdAt: stringValue(job.createdAt, new Date().toISOString()),
    updatedAt: stringValue(job.updatedAt, new Date().toISOString()),
  };
}

export type RemixJobGroup = {
  id: string;
  title: string;
  primaryJob: Job;
  jobs: Job[];
  completedJobs: Job[];
  activeCount: number;
  processingCount: number;
  queuedCount: number;
  pausedCount: number;
  failedCount: number;
  variantCount: number;
  /** Successful artifacts requested. Replacement attempts do not inflate it. */
  goalTarget?: number;
  goalStatus?: Job["goalStatus"];
  goalCircuitReason?: string;
  createdAt: string;
  latestUpdatedAt: string;
  /** Set only on exclusive company/day groups (pipeline === "exclusive"). */
  pipeline?: "exclusive";
  companyId?: string;
  /** UTC day key (YYYY-MM-DD) for exclusive groups. Remix groups keep the
   * local-timezone day derived from createdAt — do not set this for them. */
  dayKey?: string;
};

export type RemixJobDayGroup = {
  id: string;
  label: string;
  detail: string;
  groups: RemixJobGroup[];
  jobCount: number;
  completedCount: number;
  activeCount: number;
  processingCount: number;
  queuedCount: number;
  failedCount: number;
  createdAt: string;
  latestUpdatedAt: string;
};

const VARIANT_TITLE_PATTERN = /\s+[·-]\s*variant\s+\d+.*$/i;

function remixBaseTitle(job: Job): string {
  return compactVideoTitle(
    (job.title || job.sourceLabel || "Remix project")
      .replace(VARIANT_TITLE_PATTERN, "")
      .trim(),
    "Remix project",
  );
}

function remixBaseSourceId(job: Job): string {
  return (
    job.sourceVideoId ||
    job.sourceRef ||
    remixBaseTitle(job) ||
    job.id
  ).replace(/_v\d+$/i, "");
}

function remixRootGroupKey(job: Job): string {
  if (job.variantIndex) {
    return `source:${remixBaseSourceId(job)}:${remixBaseTitle(job).toLowerCase()}`;
  }
  return `job:${job.id}`;
}

/** Exclusive queue jobs (dapital/cluely per-video pipeline). They have no
 * parentJobId, so the remix grouper would degenerate them into one card per
 * job; they group by company + UTC day instead. */
export function isExclusiveJob(job: Job): boolean {
  return job.pipeline === "exclusive";
}

const EXCLUSIVE_COMPANY_LABELS: Record<string, string> = {
  dapital: "Dapital",
  cluely: "Cluely",
};

export function exclusiveCompanyLabel(companyId: string | undefined): string {
  if (!companyId) {
    return "Exclusive";
  }
  return (
    EXCLUSIVE_COMPANY_LABELS[companyId] ??
    companyId.charAt(0).toUpperCase() + companyId.slice(1)
  );
}

const UTC_DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** UTC day key — matches Library's `exday:<company>:<UTC day>` grouping so
 * handovers never split across the jobs page and the Library (A9: never the
 * local-timezone key remix day groups use). */
function utcDateKey(value: string | undefined): string {
  const timestamp = timeValue(value);
  if (!timestamp) {
    return "unknown";
  }
  return new Date(timestamp).toISOString().slice(0, 10);
}

function exclusiveJobDayKey(job: Job): string {
  if (job.batchDayKey && UTC_DAY_KEY_PATTERN.test(job.batchDayKey)) {
    return job.batchDayKey;
  }
  return utcDateKey(job.createdAt);
}

function exclusiveGroupKey(job: Job): string {
  return `exclusive:${job.companyId || "unassigned"}:${exclusiveJobDayKey(job)}`;
}

function timeValue(value: string | undefined): number {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function localDateKey(value: string | undefined): string {
  const timestamp = timeValue(value);
  if (!timestamp) {
    return "unknown";
  }
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dayDistanceFromToday(dayKey: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
    return null;
  }
  const [year, month, day] = dayKey.split("-").map(Number);
  const target = new Date(year, month - 1, day);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today.getTime() - target.getTime()) / 86_400_000);
}

function dayLabel(dayKey: string): string {
  const distance = dayDistanceFromToday(dayKey);
  if (distance === 0) {
    return "Today";
  }
  if (distance === 1) {
    return "Yesterday";
  }
  return dayKey === "unknown" ? "Unknown date" : dayKey;
}

function groupDayKey(group: RemixJobGroup): string {
  if (group.dayKey) {
    return group.dayKey;
  }
  return localDateKey(
    group.createdAt || group.primaryJob.createdAt || group.latestUpdatedAt,
  );
}

function compareRemixJobs(left: Job, right: Job): number {
  const leftIndex = left.variantIndex ?? (left.parentJobId ? 10_000 : 0);
  const rightIndex = right.variantIndex ?? (right.parentJobId ? 10_000 : 0);
  if (leftIndex !== rightIndex) {
    return leftIndex - rightIndex;
  }
  return timeValue(left.createdAt) - timeValue(right.createdAt);
}

function earliestCreatedAt(jobs: Job[], fallback: string | undefined): string {
  return jobs.reduce(
    (earliest, job) =>
      timeValue(job.createdAt) &&
      (!timeValue(earliest) || timeValue(job.createdAt) < timeValue(earliest))
        ? job.createdAt
        : earliest,
    fallback || "",
  );
}

function exclusiveGroupGoalTarget(jobs: Job[]): number {
  const requests = new Map<string, { target?: number; attempts: number }>();
  for (const job of jobs) {
    const key = job.requestKey || `legacy:${job.id}`;
    const current = requests.get(key) ?? { attempts: 0 };
    current.attempts += 1;
    if (job.goalTarget && job.goalTarget > 0) {
      current.target = Math.max(current.target ?? 0, job.goalTarget);
    }
    requests.set(key, current);
  }
  return Array.from(requests.values()).reduce(
    (total, request) => total + (request.target ?? request.attempts),
    0,
  );
}

function compareGroupsByCreatedAt(
  left: RemixJobGroup,
  right: RemixJobGroup,
): number {
  const createdDelta = timeValue(left.createdAt) - timeValue(right.createdAt);
  if (createdDelta !== 0) {
    return createdDelta;
  }
  return left.id.localeCompare(right.id);
}

export function buildRemixJobGroups(jobs: Job[]): RemixJobGroup[] {
  const rootJobs = jobs.filter((job) => !job.parentJobId);
  const rootGroupKeyByJobId = new Map(
    rootJobs.map((job) => [job.id, remixRootGroupKey(job)]),
  );
  const groupMap = new Map<string, Job[]>();

  for (const job of jobs) {
    const groupKey = isExclusiveJob(job)
      ? exclusiveGroupKey(job)
      : job.parentJobId
        ? (rootGroupKeyByJobId.get(job.parentJobId) ??
          `parent:${job.parentJobId}`)
        : (rootGroupKeyByJobId.get(job.id) ?? remixRootGroupKey(job));
    groupMap.set(groupKey, [...(groupMap.get(groupKey) ?? []), job]);
  }

  return Array.from(groupMap.entries())
    .map(([id, groupJobs]) => {
      const sortedJobs = [...groupJobs].sort(compareRemixJobs);
      const primaryJob =
        sortedJobs.find((job) => !job.parentJobId && !job.variantIndex) ??
        sortedJobs.find((job) => !job.parentJobId && job.variantIndex === 1) ??
        sortedJobs[0];
      const completedJobs = sortedJobs.filter(
        (job) => job.status === "COMPLETED",
      );
      const processingCount = sortedJobs.filter(
        (job) => job.status === "PROCESSING",
      ).length;
      const queuedCount = sortedJobs.filter(
        (job) => job.status === "QUEUED",
      ).length;
      const activeCount = processingCount + queuedCount;
      const pausedCount = sortedJobs.filter(
        (job) => job.status === "PAUSED",
      ).length;
      const failedCount = sortedJobs.filter(
        (job) => job.status === "FAILED",
      ).length;
      const createdAt = earliestCreatedAt(sortedJobs, primaryJob.createdAt);
      const exclusive = isExclusiveJob(primaryJob);
      const goalStatus: Job["goalStatus"] = sortedJobs.some(
        (job) => job.goalStatus === "circuit_open",
      )
        ? "circuit_open"
        : sortedJobs.some((job) => job.goalStatus === "active")
          ? "active"
          : sortedJobs.some((job) => job.goalStatus === "completed")
            ? "completed"
            : undefined;
      return {
        id,
        title: exclusive
          ? exclusiveCompanyLabel(primaryJob.companyId)
          : remixBaseTitle(primaryJob),
        primaryJob,
        jobs: sortedJobs,
        completedJobs,
        activeCount,
        processingCount,
        queuedCount,
        pausedCount,
        failedCount,
        variantCount: Math.max(
          sortedJobs.filter((job) => job.parentJobId || job.variantIndex)
            .length,
          exclusive ? 0 : primaryJob.batchVariantTarget ?? 0,
        ),
        createdAt,
        latestUpdatedAt: sortedJobs.reduce(
          (latest, job) =>
            timeValue(job.updatedAt) > timeValue(latest)
              ? job.updatedAt
              : latest,
          primaryJob.updatedAt,
        ),
        ...(exclusive
          ? {
              pipeline: "exclusive" as const,
              companyId: primaryJob.companyId,
              dayKey: exclusiveJobDayKey(primaryJob),
              goalTarget: exclusiveGroupGoalTarget(sortedJobs),
              goalStatus,
              goalCircuitReason: sortedJobs.find(
                (job) => job.goalCircuitReason,
              )?.goalCircuitReason,
            }
          : {}),
      };
    })
    .sort(compareGroupsByCreatedAt);
}

export function deletableRemixJobIds(jobs: Job[]): string[] {
  const activeBatchParentIds = new Set<string>();
  for (const job of jobs) {
    if (job.status !== "QUEUED" && job.status !== "PROCESSING") continue;
    activeBatchParentIds.add(job.parentJobId || job.id);
  }
  return jobs
    .filter(
      (job) =>
        job.status !== "PROCESSING" &&
        (!job.parentJobId || !activeBatchParentIds.has(job.parentJobId)),
    )
    .map((job) => job.id);
}

export function buildRemixJobDayGroups(
  groups: RemixJobGroup[],
): RemixJobDayGroup[] {
  const dayMap = new Map<string, RemixJobGroup[]>();
  for (const group of groups) {
    const dayKey = groupDayKey(group);
    dayMap.set(dayKey, [...(dayMap.get(dayKey) ?? []), group]);
  }

  return Array.from(dayMap.entries())
    .map(([dayKey, dayGroups]) => {
      const sortedGroups = [...dayGroups].sort(compareGroupsByCreatedAt);
      const jobCount = sortedGroups.reduce(
        (total, group) => total + group.jobs.length,
        0,
      );
      const completedCount = sortedGroups.reduce(
        (total, group) => total + group.completedJobs.length,
        0,
      );
      const activeCount = sortedGroups.reduce(
        (total, group) => total + group.activeCount,
        0,
      );
      const processingCount = sortedGroups.reduce(
        (total, group) => total + group.processingCount,
        0,
      );
      const queuedCount = sortedGroups.reduce(
        (total, group) => total + group.queuedCount,
        0,
      );
      const failedCount = sortedGroups.reduce(
        (total, group) => total + group.failedCount,
        0,
      );
      const createdAt = sortedGroups.reduce(
        (earliest, group) =>
          timeValue(group.createdAt) &&
          (!timeValue(earliest) ||
            timeValue(group.createdAt) < timeValue(earliest))
            ? group.createdAt
            : earliest,
        sortedGroups[0]?.createdAt ?? "",
      );
      const latestUpdatedAt = sortedGroups.reduce(
        (latest, group) =>
          timeValue(group.latestUpdatedAt) > timeValue(latest)
            ? group.latestUpdatedAt
            : latest,
        sortedGroups[0]?.latestUpdatedAt ?? "",
      );
      return {
        id: `day:${dayKey}`,
        label: dayLabel(dayKey),
        detail: dayKey === "unknown" ? "No timestamp" : dayKey,
        groups: sortedGroups,
        jobCount,
        completedCount,
        activeCount,
        processingCount,
        queuedCount,
        failedCount,
        createdAt,
        latestUpdatedAt,
      };
    })
    .sort((left, right) => {
      if (left.id === "day:unknown") {
        return 1;
      }
      if (right.id === "day:unknown") {
        return -1;
      }
      return right.id.localeCompare(left.id);
    });
}

export type ExclusiveRackItem = {
  n: number;
  status: "done" | "running" | "failed" | "paused" | "queued";
  /** Real per-job progress (0-100), only meaningful while running. */
  progress?: number;
  label?: string;
  jobId: string;
};

function exclusiveRackStatus(status: JobStatus): ExclusiveRackItem["status"] {
  if (status === "COMPLETED") return "done";
  if (status === "PROCESSING") return "running";
  if (status === "FAILED") return "failed";
  if (status === "PAUSED") return "paused";
  return "queued";
}

/** Numbered status-rack items from the sibling exclusive jobs of one
 * company/day group. Unlike the legacy batch rack there are no synthetic
 * slots: every tile is a real job with its own PROCESSING progress.
 *
 * Tiles are numbered by creation order within the group, never by the
 * worker's `variantIndex`: that ordinal is per-request (unique only on
 * (request_key, variant_index)) while a rack merges every request of the
 * company's UTC day, so a same-day top-up would repeat the same numbers —
 * duplicate React keys in BatchStatusRack and ambiguous tile selection. */
export function buildExclusiveRackItems(jobs: Job[]): ExclusiveRackItem[] {
  return [...jobs]
    .sort(
      (left, right) =>
        timeValue(left.createdAt) - timeValue(right.createdAt) ||
        left.id.localeCompare(right.id),
    )
    .map((job, index) => ({
      n: index + 1,
      status: exclusiveRackStatus(job.status),
      progress:
        job.status === "PROCESSING"
          ? Math.max(0, Math.min(100, job.progress))
          : undefined,
      label: job.phase || job.title || undefined,
      jobId: job.id,
    }));
}

export function safeDownloadFilename(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return `${slug || "remix-folder"}.tar`;
}

export function signedHrefIsFresh(href: string | undefined): href is string {
  if (!href) return false;
  try {
    const expires = Number(
      new URL(href, "http://localhost").searchParams.get("expires"),
    );
    return (
      Number.isInteger(expires) && expires > Math.floor(Date.now() / 1000) + 30
    );
  } catch {
    return false;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}
