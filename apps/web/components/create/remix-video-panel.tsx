"use client";

import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileVideo,
  Folder,
  HardDrive,
  Link2,
  Loader2,
  MoreHorizontal,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  StopCircle,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { SourceVideoPreviewDialog } from "@/components/create/source-video-preview-dialog";
import { useT, type Translator } from "@/lib/i18n";
import { excludePausedBrandHardAds, isPausedBrandText } from "@/lib/activeHardAds";
import { applyHardAdMediaHealth } from "@/lib/hardAdHealth";
import { parseRemixHandoff, REMIX_HANDOFF_STORAGE_KEY } from "@/lib/remixHandoff";
import { summarizeRemixJobError } from "@/lib/remixJobErrors";
import { cn } from "@/lib/utils";
import { buildBrowserVideoWorkerMediaUrl, videoWorkerApi } from "@/lib/videoWorkerApi";
import { useAppStore } from "@/stores/app-store";
import type {
  Character,
  Job,
  JobStatus,
  ProjectMode,
  ScriptInputMode,
  SourceVideo,
  HardAd,
  SubtitleTemplate,
} from "@/types";

type ApiRecord = Record<string, unknown>;
type RemixPreflightResult = Awaited<ReturnType<typeof videoWorkerApi.preflightRemix>>;

const JOB_STATUSES: JobStatus[] = ["QUEUED", "PROCESSING", "COMPLETED", "FAILED"];
const PROJECT_MODES: ProjectMode[] = ["growth", "ad"];
const SCRIPT_INPUT_MODES: ScriptInputMode[] = ["topic", "script", "reference", "remix"];
const TEXT_PRESERVING_RIGHT_CHARACTER_PATTERN = /interviewcoder|cluely|dapital/i;

