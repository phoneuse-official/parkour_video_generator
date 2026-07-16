"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Sparkles } from "lucide-react";
import {
  COMPANY_CONFIGS,
  DEFAULT_COMPANY_ID,
  VISIBLE_COMPANY_CONFIGS,
  type CompanyId,
} from "@/config/brand";
import { VariantCardGrid } from "@/app/_components/VariantCardGrid";
import {
  clearStudioHandoff,
  parseStudioHandoff,
  readStudioHandoff,
} from "@/lib/studioHandoff";
import type {
  LinkedinExtractResponse,
  ScriptMode,
  SocialSourcePost,
  ViralRewriteResponse,
} from "@/lib/types";
import { StudioScriptStep } from "@/components/studio/script-step";
import { StudioSourceStep } from "@/components/studio/source-step";
import type {
  HandoffStatus,
  SourceUrlStatus,
  StudioStep,
} from "@/components/studio/types";
import {
  buildCardsFromAcceptedRewrite,
  sourceLabelForPost,
} from "@/components/studio/studio-utils";
import { sourceMediaToSocialMedia } from "@/lib/sourceMedia";
import { expandCreateIdeaToStudioScript } from "@/lib/studioIdeaFallback";
import { useStudioBroll } from "@/components/studio/use-studio-broll";
import { useStudioVariants } from "@/components/studio/use-studio-variants";
import { useT } from "@/lib/i18n";

const SAMPLE_SCRIPT = `Stewie: Free coding resources are useless if you still freeze on the live screen.
Peter: Wait, so the website gets me ready but the interviewer still cooks me?
Stewie: Exactly. LeetCode practice is calm. The real round is a pressure test.
Peter: Bro, my brain turns into mashed potatoes when they watch me code.
Stewie: That is the trap. You need patterns before the call and backup during it.
Peter: So I need the study list and the panic plan?
Stewie: Precisely. Preparation gets you in. Structure gets you through.
Peter: So the actual survival skill is staying clear while someone watches?
Stewie: Exactly. Try InterviewCoder before your next live round if pressure makes you go silent.`;

const ALT_SCRIPT = `Stewie: AI hiring did not make interviews easier. It moved the bar.
Peter: Wait, so using AI just makes them ask harder questions?
Stewie: Correct. Syntax is cheaper now, so they judge reasoning, tradeoffs, and edge cases.
Peter: Great, I can barely explain why my code works.
Stewie: That is the modern screen. One blank pause makes you look cooked.
Peter: So the problem is not just solving it?
Stewie: No. It is explaining the path while the clock is eating you alive.
Peter: How do I not go silent?
Stewie: Try InterviewCoder before your next live round if pressure makes you go silent.`;

const STUDIO_TRANSFORM_TIMEOUT_MS = 120_000;
const SOURCE_EXTRACT_TIMEOUT_MS = 30_000;

function handoffFingerprint(
  handoff: NonNullable<ReturnType<typeof parseStudioHandoff>>,
): string {
  return `${handoff.createdAt}:${handoff.sourceKind}:${handoff.text}`;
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
    media: sourceMediaToSocialMedia(handoff.sourceMedia),
    raw: {
      sourceKind: handoff.sourceKind,
      title: handoff.title,
      candidateId: handoff.candidateId,
      sourceMedia: handoff.sourceMedia ?? [],
    },
  };
}

function createManualSourcePost(postText: string, sourceUrl: string): SocialSourcePost {
  const trimmedSourceUrl = sourceUrl.trim();
  return {
    sourcePlatform: "web",
    sourceUrl: trimmedSourceUrl || `manual://studio/text/${Date.now()}`,
    canonicalUrl: trimmedSourceUrl || null,
    authorName: "ParkourForge Studio",
    authorHeadline: null,
    companyName: null,
    postText,
    postDate: null,
    reactionCount: null,
    commentCount: null,
    shareCount: null,
    media: [],
    raw: {
      sourceKind: "manual_text",
      title: "Studio pasted text",
    },
  };
}

