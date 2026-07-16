"use client";

import { Check, Sparkles, WandSparkles } from "lucide-react";
import { useLanguage, useT } from "@/lib/i18n";
import type { StudioVisualSlot } from "@/lib/studioBrollTypes";
import type { ScriptMode } from "@/lib/types";
import { BrollWorkbench } from "./broll-workbench";
import { canBuildStudioQualityPreviews, studioBrollReadiness } from "./studio-utils";
import {
  STUDIO_SCRIPT_MODE_OPTIONS,
  studioStatusClass,
  type BrollWorkbenchStatus,
  type HandoffStatus,
  type StudioCandidateMode,
} from "./types";

type ScriptStepProps = {
  activeSlot: StudioVisualSlot | null;
  alternateScript: string;
  brollStatus: BrollWorkbenchStatus;
  candidateMode: StudioCandidateMode;
  candidateQuery: string;
  confirmedSlotCount: number;
  brollPlanStale: boolean;
  handoffStatus: HandoffStatus;
  script: string;
  scriptMode: ScriptMode;
  visualSlots: StudioVisualSlot[];
  onAutoPickBestCandidates: () => void;
  onBuildVariantCards: () => void;
  onCandidateModeChange: (mode: StudioCandidateMode) => void;
  onCandidateQueryChange: (query: string) => void;
  onPlanBrollSlots: () => void;
  onPlanAndAutoPickBestCandidates: () => void;
  onRewriteTextAndAutoBroll: () => void;
  onResetSample: () => void;
  onScriptChange: (script: string) => void;
  onScriptModeChange: (mode: ScriptMode) => void;
  onAlternateScriptChange: (script: string) => void;
  onCandidatePreviewError: (slotId: string, candidateId: string) => void;
  onDetachCandidate: (slotId: string) => void;
  onSearchCandidatesForSlot: () => void;
  onSelectCandidate: (slotId: string, candidateId: string) => void;
  onSelectSlot: (slot: StudioVisualSlot) => void;
};

