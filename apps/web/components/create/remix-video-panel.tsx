"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Send,
  Upload,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  RemixBatchVariantDialog,
  type RemixBatchVariantDraft,
} from "@/components/create/remix-batch-variant-dialog";
import { RemixActiveJobsSummary } from "@/components/create/remix-active-jobs-summary";
import { RemixCharacterStage } from "@/components/create/remix-character-stage";
import { RemixJobHistorySection } from "@/components/create/remix-job-history-section";
import { RemixOutputPreviewDialog } from "@/components/create/remix-output-preview-dialog";
import {
  arrayValue,
  asRecord,
  buildRemixJobGroups,
  compactMetric,
  defaultPopularSourceIds,
  formatBytes,
  isExclusiveJob,
  mergeSourceVideos,
  normalizeCharacters,
  normalizeHardAd,
  normalizeJob,
  normalizeSourceVideo,
  normalizeSubtitleTemplate,
  replaceAutomaticSourceVideos,
  safeDownloadFilename,
  signedHrefIsFresh,
  type RemixJobGroup,
} from "@/components/create/remix-panel-model";
import { RemixSourceVideoThumbnail } from "@/components/create/remix-source-video-thumbnail";
import {
  RemixWizardProgress,
  type RemixWizardStep,
} from "@/components/create/remix-wizard-progress";
import { SourceVideoPreviewDialog } from "@/components/create/source-video-preview-dialog";
import { useT } from "@/lib/i18n";
import {
  excludePausedBrandHardAds,
  isPausedBrandText,
} from "@/lib/activeHardAds";
import { applyHardAdMediaHealth } from "@/lib/hardAdHealth";
import {
  parseRemixHandoff,
  REMIX_HANDOFF_STORAGE_KEY,
} from "@/lib/remixHandoff";
import { cn } from "@/lib/utils";
import { compactVideoTitle } from "@/lib/videoTitles";
import {
  buildBrowserVideoWorkerMediaUrl,
  videoWorkerApi,
} from "@/lib/videoWorkerApi";
import { useAppStore } from "@/stores/app-store";
import type { Character, Job, SourceVideo } from "@/types";

type RemixPreflightResult = Awaited<ReturnType<typeof videoWorkerApi.preflightRemix>>;
type RemixBootstrapPayload = Awaited<ReturnType<typeof videoWorkerApi.bootstrap>>;
type RefreshJobsOptions = { freshAfterInflight?: boolean };
type RemixVideoPanelProps = { view?: "create" | "jobs" };

const WIZARD_STEP_QUERY: Record<RemixWizardStep, string> = {
  1: "source",
  2: "characters",
  3: "output",
};

function wizardStepFromQuery(value: string | null): RemixWizardStep {
  if (value === "characters") return 2;
  if (value === "output") return 3;
  return 1;
}

function removeStepNumber(value: string): string {
  return value.replace(/^\d+\.\s*/, "");
}

function focusWizardStep(step: RemixWizardStep): void {
  window.requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>(`[data-remix-wizard-step="${step}"] h2`)
      ?.focus();
  });
}

