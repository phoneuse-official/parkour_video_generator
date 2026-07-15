"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  type VariantCard,
  type VariantRenderState,
} from "@/app/_components/VariantCardGrid";
import { REMIX_HANDOFF_STORAGE_KEY } from "@/lib/remixHandoff";
import { toFrameSegments } from "@/lib/toFrameSegments";
import { videoWorkerApi } from "@/lib/videoWorkerApi";
import type { CompanyId } from "@/config/brand";
import type { GenerateResponse, ScriptMode } from "@/lib/types";
import type { SourceMediaItem } from "@/lib/sourceMedia";
import type { VideoVariant } from "@/lib/variant";
import type { StudioVisualSlot } from "@/lib/studioBrollTypes";
import {
  arrayValue,
  asRecord,
  canRequestStudioPreview,
  canRequestStudioRender,
  createVariantCards as createStudioVariantCards,
  normalizeSourceVideo,
  patchVariantScript,
  resetBrollVariantRuntimeState,
  readSse,
  resetVariantRuntimeState,
  selectedBrollPayload,
  clearVariantRemixErrorState,
  setVariantRemixErrorState,
  studioRenderErrorMessage,
  type StudioBrollPreflightIssue,
  studioPreviewBrollError,
  updateVariantCardAtIndex,
  variantToRenderMetadata,
} from "./studio-utils";

type StudioMediaPreflightResponse = {
  ok?: boolean;
  checked?: number;
  issues?: Array<{
    lineNumber: number;
    url?: string;
    title?: string;
    message: string;
  }>;
  error?: string;
};

type UseStudioVariantsOptions = {
  fallbackScript: string;
  scriptMode: ScriptMode;
  selectedCompanyId: CompanyId;
  visualSlots: StudioVisualSlot[];
  onBrollPreflightFailed?: (issues: StudioBrollPreflightIssue[]) => void;
};

async function assertRenderedVideoReady(companyId: CompanyId, variantId: string) {
  const url = `/api/render/file?companyId=${encodeURIComponent(companyId)}&variantId=${encodeURIComponent(variantId)}`;
  const response = await fetch(url, { method: "HEAD", cache: "no-store" });
  if (!response.ok) {
    throw new Error("Render finished, but no downloadable MP4 was found. Try Create MP4 again.");
  }
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (!Number.isFinite(contentLength) || contentLength <= 0) {
    throw new Error("Render finished, but the downloadable MP4 is empty. Try Create MP4 again.");
  }
}

