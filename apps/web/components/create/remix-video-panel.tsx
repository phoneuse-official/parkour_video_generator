"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  FileVideo,
  Link2,
  RefreshCw,
  RotateCcw,
  Send,
  StopCircle,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { summarizeRemixJobError } from "@/lib/remixJobErrors";
import { buildBrowserVideoWorkerMediaUrl, videoWorkerApi } from "@/lib/videoWorkerApi";
import { useAppStore } from "@/stores/app-store";
import type {
  Character,
  Job,
  JobStatus,
  ProjectMode,
  ScriptInputMode,
  SourceVideo,
  SubtitleTemplate,
} from "@/types";

type ApiRecord = Record<string, unknown>;
type RemixPreflightResult = Awaited<ReturnType<typeof videoWorkerApi.preflightRemix>>;

const JOB_STATUSES: JobStatus[] = ["QUEUED", "PROCESSING", "COMPLETED", "FAILED"];
const PROJECT_MODES: ProjectMode[] = ["growth", "ad"];
const SCRIPT_INPUT_MODES: ScriptInputMode[] = ["topic", "script", "reference", "remix"];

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
  return value === "center" || value === "safe" || value === "none" ? value : "safe";
}

function projectModeValue(value: unknown): ProjectMode {
  return PROJECT_MODES.includes(value as ProjectMode) ? (value as ProjectMode) : "growth";
}

function scriptInputModeValue(value: unknown): ScriptInputMode {
  return SCRIPT_INPUT_MODES.includes(value as ScriptInputMode) ? (value as ScriptInputMode) : "topic";
}

function normalizeSourceVideo(raw: unknown): SourceVideo {
  const source = asRecord(raw);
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
  };
}

