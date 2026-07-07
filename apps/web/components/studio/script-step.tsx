"use client";

import { Check, Sparkles, WandSparkles } from "lucide-react";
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
  const canBuildQualityPreviews = canBuildStudioQualityPreviews({
    visualSlotCount: visualSlots.length,
    confirmedSlotCount,
    brollPlanStale,
  });
  const readiness = studioBrollReadiness({ visualSlots, brollPlanStale });
  const autoAttachDisabledReason = visualSlots.length === 0
    ? "Plan B-roll slots before auto-attaching picks."
    : brollPlanStale
      ? "Re-plan B-roll after script edits before auto-attaching picks."
    : null;
  const buildDisabledReason = canBuildQualityPreviews
    ? null
    : readiness.message;
  const readinessClass = readiness.tone === "ready"
    ? "border-green-500/30 bg-green-500/10 text-green-200"
    : "border-amber-500/30 bg-amber-500/10 text-amber-100";

  return (
    <>
      <section className="grid gap-4">
        <div className="rounded-lg border border-border bg-card p-5">
          {handoffStatus.kind !== "idle" && (
            <p className={`mb-4 rounded-lg border px-3 py-2 text-sm ${studioStatusClass(handoffStatus.kind)}`}>
              {handoffStatus.message}
            </p>
          )}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <div>
              <div className="mb-3 rounded-lg border border-border bg-background p-3">
                <label
                  htmlFor="studio-script-mode-script-step"
                  className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
                >
                  Script mode
                </label>
                <select
                  id="studio-script-mode-script-step"
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:border-blue-500"
                  value={scriptMode}
                  onChange={(event) => onScriptModeChange(event.target.value as ScriptMode)}
                >
                  {STUDIO_SCRIPT_MODE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-xs text-muted-foreground">
                  {STUDIO_SCRIPT_MODE_OPTIONS.find((option) => option.value === scriptMode)?.detail}
                </p>
              </div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <label
                  htmlFor="studio-script"
                  className="block text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground"
                >
                  Base script
                </label>
                <span className="text-[11px] font-medium text-muted-foreground">
                  {script.trim().split(/\n+/).filter(Boolean).length} lines
                </span>
              </div>
              <textarea
                id="studio-script"
                className="h-56 w-full rounded-lg border border-border bg-background p-3 font-mono text-xs leading-5 outline-none focus:border-blue-500"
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
                  Alternate script
                </label>
                <span className="text-[11px] font-medium text-muted-foreground">
                  {alternateScript.trim().split(/\n+/).filter(Boolean).length} lines
                </span>
              </div>
              <textarea
                id="studio-alt-script"
                className="h-56 w-full rounded-lg border border-border bg-background p-3 font-mono text-xs leading-5 outline-none focus:border-blue-500"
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
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-500"
            >
              <Sparkles className="h-4 w-4" />
              Re-plan B-roll
            </button>
            <button
              type="button"
              onClick={onBuildVariantCards}
              disabled={!canBuildQualityPreviews}
              title={buildDisabledReason ?? undefined}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              Build quality previews
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRewriteTextAndAutoBroll}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground"
            >
              <WandSparkles className="h-3.5 w-3.5" />
              Rewrite text + auto B-roll
            </button>
            <button
              type="button"
              onClick={onPlanAndAutoPickBestCandidates}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground"
            >
              <WandSparkles className="h-3.5 w-3.5" />
              Re-plan + auto attach
            </button>
            <button
              type="button"
              onClick={onAutoPickBestCandidates}
              disabled={Boolean(autoAttachDisabledReason)}
              title={autoAttachDisabledReason ?? undefined}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Auto attach best
            </button>
            <button
              type="button"
              onClick={onResetSample}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground"
            >
              Reset sample
            </button>
          </div>
          <p className={`mt-3 rounded-lg border px-3 py-2 text-sm ${readinessClass}`}>
            {readiness.message}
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
