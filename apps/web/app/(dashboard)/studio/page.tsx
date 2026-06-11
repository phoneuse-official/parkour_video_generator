"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Sparkles } from "lucide-react";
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
import type { VideoVariant } from "@/lib/variant";

const SAMPLE_SCRIPT = `Stewie: Free coding resources are useless if you still freeze on the live screen.
Peter: Wait, so the website gets me ready but the interviewer still cooks me?
Stewie: Exactly. LeetCode practice is calm. The real round is a pressure test.
Peter: Bro, my brain turns into mashed potatoes when they watch me code.
Stewie: That is the trap. You need patterns before the call and backup during it.
Peter: So I need the study list and the panic plan?
Stewie: Precisely. Preparation gets you in. Structure gets you through.
Peter: Where do I grab the panic plan?
Stewie: Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.`;

const ALT_SCRIPT = `Stewie: AI hiring did not make interviews easier. It moved the bar.
Peter: Wait, so using AI just makes them ask harder questions?
Stewie: Correct. Syntax is cheaper now, so they judge reasoning, tradeoffs, and edge cases.
Peter: Great, I can barely explain why my code works.
Stewie: That is the modern screen. One blank pause makes you look cooked.
Peter: So the problem is not just solving it?
Stewie: No. It is explaining the path while the clock is eating you alive.
Peter: How do I not go silent?
Stewie: Comment FREEZE below. He'll DM you live-round checklist plus interviewpeter20.`;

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

type HandoffStatus =
  | { kind: "idle" }
  | { kind: "loading"; message: string }
  | { kind: "ready"; message: string }
  | { kind: "error"; message: string };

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

