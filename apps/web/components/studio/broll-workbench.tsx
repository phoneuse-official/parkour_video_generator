"use client";

import { useState } from "react";
import { CheckCircle2, ExternalLink, Maximize2, Minimize2, RefreshCw, Search, WandSparkles, X } from "lucide-react";
import type { StudioVisualSlot } from "@/lib/studioBrollTypes";
import { CandidatePreview } from "./candidate-preview";
import { autoAttachDecision, bestReadyCandidate } from "./studio-broll-selection";
import { isRenderableBrollCandidate, selectedRenderableCandidate } from "./studio-utils";
import type { BrollWorkbenchStatus, StudioCandidateMode } from "./types";

type BrollWorkbenchProps = {
  activeSlot: StudioVisualSlot | null;
  autoAttachDisabledReason: string | null;
  brollStatus: BrollWorkbenchStatus;
  buildDisabledReason: string | null;
  candidateMode: StudioCandidateMode;
  candidateQuery: string;
  canBuildQualityPreviews: boolean;
  confirmedSlotCount: number;
  visualSlots: StudioVisualSlot[];
  onAutoPickBestCandidates: () => void;
  onBuildVariantCards: () => void;
  onCandidateModeChange: (mode: StudioCandidateMode) => void;
  onCandidateQueryChange: (query: string) => void;
  onSearchCandidatesForSlot: () => void;
  onCandidatePreviewError: (slotId: string, candidateId: string) => void;
  onDetachCandidate: (slotId: string) => void;
  onSelectCandidate: (slotId: string, candidateId: string) => void;
  onSelectSlot: (slot: StudioVisualSlot) => void;
};

function statusClass(kind: BrollWorkbenchStatus["kind"]) {
  if (kind === "error") return "border-red-500/30 bg-red-500/10 text-red-300";
  if (kind === "loading") return "border-yellow-500/30 bg-yellow-500/10 text-yellow-200";
  return "border-blue-500/30 bg-blue-500/10 text-blue-300";
}

function modeLabel(mode: StudioCandidateMode) {
  if (mode === "hook_graphic") return "hook graphic";
  if (mode === "ai_image") return "AI image";
  if (mode === "ai_video") return "AI video";
  return mode;
}

