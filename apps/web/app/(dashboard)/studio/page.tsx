"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Sparkles, Workflow } from "lucide-react";
import {
  COMPANY_CONFIGS,
  DEFAULT_COMPANY_ID,
  type CompanyId,
} from "@/config/brand";
import {
  VariantCardGrid,
  type VariantCard,
  type VariantRenderState,
} from "@/app/_components/VariantCardGrid";
import { parseStudioHandoff, STUDIO_HANDOFF_STORAGE_KEY } from "@/lib/studioHandoff";
import { toFrameSegments } from "@/lib/toFrameSegments";
import type {
  GenerateResponse,
  LinkedinExtractResponse,
  SocialSourcePost,
  ViralRewriteAcceptedResponse,
  ViralRewriteResponse,
} from "@/lib/types";
import { studioWorkerApi } from "@/lib/studioWorkerApi";
import type { VideoVariant } from "@/lib/variant";

const SAMPLE_SCRIPT = `Peter: Minecraft parkour videos work because the background keeps your brain awake.
Stewie: So the viewer is learning and dissociating at the same time.
Peter: Exactly. Now we add proof, subtitles, and clean B-roll so it feels native.
Stewie: Horrifyingly effective.`;

const ALT_SCRIPT = `Peter: The trick is simple. Keep the Minecraft parkour moving while the idea lands.
Stewie: A dopamine treadmill with subtitles. Disturbingly elegant.
Peter: Then we add one visual proof beat so the viewer trusts the claim.
Stewie: Fine. I hate that it works.`;

function createVariantRunId() {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().split("-")[0]
      : Math.random().toString(36).slice(2, 10);

  return `run-${Date.now().toString(36)}-${random}`;
}

type SourceUrlStatus =
  | { kind: "idle" }
  | { kind: "loading"; message: string }
  | { kind: "ready"; message: string }
  | { kind: "error"; message: string };

type StudioEngineMode = "remotion" | "projectx";

type ProjectXStatus =
  | { kind: "idle" }
  | { kind: "loading"; message: string }
  | { kind: "ready"; message: string }
  | { kind: "error"; message: string };

type HandoffStatus =
  | { kind: "idle" }
  | { kind: "ready"; message: string };

function projectXErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/failed to fetch|fetch failed|load failed|networkerror/i.test(message)) {
    return "ProjectX worker is offline. Run `pnpm projectx:dev` or `./start.sh studio` from the repo root, then try again.";
  }

  return message;
}

function variantIdSlug(value: string, fallback: string) {
  const slug = value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || fallback;
}

function buildCardsFromAcceptedRewrite(
  response: ViralRewriteAcceptedResponse,
  sourcePost: SocialSourcePost,
): VariantCard[] {
  const variantRunId = createVariantRunId();
  const returnedVariants = response.variants.slice(0, 4);

  return returnedVariants.map((variant, index) => ({
    variant: {
      id: `${variantRunId}-${variantIdSlug(variant.id, `variant-${index + 1}`)}`,
      title: variant.title || variant.angle || `Source script ${index + 1}`,
      script: variant.script,
      caption: variant.caption,
      dmTemplate: variant.dmTemplate,
      keyword: variant.keyword,
      sourceUrl: sourcePost.sourceUrl,
      postText: sourcePost.postText,
      enableBroll: index !== 0,
      recommended: variant.id === response.recommendedVariantId || index === 0,
    },
    preview: { kind: "idle" },
    render: { kind: "idle" },
  }));
}

function sourceLabelForPost(post: SocialSourcePost) {
  const platform = post.sourcePlatform ?? "source";
  if (platform === "x") return "X";
  if (platform === "reddit") return "Reddit";
  if (platform === "github") return "GitHub";
  if (platform === "linkedin") return "LinkedIn";
  return "source";
}

function updateVariantCardAtIndex(
  cards: VariantCard[],
  cardIndex: number,
  variantId: string,
  update: (card: VariantCard) => VariantCard,
) {
  const existing = cards[cardIndex];
  if (!existing || existing.variant.id !== variantId) {
    return cards;
  }

  const next = [...cards];
  next[cardIndex] = update(existing);
  return next;
}