function isRecord(value: unknown): value is ApiRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): ApiRecord {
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

function remixErrorMessageForUi(message: string, t: Translator): string {
  const trimmed = message.trim();
  if (/^parent work dir missing$/i.test(trimmed)) {
    return t("Parent work directory is missing.");
  }
  const processMatch = trimmed.match(/^process failed:\s*(.+)$/i);
  if (processMatch) {
    return t("Worker process failed: {detail}", { detail: processMatch[1] ?? "" });
  }
  return t(trimmed);
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => stringValue(item)).filter(Boolean) : [];
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function sourceTypeValue(value: unknown): SourceVideo["sourceType"] {
  return value === "upload" || value === "profile" ? value : "video";
}

function jobStatusValue(value: unknown): JobStatus {
  return JOB_STATUSES.includes(value as JobStatus) ? (value as JobStatus) : "QUEUED";
}

function subtitlePositionValue(value: unknown): Job["subtitlePosition"] {
  return value === "bottom" || value === "center" || value === "safe" || value === "none" ? value : "safe";
}

function projectModeValue(value: unknown): ProjectMode {
  return PROJECT_MODES.includes(value as ProjectMode) ? (value as ProjectMode) : "growth";
}

function scriptInputModeValue(value: unknown): ScriptInputMode {
  return SCRIPT_INPUT_MODES.includes(value as ScriptInputMode) ? (value as ScriptInputMode) : "topic";
}

function normalizeSourceVideo(raw: unknown): SourceVideo {
  const source = asRecord(raw);
  const metrics = asRecord(source.metrics);
  return {
    id: stringValue(source.id ?? source.shortcode, `source_${Date.now()}`),
    shortcode: optionalString(source.shortcode),
    caption: stringValue(source.caption ?? source.title),
    posterUrl: buildBrowserVideoWorkerMediaUrl(stringValue(field(source, "posterUrl", "poster_url"))),
    previewUrl: buildBrowserVideoWorkerMediaUrl(stringValue(field(source, "previewUrl", "preview_url"))),
    sourceType: sourceTypeValue(field(source, "sourceType", "source_type")),
    sourceLabel: stringValue(field(source, "sourceLabel", "source_label"), "Source video"),
    sourceRef: stringValue(field(source, "sourceRef", "source_ref")),
    durationLabel: stringValue(field(source, "durationLabel", "duration_label")),
    durationSec: numberValue(field(source, "durationSec", "duration_sec")),
    timestamp: stringValue(source.timestamp, new Date().toISOString()),
    publishedAt: stringValue(field(source, "publishedAt", "published_at")),
    sourceKey: optionalString(field(source, "sourceKey", "source_key")),
    authorHandle: optionalString(field(source, "authorHandle", "author_handle")),
    forbiddenCreatorTerms: stringArray(field(source, "forbiddenCreatorTerms", "forbidden_creator_terms")),
    autoDiscovered: Boolean(field(source, "autoDiscovered", "auto_discovered")),
    primaryMetric: optionalNumber(field(source, "primaryMetric", "primary_metric")),
    plays: optionalNumber(source.plays ?? metrics.plays),
    views: optionalNumber(source.views ?? metrics.views),
    likes: optionalNumber(source.likes ?? metrics.likes),
    comments: optionalNumber(source.comments ?? metrics.comments),
  };
}

function sourceVideoIdentity(video: SourceVideo): string {
  const reelMatch = video.sourceRef?.match(/\/(?:reels?|p|tv)\/([^/?#]+)/i);
  return video.sourceKey || (reelMatch?.[1] ? `instagram:${reelMatch[1]}` : "") || video.sourceRef || video.id;
}

function mergeSourceVideos(existing: SourceVideo[], incoming: SourceVideo[]): SourceVideo[] {
  const merged = new Map(existing.map((video) => [sourceVideoIdentity(video), video]));
  for (const video of incoming) {
    const key = sourceVideoIdentity(video);
    merged.set(key, { ...merged.get(key), ...video });
  }
  return [...merged.values()];
}

function replaceAutomaticSourceVideos(existing: SourceVideo[], incoming: SourceVideo[]): SourceVideo[] {
  return mergeSourceVideos(
    existing.filter((video) => !video.autoDiscovered),
    incoming,
  );
}

function compactMetric(value: number | undefined): string {
  if (!value || value < 1) return "";
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function defaultPopularSourceIds(videos: SourceVideo[], limit = 6): string[] {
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

function normalizeCharacters(raw: unknown[]): Character[] {
  return raw.map((item) => {
    const character = asRecord(item);
    const id = stringValue(character.id);
    const previewUrl = buildBrowserVideoWorkerMediaUrl(stringValue(field(character, "previewUrl", "preview_url")));
    return {
      id,
      label: stringValue(character.label ?? character.name ?? character.id),
      slot: character.slot === "right" ? "right" : "left",
      assetPath: stringValue(field(character, "assetPath", "asset_path")),
      previewUrl: previewUrl ? `${previewUrl}${previewUrl.includes("?") ? "&" : "?"}character=${encodeURIComponent(id)}` : "",
      voiceId: stringValue(field(character, "voiceId", "voice_id")),
      description: stringValue(character.description),
      brandName: optionalString(field(character, "brandName", "brand_name")),
      kitId: optionalString(field(character, "kitId", "kit_id")),
      uploaded: Boolean(character.uploaded),
    };
  });
}

function normalizeSubtitleTemplate(raw: unknown): SubtitleTemplate {
  const template = asRecord(raw);
  const category = template.category === "karaoke" || template.category === "karaoke-solo"
    ? template.category
    : "static";
  return {
    id: stringValue(template.id),
    label: stringValue(template.label ?? template.name ?? template.id),
    category,
  };
}

function normalizeHardAd(raw: unknown): HardAd {
  const ad = asRecord(raw);
  return {
    id: stringValue(ad.id),
    label: stringValue(ad.label ?? ad.name ?? ad.id, "Hard Ad"),
    brand: optionalString(ad.brand),
    variant: optionalString(ad.variant),
    filename: optionalString(ad.filename),
    originalName: optionalString(ad.originalName),
    videoUrl: buildBrowserVideoWorkerMediaUrl(stringValue(field(ad, "videoUrl", "video_url"))),
    enabled: ad.enabled !== false,
    durationSec: optionalNumber(ad.durationSec),
    width: optionalNumber(ad.width),
    height: optionalNumber(ad.height),
    size: optionalNumber(ad.size),
    createdAt: optionalString(ad.createdAt),
    updatedAt: optionalString(ad.updatedAt),
  };
}

function normalizeJob(raw: unknown): Job {
  const job = asRecord(raw);
  return {
    id: stringValue(job.id),
    title: stringValue(job.title ?? job.id, "Video job"),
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
    fixStateJson: isRecord(job.fixState) ? JSON.stringify(job.fixState) : optionalString(job.fixStateJson),
    hardAdId: optionalString(job.hardAdId),
    parentJobId: optionalString(job.parentJobId),
    variantIndex: optionalNumber(job.variantIndex),
    durationLabel: optionalString(job.durationLabel),
    createdAt: stringValue(job.createdAt, new Date().toISOString()),
    updatedAt: stringValue(job.updatedAt, new Date().toISOString()),
  };
}

type RemixJobGroup = {
  id: string;
  title: string;
  primaryJob: Job;
  jobs: Job[];
  completedJobs: Job[];
  activeCount: number;
  processingCount: number;
  queuedCount: number;
  failedCount: number;
  variantCount: number;
  createdAt: string;
  latestUpdatedAt: string;
};

type RemixJobDayGroup = {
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

type BatchVariantDraft = {
  jobId: string;
  title: string;
  count: number;
  leftCharacterId: string;
  peterCharacterId: string;
  subtitleTemplateId: string;
  subtitlePosition: Job["subtitlePosition"];
  hardAdId: string;
};

const VARIANT_TITLE_PATTERN = /\s+[·-]\s*variant\s+\d+.*$/i;

function remixBaseTitle(job: Job): string {
  return (job.title || job.sourceLabel || "Remix project").replace(VARIANT_TITLE_PATTERN, "").trim();
}

function remixBaseSourceId(job: Job): string {
  return (job.sourceVideoId || job.sourceRef || remixBaseTitle(job) || job.id).replace(/_v\d+$/i, "");
}

function remixRootGroupKey(job: Job): string {
  if (job.variantIndex) {
    return `source:${remixBaseSourceId(job)}:${remixBaseTitle(job).toLowerCase()}`;
  }
  return `job:${job.id}`;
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
  return localDateKey(group.createdAt || group.primaryJob.createdAt || group.latestUpdatedAt);
}

function groupCompletionPercent(group: RemixJobGroup): number {
  if (group.jobs.length === 0) {
    return 0;
  }
  return Math.round((group.completedJobs.length / group.jobs.length) * 100);
}

function groupStatusLabel(group: RemixJobGroup): string {
  if (group.failedCount > 0) {
    return "Failed";
  }
  if (group.processingCount > 0) {
    return "Running";
  }
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0) {
    return "Complete";
  }
  if (group.queuedCount > 0) {
    return "Queued";
  }
  return "Idle";
}

function groupStatusToneClass(group: RemixJobGroup): string {
  if (group.failedCount > 0) {
    return "border-red-500/30 bg-red-500/10 text-red-300";
  }
  if (group.processingCount > 0) {
    return "border-blue-500/30 bg-blue-500/10 text-blue-300";
  }
  if (group.completedJobs.length === group.jobs.length && group.jobs.length > 0) {
    return "border-green-500/30 bg-green-500/10 text-green-300";
  }
  return "border-amber-500/30 bg-amber-500/10 text-amber-200";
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
      timeValue(job.createdAt) && (!timeValue(earliest) || timeValue(job.createdAt) < timeValue(earliest))
        ? job.createdAt
        : earliest,
    fallback || "",
  );
}

function compareGroupsByCreatedAt(left: RemixJobGroup, right: RemixJobGroup): number {
  const createdDelta = timeValue(left.createdAt) - timeValue(right.createdAt);
  if (createdDelta !== 0) {
    return createdDelta;
  }
  return left.id.localeCompare(right.id);
}

function buildRemixJobGroups(jobs: Job[]): RemixJobGroup[] {
  const rootJobs = jobs.filter((job) => !job.parentJobId);
  const rootGroupKeyByJobId = new Map(rootJobs.map((job) => [job.id, remixRootGroupKey(job)]));
  const groupMap = new Map<string, Job[]>();

  for (const job of jobs) {
    const groupKey = job.parentJobId
      ? rootGroupKeyByJobId.get(job.parentJobId) ?? `parent:${job.parentJobId}`
      : rootGroupKeyByJobId.get(job.id) ?? remixRootGroupKey(job);
    groupMap.set(groupKey, [...(groupMap.get(groupKey) ?? []), job]);
  }

  return Array.from(groupMap.entries())
    .map(([id, groupJobs]) => {
      const sortedJobs = [...groupJobs].sort(compareRemixJobs);
      const primaryJob =
        sortedJobs.find((job) => !job.parentJobId && !job.variantIndex) ??
        sortedJobs.find((job) => !job.parentJobId && job.variantIndex === 1) ??
        sortedJobs[0];
      const completedJobs = sortedJobs.filter((job) => job.status === "COMPLETED");
      const processingCount = sortedJobs.filter((job) => job.status === "PROCESSING").length;
      const queuedCount = sortedJobs.filter((job) => job.status === "QUEUED").length;
      const activeCount = processingCount + queuedCount;
      const failedCount = sortedJobs.filter((job) => job.status === "FAILED").length;
      const createdAt = earliestCreatedAt(sortedJobs, primaryJob.createdAt);
      return {
        id,
        title: remixBaseTitle(primaryJob),
        primaryJob,
        jobs: sortedJobs,
        completedJobs,
        activeCount,
        processingCount,
        queuedCount,
        failedCount,
        variantCount: sortedJobs.filter((job) => job.parentJobId || job.variantIndex).length,
        createdAt,
        latestUpdatedAt: sortedJobs.reduce(
          (latest, job) =>
            timeValue(job.updatedAt) > timeValue(latest) ? job.updatedAt : latest,
          primaryJob.updatedAt,
        ),
      };
    })
    .sort(compareGroupsByCreatedAt);
}

function buildRemixJobDayGroups(groups: RemixJobGroup[]): RemixJobDayGroup[] {
  const dayMap = new Map<string, RemixJobGroup[]>();
  for (const group of groups) {
    const dayKey = groupDayKey(group);
    dayMap.set(dayKey, [...(dayMap.get(dayKey) ?? []), group]);
  }

  return Array.from(dayMap.entries())
    .map(([dayKey, dayGroups]) => {
      const sortedGroups = [...dayGroups].sort(compareGroupsByCreatedAt);
      const jobCount = sortedGroups.reduce((total, group) => total + group.jobs.length, 0);
      const completedCount = sortedGroups.reduce((total, group) => total + group.completedJobs.length, 0);
      const activeCount = sortedGroups.reduce((total, group) => total + group.activeCount, 0);
      const processingCount = sortedGroups.reduce((total, group) => total + group.processingCount, 0);
      const queuedCount = sortedGroups.reduce((total, group) => total + group.queuedCount, 0);
      const failedCount = sortedGroups.reduce((total, group) => total + group.failedCount, 0);
      const createdAt = sortedGroups.reduce(
        (earliest, group) =>
          timeValue(group.createdAt) && (!timeValue(earliest) || timeValue(group.createdAt) < timeValue(earliest))
            ? group.createdAt
            : earliest,
        sortedGroups[0]?.createdAt ?? "",
      );
      const latestUpdatedAt = sortedGroups.reduce(
        (latest, group) =>
          timeValue(group.latestUpdatedAt) > timeValue(latest) ? group.latestUpdatedAt : latest,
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

function statusToneClass(status: JobStatus): string {
  if (status === "COMPLETED") {
    return "border-green-500/30 bg-green-500/10 text-green-300";
  }
  if (status === "FAILED") {
    return "border-red-500/30 bg-red-500/10 text-red-300";
  }
  if (status === "PROCESSING") {
    return "border-blue-500/30 bg-blue-500/10 text-blue-300";
  }
  return "border-amber-500/30 bg-amber-500/10 text-amber-200";
}

function isVariantJob(job: Job): boolean {
  return Boolean(job.parentJobId || job.variantIndex);
}

function jobKindLabel(job: Job, t: Translator): string {
  if (isVariantJob(job)) {
    return t("Variant {n}", { n: job.variantIndex ?? "" }).trim();
  }
  return t("Main remix");
}

function jobStatusLabel(job: Job, t: Translator): string {
  if (job.status === "COMPLETED") {
    return t("Done");
  }
  if (job.status === "FAILED") {
    return t("Failed");
  }
  if (job.status === "PROCESSING") {
    return t("Running {p}%", { p: Math.max(0, Math.min(100, job.progress)) });
  }
  return t("Queued");
}

function jobSecondaryLabel(job: Job): string {
  if (job.status === "PROCESSING" && job.phase) {
    return job.phase;
  }
  if (!isVariantJob(job)) {
    return job.title;
  }
  return "";
}

function characterPreviewStyle(character: Character): CSSProperties {
  const textPreservingRightCharacter =
    character.slot === "right" &&
    TEXT_PRESERVING_RIGHT_CHARACTER_PATTERN.test(
      `${character.id} ${character.label} ${character.assetPath} ${character.description}`,
    );
  const displayTightCleanStewie = /stewie_clean|stewie_cutout_clean/i.test(
    `${character.id} ${character.assetPath}`,
  );
  const displayTallCharacter = /nano|peter/i.test(`${character.id} ${character.label} ${character.assetPath}`);
  const transformParts = [
    character.slot === "right" && !textPreservingRightCharacter ? "scaleX(-1)" : "",
    displayTightCleanStewie ? "translateY(-10%) scale(1.34)" : "",
    !displayTightCleanStewie && displayTallCharacter ? "scale(1.05)" : "",
  ].filter(Boolean);

  return {
    objectPosition: displayTightCleanStewie || displayTallCharacter ? "center bottom" : "center center",
    transform: transformParts.length > 0 ? transformParts.join(" ") : undefined,
    transformOrigin: "center",
  };
}

function safeDownloadFilename(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return `${slug || "remix-folder"}.tar`;
}

function signedHrefIsFresh(href: string | undefined): href is string {
  if (!href) return false;
  try {
    const expires = Number(new URL(href, "http://localhost").searchParams.get("expires"));
    return Number.isInteger(expires) && expires > Math.floor(Date.now() / 1000) + 30;
  } catch {
    return false;
  }
}

function formatBytes(bytes: number): string {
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

function isLikelyImageUrl(url: string): boolean {
  const cleanUrl = url.split(/[?#]/)[0]?.toLowerCase() ?? "";
  return /\.(avif|gif|jpe?g|png|webp)$/.test(cleanUrl);
}

function videoThumbnailSrc(url: string): string {
  if (!url || url.includes("#")) {
    return url;
  }
  return `${url}#t=0.1`;
}

type SourceVideoThumbnailProps = {
  video: SourceVideo;
  selected: boolean;
  previewLabel: string;
  onPreview: (trigger: HTMLButtonElement) => void;
};

function SourceVideoThumbnail({ video, selected, previewLabel, onPreview }: SourceVideoThumbnailProps) {
  const imageUrl = video.posterUrl || (video.previewUrl && isLikelyImageUrl(video.previewUrl) ? video.previewUrl : "");
  // Automatic discovery can return a Reel without a CDN poster. Do not turn
  // a 30-card catalog view into 30 implicit full-video downloads.
  const videoUrl = imageUrl || video.autoDiscovered ? "" : video.previewUrl ?? "";

  return (
    <button
      type="button"
      onClick={(event) => onPreview(event.currentTarget)}
      disabled={!video.previewUrl}
      aria-label={previewLabel}
      title={previewLabel}
      className={cn(
        "group/preview relative h-24 w-16 shrink-0 overflow-hidden rounded-md border bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-default",
        selected ? "border-blue-500/70" : "border-border/80",
      )}
    >
      {imageUrl ? (
        <Image
          src={imageUrl}
          alt=""
          aria-hidden="true"
          fill
          sizes="4rem"
          className="object-cover"
        />
      ) : videoUrl ? (
        <video
          src={videoThumbnailSrc(videoUrl)}
          muted
          playsInline
          preload="metadata"
          className="h-full w-full bg-black object-cover"
          aria-hidden="true"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-muted-foreground">
          <FileVideo className="h-5 w-5" />
        </div>
      )}
      {video.previewUrl ? (
        <span className="absolute inset-0 grid place-items-center bg-black/0 transition group-hover/preview:bg-black/30 group-focus-visible/preview:bg-black/30">
          <span className="grid h-8 w-8 place-items-center rounded-full border border-white/40 bg-black/65 text-white shadow-lg transition group-hover/preview:scale-105">
            <Play className="ml-0.5 h-4 w-4 fill-current" />
          </span>
        </span>
      ) : null}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-1.5 pb-1 pt-5 text-[10px] font-semibold uppercase leading-none text-white/85">
        {video.sourceType}
      </div>
    </button>
  );
}

type CharacterPreviewImageProps = {
  character: Character;
};

function CharacterPreviewImage({ character }: CharacterPreviewImageProps) {
  const [settled, setSettled] = useState(false);
  const showSkeleton = Boolean(character.previewUrl) && !settled;

  return (
    <div
      className={cn(
        "relative flex h-28 w-full items-center justify-center overflow-hidden rounded-md border border-border/70 bg-muted/60",
        showSkeleton && "animate-pulse bg-muted",
      )}
    >
      {character.previewUrl ? (
        <Image
          src={character.previewUrl}
          alt=""
          aria-hidden="true"
          fill
          sizes="(min-width: 640px) 12rem, 50vw"
          unoptimized
          onLoad={() => setSettled(true)}
          onError={() => setSettled(true)}
          className={cn(
            "object-contain transition-opacity duration-300",
            settled ? "opacity-100" : "opacity-0",
          )}
          style={characterPreviewStyle(character)}
        />
      ) : null}
    </div>
  );
}

type CharacterChoiceGroupProps = {
  title: string;
  characters: Character[];
  selectedId: string;
  onSelect: (characterId: string) => void;
};

function CharacterChoiceGroup({ title, characters, selectedId, onSelect }: CharacterChoiceGroupProps) {
  const t = useT();
  return (
    <div className="min-w-0">
      <div className="mb-3 flex items-center justify-between gap-3 border-b border-border/70 pb-2">
        <div className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          {title}
        </div>
        <div className="text-xs font-medium text-muted-foreground">
          {characters.length === 1 ? t("1 option") : t("{n} options", { n: characters.length })}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {characters.map((character) => {
          const selected = selectedId === character.id;
          return (
            <button
              key={character.id}
              type="button"
              onClick={() => onSelect(character.id)}
              className={cn(
                "group relative flex min-h-[178px] min-w-0 flex-col overflow-hidden rounded-lg border p-2.5 text-left text-sm transition",
                selected
                  ? "border-blue-500 bg-blue-500/10 text-blue-400 shadow-[0_0_0_1px_rgba(59,130,246,0.35)]"
                  : "border-border bg-background hover:border-muted-foreground/40 hover:bg-muted/60",
              )}
            >
              <span
                className={cn(
                  "absolute right-2 top-2 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full border text-white transition",
                  selected
                    ? "border-blue-400 bg-blue-500 opacity-100"
                    : "border-transparent bg-transparent opacity-0",
                )}
                aria-hidden="true"
              >
                <Check className="h-3 w-3" />
              </span>
              <CharacterPreviewImage character={character} />
              <div className="mt-2 min-w-0">
                <div className="truncate font-medium leading-5">{character.label}</div>
                <div className="line-clamp-2 text-xs leading-4 text-muted-foreground">
                  {character.description}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

type RemixVariantStatusGridProps = {
  group: RemixJobGroup;
  className?: string;
};

function variantStatusCellClass(status: JobStatus): string {
  if (status === "COMPLETED") {
    return "border-green-400/30 bg-green-500/15 text-green-200";
  }
  if (status === "PROCESSING") {
    return "border-blue-400/30 bg-blue-500/15 text-blue-200";
  }
  if (status === "FAILED") {
    return "border-red-400/35 bg-red-500/15 text-red-200";
  }
  return "border-border/70 bg-muted/45 text-muted-foreground";
}

function RemixVariantStatusGrid({ group, className }: RemixVariantStatusGridProps) {
  const t = useT();
  const variantJobs = group.jobs.filter(isVariantJob).sort(compareRemixJobs);

  if (variantJobs.length === 0) {
    return null;
  }

  const legendItems = [
    { label: "Done", className: "bg-green-300/70" },
    { label: "Running", className: "bg-blue-300/70" },
    { label: "Failed", className: "bg-red-300/70" },
    { label: "Queued", className: "bg-muted-foreground/60" },
  ];

  return (
    <div
      aria-label={t("{title} variant status map", { title: group.title })}
      className={cn(
        "min-w-0 rounded-md border border-border/70 bg-background/35 px-3 py-2",
        className,
      )}
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-semibold text-muted-foreground">
        {legendItems.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <span className={cn("h-1.5 w-1.5 rounded-full", item.className)} />
            {t(item.label)}
          </span>
        ))}
      </div>
      <div className="flex max-w-full flex-wrap gap-1.5">
        {variantJobs.map((job, index) => {
          const variantNumber = job.variantIndex ?? index + 1;
          return (
            <span
              key={job.id}
              title={t("Variant {n}: {status}", { n: variantNumber, status: jobStatusLabel(job, t) })}
              aria-label={t("Variant {n}: {status}", { n: variantNumber, status: jobStatusLabel(job, t) })}
              className={cn(
                "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border text-[10px] font-semibold tabular-nums",
                variantStatusCellClass(job.status),
              )}
            >
              {variantNumber}
            </span>
          );
        })}
      </div>
    </div>
  );
}

type CompactRemixJobRowProps = {
  job: Job;
  selected: boolean;
  disabled: boolean;
  disabledReason: string | null;
  errorExpanded: boolean;
  onSelect: () => void;
  onPreview: () => void;
  onDownload: () => void;
  onRetry: () => void;
  onStop: () => void;
  onCreateVariants: () => void;
  onDelete: () => void;
  onToggleError: () => void;
};

function CompactRemixJobRow({
  job,
  selected,
  disabled,
  disabledReason,
  errorExpanded,
  onSelect,
  onPreview,
  onDownload,
  onRetry,
  onStop,
  onCreateVariants,
  onDelete,
  onToggleError,
}: CompactRemixJobRowProps) {
  const t = useT();
  const errorSummary = job.errorMessage ? summarizeRemixJobError(job.errorMessage) : null;
  const secondaryLabel = jobSecondaryLabel(job);
  const progress = Math.max(0, Math.min(100, job.progress));
  const variantJob = isVariantJob(job);
  const showPrimaryCreateVariants = job.status === "COMPLETED" && !variantJob;

  return (
    <div
      className={cn(
        "group/job relative min-w-0 border-t border-border/60 px-3 py-2 first:border-t-0",
        variantJob &&
          "ml-5 pl-5 before:absolute before:bottom-2 before:left-2 before:top-2 before:w-px before:bg-border/80 sm:ml-8 sm:pl-7 sm:before:left-3",
        job.status === "FAILED" && "bg-red-500/5",
      )}
    >
      <div className="flex min-w-0 flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <label
            className={cn(
              "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border",
              selected ? "border-blue-500 bg-blue-500/10" : "border-border hover:bg-muted",
            )}
          >
            <input
              type="checkbox"
              checked={selected}
              disabled={disabled}
              onChange={onSelect}
              aria-label={t("Select {title}", { title: job.title })}
              className="h-3.5 w-3.5"
            />
          </label>
          <span className="inline-flex min-w-[5.25rem] shrink-0 items-center justify-center rounded-md border border-border bg-muted/40 px-2 py-1 text-[11px] font-semibold text-muted-foreground">
            {jobKindLabel(job, t)}
          </span>
          <span className={cn("inline-flex shrink-0 rounded-md border px-2 py-1 text-[11px] font-semibold", statusToneClass(job.status))}>
            {jobStatusLabel(job, t)}
          </span>
          {secondaryLabel && (
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {secondaryLabel}
            </span>
          )}
          {job.status === "PROCESSING" && (
            <span className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:inline-flex">
              <span
                className="block h-full bg-blue-500 transition-[width] duration-200"
                style={{ width: `${progress}%` }}
              />
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1 md:justify-end">
          {job.status === "COMPLETED" && (
            <>
              <button
                type="button"
                onClick={onPreview}
                disabled={disabled}
                title={disabledReason ?? undefined}
                className="rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t("Preview")}
              </button>
              <button
                type="button"
                onClick={onDownload}
                disabled={disabled}
                title={disabledReason ?? undefined}
                className="inline-flex items-center gap-1.5 rounded-md border border-green-500/70 px-2.5 py-1.5 text-xs font-semibold text-green-400 hover:bg-green-500 hover:text-white"
              >
                <Download className="h-3.5 w-3.5" />
                {t("Download")}
              </button>
              {showPrimaryCreateVariants && (
                <button
                  type="button"
                  onClick={onCreateVariants}
                  disabled={disabled}
                  title={disabledReason ?? undefined}
                  className="rounded-md border border-blue-500/60 px-2.5 py-1.5 text-xs font-semibold text-blue-300 hover:bg-blue-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t("Create variants")}
                </button>
              )}
            </>
          )}
          <details className="relative">
            <summary
              className="inline-flex h-7 w-7 cursor-pointer list-none items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden"
              aria-label={t("More actions for {title}", { title: job.title })}
              title={t("More actions")}
            >
              <MoreHorizontal className="h-4 w-4" />
            </summary>
            <div className="absolute right-0 top-full z-30 mt-1 grid min-w-44 gap-1 rounded-lg border border-border bg-card p-1.5 shadow-xl">
              {job.status === "PROCESSING" ? (
                <button
                  type="button"
                  onClick={onStop}
                  disabled={disabled}
                  title={disabledReason ?? undefined}
                  className="inline-flex h-8 items-center gap-2 rounded-md px-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <StopCircle className="h-3.5 w-3.5" />
                  {t("Stop")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onRetry}
                  disabled={disabled}
                  title={disabledReason ?? undefined}
                  className="inline-flex h-8 items-center gap-2 rounded-md px-2 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t("Retry")}
                </button>
              )}
              {job.status === "COMPLETED" && variantJob && (
                <button
                  type="button"
                  onClick={onCreateVariants}
                  disabled={disabled}
                  title={disabledReason ?? undefined}
                  className="inline-flex h-8 items-center rounded-md px-2 text-xs font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t("Create variants")}
                </button>
              )}
              {job.status === "COMPLETED" && job.projectMode === "growth" && !job.parentJobId && (
                <a
                  href={videoWorkerApi.fixUi(job.id)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center rounded-md px-2 text-xs font-semibold hover:bg-muted"
                >
                  {t("Fix segments")}
                </a>
              )}
              <button
                type="button"
                onClick={onDelete}
                disabled={disabled}
                title={disabledReason ?? undefined}
                className="inline-flex h-8 items-center gap-2 rounded-md px-2 text-xs font-semibold text-red-300 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("Delete")}
              </button>
            </div>
          </details>
        </div>
      </div>
      {errorSummary && (
        <div
          className={cn(
            "mt-2 rounded-md border px-3 py-2 text-sm",
            errorSummary.tone === "warning"
              ? "border-amber-500/30 bg-amber-500/10 text-amber-100"
              : "border-red-500/30 bg-red-500/10 text-red-100",
          )}
        >
          <div className="font-semibold">{t(errorSummary.title)}</div>
          <p className="mt-1 leading-5 text-muted-foreground">{remixErrorMessageForUi(errorSummary.message, t)}</p>
          {errorSummary.canShowDetails && (
            <button
              type="button"
              onClick={onToggleError}
              className="mt-2 rounded-md border border-border px-2 py-1 text-xs font-semibold text-foreground hover:bg-muted"
            >
              {errorExpanded ? t("Hide details") : t("Show details")}
            </button>
          )}
          {errorExpanded && (
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-black/40 p-2 text-[11px] leading-5 text-red-100">
              {job.errorMessage}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export function RemixVideoPanel() {
  const {
    sourceVideos,
    setSourceVideos,
    characters,
    subtitleTemplates,
    setConfig,
    jobs,
    setJobs,
    selectedCharacterIds,
    setSelectedCharacterIds,
    subtitleTemplateId,
    setSubtitleTemplateId,
    subtitlePosition,
    setSubtitlePosition,
    projectMode,
    setProjectMode,
    adBrief,
    setAdBrief,
    hardAds,
  } = useAppStore();
  const t = useT();
  const [sourceUrl, setSourceUrl] = useState("");
  const [selectedVideoIds, setSelectedVideoIds] = useState<Set<string>>(new Set());
  const [variantCount, setVariantCount] = useState(1);
  const [variationStrategy, setVariationStrategy] = useState<"balanced" | "same-settings">("balanced");
  const [hardAdId, setHardAdId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [previewSourceVideoId, setPreviewSourceVideoId] = useState<string | null>(null);
  const [previewJobId, setPreviewJobId] = useState<string | null>(null);
  const [remixDownloadHrefs, setRemixDownloadHrefs] = useState<Record<string, string>>({});
  const [batchVariantDraft, setBatchVariantDraft] = useState<BatchVariantDraft | null>(null);
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(new Set());
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<Set<string>>(new Set());
  const [expandedQueuedVariantGroupIds, setExpandedQueuedVariantGroupIds] = useState<Set<string>>(new Set());
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [expandedErrorJobIds, setExpandedErrorJobIds] = useState<Set<string>>(new Set());
  const [preflightResult, setPreflightResult] = useState<RemixPreflightResult | null>(null);
  const [uploadStatus, setUploadStatus] = useState<{
    tone: "info" | "success" | "error";
    message: string;
  } | null>(null);
  const [sourceStatus, setSourceStatus] = useState<{
    tone: "info" | "success" | "error";
    message: string;
  } | null>(null);
  const [sourceDiscovery, setSourceDiscovery] = useState<{
    refreshing: boolean;
    message: string;
    tone: "info" | "success" | "error";
  }>({
    refreshing: false,
    message: t("Loading popular source videos..."),
    tone: "info",
  });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sourcePreviewTriggerRef = useRef<HTMLButtonElement>(null);
  const sourceDiscoveryRunIdRef = useRef(0);
  const sourceDiscoverySleepCancelRef = useRef<(() => void) | null>(null);

  const activeJobs = useMemo(
    () => jobs.filter((job) => job.status === "QUEUED" || job.status === "PROCESSING"),
    [jobs],
  );
  const characterById = useMemo(
    () => new Map(characters.map((character) => [character.id, character])),
    [characters],
  );
  const leftCharacters = useMemo(
    () => characters.filter((character) => character.slot === "left"),
    [characters],
  );
  const peterCharacters = useMemo(
    () => characters.filter((character) => character.slot === "right"),
    [characters],
  );
  const selectedLeftCharacterId = selectedCharacterIds.find((id) => characterById.get(id)?.slot === "left") ?? "";
  const selectedPeterCharacterId = selectedCharacterIds.find((id) => characterById.get(id)?.slot === "right") ?? "";
  const selectedSourceCount = selectedVideoIds.size;
  const queuedVariantTotal = selectedSourceCount * variantCount;
  const remixBusyDisabledReason = busy !== null ? t("Wait for the current Remix action to finish.") : null;
  const loadUrlDisabledReason =
    remixBusyDisabledReason
      ? remixBusyDisabledReason
      : !sourceUrl.trim()
        ? t("Paste a source video URL before loading.")
        : null;
  const softAdBriefReady =
    projectMode !== "ad" ||
    Boolean(adBrief.productName.trim() && (adBrief.productSummary.trim() || adBrief.productUrl.trim()));
  const enabledHardAds = useMemo(() => hardAds.filter((ad) => ad.enabled), [hardAds]);
  useEffect(() => {
    if (hardAdId && !enabledHardAds.some((ad) => ad.id === hardAdId)) setHardAdId("");
  }, [enabledHardAds, hardAdId]);
  const queueDisabledReason =
    remixBusyDisabledReason
      ? remixBusyDisabledReason
      : selectedSourceCount === 0
        ? t("Load or upload at least one source video before generating remix videos.")
        : !selectedLeftCharacterId || !selectedPeterCharacterId
          ? t("Choose both character tracks before generating remix videos.")
          : !softAdBriefReady
            ? t("Complete the ad brief before generating remix videos.")
            : null;
  const jobGroups = useMemo(() => buildRemixJobGroups(jobs), [jobs]);
  const jobDayGroups = useMemo(() => buildRemixJobDayGroups(jobGroups), [jobGroups]);
  const allSelectableJobIds = useMemo(() => jobs.map((job) => job.id), [jobs]);
  const allSelectableJobIdSet = useMemo(() => new Set(allSelectableJobIds), [allSelectableJobIds]);
  const allDeletableJobIds = useMemo(
    () => jobs.filter((job) => job.status !== "PROCESSING").map((job) => job.id),
    [jobs],
  );
  const allDeletableJobIdSet = useMemo(() => new Set(allDeletableJobIds), [allDeletableJobIds]);
  const selectedJobs = useMemo(
    () => jobs.filter((job) => selectedJobIds.has(job.id)),
    [jobs, selectedJobIds],
  );
  const selectedActiveJobIds = useMemo(
    () => selectedJobs.filter((job) => job.status === "QUEUED" || job.status === "PROCESSING").map((job) => job.id),
    [selectedJobs],
  );
  const selectedStartableJobIds = useMemo(
    () => selectedJobs.filter((job) => job.status === "FAILED" || job.status === "QUEUED").map((job) => job.id),
    [selectedJobs],
  );
  const selectedDeletableJobIds = useMemo(
    () => selectedJobs.filter((job) => allDeletableJobIdSet.has(job.id)).map((job) => job.id),
    [allDeletableJobIdSet, selectedJobs],
  );
  const selectedDeleteCount = selectedDeletableJobIds.length;
  const allSelectableSelected =
    allSelectableJobIds.length > 0 &&
    allSelectableJobIds.every((jobId) => selectedJobIds.has(jobId));
  const uploadDisabledReason = remixBusyDisabledReason;
  const busyActionReason = remixBusyDisabledReason;
  const selectAllDisabledReason =
    busyActionReason ??
    (allSelectableJobIds.length === 0 ? t("No Remix jobs are available to select yet.") : null);
  const pauseSelectedDisabledReason =
    busyActionReason ??
    (selectedActiveJobIds.length === 0 ? t("Select queued or processing Remix jobs before pausing.") : null);
  const startSelectedDisabledReason =
    busyActionReason ??
    (selectedStartableJobIds.length === 0 ? t("Select failed or queued Remix jobs before starting them.") : null);
  const deleteSelectedDisabledReason =
    busyActionReason ??
    (selectedDeleteCount === 0 ? t("Select completed, failed, queued, or stopped Remix jobs before deleting.") : null);

  const loadPopularSources = useCallback(async (forceRefresh = false) => {
    const runId = sourceDiscoveryRunIdRef.current + 1;
    sourceDiscoveryRunIdRef.current = runId;
    sourceDiscoverySleepCancelRef.current?.();
    setSourceDiscovery({
      refreshing: true,
      tone: "info",
      message: forceRefresh ? t("Refreshing popular source videos...") : t("Loading popular source videos..."),
    });
    try {
      let payload = forceRefresh
        ? await videoWorkerApi.refreshRemixSources(30)
        : await videoWorkerApi.getRemixSources(30);
      if (sourceDiscoveryRunIdRef.current !== runId) return;
      if (
        !forceRefresh
        && !payload.refreshing
        && (payload.catalogStale === true || arrayValue(payload.sources).length === 0)
      ) {
        // The paid network action is explicit POST and is persistently capped
        // by the Worker; GET remains a cache-only operation.
        payload = await videoWorkerApi.refreshRemixSources(30);
        if (sourceDiscoveryRunIdRef.current !== runId) return;
      }
      let discovered: SourceVideo[] = [];
      for (let attempt = 0; attempt < 120; attempt += 1) {
        if (sourceDiscoveryRunIdRef.current !== runId) return;
        discovered = arrayValue(payload.sources).map(normalizeSourceVideo);
        if (discovered.length > 0) {
          const current = useAppStore.getState().sourceVideos;
          const nextVideos = replaceAutomaticSourceVideos(current, discovered);
          const availableIds = new Set(nextVideos.map((video) => video.id));
          setSourceVideos(nextVideos);
          setSelectedVideoIds((selected) => {
            const retained = new Set([...selected].filter((id) => availableIds.has(id)));
            if (retained.size > 0) return retained;
            return new Set(defaultPopularSourceIds(discovered, 6));
          });
        }
        if (!payload.refreshing) break;
        setSourceDiscovery({
          refreshing: true,
          tone: "info",
          message: t("Finding high-play Reels from 6 trusted creators..."),
        });
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            sourceDiscoverySleepCancelRef.current = null;
            resolve();
          };
          const timer = window.setTimeout(finish, 3_000);
          sourceDiscoverySleepCancelRef.current = () => {
            window.clearTimeout(timer);
            finish();
          };
        });
        if (sourceDiscoveryRunIdRef.current !== runId) return;
        payload = await videoWorkerApi.getRemixSources(30);
        if (sourceDiscoveryRunIdRef.current !== runId) return;
      }
      if (sourceDiscoveryRunIdRef.current !== runId) return;
      if (payload.refreshing) {
        throw new Error(t("Source discovery is taking longer than expected. It will continue in the background."));
      }
      if (payload.error) {
        throw new Error(payload.error);
      }
      if (discovered.length === 0) {
        const current = useAppStore.getState().sourceVideos;
        const nextVideos = replaceAutomaticSourceVideos(current, []);
        const availableIds = new Set(nextVideos.map((video) => video.id));
        setSourceVideos(nextVideos);
        setSelectedVideoIds((selected) => new Set([...selected].filter((id) => availableIds.has(id))));
        setSourceDiscovery({
          refreshing: false,
          tone: "error",
          message: t("No unused high-play Reels are available yet. Refresh to try again."),
        });
        return;
      }
      const failedAuthors = Object.keys(payload.errorsByAuthor ?? {}).length;
      setSourceDiscovery({
        refreshing: false,
        tone: failedAuthors > 0 ? "info" : "success",
        message: failedAuthors > 0
          ? t("Loaded {n} popular Reels; {failed} creator profiles could not be refreshed.", {
              n: discovered.length,
              failed: failedAuthors,
            })
          : t("Loaded {n} unused high-play Reels from the trusted creator list.", { n: discovered.length }),
      });
    } catch (error) {
      if (sourceDiscoveryRunIdRef.current !== runId) return;
      setSourceDiscovery({
        refreshing: false,
        tone: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [setSourceVideos, t]);

  const refreshBootstrap = useCallback(async () => {
    const data = await videoWorkerApi.bootstrap();
    if (Array.isArray(data.jobs)) {
      setJobs(data.jobs.map(normalizeJob));
    }
    if (Array.isArray(data.characters) || Array.isArray(data.subtitleTemplates) || Array.isArray(data.hardAds)) {
      const normalizedCharacters = normalizeCharacters(arrayValue(data.characters)).filter(
        (character) => !isPausedBrandText(
          character.id,
          character.label,
          character.brandName,
          character.assetPath,
          character.description,
        ),
      );
      const hardAdHealth = await applyHardAdMediaHealth(
        excludePausedBrandHardAds(arrayValue(data.hardAds).map(normalizeHardAd)),
        buildBrowserVideoWorkerMediaUrl,
      );
      setConfig({
        characters: normalizedCharacters,
        subtitleTemplates: arrayValue(data.subtitleTemplates).map(normalizeSubtitleTemplate),
        hardAds: hardAdHealth.hardAds,
      });
      if (selectedCharacterIds.length === 0) {
        const left = normalizedCharacters.find((character) => character.slot === "left");
        const right = normalizedCharacters.find((character) => character.slot === "right");
        if (left && right) {
          setSelectedCharacterIds([left.id, right.id]);
        }
      }
    }
  }, [selectedCharacterIds.length, setConfig, setJobs, setSelectedCharacterIds]);

  useEffect(() => {
    refreshBootstrap().catch((error) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
  }, [refreshBootstrap]);

  useEffect(() => {
    void loadPopularSources(false);
    return () => {
      sourceDiscoveryRunIdRef.current += 1;
      sourceDiscoverySleepCancelRef.current?.();
    };
  }, [loadPopularSources]);

  useEffect(() => {
    const handoff = parseRemixHandoff(
      window.sessionStorage.getItem(REMIX_HANDOFF_STORAGE_KEY),
    );
    if (!handoff || handoff.sourceVideos.length === 0) {
      return;
    }
    window.sessionStorage.removeItem(REMIX_HANDOFF_STORAGE_KEY);

    const normalizedVideos = handoff.sourceVideos.map(normalizeSourceVideo);
    setSourceVideos(normalizedVideos);
    setSelectedVideoIds(new Set(handoff.selectedVideoIds));
    setSourceStatus({
      tone: "success",
      message:
        normalizedVideos.length === 1
          ? t("Loaded 1 rendered video from Studio.")
          : t("Loaded {n} rendered videos from Studio.", { n: normalizedVideos.length }),
    });
    toast.success(t("Studio render loaded for Remix variants."));
  }, [setSourceVideos, t]);

  useEffect(() => {
    if (characters.length === 0) {
      return;
    }
    const left = selectedCharacterIds.find((id) => characterById.get(id)?.slot === "left") ?? leftCharacters[0]?.id ?? "";
    const right = selectedCharacterIds.find((id) => characterById.get(id)?.slot === "right") ?? peterCharacters[0]?.id ?? "";
    const next = [left, right].filter(Boolean);
    if (next.length > 0 && next.join("|") !== selectedCharacterIds.join("|")) {
      setSelectedCharacterIds(next);
    }
  }, [characterById, characters.length, leftCharacters, peterCharacters, selectedCharacterIds, setSelectedCharacterIds]);

  useEffect(() => {
    if (activeJobs.length === 0) {
      return;
    }
    const interval = window.setInterval(() => {
      refreshBootstrap().catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(interval);
  }, [activeJobs.length, refreshBootstrap]);

  useEffect(() => {
    setSelectedJobIds((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const jobId of current) {
        if (allSelectableJobIdSet.has(jobId)) {
          next.add(jobId);
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [allSelectableJobIdSet]);

  useEffect(() => {
    const groupIds = new Set(jobGroups.map((group) => group.id));
    const pruneGroupIds = (current: Set<string>) => {
      let changed = false;
      const next = new Set<string>();
      for (const groupId of current) {
        if (groupIds.has(groupId)) {
          next.add(groupId);
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    };
    setExpandedGroupIds(pruneGroupIds);
    setCollapsedGroupIds(pruneGroupIds);
    setExpandedQueuedVariantGroupIds(pruneGroupIds);
  }, [jobGroups]);

  useEffect(() => {
    if (!previewJobId) {
      return;
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPreviewJobId(null);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [previewJobId]);

  const parseUrl = async () => {
    const trimmedUrl = sourceUrl.trim();
    if (!trimmedUrl) {
      setSourceStatus({
        tone: "error",
        message: t("Paste a source video URL before loading."),
      });
      return;
    }
    setBusy("parse");
    setSourceStatus({ tone: "info", message: t("Loading source video...") });
    try {
      const payload = asRecord(await videoWorkerApi.parseInstagram(trimmedUrl));
      const videos = arrayValue(payload.videos ?? payload.sourceVideos).map(normalizeSourceVideo);
      if (videos.length === 0) {
        throw new Error(t("No source videos were found for that URL."));
      }
      setSourceVideos(videos);
      setSelectedVideoIds(new Set(videos.map((video) => video.id)));
      setSourceStatus({
        tone: "success",
        message:
          videos.length === 1
            ? t("Loaded 1 source video.")
            : t("Loaded {n} source videos.", { n: videos.length }),
      });
      toast.success(
        videos.length === 1
          ? t("Found 1 source video")
          : t("Found {n} source videos", { n: videos.length }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSourceStatus({ tone: "error", message });
      toast.error(message);
    } finally {
      setBusy(null);
    }
  };

  const uploadVideo = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    setBusy("upload");
    setSourceStatus(null);
    setUploadStatus({ tone: "info", message: t("Uploading {name}...", { name: file.name }) });
    try {
      const payload = asRecord(await videoWorkerApi.uploadVideo(file));
      const videos = arrayValue(payload.sourceVideos ?? payload.videos).map(normalizeSourceVideo);
      if (videos.length === 0) {
        throw new Error(t("Upload finished, but no source video was returned."));
      }
      setSourceVideos(mergeSourceVideos(useAppStore.getState().sourceVideos, videos));
      setSelectedVideoIds((current) => new Set([...current, ...videos.map((video) => video.id)]));
      setUploadStatus({
        tone: "success",
        message:
          videos.length === 1
            ? t("Uploaded 1 local video from {name}.", { name: file.name })
            : t("Uploaded {n} local videos from {name}.", { n: videos.length, name: file.name }),
      });
      toast.success(t("Uploaded {name}", { name: file.name }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setUploadStatus({ tone: "error", message });
      toast.error(message);
    } finally {
      setBusy(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const toggleCharacter = (characterId: string) => {
    const character = characterById.get(characterId);
    if (!character) {
      return;
    }
    const left = character.slot === "left" ? characterId : selectedLeftCharacterId || leftCharacters[0]?.id || "";
    const right = character.slot === "right" ? characterId : selectedPeterCharacterId || peterCharacters[0]?.id || "";
    setSelectedCharacterIds([left, right].filter(Boolean));
  };

  const createJobs = async () => {
    if (selectedVideoIds.size === 0 || !selectedLeftCharacterId || !selectedPeterCharacterId) {
      toast.error(t("Select at least one source video and one Peter appearance."));
      return;
    }
    setBusy("queue");
    try {
      const selected = sourceVideos
        .filter((video) => selectedVideoIds.has(video.id))
        .map((video) => ({
          ...video,
          title: video.caption || video.sourceLabel || "Minecraft parkour source",
          selected: true,
        }));
      const requestPayload = {
        sourceVideos: selected,
        selectedCharacterIds: [selectedLeftCharacterId, selectedPeterCharacterId],
        subtitleTemplateId,
        subtitlePosition,
        projectMode,
        videoStyleId: "educational",
        scriptInputMode: "remix",
        productName: adBrief.productName.trim(),
        productSummary: adBrief.productSummary.trim(),
        productUrl: adBrief.productUrl.trim(),
        targetAudience: adBrief.targetAudience.trim(),
        ctaText: adBrief.ctaText.trim(),
        variantCount,
        variationStrategy,
        hardAdId,
      };
      const preflight = await videoWorkerApi.preflightRemix(requestPayload);
      setPreflightResult(preflight);
      if (!preflight.ok) {
        toast.error(preflight.blockingIssues[0] || t("Remix setup needs attention before queueing."));
        return;
      }
      const payload = await videoWorkerApi.createJobs(requestPayload);
      setJobs(arrayValue(payload.jobs).map(normalizeJob));
      const queuedSourceIds = new Set(selected.map((video) => video.id));
      setSourceVideos(
        useAppStore.getState().sourceVideos.filter((video) => !queuedSourceIds.has(video.id)),
      );
      setSelectedVideoIds(new Set());
      await loadPopularSources(false);
      toast.success(
        queuedVariantTotal === 1
          ? t("Queued 1 remix video.")
          : t("Queued {n} remix videos.", { n: queuedVariantTotal }),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const runJobAction = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await action();
      await refreshBootstrap();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const deleteJobWithConfirmation = (job: Job) => {
    const confirmed = window.confirm(
      t('Delete "{title}"?\n\nThis removes the worker job record and cannot be undone.', {
        title: job.title,
      }),
    );
    if (!confirmed) {
      return;
    }
    void runJobAction("delete", () => videoWorkerApi.deleteJob(job.id));
  };

  const stopJobWithConfirmation = (job: Job) => {
    const confirmed = window.confirm(
      t('Stop "{title}"?\n\nThis pauses the active Remix worker job and may leave partial working files in place.', {
        title: job.title,
      }),
    );
    if (!confirmed) {
      return;
    }
    void runJobAction("stop", () => videoWorkerApi.stopJob(job.id));
  };

  const toggleSelectedJob = (jobId: string) => {
    if (!allSelectableJobIdSet.has(jobId)) {
      return;
    }
    setSelectedJobIds((current) => {
      const next = new Set(current);
      if (next.has(jobId)) {
        next.delete(jobId);
      } else {
        next.add(jobId);
      }
      return next;
    });
  };

  const toggleSelectedGroup = (groupJobs: Job[]) => {
    const groupJobIds = groupJobs
      .filter((job) => allSelectableJobIdSet.has(job.id))
      .map((job) => job.id);
    if (groupJobIds.length === 0) {
      return;
    }
    setSelectedJobIds((current) => {
      const next = new Set(current);
      const allSelected = groupJobIds.every((jobId) => next.has(jobId));
      for (const jobId of groupJobIds) {
        if (allSelected) {
          next.delete(jobId);
        } else {
          next.add(jobId);
        }
      }
      return next;
    });
  };

  const toggleAllSelectedJobs = () => {
    setSelectedJobIds((current) => {
      if (allSelectableSelected) {
        return new Set();
      }
      return new Set([...current, ...allSelectableJobIds]);
    });
  };

  const deleteSelectedJobs = async () => {
    const jobIds = selectedDeletableJobIds;
    if (jobIds.length === 0) {
      return;
    }
    const confirmed = window.confirm(
      jobIds.length === 1
        ? t("Delete 1 selected job?")
        : t("Delete {n} selected jobs?", { n: jobIds.length }),
    );
    if (!confirmed) {
      return;
    }
    setBusy("delete-batch");
    try {
      const result = await videoWorkerApi.deleteJobs(jobIds);
      setSelectedJobIds(new Set());
      if (Array.isArray(result.jobs)) {
        setJobs(result.jobs.map(normalizeJob));
      } else {
        await refreshBootstrap();
      }
      const skippedCount = Array.isArray(result.skipped) ? result.skipped.length : 0;
      const deletedCount = Array.isArray(result.deleted) ? result.deleted.length : 0;
      if (deletedCount > 0) {
        toast.success(
          deletedCount === 1 ? t("Deleted 1 job.") : t("Deleted {n} jobs.", { n: deletedCount }),
        );
      }
      if (skippedCount > 0) {
        const reason = typeof result.skipped?.[0]?.reason === "string" ? `: ${result.skipped[0].reason}` : "";
        toast.error(
          skippedCount === 1
            ? t("1 processing job skipped{reason}.", { reason })
            : t("{n} processing jobs skipped{reason}.", { n: skippedCount, reason }),
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const runBatchJobAction = async (action: "pause" | "start") => {
    const jobIds = action === "pause" ? selectedActiveJobIds : selectedStartableJobIds;
    if (jobIds.length === 0) {
      return;
    }
    if (action === "pause") {
      const confirmed = window.confirm(
        jobIds.length === 1
          ? t("Pause 1 selected active job?")
          : t("Pause {n} selected active jobs?", { n: jobIds.length }),
      );
      if (!confirmed) {
        return;
      }
    }
    setBusy(`${action}-batch`);
    try {
      const result = await videoWorkerApi.batchJobAction(jobIds, action);
      if (Array.isArray(result.jobs)) {
        setJobs(result.jobs.map(normalizeJob));
      } else {
        await refreshBootstrap();
      }
      const changedCount = Array.isArray(result.changed) ? result.changed.length : 0;
      const skippedCount = Array.isArray(result.skipped) ? result.skipped.length : 0;
      if (changedCount > 0) {
        toast.success(
          action === "pause"
            ? changedCount === 1
              ? t("Paused 1 job.")
              : t("Paused {n} jobs.", { n: changedCount })
            : changedCount === 1
              ? t("Started 1 job.")
              : t("Started {n} jobs.", { n: changedCount }),
        );
      }
      if (skippedCount > 0) {
        const reason = typeof result.skipped?.[0]?.reason === "string" ? `: ${result.skipped[0].reason}` : "";
        toast.error(
          skippedCount === 1
            ? t("1 selected job skipped{reason}.", { reason })
            : t("{n} selected jobs skipped{reason}.", { n: skippedCount, reason }),
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const openRenameGroup = (group: RemixJobGroup) => {
    setRenamingGroupId(group.id);
    setRenameDraft(group.title);
  };

  const cancelRenameGroup = () => {
    setRenamingGroupId(null);
    setRenameDraft("");
  };

  const renameGroup = async (group: RemixJobGroup) => {
    const title = renameDraft.replace(/\s+/g, " ").trim();
    if (!title) {
      toast.error(t("Parent name cannot be empty."));
      return;
    }
    if (title === group.title) {
      cancelRenameGroup();
      return;
    }

    const busyKey = `rename-folder:${group.id}`;
    setBusy(busyKey);
    try {
      const result = await videoWorkerApi.renameJobParent(group.primaryJob.id, {
        title,
        jobIds: group.jobs.map((job) => job.id),
      });
      if (Array.isArray(result.jobs)) {
        setJobs(result.jobs.map(normalizeJob));
      } else {
        await refreshBootstrap();
      }
      setRenamingGroupId(null);
      setRenameDraft("");
      const changedCount = Array.isArray(result.changed) ? result.changed.length : group.jobs.length;
      toast.success(
        changedCount === 1
          ? t("Renamed parent for 1 job.")
          : t("Renamed parent for {n} jobs.", { n: changedCount }),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const selectedCharacterForSlot = (job: Job, slot: Character["slot"]) =>
    job.selectedCharacterIds.find((id) => characterById.get(id)?.slot === slot) ?? "";

  const openBatchVariantDialog = (job: Job) => {
    const leftCharacterId =
      selectedCharacterForSlot(job, "left") || selectedLeftCharacterId || leftCharacters[0]?.id || "";
    const peterCharacterId =
      selectedCharacterForSlot(job, "right") || selectedPeterCharacterId || peterCharacters[0]?.id || "";
    setBatchVariantDraft({
      jobId: job.id,
      title: job.title,
      count: 3,
      leftCharacterId,
      peterCharacterId,
      subtitleTemplateId: job.subtitleTemplateId || subtitleTemplateId,
      subtitlePosition: job.subtitlePosition || subtitlePosition,
      hardAdId: job.hardAdId || hardAdId || "",
    });
  };

  const createBatchVariantsFromDraft = async () => {
    if (!batchVariantDraft) {
      return;
    }
    const draft = batchVariantDraft;
    if (!draft.leftCharacterId || !draft.peterCharacterId) {
      toast.error(t("Pick one left track and one Peter appearance."));
      return;
    }
    const count = Math.max(1, Math.min(100, Number(draft.count || 1)));
    setBusy("batch");
    try {
      await videoWorkerApi.batchVariants(draft.jobId, {
        count,
        subtitleTemplateId: draft.subtitleTemplateId,
        subtitlePosition: draft.subtitlePosition,
        selectedCharacterIds: [draft.leftCharacterId, draft.peterCharacterId],
        hardAdId: draft.hardAdId,
      });
      setBatchVariantDraft(null);
      await refreshBootstrap();
      toast.success(count === 1 ? t("Queued 1 variant.") : t("Queued {n} variants.", { n: count }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const resolveRemixDownloadHref = useCallback(async (jobId: string): Promise<string> => {
    const cached = remixDownloadHrefs[jobId];
    if (signedHrefIsFresh(cached)) return cached;
    const links = await videoWorkerApi.remixDownloadLinks([jobId]);
    const href = links[jobId];
    if (!href) throw new Error(t("The signed Remix download link could not be created."));
    setRemixDownloadHrefs((current) => ({ ...current, [jobId]: href }));
    return href;
  }, [remixDownloadHrefs, t]);

  const previewRemixJob = async (jobId: string) => {
    const busyKey = `preview:${jobId}`;
    setBusy(busyKey);
    try {
      await resolveRemixDownloadHref(jobId);
      setPreviewJobId(jobId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const downloadRemixJob = async (job: Job) => {
    const busyKey = `download:${job.id}`;
    setBusy(busyKey);
    try {
      const href = await resolveRemixDownloadHref(job.id);
      const url = new URL(href, window.location.origin);
      url.searchParams.set("download", "1");
      const link = document.createElement("a");
      link.href = url.toString();
      link.target = "_blank";
      link.rel = "noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const downloadJobBundle = async (jobIds: string[], label: string, groupId: string) => {
    if (jobIds.length === 0) {
      return;
    }
    const busyKey = `download-folder:${groupId}`;
    setBusy(busyKey);
    const filename = safeDownloadFilename(label);
    try {
      const response = await fetch("/api/library/bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: jobIds.map((jobId) => `remix:${jobId}`), label }),
      });
      const payload = await response.json().catch(() => ({})) as {
        error?: string;
        bundle?: { href?: string };
      };
      if (!response.ok || !payload.bundle?.href) {
        throw new Error(payload.error || `HTTP ${response.status}`);
      }
      const link = document.createElement("a");
      link.href = payload.bundle.href;
      link.download = filename;
      link.target = "_blank";
      link.rel = "noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
      toast(t("Preparing download: {filename}", { filename }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const cleanupFolderCache = async (jobIds: string[], label: string, groupId: string) => {
    if (jobIds.length === 0) {
      return;
    }
    const confirmed = window.confirm(
      t(
        'Clean intermediate/cache files for "{label}"?\n\nDownloadable MP4 files will be kept. Main remixes keep the minimum files needed for creating variants.',
        { label },
      ),
    );
    if (!confirmed) {
      return;
    }
    const busyKey = `cleanup-folder:${groupId}`;
    setBusy(busyKey);
    try {
      const results = await Promise.allSettled(jobIds.map((jobId) => videoWorkerApi.cleanupJobCache(jobId)));
      let bytesRemoved = 0;
      let filesRemoved = 0;
      let cleanedCount = 0;
      const failures: string[] = [];
      for (const result of results) {
        if (result.status === "rejected") {
          failures.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
          continue;
        }
        const storage = result.value.storage;
        bytesRemoved += Number(storage.bytesRemoved ?? 0);
        filesRemoved += Number(storage.filesRemoved ?? 0);
        if (!storage.skipped) {
          cleanedCount += 1;
        }
      }
      await refreshBootstrap();
      if (cleanedCount > 0) {
        toast.success(
          cleanedCount === 1
            ? t("Cleaned 1 job: {bytes} removed.", { bytes: formatBytes(bytesRemoved) })
            : t("Cleaned {n} jobs: {bytes} removed.", { n: cleanedCount, bytes: formatBytes(bytesRemoved) }),
        );
      } else {
        toast(t("No cache files needed cleanup for {label}.", { label }));
      }
      if (filesRemoved > 0 && bytesRemoved === 0) {
        toast(
          filesRemoved === 1
            ? t("1 small cache file removed.")
            : t("{n} small cache files removed.", { n: filesRemoved }),
        );
      }
      if (failures.length > 0) {
        toast.error(
          failures.length === 1
            ? t("Cleanup skipped 1 job: {error}", { error: failures[0] })
            : t("Cleanup skipped {n} jobs: {error}", { n: failures.length, error: failures[0] }),
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const previewJob = jobs.find((job) => job.id === previewJobId);
  const previewSourceVideo = sourceVideos.find((video) => video.id === previewSourceVideoId) ?? null;

  const openSourcePreview = (videoId: string, trigger: HTMLButtonElement) => {
    sourcePreviewTriggerRef.current = trigger;
    setPreviewSourceVideoId(videoId);
  };

  const closeSourcePreview = () => {
    setPreviewSourceVideoId(null);
    window.requestAnimationFrame(() => sourcePreviewTriggerRef.current?.focus());
  };

  const toggleErrorDetails = (jobId: string) => {
    setExpandedErrorJobIds((current) => {
      const next = new Set(current);
      if (next.has(jobId)) {
        next.delete(jobId);
      } else {
        next.add(jobId);
      }
      return next;
    });
  };

  const toggleGroup = (groupId: string, isExpanded: boolean) => {
    if (isExpanded) {
      setExpandedGroupIds((current) => {
        const next = new Set(current);
        next.delete(groupId);
        return next;
      });
      setCollapsedGroupIds((current) => new Set(current).add(groupId));
      return;
    }
    setCollapsedGroupIds((current) => {
      const next = new Set(current);
      next.delete(groupId);
      return next;
    });
    setExpandedGroupIds((current) => new Set(current).add(groupId));
  };

  const toggleQueuedVariants = (groupId: string) => {
    setExpandedQueuedVariantGroupIds((current) => {
      const next = new Set(current);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  return (
      <div className="flex flex-col gap-6">
        <section className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(300px,0.78fr)_minmax(0,1.22fr)]">
          <div className="grid min-w-0 gap-4">
            <div className="min-w-0 rounded-lg border border-border bg-card p-5">
              <h2 className="text-base font-semibold">{t("1. Add source video")}</h2>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">
                {t("Paste a source video URL or upload an MP4. Selected sources will become remix projects.")}
              </p>
              <div className="mt-4 flex min-w-0 flex-col gap-2 sm:flex-row xl:flex-col 2xl:flex-row">
                <input
                  className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                  value={sourceUrl}
                  onChange={(event) => {
                    setSourceUrl(event.target.value);
                    if (sourceStatus?.tone !== "info") {
                      setSourceStatus(null);
                    }
                  }}
                  placeholder={t("Instagram reel, profile, or direct video URL")}
                  disabled={busy !== null}
                />
                <button
                  type="button"
                  onClick={parseUrl}
                  disabled={Boolean(loadUrlDisabledReason)}
                  title={loadUrlDisabledReason ?? undefined}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {busy === "parse" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Link2 className="h-4 w-4" />
                  )}
                  {busy === "parse" ? t("Loading...") : t("Load URL")}
                </button>
              </div>
              {sourceStatus && (
                <div
                  role={sourceStatus.tone === "error" ? "alert" : "status"}
                  className={`mt-2 text-xs ${
                    sourceStatus.tone === "error"
                      ? "text-red-300"
                      : sourceStatus.tone === "success"
                        ? "text-green-300"
                        : "text-muted-foreground"
                  }`}
                >
                  {sourceStatus.message}
                </div>
              )}
              <div className="mt-3 flex min-w-0 flex-col gap-2 rounded-lg border border-blue-500/20 bg-blue-500/5 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div
                  role={sourceDiscovery.tone === "error" ? "alert" : "status"}
                  className={cn(
                    "min-w-0 text-xs leading-5",
                    sourceDiscovery.tone === "error"
                      ? "text-red-300"
                      : sourceDiscovery.tone === "success"
                        ? "text-green-300"
                        : "text-muted-foreground",
                  )}
                >
                  {sourceDiscovery.message}
                </div>
                <button
                  type="button"
                  onClick={() => void loadPopularSources(true)}
                  disabled={sourceDiscovery.refreshing || busy !== null}
                  className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-blue-500/30 px-3 py-1.5 text-xs font-semibold text-blue-100 hover:bg-blue-500/10 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", sourceDiscovery.refreshing && "animate-spin")} />
                  {sourceDiscovery.refreshing ? t("Finding sources...") : t("Refresh popular sources")}
                </button>
              </div>
              <div className="mt-3">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*"
                  onChange={uploadVideo}
                  disabled={busy !== null}
                  aria-label={t("Upload MP4")}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={Boolean(uploadDisabledReason)}
                  title={uploadDisabledReason ?? undefined}
                  className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy === "upload" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  {busy === "upload" ? t("Uploading...") : t("Upload MP4")}
                </button>
                {uploadStatus && (
                  <div
                    role={uploadStatus.tone === "error" ? "alert" : "status"}
                    className={`mt-2 text-xs ${
                      uploadStatus.tone === "error"
                        ? "text-red-300"
                        : uploadStatus.tone === "success"
                          ? "text-green-300"
                          : "text-muted-foreground"
                    }`}
                  >
                    {uploadStatus.message}
                  </div>
                )}
              </div>

              <div className="mt-4 grid max-h-[340px] gap-2 overflow-auto pr-1">
                {sourceVideos.map((video) => {
                  const selected = selectedVideoIds.has(video.id);
                  const sourceTitle = video.caption || video.sourceLabel || t("Source video");
                  return (
                    <div
                      key={video.id}
                      className={cn(
                        "group flex min-w-0 items-center gap-3 rounded-lg border bg-background p-2.5 transition",
                        selected
                          ? "border-blue-500/60 bg-blue-500/5"
                          : "border-border hover:border-muted-foreground/40 hover:bg-muted/40",
                      )}
                    >
                      <label
                        className="grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-muted focus-within:ring-2 focus-within:ring-blue-500"
                      >
                        <input
                          type="checkbox"
                          className="h-4 w-4"
                          aria-label={t("Select {title}", { title: sourceTitle })}
                          checked={selected}
                          onChange={(event) => {
                            const next = new Set(selectedVideoIds);
                            if (event.target.checked) next.add(video.id);
                            else next.delete(video.id);
                            setSelectedVideoIds(next);
                          }}
                        />
                      </label>
                      <SourceVideoThumbnail
                        video={video}
                        selected={selected}
                        previewLabel={t("Preview {title}", { title: sourceTitle })}
                        onPreview={(trigger) => openSourcePreview(video.id, trigger)}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-2 text-sm font-semibold leading-5">
                          {video.caption || video.sourceLabel}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground">
                          <span>{video.sourceLabel || video.sourceType}</span>
                          {video.durationLabel && <span>{video.durationLabel}</span>}
                          {video.autoDiscovered && video.primaryMetric ? (
                            <span>{t("{count} plays", { count: compactMetric(video.primaryMetric) })}</span>
                          ) : null}
                        </div>
                        {video.sourceRef && (
                          <div className="mt-1 truncate text-[11px] text-muted-foreground/80">
                            {video.sourceRef}
                          </div>
                        )}
                        {video.previewUrl ? (
                          <button
                            type="button"
                            onClick={(event) => openSourcePreview(video.id, event.currentTarget)}
                            className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-blue-500/30 px-2 py-1 text-[11px] font-semibold text-blue-300 hover:bg-blue-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                          >
                            <Play className="h-3 w-3 fill-current" />
                            {t("Preview source")}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {sourceVideos.length === 0 && (
                  <div className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
                    {t("Add a URL or upload a short MP4.")}
                  </div>
                )}
              </div>
            </div>

            <div className="min-w-0 rounded-lg border border-border bg-card p-5">
              <h2 className="text-base font-semibold">{t("2. Output settings")}</h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                <div className="grid gap-4 sm:col-span-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] xl:col-span-1 xl:grid-cols-1 2xl:col-span-2 2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                  <div className="min-w-0">
                    <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                      {t("Subtitle template")}
                    </label>
                    <select
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none"
                      value={subtitleTemplateId}
                      onChange={(event) => setSubtitleTemplateId(event.target.value)}
                    >
                      {subtitleTemplates.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="min-w-0">
                    <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                      {t("Subtitle placement")}
                    </label>
                    <select
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none"
                      value={subtitlePosition}
                      onChange={(event) =>
                        setSubtitlePosition(event.target.value as Job["subtitlePosition"])
                      }
                    >
                      <option value="safe">{t("Character-safe middle subtitles")}</option>
                      <option value="bottom">{t("Character-safe bottom subtitles")}</option>
                      <option value="center">{t("Upper center subtitles")}</option>
                      <option value="none">{t("No subtitles")}</option>
                    </select>
                  </div>
                </div>

                <div>
                  <div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Output mode")}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {(["growth", "ad"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setProjectMode(mode)}
                        className={`rounded-lg border px-3 py-2 text-sm font-semibold ${
                          projectMode === mode
                            ? "border-blue-500 bg-blue-600 text-white"
                            : "border-border hover:bg-muted"
                        }`}
                      >
                        {mode === "growth" ? t("Growth") : t("Soft Ad")}
                      </button>
                    ))}
                  </div>
                </div>

                {projectMode === "ad" && (
                  <div className="sm:col-span-2 xl:col-span-1 2xl:col-span-2">
                    <div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                      {t("Product brief")}
                    </div>
                    <div className="grid gap-3 rounded-lg border border-border bg-background p-3 sm:grid-cols-2">
                      <label className="block text-sm">
                        <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                          {t("Product name")}
                        </span>
                        <input
                          value={adBrief.productName}
                          onChange={(event) => setAdBrief({ productName: event.target.value })}
                          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none"
                          placeholder="InterviewCoder"
                        />
                      </label>
                      <label className="block text-sm">
                        <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                          {t("Product URL")}
                        </span>
                        <input
                          value={adBrief.productUrl}
                          onChange={(event) => setAdBrief({ productUrl: event.target.value })}
                          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none"
                          placeholder="https://..."
                        />
                      </label>
                      <label className="block text-sm sm:col-span-2">
                        <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                          {t("Product summary")}
                        </span>
                        <textarea
                          value={adBrief.productSummary}
                          onChange={(event) => setAdBrief({ productSummary: event.target.value })}
                          className="min-h-20 w-full resize-y rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none"
                          placeholder={t("What the product helps with, in one practical sentence.")}
                        />
                      </label>
                      <label className="block text-sm">
                        <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                          {t("Target audience")}
                        </span>
                        <input
                          value={adBrief.targetAudience}
                          onChange={(event) => setAdBrief({ targetAudience: event.target.value })}
                          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none"
                          placeholder={t("Software engineers preparing interviews")}
                        />
                      </label>
                      <label className="block text-sm">
                        <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                          {t("CTA")}
                        </span>
                        <input
                          value={adBrief.ctaText}
                          onChange={(event) => setAdBrief({ ctaText: event.target.value })}
                          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none"
                          placeholder={t("Comment VC and I will send you the link.")}
                        />
                      </label>
                    </div>
                    {!softAdBriefReady && (
                      <div className="mt-2 text-xs font-medium text-amber-300">
                        {t("Product name plus a summary or URL are required.")}
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Variant mix")}
                  </div>
                  <div className="grid grid-cols-2 items-stretch gap-2">
                    {[
                      ["balanced", "Balanced"],
                      ["same-settings", "Same settings"],
                    ].map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setVariationStrategy(id as "balanced" | "same-settings")}
                        className={`inline-flex min-h-[2.5rem] items-center justify-center rounded-lg border px-3 py-2 text-center text-sm font-semibold leading-tight ${
                          variationStrategy === id
                            ? "border-blue-500 bg-blue-600 text-white"
                            : "border-border hover:bg-muted"
                        }`}
                      >
                        <span className="line-clamp-2">{t(label)}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sm:col-span-2 xl:col-span-1 2xl:col-span-2">
                  <div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Tail Hard Ad")}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setHardAdId("")}
                      className={cn(
                        "rounded-lg border px-3 py-3 text-left transition",
                        !hardAdId
                          ? "border-blue-500 bg-blue-500/10 text-blue-300"
                          : "border-border hover:bg-muted",
                      )}
                    >
                      <span className="block text-sm font-semibold">{t("No Ad")}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">{t("Keep the remix variant only")}</span>
                    </button>
                    {enabledHardAds.map((ad) => {
                      const adDetail = [ad.brand, ad.variant, `${(ad.durationSec || 0).toFixed(1)}s`]
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <button
                          key={ad.id}
                          type="button"
                          onClick={() => setHardAdId(ad.id)}
                          className={cn(
                            "rounded-lg border px-3 py-3 text-left transition",
                            hardAdId === ad.id
                              ? "border-blue-500 bg-blue-500/10 text-blue-300"
                              : "border-border hover:bg-muted",
                          )}
                        >
                          <span className="block truncate text-sm font-semibold" title={ad.label}>
                            {ad.label}
                          </span>
                          <span className="mt-1 line-clamp-2 text-xs text-muted-foreground" title={adDetail}>
                            {adDetail}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {enabledHardAds.length === 0 && (
                    <div className="mt-2 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                      {t("Upload hard ads in Settings to include them in the remix source.")}
                    </div>
                  )}
                </div>
              </div>

              <label
                htmlFor="remix-variant-count"
                className="mb-2 mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
              >
                {t("Variants per source")}
              </label>
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <input
                  id="remix-variant-count"
                  type="number"
                  min={1}
                  max={100}
                  value={variantCount}
                  onChange={(event) => {
                    const count = Number(event.target.value || "1");
                    setVariantCount(Math.max(1, Math.min(100, count)));
                  }}
                  className="rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                />
                <div className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-muted-foreground">
                  {t("{n} total", { n: queuedVariantTotal || variantCount })}
                </div>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {[1, 3, 5, 10].map((count) => (
                  <button
                    key={count}
                    type="button"
                    onClick={() => setVariantCount(count)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                      variantCount === count
                        ? "border-blue-500 bg-blue-500/10 text-blue-400"
                        : "border-border hover:bg-muted"
                    }`}
                  >
                    {count}
                  </button>
                ))}
              </div>

              {preflightResult && (
                <div
                  className={`mt-4 rounded-lg border px-3 py-2 text-sm ${
                    preflightResult.ok
                      ? "border-green-500/30 bg-green-500/10 text-green-100"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-100"
                  }`}
                >
                  <div className="font-semibold">
                    {preflightResult.ok ? t("Remix setup ready") : t("Remix setup needs attention")}
                  </div>
                  <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                    {preflightResult.checks.map((check) => (
                      <li key={check.id} className="flex gap-2">
                        <span
                          className={`mt-0.5 inline-flex h-4 min-w-8 items-center justify-center rounded border px-1 text-[10px] font-semibold ${
                            check.ok
                              ? "border-green-500/40 text-green-300"
                              : "border-amber-500/40 text-amber-300"
                          }`}
                        >
                          {check.ok ? t("OK") : t("FIX")}
                        </span>
                        <span>
                          <span className="font-medium text-foreground">{check.label}: </span>
                          {check.message}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <button
                type="button"
                onClick={createJobs}
                disabled={Boolean(queueDisabledReason)}
                title={queueDisabledReason ?? undefined}
                className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {busy === "queue"
                  ? t("Queueing...")
                  : queuedVariantTotal === 1
                    ? t("Generate 1 remix video")
                    : queuedVariantTotal > 0
                      ? t("Generate {n} remix videos", { n: queuedVariantTotal })
                      : t("Generate remix videos")}
              </button>
              {queueDisabledReason && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {queueDisabledReason}
                </p>
              )}
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-border bg-card p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="text-base font-semibold">{t("3. Choose characters")}</h2>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">
                  {t("Select one left track and one Peter appearance for this remix batch.")}
                </p>
              </div>
              <div className="shrink-0 rounded-lg border border-border bg-background px-3 py-2 text-xs font-semibold text-muted-foreground">
                {selectedSourceCount === 1
                  ? t("1 source selected")
                  : t("{n} sources selected", { n: selectedSourceCount })}
              </div>
            </div>
            <div className="mt-5 grid gap-5">
              <CharacterChoiceGroup
                title={t("Left track")}
                characters={leftCharacters}
                selectedId={selectedLeftCharacterId}
                onSelect={toggleCharacter}
              />
              <CharacterChoiceGroup
                title={t("Peter appearance")}
                characters={peterCharacters}
                selectedId={selectedPeterCharacterId}
                onSelect={toggleCharacter}
              />
            </div>
          </div>
        </section>

        <section className="min-w-0 rounded-lg border border-border bg-card p-5">
          <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="text-base font-semibold">{t("4. Preview and export")}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("Completed remixes show preview and download controls here.")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 lg:justify-end">
              <button
                type="button"
                onClick={toggleAllSelectedJobs}
                disabled={Boolean(selectAllDisabledReason)}
                title={selectAllDisabledReason ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {allSelectableSelected ? t("Clear selection") : t("Select all")}
              </button>
              <button
                type="button"
                onClick={() => void runBatchJobAction("pause")}
                disabled={Boolean(pauseSelectedDisabledReason)}
                title={pauseSelectedDisabledReason ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-yellow-500 px-3 py-2 text-sm font-semibold text-yellow-400 hover:bg-yellow-500 hover:text-black disabled:cursor-not-allowed disabled:opacity-50"
              >
                <StopCircle className="h-4 w-4" />
                {busy === "pause-batch"
                  ? t("Pausing...")
                  : `${t("Pause selected")}${selectedActiveJobIds.length > 0 ? ` (${selectedActiveJobIds.length})` : ""}`}
              </button>
              <button
                type="button"
                onClick={() => void runBatchJobAction("start")}
                disabled={Boolean(startSelectedDisabledReason)}
                title={startSelectedDisabledReason ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-blue-500 px-3 py-2 text-sm font-semibold text-blue-300 hover:bg-blue-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="h-4 w-4" />
                {busy === "start-batch"
                  ? t("Starting...")
                  : `${t("Start selected")}${selectedStartableJobIds.length > 0 ? ` (${selectedStartableJobIds.length})` : ""}`}
              </button>
              <button
                type="button"
                onClick={deleteSelectedJobs}
                disabled={Boolean(deleteSelectedDisabledReason)}
                title={deleteSelectedDisabledReason ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-red-500 px-3 py-2 text-sm font-semibold text-red-400 hover:bg-red-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                {t("Delete selected")}{selectedDeleteCount > 0 ? ` (${selectedDeleteCount})` : ""}
              </button>
              <button
                type="button"
                onClick={() => refreshBootstrap()}
                disabled={busy !== null}
                title={busyActionReason ?? undefined}
                className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className="h-4 w-4" />
                {t("Refresh")}
              </button>
            </div>
          </div>
          <div className="grid gap-5">
            {jobDayGroups.map((dayGroup) => (
              <section key={dayGroup.id} className="min-w-0 rounded-lg border border-border/80 bg-background/40 p-3">
                <div className="flex flex-col gap-2 px-1 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <div className="text-base font-semibold">{t(dayGroup.label)}</div>
                    <div className="mt-1 text-xs text-muted-foreground">{t(dayGroup.detail)}</div>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                    <span>
                      {dayGroup.groups.length === 1
                        ? t("1 folder")
                        : t("{n} folders", { n: dayGroup.groups.length })}
                    </span>
                    <span>
                      {dayGroup.jobCount === 1 ? t("1 item") : t("{n} items", { n: dayGroup.jobCount })}
                    </span>
                    <span>{t("{n} completed", { n: dayGroup.completedCount })}</span>
                    {dayGroup.processingCount > 0 && <span>{t("{n} running", { n: dayGroup.processingCount })}</span>}
                    {dayGroup.queuedCount > 0 && <span>{t("{n} queued", { n: dayGroup.queuedCount })}</span>}
                    {dayGroup.failedCount > 0 && <span>{t("{n} failed", { n: dayGroup.failedCount })}</span>}
                  </div>
                </div>
                <div className="mt-3 grid gap-3">
                  {dayGroup.groups.map((group, groupIndex) => {
                    const groupShouldAutoExpand =
                      group.jobs.length === 1 ||
                      group.processingCount > 0 ||
                      group.failedCount > 0;
                    const groupIsExpanded =
                      expandedGroupIds.has(group.id) ||
                      (groupShouldAutoExpand && !collapsedGroupIds.has(group.id));
                    const downloadableJobIds = group.completedJobs.map((job) => job.id);
                    const cleanableJobIds = group.completedJobs.map((job) => job.id);
                    const groupSelectableJobIds = group.jobs.map((job) => job.id);
                    const groupSelectedCount = groupSelectableJobIds.filter((jobId) =>
                      selectedJobIds.has(jobId),
                    ).length;
                    const groupAllSelected =
                      groupSelectableJobIds.length > 0 &&
                      groupSelectedCount === groupSelectableJobIds.length;
                    const groupPartiallySelected =
                      groupSelectedCount > 0 && groupSelectedCount < groupSelectableJobIds.length;
                    const groupProgress = groupCompletionPercent(group);
                    const groupComplete = group.completedJobs.length === group.jobs.length && group.jobs.length > 0;
                    const primaryJobs = group.jobs.filter((job) => !isVariantJob(job));
                    const variantJobs = group.jobs.filter(isVariantJob);
                    const queuedVariantJobs = variantJobs.filter((job) => job.status === "QUEUED");
                    const visibleVariantJobs = variantJobs.filter((job) => job.status !== "QUEUED");
                    const queuedVariantsExpanded = expandedQueuedVariantGroupIds.has(group.id);
                    const queuedVariantsVisible = queuedVariantsExpanded || queuedVariantJobs.length <= 8;
                    const visibleJobs = [
                      ...primaryJobs,
                      ...visibleVariantJobs,
                      ...(queuedVariantsVisible ? queuedVariantJobs : []),
                    ];

                    return (
                      <article
                        key={group.id}
                        className={cn(
                          "min-w-0 overflow-visible rounded-lg border border-border bg-background shadow-sm",
                          group.failedCount > 0
                            ? "border-l-4 border-l-red-500/70"
                            : group.processingCount > 0
                              ? "border-l-4 border-l-blue-500/70"
                              : groupComplete
                                ? "border-l-4 border-l-green-500/70"
                                : "border-l-4 border-l-border",
                        )}
                      >
                        <div className="grid gap-3 bg-card/60 p-4 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-start">
                          <div className="flex min-w-0 gap-3">
                            <label
                              className={cn(
                                "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border",
                                groupAllSelected || groupPartiallySelected
                                  ? "border-blue-500 bg-blue-500/10 text-blue-300"
                                  : "border-border text-muted-foreground hover:bg-muted",
                                groupSelectableJobIds.length === 0 && "cursor-not-allowed opacity-50",
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={groupAllSelected}
                                disabled={busy !== null || groupSelectableJobIds.length === 0}
                                onChange={() => toggleSelectedGroup(group.jobs)}
                                aria-label={t("Select {title}", { title: group.title })}
                                className="h-4 w-4"
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => toggleGroup(group.id, groupIsExpanded)}
                              aria-expanded={groupIsExpanded}
                              aria-label={
                                groupIsExpanded
                                  ? t("Collapse {title}", { title: group.title })
                                  : t("Expand {title}", { title: group.title })
                              }
                              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background hover:bg-muted"
                            >
                              {groupIsExpanded ? (
                                <ChevronDown className="h-4 w-4 text-muted-foreground" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-muted-foreground" />
                              )}
                            </button>
                            <div className="grid min-w-0 flex-1 gap-2">
                              <div className="flex min-w-0 items-start gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <Folder className="h-4 w-4 shrink-0 text-blue-400" />
                                    <span className="rounded-md border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold text-blue-300">
                                      {t("Parent {n}", { n: groupIndex + 1 })}
                                    </span>
                                    <span className={cn("rounded-md border px-2 py-0.5 text-[11px] font-semibold", groupStatusToneClass(group))}>
                                      {t(groupStatusLabel(group))}
                                    </span>
                                  </div>
                                  {renamingGroupId === group.id ? (
                                    <form
                                      className="mt-1 flex min-w-0 max-w-2xl gap-2"
                                      onSubmit={(event) => {
                                        event.preventDefault();
                                        void renameGroup(group);
                                      }}
                                    >
                                      <input
                                        value={renameDraft}
                                        onChange={(event) => setRenameDraft(event.target.value)}
                                        onKeyDown={(event) => {
                                          if (event.key === "Escape") {
                                            event.preventDefault();
                                            cancelRenameGroup();
                                          }
                                        }}
                                        disabled={busy !== null}
                                        maxLength={140}
                                        autoFocus
                                        className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm font-semibold outline-none focus:border-blue-500"
                                        aria-label={t("Parent folder name")}
                                      />
                                      <button
                                        type="submit"
                                        disabled={busy !== null}
                                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-green-500 text-green-400 hover:bg-green-500 hover:text-white disabled:opacity-50"
                                        aria-label={t("Save parent name")}
                                      >
                                        <Check className="h-3.5 w-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={cancelRenameGroup}
                                        disabled={busy !== null}
                                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted disabled:opacity-50"
                                        aria-label={t("Cancel parent rename")}
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </button>
                                    </form>
                                  ) : (
                                    <span className="mt-1 block truncate text-sm font-semibold">{group.title}</span>
                                  )}
                                </div>
                                {renamingGroupId !== group.id && (
                                  <button
                                    type="button"
                                    onClick={() => openRenameGroup(group)}
                                    disabled={busy !== null}
                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                                    aria-label={t("Rename {title}", { title: group.title })}
                                    title={t("Rename parent")}
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                              <div className="grid gap-2">
                                <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                                  <span>
                                    {group.jobs.length === 1 ? t("1 item") : t("{n} items", { n: group.jobs.length })}
                                  </span>
                                  <span>
                                    {group.variantCount === 1
                                      ? t("1 variant")
                                      : t("{n} variants", { n: group.variantCount })}
                                  </span>
                                  {groupSelectedCount > 0 && (
                                    <span>
                                      {t("{selected}/{total} selected", {
                                        selected: groupSelectedCount,
                                        total: groupSelectableJobIds.length,
                                      })}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="h-1.5 min-w-[8rem] flex-1 overflow-hidden rounded-full bg-muted">
                                    <span
                                      className={cn(
                                        "block h-full transition-[width] duration-200",
                                        group.failedCount > 0
                                          ? "bg-red-500"
                                          : group.processingCount > 0
                                            ? "bg-blue-500"
                                            : groupComplete
                                              ? "bg-green-500"
                                              : "bg-amber-500",
                                      )}
                                      style={{ width: `${groupProgress}%` }}
                                    />
                                  </span>
                                  <span className="w-9 text-right text-[11px] font-semibold text-muted-foreground">
                                    {groupProgress}%
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-2 lg:justify-end">
                            {cleanableJobIds.length > 0 && (
                              <button
                                type="button"
                                onClick={() => void cleanupFolderCache(cleanableJobIds, group.title, group.id)}
                                disabled={busy !== null}
                                className="inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                              >
                                <HardDrive className="h-3.5 w-3.5" />
                                {busy === `cleanup-folder:${group.id}` ? t("Cleaning...") : t("Clean cache")}
                              </button>
                            )}
                            {downloadableJobIds.length > 0 && (
                              <button
                                type="button"
                                onClick={() => void downloadJobBundle(downloadableJobIds, group.title, group.id)}
                                disabled={busy !== null}
                                className="inline-flex items-center justify-center gap-2 rounded-lg border border-green-500 px-3 py-2 text-xs font-semibold text-green-400 hover:bg-green-500 hover:text-white disabled:opacity-50"
                              >
                                <Archive className="h-3.5 w-3.5" />
                                {busy === `download-folder:${group.id}` ? t("Preparing...") : t("Download folder")}
                              </button>
                            )}
                          </div>
                          {group.variantCount > 0 && (
                            <div className="min-w-0 xl:col-span-2 xl:pl-[6.5rem]">
                              <RemixVariantStatusGrid group={group} className="max-w-2xl" />
                            </div>
                          )}
                        </div>

                        {groupIsExpanded && (
                          <div className="border-t border-border">
                            {visibleJobs.map((job) => (
                              <CompactRemixJobRow
                                key={job.id}
                                job={job}
                                selected={selectedJobIds.has(job.id)}
                                disabled={busy !== null}
                                disabledReason={busyActionReason}
                                errorExpanded={expandedErrorJobIds.has(job.id)}
                                onSelect={() => toggleSelectedJob(job.id)}
                                onPreview={() => void previewRemixJob(job.id)}
                                onDownload={() => void downloadRemixJob(job)}
                                onRetry={() => void runJobAction("retry", () => videoWorkerApi.retryJob(job.id))}
                                onStop={() => stopJobWithConfirmation(job)}
                                onCreateVariants={() => openBatchVariantDialog(job)}
                                onDelete={() => deleteJobWithConfirmation(job)}
                                onToggleError={() => toggleErrorDetails(job.id)}
                              />
                            ))}

                            {queuedVariantJobs.length > 8 && (
                              <div className="border-t border-border/60 px-3 py-2">
                                <button
                                  type="button"
                                  onClick={() => toggleQueuedVariants(group.id)}
                                  className="inline-flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
                                >
                                  {queuedVariantsExpanded ? (
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5" />
                                  )}
                                  {queuedVariantsExpanded
                                    ? t("Hide {n} queued variants", { n: queuedVariantJobs.length })
                                    : t("Show {n} queued variants", { n: queuedVariantJobs.length })}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
            {jobDayGroups.length === 0 && (
              <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                {t("Generate a remix to see progress, preview, and download controls here.")}
              </div>
            )}
          </div>
        </section>

        {batchVariantDraft && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="batch-variants-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onClick={() => {
              if (busy !== "batch") {
                setBatchVariantDraft(null);
              }
            }}
          >
            <section
              className="w-full max-w-2xl rounded-lg border border-border bg-card shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-border px-5 py-4">
                <div className="min-w-0">
                  <h2 id="batch-variants-title" className="text-base font-semibold">
                    {t("Create variants")}
                  </h2>
                  <p className="mt-1 truncate text-xs text-muted-foreground">{batchVariantDraft.title}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setBatchVariantDraft(null)}
                  disabled={busy === "batch"}
                  aria-label={t("Close create variants")}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted disabled:opacity-50"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid gap-4 px-5 py-5 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Variant count")}
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={batchVariantDraft.count}
                    onChange={(event) => {
                      const count = Number(event.target.value || "1");
                      setBatchVariantDraft((current) =>
                        current ? { ...current, count: Math.max(1, Math.min(100, count)) } : current,
                      );
                    }}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                  />
                </label>

                <label className="block text-sm">
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Left track")}
                  </span>
                  <select
                    value={batchVariantDraft.leftCharacterId}
                    onChange={(event) =>
                      setBatchVariantDraft((current) =>
                        current ? { ...current, leftCharacterId: event.target.value } : current,
                      )
                    }
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                  >
                    {leftCharacters.map((character) => (
                      <option key={character.id} value={character.id}>
                        {character.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-sm">
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Peter appearance")}
                  </span>
                  <select
                    value={batchVariantDraft.peterCharacterId}
                    onChange={(event) =>
                      setBatchVariantDraft((current) =>
                        current ? { ...current, peterCharacterId: event.target.value } : current,
                      )
                    }
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                  >
                    {peterCharacters.map((character) => (
                      <option key={character.id} value={character.id}>
                        {character.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-sm">
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Tail Hard Ad")}
                  </span>
                  <select
                    value={batchVariantDraft.hardAdId}
                    onChange={(event) =>
                      setBatchVariantDraft((current) =>
                        current ? { ...current, hardAdId: event.target.value } : current,
                      )
                    }
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                  >
                    <option value="">{t("No Ad")}</option>
                    {enabledHardAds.map((ad) => (
                      <option key={ad.id} value={ad.id}>
                        {[ad.label, ad.brand, ad.variant].filter(Boolean).join(" - ")}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-sm">
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Subtitle template")}
                  </span>
                  <select
                    value={batchVariantDraft.subtitleTemplateId}
                    onChange={(event) =>
                      setBatchVariantDraft((current) =>
                        current ? { ...current, subtitleTemplateId: event.target.value } : current,
                      )
                    }
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                  >
                    {subtitleTemplates.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-sm sm:col-span-2">
                  <span className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                    {t("Subtitle placement")}
                  </span>
                  <select
                    value={batchVariantDraft.subtitlePosition}
                    onChange={(event) =>
                      setBatchVariantDraft((current) =>
                        current
                          ? { ...current, subtitlePosition: event.target.value as Job["subtitlePosition"] }
                          : current,
                      )
                    }
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                  >
                    <option value="safe">{t("Character-safe middle subtitles")}</option>
                    <option value="bottom">{t("Character-safe bottom subtitles")}</option>
                    <option value="center">{t("Upper center subtitles")}</option>
                    <option value="none">{t("No subtitles")}</option>
                  </select>
                </label>
              </div>
              <div className="flex justify-end gap-2 border-t border-border px-5 py-4">
                <button
                  type="button"
                  onClick={() => setBatchVariantDraft(null)}
                  disabled={busy === "batch"}
                  className="rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50"
                >
                  {t("Cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => void createBatchVariantsFromDraft()}
                  disabled={
                    busy !== null ||
                    !batchVariantDraft.leftCharacterId ||
                    !batchVariantDraft.peterCharacterId
                  }
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                  {busy === "batch" ? t("Queueing...") : t("Create variants")}
                </button>
              </div>
            </section>
          </div>
        )}

        {previewSourceVideo ? (
          <SourceVideoPreviewDialog
            key={previewSourceVideo.id}
            video={previewSourceVideo}
            onClose={closeSourcePreview}
          />
        ) : null}

        {previewJob && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="remix-preview-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onClick={() => setPreviewJobId(null)}
          >
            <section
              className="grid h-[92dvh] max-h-[92dvh] w-full max-w-4xl grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-border px-5 py-4">
                <div className="min-w-0">
                  <h2 id="remix-preview-title" className="text-base font-semibold">
                    {t("Preview remix output")}
                  </h2>
                  <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">{previewJob.title}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewJobId(null)}
                  aria-label={t("Close preview")}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid min-h-0 grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden bg-black p-4">
                {signedHrefIsFresh(remixDownloadHrefs[previewJob.id]) ? (
                  <video
                    src={remixDownloadHrefs[previewJob.id]}
                    controls
                    playsInline
                    preload="metadata"
                    className="h-full min-h-0 w-full rounded-lg bg-black object-contain"
                  />
                ) : (
                  <p className="p-6 text-sm text-white/70">{t("Preparing signed preview...")}</p>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
  );
}
