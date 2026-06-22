"use client";

import { Check, Sparkles } from "lucide-react";
import type { StudioVisualSlot } from "@/lib/studioBrollTypes";
import { BrollWorkbench } from "./broll-workbench";
import { canBuildStudioQualityPreviews } from "./studio-utils";
import type { BrollWorkbenchStatus, StudioCandidateMode } from "./types";

type ScriptStepProps = {
  activeSlot: StudioVisualSlot | null;
  alternateScript: string;
  brollStatus: BrollWorkbenchStatus;
  candidateMode: StudioCandidateMode;
  candidateQuery: string;
  confirmedSlotCount: number;
  brollPlanStale: boolean;
  script: string;
  visualSlots: StudioVisualSlot[];
  onAutoPickBestCandidates: () => void;
  onBuildVariantCards: () => void;
  onCandidateModeChange: (mode: StudioCandidateMode) => void;
  onCandidateQueryChange: (query: string) => void;
  onConfirmSlot: (slotId: string) => void;
  onPlanBrollSlots: () => void;
  onResetSample: () => void;
  onScriptChange: (script: string) => void;
  onAlternateScriptChange: (script: string) => void;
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
  script,
  visualSlots,
  onAutoPickBestCandidates,
  onBuildVariantCards,
  onCandidateModeChange,
  onCandidateQueryChange,
  onConfirmSlot,
  onPlanBrollSlots,
  onResetSample,
  onScriptChange,
  onAlternateScriptChange,
  onSearchCandidatesForSlot,
  onSelectCandidate,
  onSelectSlot,
}: ScriptStepProps) {
  const canBuildQualityPreviews = canBuildStudioQualityPreviews({
    visualSlotCount: visualSlots.length,
    confirmedSlotCount,
    brollPlanStale,
  });
  const remainingBrollCount = Math.max(0, visualSlots.length - confirmedSlotCount);

  return (
    <>
      <section className="grid gap-4">
        <div className="rounded-lg border border-border bg-card p-5">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <div>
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

          <div className="mt-4 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={onPlanBrollSlots}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500"
            >
              <Sparkles className="h-4 w-4" />
              Re-plan B-roll
            </button>
            <button
              type="button"
              onClick={onAutoPickBestCandidates}
              disabled={visualSlots.length === 0}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-500 px-4 py-2 text-sm font-semibold text-blue-400 transition hover:bg-blue-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              Auto attach best
            </button>
            <button
              type="button"
              onClick={onBuildVariantCards}
              disabled={!canBuildQualityPreviews}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-500 px-4 py-2 text-sm font-semibold text-blue-400 transition hover:bg-blue-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              Build quality previews
            </button>
            <button
              type="button"
              onClick={onResetSample}
              className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted"
            >
              Reset sample
            </button>
          </div>
          {visualSlots.length === 0 && (
            <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
              Plan B-roll slots before building the clean and directed previews.
            </p>
          )}
          {visualSlots.length > 0 && remainingBrollCount > 0 && !brollPlanStale && (
            <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
              Attach B-roll picks for all planned slots before building the directed cut. {remainingBrollCount} still need confirmation.
            </p>
          )}
          {brollPlanStale && (
            <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
              Script changed after B-roll planning. Re-plan B-roll before building the directed cut.
            </p>
          )}
        </div>
      </section>

      <BrollWorkbench
        activeSlot={activeSlot}
        brollStatus={brollStatus}
        candidateMode={candidateMode}
        candidateQuery={candidateQuery}
        confirmedSlotCount={confirmedSlotCount}
        visualSlots={visualSlots}
        onAutoPickBestCandidates={onAutoPickBestCandidates}
        onCandidateModeChange={onCandidateModeChange}
        onCandidateQueryChange={onCandidateQueryChange}
        onConfirmSlot={onConfirmSlot}
        onSearchCandidatesForSlot={onSearchCandidatesForSlot}
        onSelectCandidate={onSelectCandidate}
        onSelectSlot={onSelectSlot}
      />
    </>
  );
}