function createHandoffSourcePost(
  handoff: NonNullable<ReturnType<typeof parseStudioHandoff>>,
  postText: string,
): SocialSourcePost {
  const sourceUrl =
    handoff.url ?? `manual://create/${handoff.sourceKind}/${handoff.createdAt}`;

  return {
    sourcePlatform: "web",
    sourceUrl,
    canonicalUrl: handoff.url ?? null,
    authorName: "ParkourForge Create",
    authorHeadline: null,
    companyName: null,
    postText,
    postDate: null,
    reactionCount: null,
    commentCount: null,
    shareCount: null,
    media: [],
    raw: {
      sourceKind: handoff.sourceKind,
      title: handoff.title,
    },
  };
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
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceUrlStatus, setSourceUrlStatus] = useState<SourceUrlStatus>({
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

  const createVariantCards = useCallback((baseScriptInput: string, _alternateScriptInput?: string): VariantCard[] => {
    const variantRunId = createVariantRunId();
    const baseScript = baseScriptInput.trim() || SAMPLE_SCRIPT;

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
          title: "Same script - visual variant A",
          script: baseScript,
          enableBroll: true,
        },
        preview: { kind: "idle" },
        render: { kind: "idle" },
      },
      {
        variant: {
          id: `${variantRunId}-variant-4`,
          title: "Same script - visual variant B",
          script: baseScript,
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

  const transformPostIntoVariants = useCallback(
    async (post: SocialSourcePost, source: "manual" | "discovery") => {
      const transformResponse = await fetch("/api/social/transform", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          post,
          source,
          mode: "full",
          intensity: "aggressive",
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
        throw new Error(details);
      }

      const nextCards = buildCardsFromAcceptedRewrite(transformJson, post);
      if (nextCards.length === 0) {
        throw new Error("Transform returned no scripts.");
      }

      setScript(transformJson.variants[0]?.script ?? "");
      setAlternateScript(transformJson.variants[1]?.script ?? transformJson.variants[0]?.script ?? "");
      startPreviewGeneration(nextCards);

      return nextCards.length;
    },
    [selectedCompanyId, startPreviewGeneration],
  );

  const generateVariantsFromUrl = useCallback(
    async (trimmedUrl: string, onStage?: (message: string) => void) => {
      onStage?.("Extracting source post...");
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

      onStage?.("Turning source into Minecraft scripts...");
      const count = await transformPostIntoVariants(extractJson.post, "manual");

      return { count, post: extractJson.post };
    },
    [transformPostIntoVariants],
  );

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

    if (handoff.url) {
      setSourceUrl(handoff.url);
    }

    if (handoff.sourceKind === "manual_script") {
      setScript(baseText);
      setAlternateScript(baseText);
      setHandoffStatus({
        kind: "ready",
        message: `Loaded pasted script from Create: ${handoff.title}`,
      });

      if (handoff.autoBuild) {
        startPreviewGeneration(createVariantCards(baseText, baseText));
      }
      return;
    }

    if (!handoff.autoBuild) {
      setScript(baseText);
      setAlternateScript(baseText);
      setHandoffStatus({
        kind: "ready",
        message: `Loaded from Create: ${handoff.title}`,
      });
      return;
    }

    setScript("");
    setAlternateScript("");

    if (handoff.sourceKind === "social_url") {
      const url = handoff.url ?? baseText;
      setSourceUrl(url);
      setHandoffStatus({
        kind: "loading",
        message: "Extracting URL from Create...",
      });
      void generateVariantsFromUrl(url, (message) =>
        setHandoffStatus({ kind: "loading", message }),
      )
        .then(({ count, post }) => {
          setHandoffStatus({
            kind: "ready",
            message: `Generated ${count} Minecraft scripts from ${sourceLabelForPost(post)}.`,
          });
        })
        .catch((error) => {
          setHandoffStatus({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        });
      return;
    }

    const sourcePost = createHandoffSourcePost(handoff, baseText);
    setHandoffStatus({
      kind: "loading",
      message: "Rewriting Create idea into Minecraft parkour scripts...",
    });
    void transformPostIntoVariants(sourcePost, "discovery")
      .then((count) => {
        setHandoffStatus({
          kind: "ready",
          message: `Generated ${count} Minecraft scripts from Create idea.`,
        });
      })
      .catch((error) => {
        setHandoffStatus({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }, [
    createVariantCards,
    generateVariantsFromUrl,
    startPreviewGeneration,
    transformPostIntoVariants,
  ]);

  const handleGenerateFromUrl = useCallback(async () => {
    const trimmedUrl = sourceUrl.trim();
    if (!trimmedUrl) {
      setSourceUrlStatus({
        kind: "error",
        message: "Paste a LinkedIn, Reddit, X, or GitHub URL first.",
      });
      return;
    }

    try {
      const { count, post } = await generateVariantsFromUrl(trimmedUrl, (message) =>
        setSourceUrlStatus({ kind: "loading", message }),
      );
      setSourceUrlStatus({
        kind: "ready",
        message: `Generated ${count} variants from ${sourceLabelForPost(post)}.`,
      });
    } catch (error) {
      setSourceUrlStatus({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [generateVariantsFromUrl, sourceUrl]);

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
        <header className="flex flex-col gap-3 border-b border-border pb-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-xl font-semibold">Create Studio</h1>
              <p className="mt-1 text-xs text-muted-foreground">
                Generate script variants, preview vertical parkour videos, and render selected MP4s.
              </p>
            </div>
          </div>
          <Link
            href="/create"
            className="inline-flex h-9 w-fit items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Create
          </Link>
        </header>

        <section className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
          <div className="rounded-lg border border-border bg-card p-5">
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Sparkles className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-xl font-semibold">Source and brand</h2>
                <p className="text-xs text-muted-foreground">
                  Confirm the brand context or import a source URL directly into this workspace.
                </p>
              </div>
            </div>
            {handoffStatus.kind !== "idle" && (
              <p
                className={`mb-4 rounded-lg border px-3 py-2 text-sm ${
                  handoffStatus.kind === "error"
                    ? "border-red-500/30 bg-red-500/10 text-red-300"
                    : handoffStatus.kind === "loading"
                      ? "border-yellow-500/30 bg-yellow-500/10 text-yellow-200"
                      : "border-blue-500/30 bg-blue-500/10 text-blue-300"
                }`}
              >
                {handoffStatus.message}
              </p>
            )}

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
                Quick source URL import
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
                  : "Generate scripts from URL"}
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
                Build 4 preview variants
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
            </div>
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