export function RemixVideoPanel({ view = "create" }: RemixVideoPanelProps) {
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
  const router = useRouter();
  const t = useT();
  const [wizardStep, setWizardStep] = useState<RemixWizardStep>(1);
  const [sourceUrl, setSourceUrl] = useState("");
  const [selectedVideoIds, setSelectedVideoIds] = useState<Set<string>>(
    new Set(),
  );
  const [variantCount, setVariantCount] = useState(1);
  const [variationStrategy, setVariationStrategy] = useState<
    "balanced" | "same-settings"
  >("balanced");
  const [hardAdId, setHardAdId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [previewSourceVideoId, setPreviewSourceVideoId] = useState<
    string | null
  >(null);
  const [previewJobId, setPreviewJobId] = useState<string | null>(null);
  const [remixDownloadHrefs, setRemixDownloadHrefs] = useState<
    Record<string, string>
  >({});
  const [batchVariantDraft, setBatchVariantDraft] =
    useState<RemixBatchVariantDraft | null>(null);
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [expandedErrorJobIds, setExpandedErrorJobIds] = useState<Set<string>>(
    new Set(),
  );
  const [preflightResult, setPreflightResult] =
    useState<RemixPreflightResult | null>(null);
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
  const outputPreviewTriggerRef = useRef<HTMLButtonElement>(null);
  const sourceDiscoveryRunIdRef = useRef(0);
  const sourceDiscoverySleepCancelRef = useRef<(() => void) | null>(null);
  const refreshJobsPromiseRef = useRef<Promise<RemixBootstrapPayload> | null>(
    null,
  );

  const activeJobs = useMemo(
    () =>
      jobs.filter(
        (job) => job.status === "QUEUED" || job.status === "PROCESSING",
      ),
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
  const selectedLeftCharacterId =
    selectedCharacterIds.find((id) => characterById.get(id)?.slot === "left") ??
    "";
  const selectedPeterCharacterId =
    selectedCharacterIds.find(
      (id) => characterById.get(id)?.slot === "right",
    ) ?? "";
  const selectedLeftCharacter = characterById.get(selectedLeftCharacterId);
  const selectedPeterCharacter = characterById.get(selectedPeterCharacterId);
  const selectedSubtitleTemplate = subtitleTemplates.find(
    (template) => template.id === subtitleTemplateId,
  );
  const selectedSourceCount = selectedVideoIds.size;
  const queuedVariantTotal = selectedSourceCount * variantCount;
  const charactersReady = Boolean(
    selectedLeftCharacterId && selectedPeterCharacterId,
  );
  const remixBusyDisabledReason =
    busy !== null ? t("Wait for the current Remix action to finish.") : null;
  const loadUrlDisabledReason = remixBusyDisabledReason
    ? remixBusyDisabledReason
    : !sourceUrl.trim()
      ? t("Paste a source video URL before loading.")
      : null;
  const softAdBriefReady =
    projectMode !== "ad" ||
    Boolean(
      adBrief.productName.trim() &&
      (adBrief.productSummary.trim() || adBrief.productUrl.trim()),
    );
  const enabledHardAds = useMemo(
    () => hardAds.filter((ad) => ad.enabled),
    [hardAds],
  );
  const selectedHardAd = enabledHardAds.find((ad) => ad.id === hardAdId);
  useEffect(() => {
    if (hardAdId && !enabledHardAds.some((ad) => ad.id === hardAdId))
      setHardAdId("");
  }, [enabledHardAds, hardAdId]);
  const queueDisabledReason = remixBusyDisabledReason
    ? remixBusyDisabledReason
    : selectedSourceCount === 0
      ? t(
          "Load or upload at least one source video before generating remix videos.",
        )
      : !selectedLeftCharacterId || !selectedPeterCharacterId
        ? t("Choose both character tracks before generating remix videos.")
        : !softAdBriefReady
          ? t("Complete the ad brief before generating remix videos.")
          : null;
  const wizardNextDisabledReason =
    busy !== null
      ? remixBusyDisabledReason
      : wizardStep === 1 && selectedSourceCount === 0
        ? t(
            "Load or upload at least one source video before generating remix videos.",
          )
        : wizardStep === 2 && !charactersReady
          ? t("Choose both character tracks before generating remix videos.")
          : null;
  // Exclusive queue jobs render through their own company/day panel on the
  // jobs page — keep them out of the remix racks so they never show twice.
  const jobGroups = useMemo(
    () => buildRemixJobGroups(jobs.filter((job) => !isExclusiveJob(job))),
    [jobs],
  );
  const allSelectableJobIds = useMemo(() => jobs.map((job) => job.id), [jobs]);
  const allSelectableJobIdSet = useMemo(
    () => new Set(allSelectableJobIds),
    [allSelectableJobIds],
  );
  const allDeletableJobIds = useMemo(
    () =>
      jobs.filter((job) => job.status !== "PROCESSING").map((job) => job.id),
    [jobs],
  );
  const allDeletableJobIdSet = useMemo(
    () => new Set(allDeletableJobIds),
    [allDeletableJobIds],
  );
  const selectedJobs = useMemo(
    () => jobs.filter((job) => selectedJobIds.has(job.id)),
    [jobs, selectedJobIds],
  );
  const selectedActiveJobIds = useMemo(
    () =>
      selectedJobs
        .filter((job) => job.status === "QUEUED" || job.status === "PROCESSING")
        .map((job) => job.id),
    [selectedJobs],
  );
  const selectedStartableJobIds = useMemo(
    () =>
      selectedJobs
        .filter((job) => job.status === "FAILED" || job.status === "PAUSED" || job.status === "QUEUED")
        .map((job) => job.id),
    [selectedJobs],
  );
  const selectedDeletableJobIds = useMemo(
    () =>
      selectedJobs
        .filter((job) => allDeletableJobIdSet.has(job.id))
        .map((job) => job.id),
    [allDeletableJobIdSet, selectedJobs],
  );
  const selectedDeleteCount = selectedDeletableJobIds.length;
  const uploadDisabledReason = remixBusyDisabledReason;
  const busyActionReason = remixBusyDisabledReason;
  const pauseSelectedDisabledReason =
    busyActionReason ??
    (selectedActiveJobIds.length === 0
      ? t("Select queued or processing Remix jobs before pausing.")
      : null);
  const startSelectedDisabledReason =
    busyActionReason ??
    (selectedStartableJobIds.length === 0
      ? t("Select paused, failed, or queued Remix jobs before starting them.")
      : null);
  const deleteSelectedDisabledReason =
    busyActionReason ??
    (selectedDeleteCount === 0
      ? t(
          "Select completed, failed, queued, or stopped Remix jobs before deleting.",
        )
      : null);

  const loadPopularSources = useCallback(
    async (forceRefresh = false) => {
      const runId = sourceDiscoveryRunIdRef.current + 1;
      sourceDiscoveryRunIdRef.current = runId;
      sourceDiscoverySleepCancelRef.current?.();
      setSourceDiscovery({
        refreshing: true,
        tone: "info",
        message: forceRefresh
          ? t("Refreshing popular source videos...")
          : t("Loading popular source videos..."),
      });
      try {
        let payload = forceRefresh
          ? await videoWorkerApi.refreshRemixSources(30)
          : await videoWorkerApi.getRemixSources(30);
        if (sourceDiscoveryRunIdRef.current !== runId) return;
        if (
          !forceRefresh &&
          !payload.refreshing &&
          (payload.catalogStale === true ||
            arrayValue(payload.sources).length === 0)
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
            const nextVideos = replaceAutomaticSourceVideos(
              current,
              discovered,
            );
            const availableIds = new Set(nextVideos.map((video) => video.id));
            setSourceVideos(nextVideos);
            setSelectedVideoIds((selected) => {
              const retained = new Set(
                [...selected].filter((id) => availableIds.has(id)),
              );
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
          throw new Error(
            t(
              "Source discovery is taking longer than expected. It will continue in the background.",
            ),
          );
        }
        if (payload.error) {
          throw new Error(payload.error);
        }
        if (discovered.length === 0) {
          const current = useAppStore.getState().sourceVideos;
          const nextVideos = replaceAutomaticSourceVideos(current, []);
          const availableIds = new Set(nextVideos.map((video) => video.id));
          setSourceVideos(nextVideos);
          setSelectedVideoIds(
            (selected) =>
              new Set([...selected].filter((id) => availableIds.has(id))),
          );
          setSourceDiscovery({
            refreshing: false,
            tone: "error",
            message: t(
              "No unused high-play Reels are available yet. Refresh to try again.",
            ),
          });
          return;
        }
        const failedAuthors = Object.keys(payload.errorsByAuthor ?? {}).length;
        setSourceDiscovery({
          refreshing: false,
          tone: failedAuthors > 0 ? "info" : "success",
          message:
            failedAuthors > 0
              ? t(
                  "Loaded {n} popular Reels; {failed} creator profiles could not be refreshed.",
                  {
                    n: discovered.length,
                    failed: failedAuthors,
                  },
                )
              : t(
                  "Loaded {n} unused high-play Reels from the trusted creator list.",
                  { n: discovered.length },
                ),
        });
      } catch (error) {
        if (sourceDiscoveryRunIdRef.current !== runId) return;
        setSourceDiscovery({
          refreshing: false,
          tone: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [setSourceVideos, t],
  );

  const applyBootstrapJobs = useCallback(
    (data: RemixBootstrapPayload) => {
      if (Array.isArray(data.jobs)) {
        setJobs(data.jobs.map(normalizeJob));
      }
    },
    [setJobs],
  );

  const refreshJobs = useCallback(async (options: RefreshJobsOptions = {}) => {
    if (options.freshAfterInflight && refreshJobsPromiseRef.current) {
      try {
        await refreshJobsPromiseRef.current;
      } catch {
        // A user-requested refresh still gets one fresh attempt below.
      }
    }
    if (refreshJobsPromiseRef.current) {
      return refreshJobsPromiseRef.current;
    }
    const request = videoWorkerApi.bootstrap().then((data) => {
      applyBootstrapJobs(data);
      return data;
    });
    const trackedRequest = request.finally(() => {
      if (refreshJobsPromiseRef.current === trackedRequest) {
        refreshJobsPromiseRef.current = null;
      }
    });
    refreshJobsPromiseRef.current = trackedRequest;
    return trackedRequest;
  }, [applyBootstrapJobs]);

  const refreshJobsFresh = useCallback(
    () => refreshJobs({ freshAfterInflight: true }),
    [refreshJobs],
  );

  const applyBootstrapConfig = useCallback(
    async (data: RemixBootstrapPayload) => {
      if (
        Array.isArray(data.characters) ||
        Array.isArray(data.subtitleTemplates) ||
        Array.isArray(data.hardAds)
      ) {
        const normalizedCharacters = normalizeCharacters(
          arrayValue(data.characters),
        ).filter(
          (character) =>
            !isPausedBrandText(
              character.id,
              character.label,
              character.brandName,
              character.assetPath,
              character.description,
            ),
        );
        const hardAdHealth = await applyHardAdMediaHealth(
          excludePausedBrandHardAds(
            arrayValue(data.hardAds).map(normalizeHardAd),
          ),
          buildBrowserVideoWorkerMediaUrl,
        );
        setConfig({
          characters: normalizedCharacters,
          subtitleTemplates: arrayValue(data.subtitleTemplates).map(
            normalizeSubtitleTemplate,
          ),
          hardAds: hardAdHealth.hardAds,
        });
        if (useAppStore.getState().selectedCharacterIds.length === 0) {
          const left = normalizedCharacters.find(
            (character) => character.slot === "left",
          );
          const right = normalizedCharacters.find(
            (character) => character.slot === "right",
          );
          if (left && right) {
            setSelectedCharacterIds([left.id, right.id]);
          }
        }
      }
    },
    [setConfig, setSelectedCharacterIds],
  );

  const loadInitialBootstrap = useCallback(async () => {
    const data = await refreshJobs();
    await applyBootstrapConfig(data);
  }, [applyBootstrapConfig, refreshJobs]);

  useEffect(() => {
    loadInitialBootstrap().catch((error) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
  }, [loadInitialBootstrap]);

  useEffect(() => {
    if (view !== "create") {
      return;
    }
    void loadPopularSources(false);
    return () => {
      sourceDiscoveryRunIdRef.current += 1;
      sourceDiscoverySleepCancelRef.current?.();
    };
  }, [loadPopularSources, view]);

  useEffect(() => {
    const handoff = parseRemixHandoff(
      window.sessionStorage.getItem(REMIX_HANDOFF_STORAGE_KEY),
    );
    if (!handoff || handoff.sourceVideos.length === 0) {
      return;
    }
    if (view !== "create") {
      router.replace("/create?mode=remix");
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
          : t("Loaded {n} rendered videos from Studio.", {
              n: normalizedVideos.length,
            }),
    });
    toast.success(t("Studio render loaded for Remix variants."));
  }, [router, setSourceVideos, t, view]);

  useEffect(() => {
    if (view !== "create") return;
    const syncWizardStepFromUrl = (event?: PopStateEvent) => {
      const requestedStep = wizardStepFromQuery(
        new URL(window.location.href).searchParams.get("step"),
      );
      const allowedStep =
        requestedStep === 1 ||
        (requestedStep === 2 && selectedSourceCount > 0) ||
        (requestedStep === 3 && selectedSourceCount > 0 && charactersReady)
          ? requestedStep
          : 1;
      if (allowedStep !== requestedStep) {
        const url = new URL(window.location.href);
        url.searchParams.set("step", WIZARD_STEP_QUERY[allowedStep]);
        window.history.replaceState(null, "", url);
      }
      setWizardStep(allowedStep);
      if (event) focusWizardStep(allowedStep);
    };
    syncWizardStepFromUrl();
    window.addEventListener("popstate", syncWizardStepFromUrl);
    return () =>
      window.removeEventListener("popstate", syncWizardStepFromUrl);
  }, [charactersReady, selectedSourceCount, view]);

  useEffect(() => {
    if (characters.length === 0) {
      return;
    }
    const left =
      selectedCharacterIds.find(
        (id) => characterById.get(id)?.slot === "left",
      ) ??
      leftCharacters[0]?.id ??
      "";
    const right =
      selectedCharacterIds.find(
        (id) => characterById.get(id)?.slot === "right",
      ) ??
      peterCharacters.find((character) => character.id === "peter_interviewcoder")?.id ??
      peterCharacters[0]?.id ??
      "";
    const next = [left, right].filter(Boolean);
    if (next.length > 0 && next.join("|") !== selectedCharacterIds.join("|")) {
      setSelectedCharacterIds(next);
    }
  }, [
    characterById,
    characters.length,
    leftCharacters,
    peterCharacters,
    selectedCharacterIds,
    setSelectedCharacterIds,
  ]);

  useEffect(() => {
    const hasActiveJobs = activeJobs.length > 0;
    const pollIntervalMs = hasActiveJobs
      ? view === "jobs"
        ? 4_000
        : 12_000
      : 30_000;
    const poll = () => {
      if (document.visibilityState === "visible" && busy === null) {
        refreshJobs().catch(() => undefined);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        poll();
      }
    };
    const interval = window.setInterval(poll, pollIntervalMs);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activeJobs.length, busy, refreshJobs, view]);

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
      const videos = arrayValue(payload.videos ?? payload.sourceVideos).map(
        normalizeSourceVideo,
      );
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
    setUploadStatus({
      tone: "info",
      message: t("Uploading {name}...", { name: file.name }),
    });
    try {
      const payload = asRecord(await videoWorkerApi.uploadVideo(file));
      const videos = arrayValue(payload.sourceVideos ?? payload.videos).map(
        normalizeSourceVideo,
      );
      if (videos.length === 0) {
        throw new Error(
          t("Upload finished, but no source video was returned."),
        );
      }
      setSourceVideos(
        mergeSourceVideos(useAppStore.getState().sourceVideos, videos),
      );
      setSelectedVideoIds(
        (current) => new Set([...current, ...videos.map((video) => video.id)]),
      );
      setUploadStatus({
        tone: "success",
        message:
          videos.length === 1
            ? t("Uploaded 1 local video from {name}.", { name: file.name })
            : t("Uploaded {n} local videos from {name}.", {
                n: videos.length,
                name: file.name,
              }),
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
    const left =
      character.slot === "left"
        ? characterId
        : selectedLeftCharacterId || leftCharacters[0]?.id || "";
    const right =
      character.slot === "right"
        ? characterId
        : selectedPeterCharacterId || peterCharacters[0]?.id || "";
    setSelectedCharacterIds([left, right].filter(Boolean));
  };
  const createJobs = async () => {
    if (
      selectedVideoIds.size === 0 ||
      !selectedLeftCharacterId ||
      !selectedPeterCharacterId
    ) {
      toast.error(
        t("Select at least one source video and one Peter appearance."),
      );
      return;
    }
    setBusy("queue");
    try {
      const selected = sourceVideos
        .filter((video) => selectedVideoIds.has(video.id))
        .map((video) => ({
          ...video,
          title: compactVideoTitle(video.caption || video.sourceLabel, "Minecraft parkour source"),
          selected: true,
        }));
      const requestPayload = {
        sourceVideos: selected,
        selectedCharacterIds: [
          selectedLeftCharacterId,
          selectedPeterCharacterId,
        ],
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
        toast.error(
          preflight.blockingIssues[0] ||
            t("Remix setup needs attention before queueing."),
        );
        return;
      }
      const payload = await videoWorkerApi.createJobs(requestPayload);
      setJobs(arrayValue(payload.jobs).map(normalizeJob));
      await refreshJobsFresh();
      const queuedSourceIds = new Set(selected.map((video) => video.id));
      setSourceVideos(
        useAppStore
          .getState()
          .sourceVideos.filter((video) => !queuedSourceIds.has(video.id)),
      );
      setSelectedVideoIds(new Set());
      await loadPopularSources(false);
      const queuedMessage = projectMode === "growth" && variantCount > 1
        ? t("Safety test started. {n} videos will be released only after it passes.", { n: queuedVariantTotal })
        : queuedVariantTotal === 1
          ? t("Queued 1 remix video.")
          : t("Queued {n} remix videos.", { n: queuedVariantTotal });
      toast.success(queuedMessage);
      if (view === "create") {
        router.push("/jobs#remix-jobs");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const runJobAction = async (
    label: string,
    action: () => Promise<unknown>,
  ) => {
    setBusy(label);
    try {
      await action();
      await refreshJobsFresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const deleteJobWithConfirmation = (job: Job) => {
    const confirmed = window.confirm(
      t(
        'Delete "{title}"?\n\nThis removes the worker job record and cannot be undone.',
        {
          title: job.title,
        },
      ),
    );
    if (!confirmed) {
      return;
    }
    void runJobAction("delete", () => videoWorkerApi.deleteJob(job.id));
  };

  const stopJobWithConfirmation = (job: Job) => {
    const confirmed = window.confirm(
      t(
        'Stop "{title}"?\n\nThis pauses the active Remix worker job and may leave partial working files in place.',
        {
          title: job.title,
        },
      ),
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

  const clearSelectedJobs = useCallback(() => {
    setSelectedJobIds(new Set());
  }, []);

  const toggleAllSelectedJobs = (visibleJobs: Job[]) => {
    const visibleJobIds = visibleJobs
      .filter((job) => allSelectableJobIdSet.has(job.id))
      .map((job) => job.id);
    if (visibleJobIds.length === 0) return;
    setSelectedJobIds((current) => {
      const next = new Set(current);
      const allVisibleSelected = visibleJobIds.every((jobId) => next.has(jobId));
      for (const jobId of visibleJobIds) {
        if (allVisibleSelected) {
          next.delete(jobId);
        } else {
          next.add(jobId);
        }
      }
      return next;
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
      }
      await refreshJobsFresh();
      const skippedCount = Array.isArray(result.skipped)
        ? result.skipped.length
        : 0;
      const deletedCount = Array.isArray(result.deleted)
        ? result.deleted.length
        : 0;
      if (deletedCount > 0) {
        toast.success(
          deletedCount === 1
            ? t("Deleted 1 job.")
            : t("Deleted {n} jobs.", { n: deletedCount }),
        );
      }
      if (skippedCount > 0) {
        const reason =
          typeof result.skipped?.[0]?.reason === "string"
            ? `: ${result.skipped[0].reason}`
            : "";
        toast.error(
          skippedCount === 1
            ? t("1 processing job skipped{reason}.", { reason })
            : t("{n} processing jobs skipped{reason}.", {
                n: skippedCount,
                reason,
              }),
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const runBatchJobAction = async (action: "pause" | "start") => {
    const jobIds =
      action === "pause" ? selectedActiveJobIds : selectedStartableJobIds;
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
      }
      await refreshJobsFresh();
      const changedCount = Array.isArray(result.changed)
        ? result.changed.length
        : 0;
      const skippedCount = Array.isArray(result.skipped)
        ? result.skipped.length
        : 0;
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
        const reason =
          typeof result.skipped?.[0]?.reason === "string"
            ? `: ${result.skipped[0].reason}`
            : "";
        toast.error(
          skippedCount === 1
            ? t("1 selected job skipped{reason}.", { reason })
            : t("{n} selected jobs skipped{reason}.", {
                n: skippedCount,
                reason,
              }),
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
      }
      await refreshJobsFresh();
      setRenamingGroupId(null);
      setRenameDraft("");
      const changedCount = Array.isArray(result.changed)
        ? result.changed.length
        : group.jobs.length;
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
    job.selectedCharacterIds.find(
      (id) => characterById.get(id)?.slot === slot,
    ) ?? "";

  const openBatchVariantDialog = (job: Job) => {
    const leftCharacterId =
      selectedCharacterForSlot(job, "left") ||
      selectedLeftCharacterId ||
      leftCharacters[0]?.id ||
      "";
    const peterCharacterId =
      selectedCharacterForSlot(job, "right") ||
      selectedPeterCharacterId ||
      peterCharacters[0]?.id ||
      "";
    setBatchVariantDraft({
      jobId: job.id,
      title: job.title,
      count: 3,
      leftCharacterId,
      peterCharacterId,
      subtitleTemplateId: job.subtitleTemplateId || subtitleTemplateId,
      subtitlePosition: job.subtitlePosition || subtitlePosition,
      // A top-up inherits only the master's ad contract. Never let a separate
      // create-form selection silently attach an ad to an ad-free lineage.
      hardAdId: job.hardAdId || "",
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
      await refreshJobsFresh();
      toast.success(
        count === 1
          ? t("Queued 1 variant.")
          : t("Queued {n} variants.", { n: count }),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const resolveRemixDownloadHref = useCallback(
    async (jobId: string, force = false): Promise<string> => {
      const cached = remixDownloadHrefs[jobId];
      if (!force && signedHrefIsFresh(cached)) return cached;
      const links = await videoWorkerApi.remixDownloadLinks([jobId]);
      const href = links[jobId];
      if (!href)
        throw new Error(
          t("The signed Remix download link could not be created."),
        );
      setRemixDownloadHrefs((current) => ({ ...current, [jobId]: href }));
      return href;
    },
    [remixDownloadHrefs, t],
  );

  const previewRemixJob = async (jobId: string) => {
    if (document.activeElement instanceof HTMLButtonElement) {
      outputPreviewTriggerRef.current = document.activeElement;
    }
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

  const downloadJobBundle = async (
    jobIds: string[],
    label: string,
    groupId: string,
  ) => {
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
        body: JSON.stringify({
          ids: jobIds.map((jobId) => `remix:${jobId}`),
          label,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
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

  const cleanupFolderCache = async (
    jobIds: string[],
    label: string,
    groupId: string,
  ) => {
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
      const results = await Promise.allSettled(
        jobIds.map((jobId) => videoWorkerApi.cleanupJobCache(jobId)),
      );
      let bytesRemoved = 0;
      let filesRemoved = 0;
      let cleanedCount = 0;
      const failures: string[] = [];
      for (const result of results) {
        if (result.status === "rejected") {
          failures.push(
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason),
          );
          continue;
        }
        const storage = result.value.storage;
        bytesRemoved += Number(storage.bytesRemoved ?? 0);
        filesRemoved += Number(storage.filesRemoved ?? 0);
        if (!storage.skipped) {
          cleanedCount += 1;
        }
      }
      await refreshJobsFresh();
      if (cleanedCount > 0) {
        toast.success(
          cleanedCount === 1
            ? t("Cleaned 1 job: {bytes} removed.", {
                bytes: formatBytes(bytesRemoved),
              })
            : t("Cleaned {n} jobs: {bytes} removed.", {
                n: cleanedCount,
                bytes: formatBytes(bytesRemoved),
              }),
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
            : t("Cleanup skipped {n} jobs: {error}", {
                n: failures.length,
                error: failures[0],
              }),
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const previewJob = jobs.find((job) => job.id === previewJobId);
  const previewHref = previewJob
    ? remixDownloadHrefs[previewJob.id]
    : undefined;
  const previewSourceVideo =
    sourceVideos.find((video) => video.id === previewSourceVideoId) ?? null;

  const openSourcePreview = (videoId: string, trigger: HTMLButtonElement) => {
    sourcePreviewTriggerRef.current = trigger;
    setPreviewSourceVideoId(videoId);
  };

  const closeSourcePreview = () => {
    setPreviewSourceVideoId(null);
    window.requestAnimationFrame(() =>
      sourcePreviewTriggerRef.current?.focus(),
    );
  };

  const closeOutputPreview = () => {
    setPreviewJobId(null);
    window.requestAnimationFrame(() =>
      outputPreviewTriggerRef.current?.focus(),
    );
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

  const goToWizardStep = (step: RemixWizardStep) => {
    if (step === wizardStep) return;
    setWizardStep(step);
    const url = new URL(window.location.href);
    url.searchParams.set("step", WIZARD_STEP_QUERY[step]);
    window.history.pushState(null, "", url);
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "auto" });
    });
    focusWizardStep(step);
  };

  return (
    <div className="flex flex-col gap-6">
      {view === "create" ? (
        <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_18.5rem]">
          <div
            data-spatial-workbench="studio"
            data-spatial-surface="content"
            className="min-w-0 overflow-hidden rounded-[26px] border border-white/[0.08] [.light_&]:border-white/90 xl:grid xl:grid-cols-[13.5rem_minmax(0,1fr)]"
          >
            <div className="min-w-0 border-b border-white/[0.07] [.light_&]:border-[#DCE2EA] xl:border-b-0 xl:border-r">
              <RemixWizardProgress
                currentStep={wizardStep}
                selectedSourceCount={selectedSourceCount}
                charactersReady={charactersReady}
                onStepChange={goToWizardStep}
              />
            </div>
            <div className="min-w-0">
          <section className="min-w-0">
            <div className="grid min-w-0 gap-4">
              <div
                data-remix-wizard-step="1"
                data-spatial-reveal
                hidden={wizardStep !== 1}
                className="min-w-0 p-5 sm:p-6"
              >
                <h2
                  tabIndex={-1}
                  className="text-base font-semibold outline-none"
                >
                  {removeStepNumber(t("1. Add source video"))}
                </h2>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">
                  {t(
                    "Paste a source video URL or upload an MP4. Selected sources will become remix projects.",
                  )}
                </p>
                <div className="mt-4 flex min-w-0 flex-col gap-2 sm:flex-row">
                  <input
                    type="url"
                    inputMode="url"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-label={t(
                      "Instagram reel, profile, or direct video URL",
                    )}
                    className="min-w-0 flex-1 rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base text-[#F3F5F7] outline-none transition focus:border-[#6375F5] focus:ring-2 focus:ring-[#6375F5]/15 [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:text-[#18212B] [.light_&]:focus:border-[#4B5FDD] sm:text-sm"
                    value={sourceUrl}
                    onChange={(event) => {
                      setSourceUrl(event.target.value);
                      if (sourceStatus?.tone !== "info") {
                        setSourceStatus(null);
                      }
                    }}
                    placeholder={t(
                      "Instagram reel, profile, or direct video URL",
                    )}
                    disabled={busy !== null}
                  />
                  <button
                    data-spatial-primary
                    type="button"
                    onClick={parseUrl}
                    disabled={Boolean(loadUrlDisabledReason)}
                    title={loadUrlDisabledReason ?? undefined}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] bg-[#6375F5] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#7383F7] disabled:cursor-not-allowed disabled:bg-[#2A303A] disabled:text-[#818A97] [.light_&]:bg-[#4B5FDD] [.light_&]:disabled:bg-[#E4E8EE] [.light_&]:disabled:text-[#7A8492]"
                  >
                    {busy === "parse" ? (
                      <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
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
                        ? "text-red-300 [.light_&]:text-red-700"
                        : sourceStatus.tone === "success"
                          ? "text-green-300 [.light_&]:text-green-700"
                          : "text-muted-foreground"
                    }`}
                  >
                    {sourceStatus.message}
                  </div>
                )}
                <div className="mt-3 flex min-w-0 flex-col gap-2 border-y border-white/[0.07] py-3 sm:flex-row sm:items-center sm:justify-between [.light_&]:border-[#E4E8EE]">
                  <div
                    role={sourceDiscovery.tone === "error" ? "alert" : "status"}
                    className={cn(
                      "min-w-0 text-xs leading-5",
                      sourceDiscovery.tone === "error"
                        ? "text-red-300 [.light_&]:text-red-700"
                        : sourceDiscovery.tone === "success"
                          ? "text-green-300 [.light_&]:text-green-700"
                          : "text-muted-foreground",
                    )}
                  >
                    {sourceDiscovery.message}
                  </div>
                  <button data-spatial-control data-spatial-button="glass"
                    type="button"
                    onClick={() => void loadPopularSources(true)}
                    disabled={sourceDiscovery.refreshing || busy !== null}
                    className="inline-flex shrink-0 items-center justify-center gap-2 rounded-[8px] px-2 py-1.5 text-xs font-semibold text-[#AAB2BE] transition hover:bg-white/[0.05] hover:text-white disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:text-[#687383] [.light_&]:hover:bg-[#F1F3F6] [.light_&]:hover:text-[#18212B]"
                  >
                    <RefreshCw
                      className={cn(
                        "h-3.5 w-3.5",
                        sourceDiscovery.refreshing &&
                          "animate-spin motion-reduce:animate-none",
                      )}
                    />
                    {sourceDiscovery.refreshing
                      ? t("Finding sources...")
                      : t("Refresh popular sources")}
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
                  <button data-spatial-control data-spatial-button="glass"
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={Boolean(uploadDisabledReason)}
                    title={uploadDisabledReason ?? undefined}
                    className="inline-flex items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 py-2 text-sm font-semibold text-[#C9D0D9] transition hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50 [.light_&]:border-[#DDE3EA] [.light_&]:text-[#344054] [.light_&]:hover:bg-[#F4F6F8]"
                  >
                    {busy === "upload" ? (
                      <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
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
                          ? "text-red-300 [.light_&]:text-red-700"
                          : uploadStatus.tone === "success"
                            ? "text-green-300 [.light_&]:text-green-700"
                            : "text-muted-foreground"
                      }`}
                    >
                      {uploadStatus.message}
                    </div>
                  )}
                </div>

                <div data-spatial-inset className="mt-5 max-h-[360px] overflow-auto rounded-[14px] border border-white/[0.07] bg-[#0D1117] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB]">
                  {sourceVideos.map((video) => {
                    const selected = selectedVideoIds.has(video.id);
                    const sourceTitle =
                      video.caption || video.sourceLabel || t("Source video");
                    return (
                      <div
                        key={video.id}
                        className={cn(
                          "group flex min-w-0 items-center gap-3 border-b border-white/[0.06] px-3 py-3 transition last:border-b-0 [.light_&]:border-[#E4E8EE]",
                          selected
                            ? "bg-[#6375F5]/[0.08] [.light_&]:bg-[#EEF0FF]"
                            : "hover:bg-white/[0.025] [.light_&]:hover:bg-white",
                        )}
                      >
                        <label className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-[8px] hover:bg-white/[0.05] focus-within:ring-2 focus-within:ring-[#6375F5] [.light_&]:hover:bg-[#EEF1F5] [.light_&]:focus-within:ring-[#4B5FDD]">
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-[#6375F5] [.light_&]:accent-[#4B5FDD]"
                            aria-label={t("Select {title}", {
                              title: sourceTitle,
                            })}
                            checked={selected}
                            onChange={(event) => {
                              const next = new Set(selectedVideoIds);
                              if (event.target.checked) next.add(video.id);
                              else next.delete(video.id);
                              setSelectedVideoIds(next);
                            }}
                          />
                        </label>
                        <RemixSourceVideoThumbnail
                          video={video}
                          selected={selected}
                          previewLabel={t("Preview {title}", {
                            title: sourceTitle,
                          })}
                          onPreview={(trigger) =>
                            openSourcePreview(video.id, trigger)
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <div className="line-clamp-2 text-sm font-semibold leading-5">
                            {video.caption || video.sourceLabel}
                          </div>
                          <div className="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground">
                            <span>{video.sourceLabel || video.sourceType}</span>
                            {video.durationLabel && (
                              <span>{video.durationLabel}</span>
                            )}
                            {video.autoDiscovered && video.primaryMetric ? (
                              <span>
                                {t("{count} plays", {
                                  count: compactMetric(video.primaryMetric),
                                })}
                              </span>
                            ) : null}
                          </div>
                          {video.previewUrl ? (
                            <button
                              data-spatial-control
                              type="button"
                              onClick={(event) =>
                                openSourcePreview(video.id, event.currentTarget)
                              }
                              className="mt-1 inline-flex min-h-11 items-center gap-1.5 rounded-[9px] px-1 text-xs font-semibold text-[#9CA8FF] transition hover:text-white [.light_&]:text-[#4B5FDD] [.light_&]:hover:text-[#3144B8] lg:min-h-0"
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
                    <div className="p-7 text-center text-sm text-muted-foreground">
                      {t("Add a URL or upload a short MP4.")}
                    </div>
                  )}
                </div>
              </div>

              <div
              data-remix-wizard-step="3"
              data-spatial-reveal
              hidden={wizardStep !== 3}
                className="min-w-0 p-5 sm:p-6"
              >
                <h2
                  tabIndex={-1}
                  className="text-base font-semibold outline-none"
                >
                  {t("Review and export")}
                </h2>
                <div className="mt-5 border-y border-white/[0.07] py-4 text-sm [.light_&]:border-[#E4E8EE]">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold text-[#F3F5F7] [.light_&]:text-[#18212B]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#6375F5]" aria-hidden="true" />
                    <span>
                    {selectedSourceCount === 1
                      ? t("1 source selected")
                      : t("{n} sources selected", { n: selectedSourceCount })}
                    </span>
                    <span className="text-[#566170]" aria-hidden="true">·</span>
                    <span>{projectMode === "growth" ? t("Growth") : t("Soft Ad")}</span>
                    <span className="text-[#566170]" aria-hidden="true">·</span>
                    <span>{t("{n} total", { n: queuedVariantTotal || variantCount })}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[#8993A1] [.light_&]:text-[#687383]">
                  {selectedLeftCharacter ? (
                    <span>
                      {selectedLeftCharacter.label}
                    </span>
                  ) : null}
                  {selectedPeterCharacter ? (
                    <span>
                      {selectedPeterCharacter.label}
                    </span>
                  ) : null}
                  <span>
                    {selectedSubtitleTemplate?.label || t("Subtitle template")}
                  </span>
                  <span>
                    {selectedHardAd?.label || t("No Ad")}
                  </span>
                  </div>
                </div>

                <details className="group mt-5 border-t border-white/[0.07] [.light_&]:border-[#E4E8EE]">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-4 text-sm font-semibold text-[#C9D0D9] hover:text-white [&::-webkit-details-marker]:hidden [.light_&]:text-[#344054] [.light_&]:hover:text-[#18212B]">
                    <span>{removeStepNumber(t("2. Output settings"))}</span>
                    <ChevronDown
                      className="h-4 w-4 shrink-0 text-[#8993A1] transition-transform group-open:rotate-180 motion-reduce:transition-none [.light_&]:text-[#687383]"
                      aria-hidden="true"
                    />
                  </summary>
                  <div className="border-t border-white/[0.07] pt-4 [.light_&]:border-[#E4E8EE]">
                    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                      <div className="grid gap-4 sm:col-span-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] xl:col-span-1 xl:grid-cols-1 2xl:col-span-2 2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                        <div className="min-w-0">
                          <label className="mb-2 block text-[13px] font-medium text-[#AAB2BE] [.light_&]:text-[#596575]">
                            {t("Subtitle template")}
                          </label>
                          <select
                            className="w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base outline-none sm:text-sm focus:border-[#6375F5] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD]"
                            value={subtitleTemplateId}
                            onChange={(event) =>
                              setSubtitleTemplateId(event.target.value)
                            }
                          >
                            {subtitleTemplates.map((template) => (
                              <option key={template.id} value={template.id}>
                                {template.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="min-w-0">
                          <label className="mb-2 block text-[13px] font-medium text-[#AAB2BE] [.light_&]:text-[#596575]">
                            {t("Subtitle placement")}
                          </label>
                          <select
                            className="w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base outline-none sm:text-sm focus:border-[#6375F5] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD]"
                            value={subtitlePosition}
                            onChange={(event) =>
                              setSubtitlePosition(
                                event.target.value as Job["subtitlePosition"],
                              )
                            }
                          >
                            <option value="safe">
                              {t("Character-safe middle subtitles")}
                            </option>
                            <option value="bottom">
                              {t("Character-safe bottom subtitles")}
                            </option>
                            <option value="center">
                              {t("Upper center subtitles")}
                            </option>
                            <option value="none">{t("No subtitles")}</option>
                          </select>
                        </div>
                      </div>

                      <div>
                        <div className="mb-2 text-[13px] font-medium text-[#AAB2BE] [.light_&]:text-[#596575]">
                          {t("Output mode")}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {(["growth", "ad"] as const).map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => setProjectMode(mode)}
                              className={`rounded-[10px] border px-3 py-2.5 text-sm font-semibold transition ${
                                projectMode === mode
                                  ? "border-[#6375F5] bg-[#6375F5]/10 text-[#B7C0FF] [.light_&]:border-[#4B5FDD] [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#3144B8]"
                                  : "border-white/[0.09] text-[#AAB2BE] hover:bg-white/[0.04] [.light_&]:border-[#DDE3EA] [.light_&]:text-[#596575] [.light_&]:hover:bg-[#F4F6F8]"
                              }`}
                            >
                              {mode === "growth" ? t("Growth") : t("Soft Ad")}
                            </button>
                          ))}
                        </div>
                      </div>

                      {projectMode === "ad" && (
                        <div className="sm:col-span-2 xl:col-span-1 2xl:col-span-2">
                          <div className="mb-2 text-[13px] font-medium text-[#AAB2BE] [.light_&]:text-[#596575]">
                            {t("Product brief")}
                          </div>
                          <div className="grid gap-3 sm:grid-cols-2">
                            <label className="block text-sm">
                              <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                                {t("Product name")}
                              </span>
                              <input
                                value={adBrief.productName}
                                onChange={(event) =>
                                  setAdBrief({
                                    productName: event.target.value,
                                  })
                                }
                                className="w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base outline-none sm:text-sm focus:border-[#6375F5] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD]"
                                placeholder="InterviewCoder"
                              />
                            </label>
                            <label className="block text-sm">
                              <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                                {t("Product URL")}
                              </span>
                              <input
                                type="url"
                                inputMode="url"
                                autoCapitalize="none"
                                spellCheck={false}
                                value={adBrief.productUrl}
                                onChange={(event) =>
                                  setAdBrief({ productUrl: event.target.value })
                                }
                                className="w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base outline-none sm:text-sm focus:border-[#6375F5] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD]"
                                placeholder="https://..."
                              />
                            </label>
                            <label className="block text-sm sm:col-span-2">
                              <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                                {t("Product summary")}
                              </span>
                              <textarea
                                value={adBrief.productSummary}
                                onChange={(event) =>
                                  setAdBrief({
                                    productSummary: event.target.value,
                                  })
                                }
                                className="min-h-20 w-full resize-y rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base outline-none sm:text-sm focus:border-[#6375F5] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD]"
                                placeholder={t(
                                  "What the product helps with, in one practical sentence.",
                                )}
                              />
                            </label>
                            <label className="block text-sm">
                              <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                                {t("Target audience")}
                              </span>
                              <input
                                value={adBrief.targetAudience}
                                onChange={(event) =>
                                  setAdBrief({
                                    targetAudience: event.target.value,
                                  })
                                }
                                className="w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base outline-none sm:text-sm focus:border-[#6375F5] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD]"
                                placeholder={t(
                                  "Software engineers preparing interviews",
                                )}
                              />
                            </label>
                            <label className="block text-sm">
                              <span className="mb-1 block text-xs font-semibold text-muted-foreground">
                                {t("CTA")}
                              </span>
                              <input
                                value={adBrief.ctaText}
                                onChange={(event) =>
                                  setAdBrief({ ctaText: event.target.value })
                                }
                                className="w-full rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base outline-none sm:text-sm focus:border-[#6375F5] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD]"
                                placeholder={t(
                                  "Comment VC and I will send you the link.",
                                )}
                              />
                            </label>
                          </div>
                          {!softAdBriefReady && (
                            <div className="mt-2 text-xs font-medium text-amber-300 [.light_&]:text-amber-700">
                              {t(
                                "Product name plus a summary or URL are required.",
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      <div>
                        <div className="mb-2 text-[13px] font-medium text-[#AAB2BE] [.light_&]:text-[#596575]">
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
                              onClick={() =>
                                setVariationStrategy(
                                  id as "balanced" | "same-settings",
                                )
                              }
                              className={`inline-flex min-h-[2.5rem] items-center justify-center rounded-[10px] border px-3 py-2 text-center text-sm font-semibold leading-tight transition ${
                                variationStrategy === id
                                  ? "border-[#6375F5] bg-[#6375F5]/10 text-[#B7C0FF] [.light_&]:border-[#4B5FDD] [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#3144B8]"
                                  : "border-white/[0.09] text-[#AAB2BE] hover:bg-white/[0.04] [.light_&]:border-[#DDE3EA] [.light_&]:text-[#596575] [.light_&]:hover:bg-[#F4F6F8]"
                              }`}
                            >
                              <span className="line-clamp-2">{t(label)}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="sm:col-span-2 xl:col-span-1 2xl:col-span-2">
                        <div className="mb-2 text-[13px] font-medium text-[#AAB2BE] [.light_&]:text-[#596575]">
                          {t("Hard ad (optional and independent)")}
                        </div>
                        <div
                          className={cn(
                            "grid gap-2",
                            enabledHardAds.length > 0 && "sm:grid-cols-2",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => setHardAdId("")}
                            className={cn(
                              "rounded-[10px] border px-3 py-3 text-left transition",
                              !hardAdId
                                ? "border-[#6375F5] bg-[#6375F5]/10 text-[#B7C0FF] [.light_&]:border-[#4B5FDD] [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#3144B8]"
                                : "border-white/[0.09] hover:bg-white/[0.04] [.light_&]:border-[#DDE3EA] [.light_&]:hover:bg-[#F4F6F8]",
                            )}
                          >
                            <span className="block text-sm font-semibold">
                              {t("No Ad")}
                            </span>
                            <span className="mt-1 block text-xs text-muted-foreground">
                              {t("Keep the remix variant only")}
                            </span>
                          </button>
                          {enabledHardAds.map((ad) => {
                            const adDetail = [
                              ad.brand,
                              ad.variant,
                              `${(ad.durationSec || 0).toFixed(1)}s`,
                            ]
                              .filter(Boolean)
                              .join(" · ");
                            return (
                              <button
                                key={ad.id}
                                type="button"
                                onClick={() => setHardAdId(ad.id)}
                                className={cn(
                                  "rounded-[10px] border px-3 py-3 text-left transition",
                                  hardAdId === ad.id
                                    ? "border-[#6375F5] bg-[#6375F5]/10 text-[#B7C0FF] [.light_&]:border-[#4B5FDD] [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#3144B8]"
                                    : "border-white/[0.09] hover:bg-white/[0.04] [.light_&]:border-[#DDE3EA] [.light_&]:hover:bg-[#F4F6F8]",
                                )}
                              >
                                <span
                                  className="block truncate text-sm font-semibold"
                                  title={ad.label}
                                >
                                  {ad.label}
                                </span>
                                <span
                                  className="mt-1 line-clamp-2 text-xs text-muted-foreground"
                                  title={adDetail}
                                >
                                  {adDetail}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        {enabledHardAds.length === 0 && (
                          <div className="mt-2 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                            {t(
                              "Upload hard ads in Settings to include them in the remix source.",
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </details>

                <label
                  htmlFor="remix-variant-count"
                  className="mb-2 mt-5 block text-[13px] font-medium text-[#AAB2BE] [.light_&]:text-[#596575]"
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
                    className="rounded-[10px] border border-white/[0.09] bg-[#0D1117] px-3 py-2.5 text-base outline-none sm:text-sm focus:border-[#6375F5] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#F8F9FB] [.light_&]:focus:border-[#4B5FDD]"
                  />
                  <div className="rounded-[10px] border border-white/[0.09] bg-[#171D26] px-3 py-2.5 text-sm text-[#8993A1] [.light_&]:border-[#DDE3EA] [.light_&]:bg-[#EFF2F5] [.light_&]:text-[#687383]">
                    {t("{n} total", { n: queuedVariantTotal || variantCount })}
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {[1, 3, 5, 10].map((count) => (
                    <button
                      key={count}
                      type="button"
                      onClick={() => setVariantCount(count)}
                      className={`rounded-[8px] px-3 py-1.5 text-xs font-semibold transition ${
                        variantCount === count
                          ? "bg-[#6375F5]/14 text-[#B7C0FF] [.light_&]:bg-[#EEF0FF] [.light_&]:text-[#3144B8]"
                          : "text-[#8993A1] hover:bg-white/[0.04] hover:text-white [.light_&]:text-[#687383] [.light_&]:hover:bg-[#F1F3F6] [.light_&]:hover:text-[#18212B]"
                      }`}
                    >
                      {count}
                    </button>
                  ))}
                </div>

                {preflightResult && (
                  <div className="mt-5 border-y border-white/[0.07] py-3 text-sm [.light_&]:border-[#E4E8EE]">
                    <div className="font-semibold">
                      {preflightResult.ok
                        ? t("Remix setup ready")
                        : t("Remix setup needs attention")}
                    </div>
                    <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                      {preflightResult.checks.map((check) => (
                        <li key={check.id} className="flex gap-2">
                          <span
                            className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                              check.ok ? "bg-emerald-500" : "bg-amber-500"
                            }`}
                            aria-hidden="true"
                          />
                          <span>
                            <span className="font-medium text-foreground">
                              {check.label}:{" "}
                            </span>
                            {check.message}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <button
                  data-spatial-primary
                  type="button"
                  onClick={createJobs}
                  disabled={Boolean(queueDisabledReason)}
                  title={queueDisabledReason ?? undefined}
                  className="mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[10px] bg-[#6375F5] px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#7383F7] disabled:cursor-not-allowed disabled:bg-[#2A303A] disabled:text-[#818A97] [.light_&]:bg-[#4B5FDD] [.light_&]:disabled:bg-[#E4E8EE] [.light_&]:disabled:text-[#7A8492]"
                >
                  <Send className="h-4 w-4" />
                  {busy === "queue"
                    ? t("Queueing...")
                    : queuedVariantTotal === 1
                      ? t("Generate 1 remix video")
                      : queuedVariantTotal > 0
                        ? t("Generate {n} remix videos", {
                            n: queuedVariantTotal,
                          })
                        : t("Generate remix videos")}
                </button>
                {queueDisabledReason && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {queueDisabledReason}
                  </p>
                )}
              </div>
            </div>

            <div
              data-remix-wizard-step="2"
              data-spatial-reveal
              hidden={wizardStep !== 2}
              className="min-w-0"
            >
              <RemixCharacterStage
                selectedSourceCount={selectedSourceCount}
                leftCharacters={leftCharacters}
                peterCharacters={peterCharacters}
                selectedLeftCharacterId={selectedLeftCharacterId}
                selectedPeterCharacterId={selectedPeterCharacterId}
                onSelect={toggleCharacter}
              />
            </div>
          </section>
          <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] bg-white/[0.015] px-4 py-3 [.light_&]:border-[#E2E7EF] [.light_&]:bg-white/35 sm:px-5">
            <div className="min-w-[7.5rem]">
              {wizardStep > 1 ? (
                <button
                  data-spatial-control
                  data-spatial-button="glass"
                  type="button"
                  onClick={() =>
                    goToWizardStep((wizardStep - 1) as RemixWizardStep)
                  }
                  disabled={busy !== null}
                  className="inline-flex min-h-11 items-center gap-2 rounded-[10px] border border-white/[0.09] px-3 py-2 text-sm font-semibold text-[#C9D0D9] transition hover:bg-white/[0.04] disabled:opacity-50 [.light_&]:border-[#DDE3EA] [.light_&]:text-[#344054] [.light_&]:hover:bg-[#F6F7F9]"
                >
                  <ChevronLeft className="h-4 w-4" />
                  {t("Previous page")}
                </button>
              ) : null}
            </div>
            <div className="hidden min-w-0 text-center text-xs text-muted-foreground sm:block">
              {wizardStep === 1
                ? selectedSourceCount === 1
                  ? t("1 source selected")
                  : t("{n} sources selected", { n: selectedSourceCount })
                : wizardStep === 2
                  ? [
                      selectedLeftCharacter?.label,
                      selectedPeterCharacter?.label,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : t("{n} total", {
                      n: queuedVariantTotal || variantCount,
                    })}
            </div>
            <div className="flex min-w-[7.5rem] justify-end">
              {wizardStep < 3 ? (
                <button
                  data-spatial-primary
                  type="button"
                  onClick={() =>
                    goToWizardStep((wizardStep + 1) as RemixWizardStep)
                  }
                  disabled={Boolean(wizardNextDisabledReason)}
                  title={wizardNextDisabledReason ?? undefined}
                  className="inline-flex min-h-11 items-center gap-2 rounded-[10px] bg-[#6375F5] px-3 py-2 text-sm font-semibold text-white transition hover:bg-[#7383F7] disabled:cursor-not-allowed disabled:opacity-45 [.light_&]:bg-[#4B5FDD]"
                >
                  {t("Next page")}
                  <ChevronRight className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          </div>
            </div>
          </div>
          <div className="min-w-0 xl:sticky xl:top-6">
            <RemixActiveJobsSummary groups={jobGroups} onRefresh={refreshJobsFresh} />
          </div>
        </div>
      ) : (
        <RemixJobHistorySection
          jobGroups={jobGroups}
          busy={busy}
          busyActionReason={busyActionReason}
          pauseSelectedDisabledReason={pauseSelectedDisabledReason}
          startSelectedDisabledReason={startSelectedDisabledReason}
          deleteSelectedDisabledReason={deleteSelectedDisabledReason}
          selectedActiveJobIds={selectedActiveJobIds}
          selectedStartableJobIds={selectedStartableJobIds}
          selectedDeleteCount={selectedDeleteCount}
          selectedJobIds={selectedJobIds}
          expandedErrorJobIds={expandedErrorJobIds}
          renamingGroupId={renamingGroupId}
          renameDraft={renameDraft}
          setRenameDraft={setRenameDraft}
          toggleAllSelectedJobs={toggleAllSelectedJobs}
          clearSelectedJobs={clearSelectedJobs}
          runBatchJobAction={runBatchJobAction}
          deleteSelectedJobs={deleteSelectedJobs}
          refreshJobs={refreshJobsFresh}
          toggleSelectedGroup={toggleSelectedGroup}
          openRenameGroup={openRenameGroup}
          cancelRenameGroup={cancelRenameGroup}
          renameGroup={renameGroup}
          cleanupFolderCache={cleanupFolderCache}
          downloadJobBundle={downloadJobBundle}
          toggleSelectedJob={toggleSelectedJob}
          previewRemixJob={previewRemixJob}
          downloadRemixJob={downloadRemixJob}
          runJobAction={runJobAction}
          retryJob={videoWorkerApi.retryJob}
          stopJobWithConfirmation={stopJobWithConfirmation}
          openBatchVariantDialog={openBatchVariantDialog}
          deleteJobWithConfirmation={deleteJobWithConfirmation}
          toggleErrorDetails={toggleErrorDetails}
        />
      )}
      {view === "jobs" && batchVariantDraft ? (
        <RemixBatchVariantDialog
          batchVariantDraft={batchVariantDraft}
          setBatchVariantDraft={setBatchVariantDraft}
          busy={busy}
          leftCharacters={leftCharacters}
          peterCharacters={peterCharacters}
          enabledHardAds={enabledHardAds}
          subtitleTemplates={subtitleTemplates}
          onSubmit={createBatchVariantsFromDraft}
        />
      ) : null}
      {view === "create" && previewSourceVideo ? (
        <SourceVideoPreviewDialog
          key={previewSourceVideo.id}
          video={previewSourceVideo}
          onClose={closeSourcePreview}
        />
      ) : null}

      {view === "jobs" && previewJob && previewHref ? (
        <RemixOutputPreviewDialog
          job={previewJob}
          src={previewHref}
          onClose={closeOutputPreview}
          onRetry={async () => {
            await resolveRemixDownloadHref(previewJob.id, true);
          }}
        />
      ) : null}
    </div>
  );
}