export function BrollWorkbench({
  activeSlot,
  autoAttachDisabledReason,
  brollStatus,
  buildDisabledReason,
  candidateMode,
  candidateQuery,
  canBuildQualityPreviews,
  confirmedSlotCount,
  visualSlots,
  onAutoPickBestCandidates,
  onBuildVariantCards,
  onCandidateModeChange,
  onCandidateQueryChange,
  onCandidatePreviewError,
  onDetachCandidate,
  onSearchCandidatesForSlot,
  onSelectCandidate,
  onSelectSlot,
}: BrollWorkbenchProps) {
  const [previewFit, setPreviewFit] = useState<"contain" | "cover">("contain");
  const [inspectedCandidateId, setInspectedCandidateId] = useState<string | null>(null);
  const candidateSearchDisabledReason =
    brollStatus.kind === "loading" ? "Wait for B-roll planning or candidate search to finish." : null;
  const displayStatus =
    brollStatus.kind === "error" &&
    visualSlots.length > 0 &&
    confirmedSlotCount === visualSlots.length &&
    /preview failed/i.test(brollStatus.message)
      ? {
          kind: "ready" as const,
          message: "Recovered from a failed B-roll preview; all planned slots still have attached B-roll.",
        }
      : brollStatus;
  const attachedSlots = visualSlots
    .map((slot) => ({
      slot,
      selected: selectedRenderableCandidate(slot),
    }))
    .filter((item) => item.selected);
  const activeAutoBestId = activeSlot ? bestReadyCandidate(activeSlot)?.id : null;
  const inspectedCandidate = activeSlot?.candidates.find((candidate) => candidate.id === inspectedCandidateId) ?? null;

  return (
    <section className="grid gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">Visual Slots</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Choose proof, meme, or generated candidates before building the B-roll cut.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-lg border border-border bg-background px-3 py-2 text-xs font-semibold text-muted-foreground">
              {confirmedSlotCount}/{visualSlots.length} confirmed
            </div>
            <button
              type="button"
              onClick={onAutoPickBestCandidates}
              disabled={Boolean(autoAttachDisabledReason)}
              title={autoAttachDisabledReason ?? undefined}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <WandSparkles className="h-3.5 w-3.5" />
              Auto attach best
            </button>
            <button
              type="button"
              onClick={onBuildVariantCards}
              disabled={!canBuildQualityPreviews}
              title={buildDisabledReason ?? undefined}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-blue-500 px-3 py-2 text-xs font-semibold text-blue-300 hover:bg-blue-500 hover:text-white disabled:cursor-not-allowed disabled:border-border disabled:text-muted-foreground disabled:opacity-60 disabled:hover:bg-transparent"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Build quality previews
            </button>
          </div>
        </div>
        {displayStatus.kind !== "idle" && (
          <p className={`mb-4 rounded-lg border px-3 py-2 text-sm ${statusClass(displayStatus.kind)}`}>
            {displayStatus.message}
          </p>
        )}
        {attachedSlots.length > 0 && (
          <div className="mb-4 rounded-lg border border-border bg-background p-3">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">Attached B-roll</h3>
              </div>
              <span className="rounded bg-green-500/10 px-2 py-1 text-[11px] font-semibold text-green-300">
                {attachedSlots.length} attached
              </span>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              {attachedSlots.map(({ slot, selected }) => {
                const decision = autoAttachDecision(slot, selected!);
                return (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() => onSelectSlot(slot)}
                    className={`rounded-lg border p-2 text-left transition ${
                      activeSlot?.id === slot.id
                        ? "border-blue-500 bg-blue-500/10"
                        : "border-border bg-card hover:bg-muted"
                    }`}
                  >
                    <CandidatePreview
                      candidate={selected!}
                      size="summary"
                      fit="contain"
                      onPreviewError={() => onCandidatePreviewError(slot.id, selected!.id)}
                    />
                    <div className="mt-2 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                          Line {slot.lineNumber} · {slot.timingHint}
                        </div>
                        {slot.scriptMode && (
                          <span className="rounded bg-muted px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                            {slot.scriptMode}
                          </span>
                        )}
                        <span className="rounded bg-green-500/10 px-2 py-1 text-[11px] font-semibold text-green-300">
                          Auto {Math.round(decision.score)} · {decision.reason}
                        </span>
                        {decision.semanticHits > 0 && (
                          <span className="rounded bg-blue-500/10 px-2 py-1 text-[11px] font-semibold text-blue-300">
                            {decision.semanticHits} line match{decision.semanticHits === 1 ? "" : "es"}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs font-semibold text-foreground">
                        {selected!.title}
                      </p>
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                        {slot.scriptText}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="grid gap-3">
          {visualSlots.map((slot) => {
            const selected = slot.candidates.find((candidate) => candidate.id === slot.selectedCandidateId);
            const renderableSelected = selectedRenderableCandidate(slot);
            return (
              <button
                key={slot.id}
                type="button"
                onClick={() => onSelectSlot(slot)}
                className={`rounded-lg border p-3 text-left transition ${
                  activeSlot?.id === slot.id
                    ? "border-blue-500 bg-blue-500/10"
                    : "border-border bg-background hover:bg-muted"
                }`}
              >
                <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)]">
                  {selected ? (
                    <CandidatePreview
                      candidate={selected}
                      size="slotWide"
                      onPreviewError={() => onCandidatePreviewError(slot.id, selected.id)}
                    />
                  ) : (
                    <div className="flex h-44 w-full shrink-0 items-center justify-center rounded-lg border border-dashed border-border bg-card text-center text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground sm:h-48 sm:w-64">
                      no pick
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                          Line {slot.lineNumber} · {slot.timingHint}
                        </div>
                        {slot.scriptMode && (
                          <div className="mt-1 text-[11px] font-medium text-muted-foreground">
                            Mode: {slot.scriptMode}
                          </div>
                        )}
                        <p className="mt-1 text-sm font-semibold text-foreground">{slot.scriptText}</p>
                      </div>
                      <span className={`rounded px-2 py-1 text-[11px] font-semibold ${
                        renderableSelected
                          ? "bg-green-500/10 text-green-300"
                          : "bg-muted text-muted-foreground"
                      }`}>
                        {renderableSelected ? "attached" : "needs pick"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">{slot.intent}</p>
                    {selected && (
                      <div className="mt-2 min-w-0">
                        <div className="truncate text-xs font-semibold text-blue-300">
                          {selected.title}
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          Score {Math.round(selected.relevanceScore)}
                          {selected.memeScore ? ` · Meme ${Math.round(selected.memeScore)}` : ""}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
          {visualSlots.length === 0 && (
            <div className="rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
              Plan B-roll slots after the script is ready.
            </div>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card p-5">
        <div className="mb-4">
          <h2 className="text-xl font-semibold">Candidate Search</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Proof reduces AI feel, memes carry reaction beats, AI assets fill gaps.
          </p>
        </div>
        {activeSlot ? (
          <>
            <div className="mb-3 rounded-lg bg-background p-3 text-sm">
              <div className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                Active line
              </div>
              <p className="mt-1 font-medium">{activeSlot.scriptText}</p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(["proof", "meme", "hook_graphic", "ai_image", "ai_video"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onCandidateModeChange(mode)}
                  className={`rounded-lg border px-3 py-2 text-sm font-semibold ${
                    candidateMode === mode
                      ? "border-blue-500 bg-blue-600 text-white"
                      : "border-border hover:bg-muted"
                  }`}
                >
                  {modeLabel(mode)}
                </button>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-[1fr_auto] gap-2">
              <label htmlFor="studio-candidate-query" className="sr-only">
                Candidate search query
              </label>
              <input
                id="studio-candidate-query"
                value={candidateQuery}
                onChange={(event) => onCandidateQueryChange(event.target.value)}
                className="min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-blue-500"
                placeholder="Search candidates"
              />
              <button
                type="button"
                onClick={onSearchCandidatesForSlot}
                disabled={Boolean(candidateSearchDisabledReason)}
                title={candidateSearchDisabledReason ?? undefined}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {brollStatus.kind === "loading" ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" />
                )}
                {brollStatus.kind === "loading" ? "Searching…" : "Search"}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-muted-foreground">
                {activeSlot.candidates.length} candidate{activeSlot.candidates.length === 1 ? "" : "s"}
              </div>
              <div className="inline-flex rounded-lg border border-border bg-background p-1">
                <button
                  type="button"
                  onClick={() => setPreviewFit("contain")}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${
                    previewFit === "contain" ? "bg-blue-600 text-white" : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  <Minimize2 className="h-3.5 w-3.5" />
                  Fit
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewFit("cover")}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${
                    previewFit === "cover" ? "bg-blue-600 text-white" : "text-muted-foreground hover:bg-muted"
                  }`}
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  Crop preview
                </button>
              </div>
            </div>
            <div className="mt-3 grid max-h-[760px] gap-4 overflow-auto pr-1">
              {activeSlot.candidates.map((candidate) => {
                const decision = autoAttachDecision(activeSlot, candidate);
                const isAutoBest = activeAutoBestId === candidate.id;
                const canAttach = isRenderableBrollCandidate(candidate);
                const attachDisabledReason = canAttach
                  ? null
                  : `Unavailable: ${decision.reason}.`;
                const isAttached = activeSlot.selectedCandidateId === candidate.id && activeSlot.confirmed && canAttach;
                return (
                  <div
                    key={candidate.id}
                    className={`rounded-lg border bg-background p-3 ${
                      activeSlot.selectedCandidateId === candidate.id
                        ? "border-blue-500 bg-blue-500/5"
                        : isAutoBest
                          ? "border-green-500/70 bg-green-500/5"
                          : "border-border"
                    }`}
                  >
                    <CandidatePreview
                      candidate={candidate}
                      size="review"
                      fit={previewFit}
                      onPreviewError={() => onCandidatePreviewError(activeSlot.id, candidate.id)}
                    />
                    <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-muted px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                            {candidate.type}
                          </span>
                          <span className={`rounded px-2 py-1 text-[11px] font-semibold ${
                            decision.eligible
                              ? "bg-green-500/10 text-green-300"
                              : "bg-muted text-muted-foreground"
                          }`}>
                            Auto {Math.round(decision.score)} · {decision.reason}
                          </span>
                          {isAutoBest && (
                            <span className="rounded bg-blue-500/10 px-2 py-1 text-[11px] font-semibold text-blue-300">
                              Auto best
                            </span>
                          )}
                          {candidate.aiGenerated && (
                            <span className="rounded bg-purple-500/10 px-2 py-1 text-[11px] font-semibold text-purple-300">
                              AI
                            </span>
                          )}
                          {candidate.status === "provider_required" && (
                            <span className="rounded bg-amber-500/10 px-2 py-1 text-[11px] font-semibold text-amber-300">
                              provider hook
                            </span>
                          )}
                          {candidate.status === "failed" && (
                            <span className="rounded bg-red-500/10 px-2 py-1 text-[11px] font-semibold text-red-300">
                              preview failed
                            </span>
                          )}
                          {isAttached && (
                            <span className="inline-flex items-center gap-1 rounded bg-green-500/10 px-2 py-1 text-[11px] font-semibold text-green-300">
                              <CheckCircle2 className="h-3 w-3" />
                              attached
                            </span>
                          )}
                        </div>
                        <h3 className="mt-2 line-clamp-2 text-sm font-semibold">{candidate.title}</h3>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Score {Math.round(candidate.relevanceScore)}
                          {candidate.memeScore ? ` · Meme ${Math.round(candidate.memeScore)}` : ""}
                          {decision.semanticHits > 0 ? ` · ${decision.semanticHits} line match${decision.semanticHits === 1 ? "" : "es"}` : ""}
                        </p>
                        {candidate.note && (
                          <p className="mt-1 text-xs leading-5 text-amber-200">{candidate.note}</p>
                        )}
                        {candidate.sourceUrl && (
                          <a
                            href={candidate.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-blue-300 hover:text-blue-200"
                          >
                            Source <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-start gap-2 md:justify-end">
                        <button
                          type="button"
                          onClick={() => setInspectedCandidateId(candidate.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
                        >
                          <Maximize2 className="h-3.5 w-3.5" />
                          Inspect
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (isAttached) {
                              onDetachCandidate(activeSlot.id);
                              return;
                            }
                            onSelectCandidate(activeSlot.id, candidate.id);
                          }}
                          disabled={!canAttach}
                          title={attachDisabledReason ?? undefined}
                          className={`rounded-lg px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
                            isAttached
                              ? "border border-border text-foreground hover:bg-muted"
                              : "bg-blue-600 text-white hover:bg-blue-500"
                          }`}
                        >
                          {isAttached
                            ? "Detach"
                            : canAttach
                              ? "Attach"
                              : "Unavailable"}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {activeSlot.candidates.length === 0 && (
                <div className="rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
                  Search proof or memes for this line.
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
            Select a visual slot first.
          </div>
        )}
      </div>
      {inspectedCandidate && activeSlot && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="studio-broll-inspector-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
        >
          <div className="max-h-[94vh] w-full max-w-6xl overflow-auto rounded-lg border border-border bg-card p-4 shadow-2xl">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                  Line {activeSlot.lineNumber} · {activeSlot.timingHint}
                  {activeSlot.scriptMode ? ` · ${activeSlot.scriptMode}` : ""}
                </div>
                <h3 id="studio-broll-inspector-title" className="mt-1 line-clamp-2 text-lg font-semibold">
                  {inspectedCandidate.title}
                </h3>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-border bg-background p-1">
                  <button
                    type="button"
                    onClick={() => setPreviewFit("contain")}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${
                      previewFit === "contain" ? "bg-blue-600 text-white" : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    <Minimize2 className="h-3.5 w-3.5" />
                    Fit
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewFit("cover")}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${
                      previewFit === "cover" ? "bg-blue-600 text-white" : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                    Crop preview
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectedCandidateId(null)}
                  aria-label="Close B-roll inspector"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border text-foreground hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <CandidatePreview
              candidate={inspectedCandidate}
              size="inspect"
              fit={previewFit}
              onPreviewError={() => onCandidatePreviewError(activeSlot.id, inspectedCandidate.id)}
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
              <div>
                Score {Math.round(inspectedCandidate.relevanceScore)}
                {inspectedCandidate.memeScore ? ` · Meme ${Math.round(inspectedCandidate.memeScore)}` : ""}
              </div>
              {inspectedCandidate.sourceUrl && (
                <a
                  href={inspectedCandidate.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-blue-300 hover:text-blue-200"
                >
                  Source <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