export function useStudioVariants({
  fallbackScript,
  scriptMode,
  onBrollPreflightFailed,
  selectedCompanyId,
  visualSlots,
}: UseStudioVariantsOptions) {
  const router = useRouter();
  const [variantCards, setVariantCards] = useState<VariantCard[]>([]);
  const [copyValue, setCopyValue] = useState<string | null>(null);
  const [previewQueue, setPreviewQueue] = useState<string[]>([]);
  const [activePreviewVariantId, setActivePreviewVariantId] = useState<string | null>(null);
  const [renderQueue, setRenderQueue] = useState<string[]>([]);
  const [activeRenderVariantId, setActiveRenderVariantId] = useState<string | null>(null);
  const [sendingRemixVariantIds, setSendingRemixVariantIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!copyValue) {
      return;
    }
    const timeout = window.setTimeout(() => setCopyValue(null), 1800);
    return () => window.clearTimeout(timeout);
  }, [copyValue]);

  const createVariantCards = useCallback(
    (baseScriptInput: string, sourceMedia?: SourceMediaItem[]): VariantCard[] =>
      createStudioVariantCards(baseScriptInput, fallbackScript, sourceMedia),
    [fallbackScript],
  );

  const resetVariantRuntime = useCallback(() => {
    setVariantCards((current) => current.map(resetVariantRuntimeState));
  }, []);

  const resetBrollVariantRuntime = useCallback(() => {
    setVariantCards((current) => current.map(resetBrollVariantRuntimeState));
  }, []);

  const buildPreviewCardsOnly = useCallback(
    (baseScriptInput: string) => {
      const nextCards = createVariantCards(baseScriptInput);
      setVariantCards(nextCards);
      setPreviewQueue([]);
      setActivePreviewVariantId(null);
      setRenderQueue([]);
      setActiveRenderVariantId(null);
    },
    [createVariantCards],
  );

  const generateVariantPreview = useCallback(
    async (variant: VideoVariant, cardIndex: number, options: { fromQueue?: boolean } = {}) => {
      const targetCard = variantCards[cardIndex]?.variant.id === variant.id
        ? variantCards[cardIndex]
        : { variant, preview: { kind: "idle" as const }, render: { kind: "idle" as const } };
      const queuedPreviewStart = options.fromQueue && targetCard.preview.kind === "loading";
      if (activePreviewVariantId && activePreviewVariantId !== variant.id) {
        if (!canRequestStudioPreview(targetCard, activePreviewVariantId)) {
          return;
        }
        setPreviewQueue((current) =>
          current.includes(variant.id) ? current : [...current, variant.id],
        );
        setVariantCards((current) =>
          updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
            ...card,
            preview: { kind: "loading", progress: 0, stage: "queued" },
            render: { kind: "idle" },
          })),
        );
        return;
      }

      if (!queuedPreviewStart && !canRequestStudioPreview(targetCard, activePreviewVariantId)) {
        return;
      }

      setActivePreviewVariantId(variant.id);
      setVariantCards((current) =>
        updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
          ...card,
          preview: { kind: "loading", progress: 0, stage: "starting" },
          render: { kind: "idle" },
        })),
      );

      try {
        let selectedBrolls = variant.enableBroll
          ? selectedBrollPayload(visualSlots)
          : [];
        const brollError = studioPreviewBrollError({
          enableBroll: variant.enableBroll,
          selectedBrollCount: selectedBrolls.length,
          plannedSlotCount: visualSlots.length,
        });
        if (brollError) {
          throw new Error(brollError);
        }
        if (variant.enableBroll && selectedBrolls.length > 0) {
          const preflightResponse = await fetch("/api/studio/broll/preflight", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ selectedBrolls }),
          });
          const preflightJson = (await preflightResponse.json().catch(() => ({}))) as StudioMediaPreflightResponse;
          if (!preflightResponse.ok || preflightJson.ok === false) {
            onBrollPreflightFailed?.(preflightJson.issues ?? []);
            const failedUrls = new Set((preflightJson.issues ?? []).map((issue) => issue.url).filter(Boolean));
            selectedBrolls = selectedBrolls.filter((item) => !failedUrls.has(item.url));
            if (selectedBrolls.length === 0) {
              throw new Error(preflightJson.error || "Every selected B-roll failed media preflight.");
            }
          }
        }

        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 75_000);
        const res = await fetch("/api/generate", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            companyId: selectedCompanyId,
            script: variant.script,
            variantId: variant.id,
            enableBroll: variant.enableBroll,
            sourceUrl: variant.sourceUrl ?? "manual://parkourforge-studio",
            postText: variant.postText ?? variant.script,
            sourceMedia: variant.sourceMedia ?? [],
            creativeMode: "standard",
            scriptMode,
            selectedBrolls,
          }),
        }).finally(() => window.clearTimeout(timeout));

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }

        const finalResponse = await readSse<GenerateResponse>(
          res,
          (progress) => {
            setVariantCards((current) =>
              updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
                ...card,
                preview: {
                  kind: "loading",
                  progress: progress.progress,
                  stage: progress.stage,
                },
              })),
            );
          },
          { inactivityTimeoutMs: 45_000 },
        );

        setVariantCards((current) =>
          updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
            ...card,
            preview: {
              kind: "ready",
              props: toFrameSegments(finalResponse),
              response: finalResponse,
            },
          })),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setVariantCards((current) =>
          updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
            ...card,
            preview: { kind: "error", message },
          })),
        );
      } finally {
        setActivePreviewVariantId(null);
      }
    },
    [activePreviewVariantId, onBrollPreflightFailed, scriptMode, selectedCompanyId, variantCards, visualSlots],
  );

  const startPreviewGeneration = useCallback(
    (nextCards: VariantCard[]) => {
      setVariantCards(nextCards);
      setRenderQueue([]);
      setActiveRenderVariantId(null);
      setPreviewQueue(nextCards.slice(1).map((card) => card.variant.id));
      if (nextCards[0]) {
        void generateVariantPreview(nextCards[0].variant, 0);
      }
    },
    [generateVariantPreview],
  );

  const editVariantScript = useCallback((variantId: string, nextScript: string) => {
    setVariantCards((current) =>
      current.map((card) =>
        card.variant.id === variantId
          ? patchVariantScript(card, nextScript)
          : card,
      ),
    );
  }, []);

  const handleRenderVariant = useCallback(
    async (variantId: string, options: { fromQueue?: boolean } = {}) => {
      const targetCard = variantCards.find((card) => card.variant.id === variantId);
      const queuedRenderStart = options.fromQueue && targetCard?.render.kind === "queued";
      if (activeRenderVariantId) {
        if (!canRequestStudioRender(targetCard, activeRenderVariantId)) {
          return;
        }
        setRenderQueue((current) =>
          current.includes(variantId) ? current : [...current, variantId],
        );
        setVariantCards((current) =>
          current.map((card) =>
            card.variant.id === variantId
              ? { ...card, render: { kind: "queued", queuedAt: Date.now() } }
              : card,
          ),
        );
        return;
      }

      if (!targetCard || (!queuedRenderStart && !canRequestStudioRender(targetCard, activeRenderVariantId))) {
        return;
      }

      const variant = targetCard.variant;
      const renderStartedAt = Date.now();
      setActiveRenderVariantId(variantId);
      setVariantCards((current) =>
        current.map((card) =>
          card.variant.id === variantId
            ? { ...card, render: { kind: "rendering", progress: 0, stage: "starting", startedAt: renderStartedAt } }
            : card,
        ),
      );

      try {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 120_000);
        const res = await fetch("/api/render", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            companyId: selectedCompanyId,
            variantId,
            ...variantToRenderMetadata(variant),
          }),
        }).finally(() => window.clearTimeout(timeout));

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }

        let terminal: VariantRenderState = {
          kind: "rendered",
          at: Date.now(),
          durationMs: Date.now() - renderStartedAt,
        };
        try {
          await readSse(
            res,
            (progress) => {
              setVariantCards((current) =>
                current.map((card) =>
                  card.variant.id === variantId
                    ? {
                        ...card,
                        render: {
                          kind: "rendering",
                          progress: progress.progress,
                          stage: progress.stage,
                          startedAt: renderStartedAt,
                        },
                      }
                    : card,
                ),
              );
            },
            { inactivityTimeoutMs: 90_000 },
          );
          await assertRenderedVideoReady(selectedCompanyId, variantId);
        } catch (error) {
          terminal = {
            kind: "error",
            message: studioRenderErrorMessage(error instanceof Error ? error.message : String(error)),
          };
        }

        setVariantCards((current) =>
          current.map((card) =>
            card.variant.id === variantId ? { ...card, render: terminal } : card,
          ),
        );
      } catch (error) {
        const message = studioRenderErrorMessage(error instanceof Error ? error.message : String(error));
        setVariantCards((current) =>
          current.map((card) =>
            card.variant.id === variantId
              ? { ...card, render: { kind: "error", message } }
              : card,
          ),
        );
      } finally {
        setActiveRenderVariantId(null);
      }
    },
    [activeRenderVariantId, selectedCompanyId, variantCards],
  );

  const handleSendToRemix = useCallback(
    async (variantId: string) => {
      const card = variantCards.find((item) => item.variant.id === variantId);
      if (!card || card.render.kind !== "rendered") {
        return;
      }

      setSendingRemixVariantIds((current) => new Set(current).add(variantId));
      setVariantCards((current) =>
        current.map((item) =>
          item.variant.id === variantId ? clearVariantRemixErrorState(item) : item,
        ),
      );
      try {
        const videoUrl = `/api/render/file?companyId=${encodeURIComponent(selectedCompanyId)}&variantId=${encodeURIComponent(variantId)}`;
        const response = await fetch(videoUrl, { cache: "no-store" });
        if (!response.ok) {
          const data = await response.json().catch(() => ({})) as { error?: string };
          throw new Error(data.error ?? `Could not read rendered video with HTTP ${response.status}.`);
        }

        const blob = await response.blob();
        const file = new File(
          [blob],
          `${card.variant.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || variantId}.mp4`,
          { type: blob.type || "video/mp4" },
        );
        const payload = asRecord(await videoWorkerApi.uploadVideo(file));
        const sourceVideos = arrayValue(payload.sourceVideos ?? payload.videos).map(normalizeSourceVideo);
        if (sourceVideos.length === 0) {
          throw new Error("The rendered video was uploaded, but Remix did not return a source video.");
        }

        window.sessionStorage.setItem(
          REMIX_HANDOFF_STORAGE_KEY,
          JSON.stringify({
            version: 1,
            sourceVideos,
            selectedVideoIds: sourceVideos.map((video) => video.id),
            title: card.variant.title,
            createdAt: Date.now(),
          }),
        );
        router.push("/create?mode=remix");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setVariantCards((current) =>
          current.map((item) =>
            item.variant.id === variantId
              ? setVariantRemixErrorState(item, message)
              : item,
          ),
        );
      } finally {
        setSendingRemixVariantIds((current) => {
          const next = new Set(current);
          next.delete(variantId);
          return next;
        });
      }
    },
    [router, selectedCompanyId, variantCards],
  );

  useEffect(() => {
    if (activePreviewVariantId || previewQueue.length === 0) {
      return;
    }

    const [next, ...rest] = previewQueue;
    const nextIndex = variantCards.findIndex((card) => card.variant.id === next);
    const nextVariant = variantCards[nextIndex]?.variant;
    setPreviewQueue(rest);
    if (nextVariant && nextIndex >= 0) {
      void generateVariantPreview(nextVariant, nextIndex, { fromQueue: true });
    }
  }, [activePreviewVariantId, generateVariantPreview, previewQueue, variantCards]);

  useEffect(() => {
    if (activeRenderVariantId || renderQueue.length === 0) {
      return;
    }

    const [next, ...rest] = renderQueue;
    setRenderQueue(rest);
    void handleRenderVariant(next, { fromQueue: true });
  }, [activeRenderVariantId, handleRenderVariant, renderQueue]);

  const readyCount = useMemo(
    () => variantCards.filter((card) => card.preview.kind === "ready").length,
    [variantCards],
  );

  const handleCopyScript = useCallback(async (value: string, key: string) => {
    await navigator.clipboard.writeText(value);
    setCopyValue(key);
  }, []);

  return {
    copyValue,
    readyCount,
    sendingRemixVariantIds,
    variantCards,
    buildPreviewCardsOnly,
    createVariantCards,
    editVariantScript,
    generateVariantPreview,
    handleCopyScript,
    handleRenderVariant,
    handleSendToRemix,
    resetVariantRuntime,
    resetBrollVariantRuntime,
    setVariantCards,
    startPreviewGeneration,
  };
}