export function StudioScriptStep({
  activeSlot,
  alternateScript,
  brollStatus,
  candidateMode,
  candidateQuery,
  confirmedSlotCount,
  brollPlanStale,
  handoffStatus,
  script,
  scriptMode,
  visualSlots,
  onAutoPickBestCandidates,
  onBuildVariantCards,
  onCandidateModeChange,
  onCandidateQueryChange,
  onPlanBrollSlots,
  onPlanAndAutoPickBestCandidates,
  onRewriteTextAndAutoBroll,
  onResetSample,
  onScriptChange,
  onScriptModeChange,
  onAlternateScriptChange,
  onCandidatePreviewError,
  onDetachCandidate,
  onSearchCandidatesForSlot,
  onSelectCandidate,
  onSelectSlot,
}: ScriptStepProps) {
  const t = useT();
  const { lang } = useLanguage();
  const canBuildQualityPreviews = canBuildStudioQualityPreviews({
    visualSlotCount: visualSlots.length,
    confirmedSlotCount,
    brollPlanStale,
  });
  const readiness = studioBrollReadiness({ visualSlots, brollPlanStale });
  const autoAttachDisabledReason = visualSlots.length === 0
    ? t("Plan B-roll slots before auto-attaching picks.")
    : brollPlanStale
      ? t("Re-plan B-roll after script edits before auto-attaching picks.")
    : null;
  const buildDisabledReason = canBuildQualityPreviews
    ? null
    : readiness.message;
  const readinessClass = readiness.tone === "ready"
    ? "border-green-500/30 bg-green-500/10 text-green-200"
    : "border-amber-500/30 bg-amber-500/10 text-amber-100";
  const missingLines = readiness.missingLineNumbers.slice(0, 5).join(", ");
  const remainingMissing = Math.max(0, readiness.missingLineNumbers.length - 5);
  const readinessMessage = readiness.kind === "empty"
    ? t("Plan B-roll slots before building the clean and directed previews.")
    : readiness.kind === "stale"
      ? t("Script changed after B-roll planning. Re-plan B-roll before building the directed cut.")
      : readiness.kind === "needs_picks"
        ? t("Attach B-roll picks for lines {lines}{remaining} before building the directed cut.", {
          lines: missingLines,
          remaining: remainingMissing > 0 ? t(" +{count} more", { count: remainingMissing }) : "",
        })
        : t("Ready to build clean and directed previews with {count} confirmed B-roll picks.", {
          count: visualSlots.length,
        });
  const handoffMessage = handoffStatus.kind === "idle"
    ? ""
    : lang === "en"
      ? handoffStatus.message
      : handoffStatus.kind === "loading"
        ? t("Studio request is running.")
        : handoffStatus.kind === "ready"
          ? t("Studio request completed.")
          : t("Studio request failed. Check the current step and retry.");

  return (
    <>
      <section className="grid gap-4">
        <div data-spatial-surface="glass" className="rounded-[22px] border border-white/[0.1] p-5 sm:p-6">
          {handoffStatus.kind !== "idle" && (
            <p className={`mb-4 rounded-[14px] border px-3.5 py-2.5 text-sm [.light_&]:text-[#526071] ${studioStatusClass(handoffStatus.kind)}`}>
              {handoffMessage}
            </p>
          )}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <div>
              <div data-spatial-surface="content" className="mb-3 rounded-[16px] border border-border p-3.5">
                <label
                  htmlFor="studio-script-mode-script-step"
                  className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
                >
                  {t("Script mode")}
                </label>
                <select
                  id="studio-script-mode-script-step"
                  className="h-10 w-full rounded-[12px] border border-border bg-background px-3 text-sm outline-none focus:border-[#667CF3]"
                  value={scriptMode}
                  onChange={(event) => onScriptModeChange(event.target.value as ScriptMode)}
                >
                  {STUDIO_SCRIPT_MODE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {t(option.label)}
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-xs text-muted-foreground">
                  {t(STUDIO_SCRIPT_MODE_OPTIONS.find((option) => option.value === scriptMode)?.detail ?? "")}
                </p>
              </div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <label
                  htmlFor="studio-script"
                  className="block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
                >
                  {t("Base script")}
                </label>
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t("{count} lines", { count: script.trim().split(/\n+/).filter(Boolean).length })}
                </span>
              </div>
              <textarea
                id="studio-script"
                className="h-56 w-full rounded-[14px] border border-border bg-background p-3.5 font-mono text-xs leading-5 outline-none focus:border-[#667CF3]"
                value={script}
                onChange={(event) => onScriptChange(event.target.value)}
                spellCheck={false}
              />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <label
                  htmlFor="studio-alt-script"
                  className="block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
                >
                  {t("Alternate script")}
                </label>
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t("{count} lines", { count: alternateScript.trim().split(/\n+/).filter(Boolean).length })}
                </span>
              </div>
              <textarea
                id="studio-alt-script"
                className="h-56 w-full rounded-[14px] border border-border bg-background p-3.5 font-mono text-xs leading-5 outline-none focus:border-[#667CF3]"
                value={alternateScript}
                onChange={(event) => onAlternateScriptChange(event.target.value)}
                spellCheck={false}
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onPlanBrollSlots}
              data-spatial-primary
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white"
            >
              <Sparkles className="h-4 w-4" />
              {t("Re-plan B-roll")}
            </button>
            <button
              type="button"
              onClick={onBuildVariantCards}
              disabled={!canBuildQualityPreviews}
              title={buildDisabledReason ?? undefined}
              data-spatial-primary
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              {t("Build quality previews")}
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRewriteTextAndAutoBroll}
              data-spatial-control data-spatial-button="glass"
              className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <WandSparkles className="h-3.5 w-3.5" />
              {t("Rewrite text + auto B-roll")}
            </button>
            <button
              type="button"
              onClick={onPlanAndAutoPickBestCandidates}
              data-spatial-control data-spatial-button="glass"
              className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <WandSparkles className="h-3.5 w-3.5" />
              {t("Re-plan + auto attach")}
            </button>
            <button
              type="button"
              onClick={onAutoPickBestCandidates}
              disabled={Boolean(autoAttachDisabledReason)}
              title={autoAttachDisabledReason ?? undefined}
              data-spatial-control data-spatial-button="glass"
              className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {t("Auto attach best")}
            </button>
            <button
              type="button"
              onClick={onResetSample}
              data-spatial-control data-spatial-button="glass"
              className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              {t("Reset sample")}
            </button>
          </div>
          <p className={`mt-3 rounded-[14px] border px-3.5 py-2.5 text-sm [.light_&]:text-[#526071] ${readinessClass}`}>
            {readinessMessage}
          </p>
        </div>
      </section>

      <BrollWorkbench
        activeSlot={activeSlot}
        autoAttachDisabledReason={autoAttachDisabledReason}
        brollStatus={brollStatus}
        buildDisabledReason={buildDisabledReason}
        candidateMode={candidateMode}
        candidateQuery={candidateQuery}
        canBuildQualityPreviews={canBuildQualityPreviews}
        confirmedSlotCount={confirmedSlotCount}
        visualSlots={visualSlots}
        onAutoPickBestCandidates={onAutoPickBestCandidates}
        onBuildVariantCards={onBuildVariantCards}
        onCandidateModeChange={onCandidateModeChange}
        onCandidateQueryChange={onCandidateQueryChange}
        onCandidatePreviewError={onCandidatePreviewError}
        onDetachCandidate={onDetachCandidate}
        onSearchCandidatesForSlot={onSearchCandidatesForSlot}
        onSelectCandidate={onSelectCandidate}
        onSelectSlot={onSelectSlot}
      />
    </>
  );
}