function rewriteRecoveryMessage(error: unknown, sourceLabel: string): string {
  const reason = error instanceof DOMException && error.name === "AbortError"
    ? `${sourceLabel} rewrite timed out.`
    : error instanceof Error ? error.message : String(error);
  if (sourceLabel === "URL") {
    return `${reason} Paste the post text into Base script, then click Rewrite text + auto B-roll to regenerate the script and B-roll without Apify.`;
  }
  return `${reason} The original ${sourceLabel.toLowerCase()} is loaded in the script editor; edit it, then use Re-plan + auto attach to continue.`;
}

function createIdeaFallbackMessage(error: unknown): string {
  const reason = error instanceof DOMException && error.name === "AbortError"
    ? "Create idea rewrite timed out."
    : error instanceof Error ? error.message : String(error);
  return `${reason} A local 9-line script fallback is loaded, so Re-plan + auto attach will still build a full video.`;
}

export default function StudioPage() {
  const t = useT();
  const [selectedCompanyId, setSelectedCompanyId] =
    useState<CompanyId>(DEFAULT_COMPANY_ID);
  const [scriptMode, setScriptMode] = useState<ScriptMode>("soft_ad_short");
  const [script, setScript] = useState(SAMPLE_SCRIPT);
  const [alternateScript, setAlternateScript] = useState(ALT_SCRIPT);
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceUrlStatus, setSourceUrlStatus] = useState<SourceUrlStatus>({
    kind: "idle",
  });
  const [handoffStatus, setHandoffStatus] = useState<HandoffStatus>({
    kind: "idle",
  });
  const [studioStep, setStudioStep] = useState<StudioStep>("source");
  const activeCompany = COMPANY_CONFIGS[selectedCompanyId];
  const consumedHandoffRef = useRef<string | null>(null);
  const resetBrollVariantRuntimeRef = useRef<() => void>(() => undefined);
  const buildPreviewCardsOnlyRef = useRef<(baseScriptInput: string) => void>(
    () => undefined,
  );

  const handleBrollSelectionChanged = useCallback(() => {
    resetBrollVariantRuntimeRef.current();
  }, []);

  const handleBrollSlotsPlanned = useCallback(() => {
    setStudioStep("script");
    buildPreviewCardsOnlyRef.current(script);
  }, [script]);

  const {
    activeSlot,
    brollStatus,
    candidateMode,
    candidateQuery,
    confirmedSlotCount,
    brollPlanStale,
    visualSlots,
    autoPickBestCandidates,
    detachCandidate,
    markCandidatePreviewFailed,
    markCandidatesPreflightFailed,
    planBrollSlots,
    resetBrollWorkbench,
    searchCandidatesForSlot,
    selectCandidate,
    selectSlot,
    setCandidateMode,
    setCandidateQuery,
  } = useStudioBroll({
    script,
    scriptMode,
    sourceUrl,
    companyId: selectedCompanyId,
    onSelectionChanged: handleBrollSelectionChanged,
    onSlotsPlanned: handleBrollSlotsPlanned,
  });

  const {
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
  } = useStudioVariants({
    fallbackScript: SAMPLE_SCRIPT,
    scriptMode,
    onBrollPreflightFailed: markCandidatesPreflightFailed,
    selectedCompanyId,
    visualSlots,
  });

  useEffect(() => {
    resetBrollVariantRuntimeRef.current = resetBrollVariantRuntime;
    buildPreviewCardsOnlyRef.current = buildPreviewCardsOnly;
  }, [buildPreviewCardsOnly, resetBrollVariantRuntime]);

  const buildVariantCards = useCallback(() => {
    const nextCards = createVariantCards(script);

    setStudioStep("final");
    startPreviewGeneration(nextCards);
  }, [createVariantCards, script, startPreviewGeneration]);

  const handleScriptChange = useCallback((nextScript: string) => {
    setScript(nextScript);
    resetVariantRuntime();
  }, [resetVariantRuntime]);

  const handleSourceScriptChange = useCallback((nextScript: string) => {
    setScript(nextScript);
    setAlternateScript(nextScript);
    resetVariantRuntime();
  }, [resetVariantRuntime]);

  const handleResetSample = useCallback(() => {
    const hasWorkspaceState =
      script.trim() !== SAMPLE_SCRIPT.trim() ||
      alternateScript.trim() !== ALT_SCRIPT.trim() ||
      visualSlots.length > 0 ||
      variantCards.length > 0;
    if (
      hasWorkspaceState &&
      !window.confirm("Reset Studio to the sample script?\n\nThis clears current B-roll picks and generated preview state.")
    ) {
      return;
    }
    setScript(SAMPLE_SCRIPT);
    setAlternateScript(ALT_SCRIPT);
    resetBrollWorkbench();
    resetVariantRuntime();
  }, [
    alternateScript,
    resetBrollWorkbench,
    resetVariantRuntime,
    script,
    variantCards.length,
    visualSlots.length,
  ]);

  const handleUseVariantScript = useCallback((nextScript: string) => {
    setScript(nextScript);
    setAlternateScript(nextScript);
    resetVariantRuntime();
    setStudioStep("script");
  }, [resetVariantRuntime]);

  const transformPostIntoVariants = useCallback(
    async (post: SocialSourcePost, source: "manual" | "discovery") => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), STUDIO_TRANSFORM_TIMEOUT_MS);
      const transformResponse = await fetch("/api/social/transform", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          post,
          source,
          mode: "full",
          intensity: "aggressive",
          scriptMode,
          force: true,
          allowWeakBridge: true,
        }),
      }).finally(() => window.clearTimeout(timeout));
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

      const recommended =
        transformJson.variants.find((variant) => variant.id === transformJson.recommendedVariantId) ??
        transformJson.variants[0];
      const recommendedScript = recommended?.script ?? "";
      setScript(recommendedScript);
      setAlternateScript(recommendedScript);
      setVariantCards(nextCards);
      resetBrollWorkbench();
      setStudioStep("script");

      return {
        count: nextCards.length,
        script: recommendedScript,
      };
    },
    [resetBrollWorkbench, scriptMode, selectedCompanyId, setVariantCards],
  );

  const generateVariantsFromUrl = useCallback(
    async (trimmedUrl: string, onStage?: (message: string) => void) => {
      onStage?.("Extracting source post...");
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), SOURCE_EXTRACT_TIMEOUT_MS);
      const extractResponse = await fetch("/api/source/extract", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: trimmedUrl }),
      }).finally(() => window.clearTimeout(timeout));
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
      let transformResult: { count: number; script: string };
      try {
        transformResult = await transformPostIntoVariants(extractJson.post, "manual");
      } catch (error) {
        const sourceText = extractJson.post.postText.trim() || extractJson.post.sourceUrl;
        setScript(sourceText);
        setAlternateScript(sourceText);
        resetBrollWorkbench();
        resetVariantRuntime();
        setStudioStep("script");
        const message = rewriteRecoveryMessage(error, "Source text");
        setHandoffStatus({ kind: "error", message });
        throw new Error(message);
      }

      return { count: transformResult.count, post: extractJson.post };
    },
    [resetBrollWorkbench, resetVariantRuntime, transformPostIntoVariants],
  );

  useEffect(() => {
    const handoff = readStudioHandoff(window.sessionStorage) ?? readStudioHandoff(window.localStorage);
    if (!handoff) {
      return;
    }
    const fingerprint = handoffFingerprint(handoff);
    if (consumedHandoffRef.current === fingerprint) {
      return;
    }
    consumedHandoffRef.current = fingerprint;

    clearStudioHandoff(window.sessionStorage);
    const baseText = handoff.text.trim();
    if (!baseText) {
      return;
    }

    if (handoff.url) {
      setSourceUrl(handoff.url);
    }
    if (handoff.scriptMode) {
      setScriptMode(handoff.scriptMode);
    }

    if (handoff.sourceKind === "manual_script") {
      setScript(baseText);
      setAlternateScript(baseText);
      setStudioStep("script");
      setHandoffStatus({
        kind: "ready",
        message: `Loaded pasted script from Create: ${handoff.title}`,
      });
      clearStudioHandoff(window.localStorage);

      if (handoff.autoBuild) {
        setVariantCards(createVariantCards(baseText, handoff.sourceMedia));
      }
      return;
    }

    if (!handoff.autoBuild) {
      setScript(baseText);
      setAlternateScript(baseText);
      setStudioStep("script");
      setHandoffStatus({
        kind: "ready",
        message: `Loaded from Create: ${handoff.title}`,
      });
      clearStudioHandoff(window.localStorage);
      return;
    }

    if (handoff.sourceKind === "social_url") {
      const url = handoff.url ?? baseText;
      setScript(baseText);
      setAlternateScript(baseText);
      setVariantCards(createVariantCards(baseText, handoff.sourceMedia));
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
          clearStudioHandoff(window.localStorage);
        })
        .catch((error) => {
          setHandoffStatus({
            kind: "error",
            message: rewriteRecoveryMessage(error, "URL"),
          });
          clearStudioHandoff(window.localStorage);
        });
      return;
    }

    const fallbackScript = expandCreateIdeaToStudioScript({
      idea: baseText,
      companyId: activeCompany.id,
      companyName: activeCompany.name,
      ctaText: activeCompany.discountCtaText,
      scriptMode,
    });
    const sourcePost = createHandoffSourcePost(handoff, baseText);
    setScript(fallbackScript);
    setAlternateScript(fallbackScript);
    setVariantCards(createVariantCards(fallbackScript, handoff.sourceMedia));
    resetBrollWorkbench();
    setStudioStep("script");
    setHandoffStatus({
      kind: "loading",
      message: "Rewriting Create idea into Minecraft parkour scripts... A local full-script fallback is ready if rewrite is slow.",
    });
    void transformPostIntoVariants(sourcePost, "discovery")
      .then((result) => {
        setHandoffStatus({
          kind: "ready",
          message: `Generated ${result.count} Minecraft scripts from Create idea.`,
        });
        clearStudioHandoff(window.localStorage);
      })
      .catch((error) => {
        setStudioStep("script");
        setHandoffStatus({
          kind: "error",
          message: createIdeaFallbackMessage(error),
        });
        clearStudioHandoff(window.localStorage);
      });
  }, [
    activeCompany.discountCtaText,
    activeCompany.id,
    activeCompany.name,
    createVariantCards,
    generateVariantsFromUrl,
    resetBrollWorkbench,
    scriptMode,
    setVariantCards,
    transformPostIntoVariants,
  ]);

  const rewriteTextAndAutoBroll = useCallback(async () => {
    const sourceText = script.trim();
    if (!sourceText) {
      setHandoffStatus({
        kind: "error",
        message: "Paste source text before rewriting.",
      });
      return;
    }
    setHandoffStatus({
      kind: "loading",
      message: "Rewriting pasted text into a full Minecraft script...",
    });
    let scriptForBroll = "";
    let scriptCount = 0;
    try {
      const sourcePost = createManualSourcePost(sourceText, sourceUrl);
      const result = await transformPostIntoVariants(sourcePost, "manual");
      if (!result.script.trim()) {
        throw new Error("Rewrite returned an empty script.");
      }
      scriptForBroll = result.script;
      scriptCount = result.count;
    } catch (error) {
      const fallbackScript = expandCreateIdeaToStudioScript({
        idea: sourceText,
        companyId: activeCompany.id,
        companyName: activeCompany.name,
        ctaText: activeCompany.discountCtaText,
        scriptMode,
      });
      setScript(fallbackScript);
      setAlternateScript(fallbackScript);
      setVariantCards(createVariantCards(fallbackScript));
      resetBrollWorkbench();
      setHandoffStatus({
        kind: "loading",
        message: `Rewrite provider was slow or unavailable (${error instanceof Error ? error.message : String(error)}). Loaded local full-script fallback and planning B-roll...`,
      });
      scriptForBroll = fallbackScript;
      scriptCount = 2;
    }
    try {
      setHandoffStatus({
        kind: "loading",
        message: `Generated ${scriptCount} script cuts. Planning and auto-attaching B-roll...`,
      });
      await planBrollSlots({
        autoAttachBest: true,
        scriptOverride: scriptForBroll,
      });
      setHandoffStatus({
        kind: "ready",
        message: `Rewrote pasted text and auto-attached B-roll for ${scriptCount} script cuts.`,
      });
    } catch (error) {
      setHandoffStatus({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [
    activeCompany.discountCtaText,
    activeCompany.id,
    activeCompany.name,
    createVariantCards,
    planBrollSlots,
    resetBrollWorkbench,
    scriptMode,
    script,
    setVariantCards,
    sourceUrl,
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
      setStudioStep("script");
    } catch (error) {
      setSourceUrlStatus({
        kind: "error",
        message: error instanceof DOMException && error.name === "AbortError"
          ? "Source extraction timed out. The URL is still loaded; retry or continue manually."
          : error instanceof Error ? error.message : String(error),
      });
    }
  }, [generateVariantsFromUrl, sourceUrl]);

  return (
    <main data-spatial-page className="min-h-screen bg-transparent px-4 py-6 text-[#F3F5F7] [.light_&]:text-[#202630] sm:px-6 xl:px-8">
      <div data-spatial-workbench="studio" className="mx-auto flex max-w-[1440px] flex-col gap-6">
        <header data-spatial-page-header className="flex flex-col gap-4 pb-1 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <div data-spatial-surface="glass" className="flex h-11 w-11 items-center justify-center rounded-[16px] border border-white/[0.08] text-[#AAB5FF] [.light_&]:text-[#4E63C6]">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-[-0.025em]">{t("Create Studio")}</h1>
              <p className="mt-1 text-sm leading-[21px] text-[#A4ADB8] [.light_&]:text-[#526071]">
                {t("Build a clean cut and a directed B-roll cut, then render the best MP4.")}
              </p>
            </div>
          </div>
          <Link
            href="/create"
            data-spatial-control
            data-spatial-button="glass"
            className="inline-flex h-10 w-fit items-center justify-center gap-2 px-4 text-sm font-medium"
          >
            <ArrowLeft className="h-4 w-4" />
            {t("Back to Create")}
          </Link>
        </header>

        <nav data-spatial-surface="glass" data-spatial-progress className="grid gap-2 rounded-[20px] border border-white/[0.1] p-2 md:grid-cols-3">
          {([
            { id: "source", label: "1. Source", detail: "URL, script, or idea" },
            { id: "script", label: "2. Script and B-roll", detail: t("{confirmed}/{total} B-roll confirmed", { confirmed: confirmedSlotCount, total: visualSlots.length }) },
            { id: "final", label: "3. Final videos", detail: t("{ready}/2 previews ready", { ready: readyCount }) },
          ] as const).map((step) => (
            <button
              key={step.id}
              type="button"
              onClick={() => setStudioStep(step.id)}
              data-spatial-control
              className={`rounded-[14px] border px-4 py-3 text-left ${
                studioStep === step.id
                  ? "border-[#7F90F8]/35 bg-[#667CF3]/16 text-[#F3F5F7] [.light_&]:border-[#4E63C6]/25 [.light_&]:bg-[#4E63C6]/10 [.light_&]:text-[#202630]"
                  : "border-transparent text-[#A4ADB8] hover:border-border hover:bg-white/[0.035] [.light_&]:text-[#687383]"
              }`}
            >
              <div className="text-sm font-semibold">{t(step.label)}</div>
              <div className={`mt-1 text-xs ${studioStep === step.id ? "text-[#BCC5FF] [.light_&]:text-[#526071]" : "text-muted-foreground"}`}>
                {t(step.detail)}
              </div>
            </button>
          ))}
        </nav>

        {studioStep === "source" && (
          <StudioSourceStep
            activeCompany={activeCompany}
            companies={VISIBLE_COMPANY_CONFIGS}
            handoffStatus={handoffStatus}
            readyCount={readyCount}
            script={script}
            scriptMode={scriptMode}
            sourceUrl={sourceUrl}
            sourceUrlStatus={sourceUrlStatus}
            onGenerateFromUrl={() => void handleGenerateFromUrl()}
            onResetSample={handleResetSample}
            onScriptChange={handleSourceScriptChange}
            onSelectCompany={setSelectedCompanyId}
            onScriptModeChange={setScriptMode}
            onSetSourceUrl={setSourceUrl}
            onSetSourceUrlStatus={setSourceUrlStatus}
            onSetStep={setStudioStep}
          />
        )}

        {studioStep === "script" && (
          <StudioScriptStep
            activeSlot={activeSlot}
            alternateScript={alternateScript}
            brollStatus={brollStatus}
            candidateMode={candidateMode}
            candidateQuery={candidateQuery}
            confirmedSlotCount={confirmedSlotCount}
            brollPlanStale={brollPlanStale}
            handoffStatus={handoffStatus}
            script={script}
            scriptMode={scriptMode}
            visualSlots={visualSlots}
            onAutoPickBestCandidates={autoPickBestCandidates}
            onBuildVariantCards={buildVariantCards}
            onCandidateModeChange={setCandidateMode}
            onCandidateQueryChange={setCandidateQuery}
            onPlanBrollSlots={() => void planBrollSlots()}
            onPlanAndAutoPickBestCandidates={() => void planBrollSlots({ autoAttachBest: true })}
            onRewriteTextAndAutoBroll={() => void rewriteTextAndAutoBroll()}
            onResetSample={handleResetSample}
            onScriptChange={handleScriptChange}
            onScriptModeChange={setScriptMode}
            onAlternateScriptChange={setAlternateScript}
            onCandidatePreviewError={markCandidatePreviewFailed}
            onDetachCandidate={detachCandidate}
            onSearchCandidatesForSlot={() => void searchCandidatesForSlot()}
            onSelectCandidate={selectCandidate}
            onSelectSlot={selectSlot}
          />
        )}

        {studioStep === "final" && (
        <section className="grid gap-4">
          {variantCards.length === 0 && (
            <div data-spatial-surface="glass" className="rounded-[22px] border border-dashed border-border p-10 text-center">
              <h2 className="text-lg font-semibold">{t("No final cuts yet")}</h2>
              <p className="mt-2 text-sm text-muted-foreground">
                {t("Build quality previews from the script page to create the clean and directed B-roll cuts.")}
              </p>
              <button
                type="button"
                onClick={() => setStudioStep("script")}
                data-spatial-primary
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white"
              >
                <ArrowLeft className="h-4 w-4" />
                {t("Back to script")}
              </button>
            </div>
          )}
          <VariantCardGrid
            cards={variantCards}
            companyId={selectedCompanyId}
            copyValue={copyValue}
            onEditScript={editVariantScript}
            onGeneratePreview={generateVariantPreview}
            onUseScript={handleUseVariantScript}
            onCopyScript={handleCopyScript}
            onRender={handleRenderVariant}
            onSendToRemix={handleSendToRemix}
            sendingRemixVariantIds={sendingRemixVariantIds}
          />
        </section>
        )}
      </div>
    </main>
  );
}