function normalizeCharacters(raw: unknown[]): Character[] {
  return raw.map((item) => {
    const character = asRecord(item);
    return {
      id: stringValue(character.id),
      label: stringValue(character.label ?? character.name ?? character.id),
      slot: character.slot === "right" ? "right" : "left",
      assetPath: stringValue(field(character, "assetPath", "asset_path")),
      previewUrl: buildBrowserVideoWorkerMediaUrl(stringValue(field(character, "previewUrl", "preview_url"))),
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
    parentJobId: optionalString(job.parentJobId),
    variantIndex: optionalNumber(job.variantIndex),
    durationLabel: optionalString(job.durationLabel),
    createdAt: stringValue(job.createdAt, new Date().toISOString()),
    updatedAt: stringValue(job.updatedAt, new Date().toISOString()),
  };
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
  } = useAppStore();
  const [sourceUrl, setSourceUrl] = useState("");
  const [selectedVideoIds, setSelectedVideoIds] = useState<Set<string>>(new Set());
  const [variantCount, setVariantCount] = useState(1);
  const [variationStrategy, setVariationStrategy] = useState<"balanced" | "same-settings">("balanced");
  const [busy, setBusy] = useState<string | null>(null);
  const [previewJobId, setPreviewJobId] = useState<string | null>(null);
  const [expandedErrorJobIds, setExpandedErrorJobIds] = useState<Set<string>>(new Set());
  const [preflightResult, setPreflightResult] = useState<RemixPreflightResult | null>(null);
  const [uploadStatus, setUploadStatus] = useState<{
    tone: "info" | "success" | "error";
    message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
  const canQueue = selectedSourceCount > 0 && Boolean(selectedLeftCharacterId && selectedPeterCharacterId) && busy === null;

  const refreshBootstrap = useCallback(async () => {
    const data = await videoWorkerApi.bootstrap();
    if (Array.isArray(data.jobs)) {
      setJobs(data.jobs.map(normalizeJob));
    }
    if (Array.isArray(data.characters) || Array.isArray(data.subtitleTemplates)) {
      const normalizedCharacters = normalizeCharacters(arrayValue(data.characters));
      setConfig({
        characters: normalizedCharacters,
        subtitleTemplates: arrayValue(data.subtitleTemplates).map(normalizeSubtitleTemplate),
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
    if (!sourceUrl.trim()) {
      return;
    }
    setBusy("parse");
    try {
      const payload = asRecord(await videoWorkerApi.parseInstagram(sourceUrl.trim()));
      const videos = arrayValue(payload.videos ?? payload.sourceVideos).map(normalizeSourceVideo);
      setSourceVideos(videos);
      setSelectedVideoIds(new Set(videos.map((video) => video.id)));
      toast.success(`Found ${videos.length} source video${videos.length === 1 ? "" : "s"}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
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
    setUploadStatus({ tone: "info", message: `Uploading ${file.name}...` });
    try {
      const payload = asRecord(await videoWorkerApi.uploadVideo(file));
      const videos = arrayValue(payload.sourceVideos ?? payload.videos).map(normalizeSourceVideo);
      if (videos.length === 0) {
        throw new Error("Upload finished, but no source video was returned.");
      }
      setSourceVideos([...sourceVideos, ...videos]);
      setSelectedVideoIds((current) => new Set([...current, ...videos.map((video) => video.id)]));
      setUploadStatus({
        tone: "success",
        message: `Uploaded ${videos.length} local video${videos.length === 1 ? "" : "s"} from ${file.name}.`,
      });
      toast.success(`Uploaded ${file.name}`);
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
      toast.error("Select at least one source video and one Peter appearance.");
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
        variantCount,
        variationStrategy,
      };
      const preflight = await videoWorkerApi.preflightRemix(requestPayload);
      setPreflightResult(preflight);
      if (!preflight.ok) {
        toast.error(preflight.blockingIssues[0] || "Remix setup needs attention before queueing.");
        return;
      }
      const payload = await videoWorkerApi.createJobs(requestPayload);
      setJobs(arrayValue(payload.jobs).map(normalizeJob));
      toast.success(
        `Queued ${queuedVariantTotal} remix video${queuedVariantTotal === 1 ? "" : "s"}.`,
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

  const previewJob = jobs.find((job) => job.id === previewJobId);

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

  return (
      <div className="flex flex-col gap-6">
        <section className="grid min-w-0 gap-4 lg:grid-cols-[1fr_0.9fr]">
          <div className="min-w-0 rounded-lg border border-border bg-card p-5">
            <h2 className="mb-4 text-base font-semibold">Source videos</h2>
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
              <input
                className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                value={sourceUrl}
                onChange={(event) => setSourceUrl(event.target.value)}
                placeholder="Instagram reel, profile, or direct video URL"
              />
              <button
                type="button"
                onClick={parseUrl}
                disabled={busy === "parse"}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                <Link2 className="h-4 w-4" />
                Load URL
              </button>
            </div>
            <div className="mt-3">
              <label
                role="button"
                aria-disabled={busy === "upload"}
                className={`relative inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-semibold ${
                  busy === "upload" ? "opacity-50" : "cursor-pointer hover:bg-muted"
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*"
                  onChange={uploadVideo}
                  disabled={busy === "upload"}
                  aria-label="Upload MP4"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                />
                <Upload className="h-4 w-4" />
                {busy === "upload" ? "Uploading..." : "Upload MP4"}
              </label>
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

            <div className="mt-5 grid gap-3">
              {sourceVideos.map((video) => (
                <label
                  key={video.id}
                  className="flex items-start gap-3 rounded-lg border border-border bg-background p-3"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={selectedVideoIds.has(video.id)}
                    onChange={(event) => {
                      const next = new Set(selectedVideoIds);
                      if (event.target.checked) next.add(video.id);
                      else next.delete(video.id);
                      setSelectedVideoIds(next);
                    }}
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{video.caption || video.sourceLabel}</div>
                    <div className="text-xs text-muted-foreground">
                      {video.sourceType} {video.durationLabel ? `- ${video.durationLabel}` : ""}
                    </div>
                  </div>
                </label>
              ))}
              {sourceVideos.length === 0 && (
                <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                  Add a URL or upload a short MP4.
                </div>
              )}
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-border bg-card p-5">
            <h2 className="mb-4 text-base font-semibold">Render settings</h2>
            <div className="grid gap-4">
              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  Left track
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {leftCharacters.map((character) => (
                    <button
                      key={character.id}
                      type="button"
                      onClick={() => toggleCharacter(character.id)}
                      className={`rounded-lg border p-3 text-left text-sm transition ${
                        selectedLeftCharacterId === character.id
                          ? "border-blue-500 bg-blue-500/10 text-blue-400"
                          : "border-border bg-background hover:bg-muted"
                      }`}
                    >
                      {character.previewUrl ? (
                        <div
                          aria-hidden="true"
                          className="mb-3 aspect-[3/4] max-h-32 rounded-md border border-border bg-muted bg-contain bg-center bg-no-repeat"
                          style={{ backgroundImage: `url(${character.previewUrl})` }}
                        />
                      ) : null}
                      <div className="font-medium">{character.label}</div>
                      <div className="text-xs text-muted-foreground">{character.description}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  Peter appearance
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {peterCharacters.map((character) => (
                    <button
                      key={character.id}
                      type="button"
                      onClick={() => toggleCharacter(character.id)}
                      className={`rounded-lg border p-3 text-left text-sm transition ${
                        selectedPeterCharacterId === character.id
                          ? "border-blue-500 bg-blue-500/10 text-blue-400"
                          : "border-border bg-background hover:bg-muted"
                      }`}
                    >
                      {character.previewUrl ? (
                        <div
                          aria-hidden="true"
                          className="mb-3 aspect-[3/4] max-h-36 rounded-md border border-border bg-muted bg-contain bg-center bg-no-repeat"
                          style={{ backgroundImage: `url(${character.previewUrl})` }}
                        />
                      ) : null}
                      <div className="font-medium">{character.label}</div>
                      <div className="text-xs text-muted-foreground">{character.description}</div>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="mb-2 mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Subtitle template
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

            <label className="mb-2 mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Output mode
            </label>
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
                  {mode === "growth" ? "Growth" : "Soft Ad"}
                </button>
              ))}
            </div>

            <label className="mb-2 mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Subtitle placement
            </label>
            <select
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none"
              value={subtitlePosition}
              onChange={(event) =>
                setSubtitlePosition(event.target.value as Job["subtitlePosition"])
              }
            >
              <option value="safe">Safe lower-middle subtitles</option>
              <option value="bottom">Bottom subtitles</option>
              <option value="center">Center subtitles</option>
              <option value="none">No subtitles</option>
            </select>

            <label
              htmlFor="remix-variant-count"
              className="mb-2 mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
            >
              Variants per source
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
                {queuedVariantTotal || variantCount} total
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

            <label className="mb-2 mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Variant mix
            </label>
            <div className="grid grid-cols-2 gap-2">
              {[
                ["balanced", "Balanced mix"],
                ["same-settings", "Same settings"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setVariationStrategy(id as "balanced" | "same-settings")}
                  className={`rounded-lg border px-3 py-2 text-sm font-semibold ${
                    variationStrategy === id
                      ? "border-blue-500 bg-blue-600 text-white"
                      : "border-border hover:bg-muted"
                  }`}
                >
                  {label}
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
                  {preflightResult.ok ? "Remix setup ready" : "Remix setup needs attention"}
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
                        {check.ok ? "OK" : "FIX"}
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
              disabled={!canQueue}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              Queue selected videos
            </button>
          </div>
        </section>

        <section className="min-w-0 rounded-lg border border-border bg-card p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Jobs</h2>
            <button
              type="button"
              onClick={() => refreshBootstrap()}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          </div>
          <div className="grid gap-3">
            {jobs.map((job) => (
              <article key={job.id} className="min-w-0 rounded-lg border border-border bg-background p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <FileVideo className="h-4 w-4 text-blue-400" />
                      <h3 className="text-sm font-semibold">{job.title}</h3>
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {job.status} - {job.phase || "Queued"} - {job.progress}%
                    </div>
                    {job.errorMessage && (
                      <div
                        className={`mt-3 rounded-lg border px-3 py-2 text-sm ${
                          summarizeRemixJobError(job.errorMessage).tone === "warning"
                            ? "border-amber-500/30 bg-amber-500/10 text-amber-100"
                            : "border-red-500/30 bg-red-500/10 text-red-100"
                        }`}
                      >
                        {(() => {
                          const summary = summarizeRemixJobError(job.errorMessage);
                          const expanded = expandedErrorJobIds.has(job.id);
                          return (
                            <>
                              <div className="font-semibold">{summary.title}</div>
                              <p className="mt-1 leading-5 text-muted-foreground">
                                {summary.message}
                              </p>
                              {summary.canShowDetails && (
                                <button
                                  type="button"
                                  onClick={() => toggleErrorDetails(job.id)}
                                  className="mt-2 rounded-md border border-border px-2 py-1 text-xs font-semibold text-foreground hover:bg-muted"
                                >
                                  {expanded ? "Hide details" : "Show details"}
                                </button>
                              )}
                              {expanded && (
                                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-black/40 p-2 text-[11px] leading-5 text-red-100">
                                  {job.errorMessage}
                                </pre>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {job.status === "COMPLETED" && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPreviewJobId(job.id)}
                          className="rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-muted"
                        >
                          Preview
                        </button>
                        <a
                          href={videoWorkerApi.downloadJob(job.id)}
                          className="inline-flex items-center gap-2 rounded-lg border border-green-500 px-3 py-2 text-xs font-semibold text-green-400 hover:bg-green-500 hover:text-white"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download
                        </a>
                      </>
                    )}
                    {job.status !== "PROCESSING" && (
                      <button
                        type="button"
                        onClick={() => runJobAction("retry", () => videoWorkerApi.retryJob(job.id))}
                        className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-muted"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Retry
                      </button>
                    )}
                    {job.status === "PROCESSING" && (
                      <button
                        type="button"
                        onClick={() => runJobAction("stop", () => videoWorkerApi.stopJob(job.id))}
                        className="inline-flex items-center gap-2 rounded-lg border border-yellow-500 px-3 py-2 text-xs font-semibold text-yellow-400"
                      >
                        <StopCircle className="h-3.5 w-3.5" />
                        Stop
                      </button>
                    )}
                    {job.status === "COMPLETED" && (
                      <button
                        type="button"
                        onClick={() => {
                          const count = Number(window.prompt("How many new variants?", "3") || "0");
                          if (count > 0) {
                            void runJobAction("batch", () =>
                              videoWorkerApi.batchVariants(job.id, {
                                count,
                                subtitleTemplateId,
                                subtitlePosition,
                                selectedCharacterIds,
                              }),
                            );
                          }
                        }}
                        className="rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-muted"
                      >
                        Create variants
                      </button>
                    )}
                    {job.status === "COMPLETED" && job.projectMode === "growth" && !job.parentJobId && (
                      <a
                        href={videoWorkerApi.fixUi(job.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-muted"
                      >
                        Fix segments
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => runJobAction("delete", () => videoWorkerApi.deleteJob(job.id))}
                      className="inline-flex items-center gap-2 rounded-lg border border-red-500 px-3 py-2 text-xs font-semibold text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            ))}
            {jobs.length === 0 && (
              <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                Queue a source video to see worker jobs here.
              </div>
            )}
          </div>
        </section>

        {previewJob && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="remix-preview-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onClick={() => setPreviewJobId(null)}
          >
            <section
              className="max-h-[92vh] w-full max-w-4xl overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-border px-5 py-4">
                <div>
                  <h2 id="remix-preview-title" className="text-base font-semibold">
                    Preview remix output
                  </h2>
                  <p className="mt-1 text-xs text-muted-foreground">{previewJob.title}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewJobId(null)}
                  aria-label="Close preview"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid max-h-[calc(92vh-73px)] place-items-center overflow-auto bg-black p-4">
                <video
                  src={videoWorkerApi.downloadJob(previewJob.id)}
                  controls
                  className="aspect-[9/16] max-h-[78vh] w-full rounded-lg bg-black object-contain"
                />
              </div>
            </section>
          </div>
        )}
      </div>
  );
}
