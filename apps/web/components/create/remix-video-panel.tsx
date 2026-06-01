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
import { videoWorkerApi } from "@/lib/videoWorkerApi";
import { useAppStore } from "@/stores/app-store";
import type { Character, Job, SourceVideo } from "@/types";

function normalizeSourceVideo(raw: any): SourceVideo {
  return {
    id: String(raw.id || raw.shortcode || `source_${Date.now()}`),
    shortcode: raw.shortcode,
    caption: raw.caption || raw.title || "",
    posterUrl: raw.posterUrl || raw.poster_url || "",
    previewUrl: raw.previewUrl || raw.preview_url || "",
    sourceType: raw.sourceType || raw.source_type || "video",
    sourceLabel: raw.sourceLabel || raw.source_label || "Source video",
    sourceRef: raw.sourceRef || raw.source_ref || "",
    durationLabel: raw.durationLabel || raw.duration_label || "",
    durationSec: raw.durationSec || raw.duration_sec || 0,
    timestamp: raw.timestamp || new Date().toISOString(),
    publishedAt: raw.publishedAt || raw.published_at || "",
  };
}

function normalizeCharacters(raw: any[]): Character[] {
  return raw.map((character) => ({
    id: String(character.id),
    label: character.label || character.name || character.id,
    slot: character.slot === "right" ? "right" : "left",
    assetPath: character.assetPath || character.asset_path || "",
    previewUrl: character.previewUrl || character.preview_url || "",
    voiceId: character.voiceId || character.voice_id || "",
    description: character.description || "",
    brandName: character.brandName || character.brand_name || "",
    kitId: character.kitId || character.kit_id || "",
    uploaded: Boolean(character.uploaded),
  }));
}