async function readSse<T>(
  response: Response,
  onProgress: (payload: { progress: number; stage: string }) => void,
): Promise<T> {
  if (!response.body) {
    throw new Error("Response body is empty.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    let eolIndex: number;
    while ((eolIndex = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, eolIndex);
      buffer = buffer.slice(eolIndex + 2);
      let currentEvent = "message";
      let dataLine = "";

      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) {
          currentEvent = line.slice(7).trim();
        } else if (line.startsWith("data: ")) {
          dataLine += line.slice(6);
        }
      }

      if (!dataLine) {
        continue;
      }

      const payload = JSON.parse(dataLine) as unknown;
      if (currentEvent === "progress") {
        onProgress(payload as { progress: number; stage: string });
      } else if (currentEvent === "done") {
        return payload as T;
      } else if (currentEvent === "error") {
        const { message } = payload as { message?: string };
        throw new Error(message || "Generation failed.");
      }
    }
  }

  throw new Error("Stream ended before a done event.");
}

export default function StudioPage() {
  const [selectedCompanyId, setSelectedCompanyId] =
    useState<CompanyId>(DEFAULT_COMPANY_ID);
  const [script, setScript] = useState(SAMPLE_SCRIPT);
  const [alternateScript, setAlternateScript] = useState(ALT_SCRIPT);
  const [engineMode, setEngineMode] = useState<StudioEngineMode>("remotion");
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceUrlStatus, setSourceUrlStatus] = useState<SourceUrlStatus>({
    kind: "idle",
  });
  const [projectXStatus, setProjectXStatus] = useState<ProjectXStatus>({
    kind: "idle",
  });
  const [handoffStatus, setHandoffStatus] = useState<HandoffStatus>({
    kind: "idle",
  });
  const [variantCards, setVariantCards] = useState<VariantCard[]>([]);
  const [copyValue, setCopyValue] = useState<string | null>(null);
  const [renderQueue, setRenderQueue] = useState<string[]>([]);
  const [activeRenderVariantId, setActiveRenderVariantId] = useState<string | null>(null);
  const activeCompany = COMPANY_CONFIGS[selectedCompanyId];

  useEffect(() => {
    if (!copyValue) {
      return;
    }
    const timeout = window.setTimeout(() => setCopyValue(null), 1800);
    return () => window.clearTimeout(timeout);
  }, [copyValue]);

  useEffect(() => {
    if (engineMode !== "projectx") {
      return;
    }

    let cancelled = false;
    setProjectXStatus({ kind: "loading", message: "Checking ProjectX worker..." });

    studioWorkerApi
      .bootstrap()
      .then(() => {
        if (cancelled) return;
        setProjectXStatus({
          kind: "ready",
          message: `ProjectX worker connected at ${studioWorkerApi.baseUrl()}.`,
        });
      })
      .catch((error) => {
        if (cancelled) return;
        setProjectXStatus({ kind: "error", message: projectXErrorMessage(error) });
      });

    return () => {
      cancelled = true;
    };
  }, [engineMode]);

  const generateVariantPreview = useCallback(
    async (variant: VideoVariant, cardIndex: number) => {
      setVariantCards((current) =>
        updateVariantCardAtIndex(current, cardIndex, variant.id, (card) => ({
          ...card,
          preview: { kind: "loading", progress: 0, stage: "starting" },
          render: { kind: "idle" },
        })),
      );

      try {
        const res = await fetch("/api/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            companyId: selectedCompanyId,
            script: variant.script,
            variantId: variant.id,
            enableBroll: variant.enableBroll,
            sourceUrl: variant.sourceUrl ?? "manual://parkourforge-studio",
            postText: variant.postText ?? variant.script,
            creativeMode: "standard",
          }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }

        const finalResponse = await readSse<GenerateResponse>(res, (progress) => {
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
        });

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
      }
    },
    [selectedCompanyId],
  );

  const startPreviewGeneration = useCallback(
    (nextCards: VariantCard[]) => {
      setVariantCards(nextCards);
      setRenderQueue([]);
      setActiveRenderVariantId(null);
      for (let index = 0; index < nextCards.length; index++) {
        void generateVariantPreview(nextCards[index].variant, index);
      }
    },
    [generateVariantPreview],
  );

  const createVariantCards = useCallback((baseScriptInput: string, alternateScriptInput?: string): VariantCard[] => {
    const variantRunId = createVariantRunId();
    const baseScript = baseScriptInput.trim() || SAMPLE_SCRIPT;
    const alt = alternateScriptInput?.trim() || baseScript;

    return [
      {
        variant: {
          id: `${variantRunId}-variant-1`,
          title: "Best script - no B-roll",
          script: baseScript,
          enableBroll: false,
          recommended: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
      {
        variant: {
          id: `${variantRunId}-variant-2`,
          title: "Best script - with B-roll",
          script: baseScript,
          enableBroll: true,
          recommended: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
      {
        variant: {
          id: `${variantRunId}-variant-3`,
          title: "Alternate script A",
          script: alt,
          enableBroll: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
      {
        variant: {
          id: `${variantRunId}-variant-4`,
          title: "Alternate script B",
          script: `${alt}\nPeter: That is the whole system. Keep the edit moving, keep the claim clear.`,
          enableBroll: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
    ];
  }, []);

  const buildVariantCards = useCallback(() => {
    const nextCards = createVariantCards(script, alternateScript);

    startPreviewGeneration(nextCards);
  }, [alternateScript, createVariantCards, script, startPreviewGeneration]);

  useEffect(() => {
    const handoff = parseStudioHandoff(
      window.sessionStorage.getItem(STUDIO_HANDOFF_STORAGE_KEY),
    );
    if (!handoff) {
      return;
    }

    window.sessionStorage.removeItem(STUDIO_HANDOFF_STORAGE_KEY);
    const baseText = handoff.text.trim();
    if (!baseText) {
      return;
    }

    setScript(baseText);
    setAlternateScript(baseText);
    if (handoff.url) {
      setSourceUrl(handoff.url);
    }
    setHandoffStatus({
      kind: "ready",
      message: `Loaded from Create: ${handoff.title}`,
    });

    if (handoff.autoBuild) {
      startPreviewGeneration(createVariantCards(baseText, baseText));
    }
  }, [createVariantCards, startPreviewGeneration]);

  const handleGenerateFromUrl = useCallback(async () => {
    const trimmedUrl = sourceUrl.trim();
    if (!trimmedUrl) {
      setSourceUrlStatus({
        kind: "error",
        message: "Paste a LinkedIn, Reddit, X, or GitHub URL first.",
      });
      return;
    }

    setSourceUrlStatus({ kind: "loading", message: "Extracting source post..." });

    try {
      const extractResponse = await fetch("/api/linkedin/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmedUrl }),
      });
      const extractJson = (await extractResponse.json().catch(() => ({}))) as
        | Partial<LinkedinExtractResponse>
        | { error?: string };

      if (!extractResponse.ok || !("post" in extractJson) || !extractJson.post) {
        throw new Error(
          "error" in extractJson && extractJson.error
            ? extractJson.error
            : `Extraction failed with HTTP ${extractResponse.status}.`,
        );
      }

      setSourceUrlStatus({ kind: "loading", message: "Turning source into scripts..." });
      const transformResponse = await fetch("/api/social/transform", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          post: extractJson.post,
          source: "manual",
          force: true,
          allowWeakBridge: true,
        }),
      });
      const transformJson = (await transformResponse.json().catch(() => ({}))) as
        | ViralRewriteResponse
        | { error?: string };

      if (!transformResponse.ok || !("kind" in transformJson)) {
        throw new Error(
          "error" in transformJson && transformJson.error
            ? transformJson.error
            : `Transform failed with HTTP ${transformResponse.status}.`,
        );
      }

      if (transformJson.kind === "rejected") {
        const details =
          transformJson.bridgePlan?.judgeReasoning ??
          transformJson.sourceQuality?.issues.join(" ") ??
          "The source was rejected by the rewrite guard.";
        setSourceUrlStatus({ kind: "error", message: details });
        return;
      }

      const nextCards = buildCardsFromAcceptedRewrite(transformJson, extractJson.post);
      if (nextCards.length === 0) {
        throw new Error("Transform returned no scripts.");
      }

      setScript(transformJson.variants[0]?.script ?? "");
      setAlternateScript(transformJson.variants[1]?.script ?? transformJson.variants[0]?.script ?? "");
      startPreviewGeneration(nextCards);
      setSourceUrlStatus({
        kind: "ready",
        message: `Generated ${nextCards.length} variants from ${sourceLabelForPost(extractJson.post)}.`,
      });
    } catch (error) {
      setSourceUrlStatus({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [selectedCompanyId, sourceUrl, startPreviewGeneration]);

  const handlePlanInProjectX = useCallback(async () => {
    const sourceText = script.trim();
    if (!sourceText) {
      setProjectXStatus({
        kind: "error",
        message: "Paste a topic or script before planning in ProjectX.",
      });
      return;
    }

    setProjectXStatus({ kind: "loading", message: "Planning in ProjectX..." });
    try {
      const response = await studioWorkerApi.planScript({
        inputMode: "script",
        scriptText: sourceText,
        projectMode: "growth",
        styleId: "educational",
        durationId: "30",
        scriptIntent: "auto",
      });
      const sceneCount = response.plan?.scenes?.length ?? 0;
      setProjectXStatus({
        kind: "ready",
        message: `ProjectX planned ${sceneCount} scenes with ${response.model ?? "the studio model"}.`,
      });
    } catch (error) {
      setProjectXStatus({
        kind: "error",
        message: projectXErrorMessage(error),
      });
    }
  }, [script]);

  const handleRenderVariant = useCallback(
    async (variantId: string) => {
      if (activeRenderVariantId) {
        setRenderQueue((current) =>
          current.includes(variantId) ? current : [...current, variantId],
        );
        setVariantCards((current) =>
          current.map((card) =>
            card.variant.id === variantId
              ? { ...card, render: { kind: "queued" } }
              : card,
          ),
        );
        return;
      }

      const variant = variantCards.find((card) => card.variant.id === variantId)?.variant;
      setActiveRenderVariantId(variantId);
      setVariantCards((current) =>
        current.map((card) =>
          card.variant.id === variantId
            ? { ...card, render: { kind: "rendering", progress: 0, stage: "starting" } }
            : card,
        ),
      );

      try {
        const res = await fetch("/api/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            companyId: selectedCompanyId,
            variantId,
            title: variant?.title,
            keyword: variant?.keyword,
            script: variant?.script,
            caption: variant?.caption,
            dmTemplate: variant?.dmTemplate,
          }),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }

        let terminal: VariantRenderState = { kind: "rendered", at: Date.now() };
        try {
          await readSse(res, (progress) => {
            setVariantCards((current) =>
              current.map((card) =>
                card.variant.id === variantId
                  ? {
                      ...card,
                      render: {
                        kind: "rendering",
                        progress: progress.progress,
                        stage: progress.stage,
                      },
                    }
                  : card,
              ),
            );
          });
        } catch (error) {
          terminal = {
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
          };
        }

        setVariantCards((current) =>
          current.map((card) =>
            card.variant.id === variantId ? { ...card, render: terminal } : card,
          ),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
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

  useEffect(() => {
    if (activeRenderVariantId || renderQueue.length === 0) {
      return;
    }

    const [next, ...rest] = renderQueue;
    setRenderQueue(rest);
    void handleRenderVariant(next);
  }, [activeRenderVariantId, handleRenderVariant, renderQueue]);

  const readyCount = useMemo(
    () => variantCards.filter((card) => card.preview.kind === "ready").length,
    [variantCards],
  );

  const handleCopyScript = useCallback(async (value: string, key: string) => {
    await navigator.clipboard.writeText(value);
    setCopyValue(key);
  }, []);

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <section className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
          <div className="rounded-lg border border-border bg-card p-5">
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-xl font-semibold">Studio</h1>
                <p className="text-xs text-muted-foreground">
                  Manual script to four Minecraft parkour variants.
                </p>
              </div>
            </div>
            {handoffStatus.kind === "ready" && (
              <p className="mb-4 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm text-blue-300">
                {handoffStatus.message}
              </p>
            )}

            <div className="mb-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={engineMode === "remotion"}
                onClick={() => setEngineMode("remotion")}
                className={`inline-flex h-10 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-semibold transition ${
                  engineMode === "remotion"
                    ? "border-blue-500 bg-blue-600 text-white"
                    : "border-border text-foreground hover:bg-muted"
                }`}
              >
                <Sparkles className="h-4 w-4" />
                Remotion variants
              </button>
              <button
                type="button"
                aria-pressed={engineMode === "projectx"}
                onClick={() => setEngineMode("projectx")}
                className={`inline-flex h-10 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-semibold transition ${
                  engineMode === "projectx"
                    ? "border-blue-500 bg-blue-600 text-white"
                    : "border-border text-foreground hover:bg-muted"
                }`}
              >
                <Workflow className="h-4 w-4" />
                ProjectX studio
              </button>
            </div>

            <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Company
            </label>
            <select
              className="mb-4 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
              value={selectedCompanyId}
              onChange={(event) => setSelectedCompanyId(event.target.value as CompanyId)}
            >
              {Object.values(COMPANY_CONFIGS).map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>

            <div className="rounded-lg border border-border bg-background p-3 text-xs text-muted-foreground">
              <div className="font-medium text-foreground">{activeCompany.name}</div>
              <div>Assets: /assets/{activeCompany.assetFolder}</div>
              <div>CTA: {activeCompany.discountCode}</div>
              <div>Ready previews: {readyCount}/4</div>
            </div>

            <form
              className="mt-4 rounded-lg border border-border bg-background p-3"
              onSubmit={(event) => {
                event.preventDefault();
                void handleGenerateFromUrl();
              }}
            >
              <label
                htmlFor="studio-source-url"
                className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
              >
                LinkedIn, Reddit, X, or GitHub URL
              </label>
              <input
                id="studio-source-url"
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none transition focus:border-blue-500"
                value={sourceUrl}
                onChange={(event) => {
                  setSourceUrl(event.target.value);
                  if (sourceUrlStatus.kind !== "loading") {
                    setSourceUrlStatus({ kind: "idle" });
                  }
                }}
                placeholder="https://..."
                type="url"
              />
              <button
                type="submit"
                disabled={sourceUrlStatus.kind === "loading"}
                className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Sparkles className="h-4 w-4" />
                {sourceUrlStatus.kind === "loading"
                  ? sourceUrlStatus.message
                  : "Generate from URL"}
              </button>
              {sourceUrlStatus.kind !== "idle" && sourceUrlStatus.kind !== "loading" && (
                <p
                  className={`mt-3 text-xs ${
                    sourceUrlStatus.kind === "ready"
                      ? "text-emerald-400"
                      : "text-red-400"
                  }`}
                >
                  {sourceUrlStatus.message}
                </p>
              )}
            </form>
          </div>

          <div className="rounded-lg border border-border bg-card p-5">
            <label
              htmlFor="studio-script"
              className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
            >
              Base script
            </label>
            <textarea
              id="studio-script"
              className="h-44 w-full rounded-lg border border-border bg-background p-3 font-mono text-xs leading-5 outline-none focus:border-blue-500"
              value={script}
              onChange={(event) => setScript(event.target.value)}
              spellCheck={false}
            />

            <label
              htmlFor="studio-alt-script"
              className="mb-2 mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
            >
              Alternate script
            </label>
            <textarea
              id="studio-alt-script"
              className="h-32 w-full rounded-lg border border-border bg-background p-3 font-mono text-xs leading-5 outline-none focus:border-blue-500"
              value={alternateScript}
              onChange={(event) => setAlternateScript(event.target.value)}
              spellCheck={false}
            />

            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={buildVariantCards}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500"
              >
                <Sparkles className="h-4 w-4" />
                Build 4 variants
              </button>
              <button
                type="button"
                onClick={() => {
                  setScript(SAMPLE_SCRIPT);
                  setAlternateScript(ALT_SCRIPT);
                }}
                className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted"
              >
                Reset sample
              </button>
              {engineMode === "projectx" && (
                <button
                  type="button"
                  onClick={() => void handlePlanInProjectX()}
                  disabled={projectXStatus.kind === "loading"}
                  className="inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Workflow className="h-4 w-4" />
                  {projectXStatus.kind === "loading"
                    ? projectXStatus.message
                    : "Plan in ProjectX"}
                </button>
              )}
            </div>
            {engineMode === "projectx" && projectXStatus.kind !== "idle" && (
              <p
                className={`mt-3 rounded-lg bg-background p-3 text-sm ${
                  projectXStatus.kind === "ready" ? "text-emerald-400" : "text-red-400"
                }`}
              >
                {projectXStatus.message}
              </p>
            )}
          </div>
        </section>

        <VariantCardGrid
          cards={variantCards}
          companyId={selectedCompanyId}
          copyValue={copyValue}
          onEditScript={(variantId, nextScript) => {
            setVariantCards((current) =>
              current.map((card) =>
                card.variant.id === variantId
                  ? {
                      ...card,
                      variant: { ...card.variant, script: nextScript },
                      preview: { kind: "idle" },
                      render: { kind: "idle" },
                    }
                  : card,
              ),
            );
          }}
          onGeneratePreview={generateVariantPreview}
          onUseScript={setScript}
          onCopyScript={handleCopyScript}
          onRender={handleRenderVariant}
        />
      </div>
    </main>
  );
}