function normalizeJob(raw: any): Job {
  return {
    id: String(raw.id),
    title: raw.title || raw.id || "Video job",
    status: raw.status || "QUEUED",
    phase: raw.phase || "",
    progress: raw.progress || 0,
    sourceVideoId: raw.sourceVideoId,
    sourceType: raw.sourceType,
    sourceLabel: raw.sourceLabel,
    sourceRef: raw.sourceRef,
    posterSeed: raw.posterSeed,
    originalPath: raw.originalPath,
    workDir: raw.workDir,
    finalPath: raw.finalPath,
    previewUrl: raw.previewUrl,
    outputLabel: raw.outputLabel,
    errorMessage: raw.errorMessage,
    creditsCost: raw.creditsCost || 0,
    creditsRefunded: Boolean(raw.creditsRefunded),
    selectedCharacterIds: raw.selectedCharacterIds || [],
    subtitleTemplateId: raw.subtitleTemplateId || "signal-yellow",
    subtitlePosition: raw.subtitlePosition || "bottom",
    resolution: raw.resolution || "1080x1920",
    projectMode: raw.projectMode || "growth",
    videoStyleId: raw.videoStyleId,
    scriptInputMode: raw.scriptInputMode || "topic",
    productName: raw.productName,
    productSummary: raw.productSummary,
    productUrl: raw.productUrl,
    targetAudience: raw.targetAudience,
    ctaText: raw.ctaText,
    editorStateJson: raw.editorState ? JSON.stringify(raw.editorState) : raw.editorStateJson,
    fixStateJson: raw.fixState ? JSON.stringify(raw.fixState) : raw.fixStateJson,
    parentJobId: raw.parentJobId,
    variantIndex: raw.variantIndex,
    durationLabel: raw.durationLabel,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || new Date().toISOString(),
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
  const [busy, setBusy] = useState<string | null>(null);
  const [previewJobId, setPreviewJobId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeJobs = useMemo(
    () => jobs.filter((job) => job.status === "QUEUED" || job.status === "PROCESSING"),
    [jobs],
  );
  const selectedSourceCount = selectedVideoIds.size;
  const queuedVariantTotal = selectedSourceCount * variantCount;

  const refreshBootstrap = useCallback(async () => {
    const data = await videoWorkerApi.bootstrap();
    if (Array.isArray(data.jobs)) {
      setJobs(data.jobs.map(normalizeJob));
    }
    if (Array.isArray(data.characters) || Array.isArray(data.subtitleTemplates)) {
      const normalizedCharacters = normalizeCharacters((data.characters as any[]) || []);
      setConfig({
        characters: normalizedCharacters,
        subtitleTemplates: ((data.subtitleTemplates as any[]) || []).map((template) => ({
          id: template.id,
          label: template.label || template.name || template.id,
          category: template.category || "static",
        })),
        creditPacks: ((data.creditPacks as any[]) || []).map((pack) => ({
          id: pack.id,
          credits: pack.credits,
          bonus: pack.bonus || pack.bonusCredits || 0,
          price: pack.price || pack.priceLabel || "$0",
          priceValue: pack.priceValue || 0,
          popular: Boolean(pack.popular),
        })),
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
      const payload = (await videoWorkerApi.parseInstagram(sourceUrl.trim())) as any;
      const videos = ((payload.videos || payload.sourceVideos || []) as any[]).map(normalizeSourceVideo);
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
    try {
      const payload = (await videoWorkerApi.uploadVideo(file)) as any;
      const videos = ((payload.sourceVideos || payload.videos || []) as any[]).map(normalizeSourceVideo);
      setSourceVideos([...sourceVideos, ...videos]);
      setSelectedVideoIds((current) => new Set([...current, ...videos.map((video) => video.id)]));
      toast.success(`Uploaded ${file.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const toggleCharacter = (characterId: string) => {
    const current = selectedCharacterIds.includes(characterId)
      ? selectedCharacterIds.filter((id) => id !== characterId)
      : [...selectedCharacterIds, characterId].slice(-2);
    setSelectedCharacterIds(current);
  };

  const createJobs = async () => {
    if (selectedVideoIds.size === 0 || selectedCharacterIds.length !== 2) {
      toast.error("Select at least one source video and exactly two characters.");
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
      const payload = (await videoWorkerApi.createJobs({
        sourceVideos: selected,
        selectedCharacterIds,
        subtitleTemplateId,
        subtitlePosition,
        projectMode,
        videoStyleId: "educational",
        scriptInputMode: "remix",
        variantCount,
      })) as any;
      setJobs(((payload.jobs || []) as any[]).map(normalizeJob));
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

  return (
      <div className="flex flex-col gap-6">
        <section className="grid gap-4 lg:grid-cols-[1fr_0.9fr]">
          <div className="rounded-lg border border-border bg-card p-5">
            <h2 className="mb-4 text-base font-semibold">Source Intake</h2>
            <div className="flex gap-2">
              <input
                className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                value={sourceUrl}
                onChange={(event) => setSourceUrl(event.target.value)}
                placeholder="Instagram URL or source URL"
              />
              <button
                type="button"
                onClick={parseUrl}
                disabled={busy === "parse"}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                <Link2 className="h-4 w-4" />
                Fetch
              </button>
            </div>
            <div className="mt-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="video/*"
                onChange={uploadVideo}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy === "upload"}
                className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50"
              >
                <Upload className="h-4 w-4" />
                Upload MP4
              </button>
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

          <div className="rounded-lg border border-border bg-card p-5">
            <h2 className="mb-4 text-base font-semibold">Render Setup</h2>
            <div className="grid grid-cols-2 gap-3">
              {characters.map((character) => (
                <button
                  key={character.id}
                  type="button"
                  onClick={() => toggleCharacter(character.id)}
                  className={`rounded-lg border p-3 text-left text-sm transition ${
                    selectedCharacterIds.includes(character.id)
                      ? "border-blue-500 bg-blue-500/10 text-blue-400"
                      : "border-border bg-background hover:bg-muted"
                  }`}
                >
                  <div className="font-medium">{character.label}</div>
                  <div className="text-xs text-muted-foreground">{character.slot}</div>
                </button>
              ))}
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
              Mode
            </label>
            <div className="grid grid-cols-3 gap-2">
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
              <select
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                value={subtitlePosition}
                onChange={(event) =>
                  setSubtitlePosition(event.target.value as "bottom" | "center" | "none")
                }
              >
                <option value="bottom">Bottom</option>
                <option value="center">Center</option>
                <option value="none">None</option>
              </select>
            </div>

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

            <button
              type="button"
              onClick={createJobs}
              disabled={busy === "queue"}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              Queue selected videos
            </button>
          </div>
        </section>

        <section className="rounded-lg border border-border bg-card p-5">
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
              <article key={job.id} className="rounded-lg border border-border bg-background p-4">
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
                      <div className="mt-2 text-xs text-red-400">{job.errorMessage}</div>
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
                    <button
                      type="button"
                      onClick={() => {
                        const count = Number(window.prompt("How many variants?", "3") || "0");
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
                      More variants
                    </button>
                    <a
                      href={videoWorkerApi.fixUi(job.id)}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-muted"
                    >
                      Fix
                    </a>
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
