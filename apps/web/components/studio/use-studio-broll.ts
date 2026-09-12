"use client";

import { useCallback, useMemo, useState } from "react";
import type { CompanyId } from "@/config/brand";
import type { ScriptMode } from "@/lib/types";
import type { StudioBrollCandidate, StudioVisualSlot } from "@/lib/studioBrollTypes";
import {
  bestReadyCandidate,
  bestRenderableFallbackCandidate,
  canAutoAttach,
  candidateAutoScore,
} from "./studio-broll-selection";
import {
  confirmedRenderableSlotCount,
  isBrollPlanStale,
  isRenderableBrollCandidate,
  markFailedBrollCandidatesFromPreflight,
  mergeCandidates,
  selectedRenderableCandidate,
  type StudioBrollPreflightIssue,
} from "./studio-utils";
import type { BrollWorkbenchStatus, StudioCandidateMode } from "./types";

type UseStudioBrollOptions = {
  script: string;
  scriptMode: ScriptMode;
  sourceUrl: string;
  companyId: CompanyId;
  onSelectionChanged: () => void;
  onSlotsPlanned: () => void;
};

function primaryCandidateMode(slot: StudioVisualSlot): StudioCandidateMode {
  if (slot.preferredTypes[0] === "hook_graphic") return "hook_graphic";
  if (slot.preferredTypes[0] === "ai_image") return "ai_image";
  if (slot.preferredTypes[0] === "ai_video") return "ai_video";
  const text = `${slot.scriptText} ${slot.query}`;
  const hasProofSignal = /\b(github|linkedin|reddit|x\.com|website|post|repo|tool|dashboard|job board|official|source|report|study|data|salary|revenue|compensation|pricing|price|chart|graph|survey|\$|percent|%)\b/i.test(text);
  if (
    slot.timingHint === "proof" ||
    ((slot.preferredTypes.includes("proof") || slot.preferredTypes.includes("web_screenshot")) && hasProofSignal)
  ) {
    return "proof";
  }
  return "meme";
}

type AttachBestResult = {
  slots: StudioVisualSlot[];
  pickedCount: number;
  missingCount: number;
};

async function fetchSlotCandidates(params: {
  slot: StudioVisualSlot;
  mode: StudioCandidateMode;
  sourceUrl: string;
  companyId?: CompanyId;
  query?: string;
}): Promise<StudioBrollCandidate[]> {
  const response = await fetch("/api/studio/broll/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: params.mode,
      query: params.query ?? params.slot.query,
      companyId: params.companyId,
      sourceUrl: params.sourceUrl || params.slot.candidates.find((candidate) => candidate.sourceUrl)?.sourceUrl,
    }),
  });
  const payload = await response.json().catch(() => ({})) as { candidates?: StudioBrollCandidate[]; error?: string };
  if (!response.ok || !Array.isArray(payload.candidates)) {
    throw new Error(payload.error ?? `Candidate search failed with HTTP ${response.status}.`);
  }
  return payload.candidates.map((candidate) => ({
    ...candidate,
    slotId: params.slot.id,
  }));
}

function speedMemeFallbackQuery(slot: StudioVisualSlot): string {
  return [
    slot.query,
    slot.scriptText,
    "confused panic side eye shock wait reaction speed meme",
  ].join(" ");
}

function fallbackCandidateModes(slot: StudioVisualSlot, primaryMode: StudioCandidateMode): StudioCandidateMode[] {
  if (slot.timingHint === "opening") {
    return primaryMode === "hook_graphic" ? [] : ["hook_graphic"];
  }
  if (slot.timingHint === "meme" || slot.timingHint === "reaction") {
    return primaryMode === "meme" ? ["meme", "ai_image"] : ["meme", "ai_image"];
  }
  if (slot.timingHint === "proof") {
    return primaryMode === "proof" ? ["ai_image"] : ["proof", "ai_image"];
  }
  if (slot.timingHint === "cta") {
    const hasProof = /\b(github|website|post|repo|tool|dashboard|official|source|report|study|data|chart|graph|survey|\$|percent|%)\b/i.test(`${slot.scriptText} ${slot.query}`);
    return primaryMode === "ai_image" ? (hasProof ? ["proof"] : []) : (hasProof ? ["ai_image", "proof"] : ["ai_image"]);
  }
  const hasProof = /\b(github|website|post|repo|tool|dashboard|official|source|report|study|data|chart|graph|survey|\$|percent|%)\b/i.test(`${slot.scriptText} ${slot.query}`);
  return primaryMode === "ai_image" ? (hasProof ? ["proof"] : []) : (hasProof ? ["ai_image", "proof"] : ["ai_image"]);
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  limit: number,
  mapper: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      results[index] = await mapper(values[index]!);
    }
  }));
  return results;
}

export async function hydrateMissingAutoAttachCandidates(
  slots: StudioVisualSlot[],
  sourceUrl: string,
  companyId?: CompanyId,
): Promise<StudioVisualSlot[]> {
  const missing = slots.filter((slot) => !bestReadyCandidate(slot));
  if (missing.length === 0) {
    return slots;
  }

  const searches = await mapWithConcurrency(missing, 2, async (slot) => {
      const primaryMode = primaryCandidateMode(slot);
      const primaryCandidates = await fetchSlotCandidates({
        slot,
        mode: primaryMode,
        sourceUrl,
        companyId,
      }).catch(() => []);
      const primarySlot = {
        ...slot,
        candidates: mergeCandidates(slot.candidates, primaryCandidates),
      };
      const fallbackCandidates: StudioBrollCandidate[] = [];
      if (!bestReadyCandidate(primarySlot)) {
        for (const mode of fallbackCandidateModes(slot, primaryMode)) {
          const query = mode === "meme" ? speedMemeFallbackQuery(slot) : slot.query;
          const candidates = await fetchSlotCandidates({
            slot,
            mode,
            sourceUrl,
            companyId,
            query,
          }).catch(() => []);
          fallbackCandidates.push(...candidates);
          const slotWithFallbacks = {
            ...slot,
            candidates: mergeCandidates(slot.candidates, [...primaryCandidates, ...fallbackCandidates]),
          };
          if (bestReadyCandidate(slotWithFallbacks)) {
            break;
          }
        }
      }
      return {
        slotId: slot.id,
        candidates: [...primaryCandidates, ...fallbackCandidates],
      };
    });
  const bySlot = new Map(searches.map((result) => [result.slotId, result.candidates]));
  return slots.map((slot) => {
    const candidates = bySlot.get(slot.id);
    if (!candidates || candidates.length === 0) {
      return slot;
    }
    return {
      ...slot,
      candidates: mergeCandidates(slot.candidates, candidates),
    };
  });
}

export function attachBestCandidates(slots: StudioVisualSlot[]): AttachBestResult {
  let pickedCount = 0;
  let missingCount = 0;
  const usedUrls = new Set<string>();
  const nextSlots = slots.map((slot) => {
    const eligible = [...slot.candidates]
      .filter((candidate) => canAutoAttach(slot, candidate))
      .sort((left, right) => candidateAutoScore(slot, right) - candidateAutoScore(slot, left));
    const fallback = bestRenderableFallbackCandidate(slot);
    const unusedEligible = eligible.find((candidate) => !usedUrls.has(candidate.url));
    const unusedFallback = fallback && !usedUrls.has(fallback.url) ? fallback : undefined;
    const best = unusedEligible ?? unusedFallback ?? bestReadyCandidate(slot) ?? fallback;
    if (!best) {
      missingCount++;
      return { ...slot, selectedCandidateId: undefined, confirmed: false };
    }
    usedUrls.add(best.url);
    pickedCount++;
    return {
      ...slot,
      selectedCandidateId: best.id,
      confirmed: true,
    };
  });

  return {
    slots: nextSlots,
    pickedCount,
    missingCount,
  };
}

function focusSlotAfterAttach(slots: StudioVisualSlot[]): StudioVisualSlot | null {
  return (
    slots.find((slot) => !selectedRenderableCandidate(slot)) ??
    slots.find((slot) => selectedRenderableCandidate(slot)) ??
    null
  );
}

export function useStudioBroll({
  script,
  scriptMode,
  sourceUrl,
  companyId,
  onSelectionChanged,
  onSlotsPlanned,
}: UseStudioBrollOptions) {
  const [visualSlots, setVisualSlots] = useState<StudioVisualSlot[]>([]);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);
  const [candidateMode, setCandidateMode] = useState<StudioCandidateMode>("proof");
  const [candidateQuery, setCandidateQuery] = useState("");
  const [brollStatus, setBrollStatus] = useState<BrollWorkbenchStatus>({ kind: "idle" });
  const [plannedScript, setPlannedScript] = useState<string | null>(null);
  const [plannedScriptMode, setPlannedScriptMode] = useState<ScriptMode | null>(null);

  const activeSlot = useMemo(
    () => visualSlots.find((slot) => slot.id === activeSlotId) ?? visualSlots[0] ?? null,
    [activeSlotId, visualSlots],
  );
  const confirmedSlotCount = useMemo(
    () => confirmedRenderableSlotCount(visualSlots),
    [visualSlots],
  );
  const brollPlanStale = useMemo(
    () => isBrollPlanStale({
      currentScript: script,
      plannedScript,
      currentScriptMode: scriptMode,
      plannedScriptMode,
      visualSlotCount: visualSlots.length,
    }),
    [plannedScript, plannedScriptMode, script, scriptMode, visualSlots.length],
  );

  const resetBrollWorkbench = useCallback(() => {
    setVisualSlots([]);
    setActiveSlotId(null);
    setPlannedScript(null);
    setPlannedScriptMode(null);
    setBrollStatus({ kind: "idle" });
  }, []);

  const selectSlot = useCallback((slot: StudioVisualSlot) => {
    setActiveSlotId(slot.id);
    setCandidateQuery(slot.query);
    setCandidateMode(primaryCandidateMode(slot));
  }, []);

  const planBrollSlots = useCallback(async (options: { autoAttachBest?: boolean; scriptOverride?: string } = {}) => {
    const currentScript = (options.scriptOverride ?? script).trim();
    if (!currentScript) {
      setBrollStatus({ kind: "error", message: "Add or generate a script before planning B-roll." });
      return;
    }
    const autoAttachBest = options.autoAttachBest ?? false;
    setBrollStatus({
      kind: "loading",
      message: autoAttachBest
        ? "Planning B-roll slots and auto-attaching best candidates..."
        : "Planning B-roll slots and collecting first-pass candidates...",
    });
    try {
      const response = await fetch("/api/studio/broll/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script: currentScript,
          includeCandidates: true,
          sourceUrl: sourceUrl.trim(),
          companyId,
          scriptMode,
        }),
      });
      const payload = await response.json().catch(() => ({})) as {
        slots?: StudioVisualSlot[];
        planSource?: "claude" | "rules";
        error?: string;
      };
      if (!response.ok || !Array.isArray(payload.slots)) {
        throw new Error(payload.error ?? `B-roll planning failed with HTTP ${response.status}.`);
      }
      const hydratedSlots = autoAttachBest
        ? await hydrateMissingAutoAttachCandidates(payload.slots, sourceUrl.trim(), companyId)
        : payload.slots;
      const attachResult = autoAttachBest ? attachBestCandidates(hydratedSlots) : null;
      const nextSlots = attachResult?.slots ?? payload.slots;
      const focusSlot = attachResult ? focusSlotAfterAttach(nextSlots) : nextSlots[0] ?? null;
      setVisualSlots(nextSlots);
      setPlannedScript(currentScript);
      setPlannedScriptMode(scriptMode);
      setActiveSlotId(focusSlot?.id ?? null);
      setCandidateQuery(focusSlot?.query ?? "");
      setCandidateMode(focusSlot ? primaryCandidateMode(focusSlot) : "proof");
      setBrollStatus({
        kind: attachResult && attachResult.missingCount > 0 ? "error" : "ready",
        message: attachResult
          ? attachResult.missingCount > 0
            ? `Re-planned ${nextSlots.length} visual slot${nextSlots.length === 1 ? "" : "s"} and auto-attached ${attachResult.pickedCount}; ${attachResult.missingCount} line${attachResult.missingCount === 1 ? "" : "s"} still need search.`
            : `Re-planned ${nextSlots.length} visual slot${nextSlots.length === 1 ? "" : "s"} and auto-attached the best candidate for every line.`
          : `Planned ${payload.slots.length} visual slot${payload.slots.length === 1 ? "" : "s"} with ${payload.planSource === "claude" ? "Claude B-roll director" : "rule planner"} and first-pass candidates.`,
      });
      onSlotsPlanned();
      if (attachResult && attachResult.pickedCount > 0) {
        onSelectionChanged();
      }
    } catch (error) {
      setBrollStatus({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [companyId, onSelectionChanged, onSlotsPlanned, script, scriptMode, sourceUrl]);

  const autoPickBestCandidates = useCallback(async () => {
    if (visualSlots.length === 0) {
      setBrollStatus({ kind: "error", message: "Plan B-roll slots before auto-attaching picks." });
      return;
    }
    if (brollPlanStale) {
      setBrollStatus({
        kind: "error",
        message: "Re-plan B-roll after script edits before auto-attaching picks.",
      });
      return;
    }
    setBrollStatus({ kind: "loading", message: "Searching gaps and auto-attaching the best B-roll picks..." });
    const hydratedSlots = await hydrateMissingAutoAttachCandidates(visualSlots, sourceUrl.trim(), companyId);
    const { slots: nextSlots, pickedCount, missingCount } = attachBestCandidates(hydratedSlots);

    setVisualSlots(nextSlots);
    const focusSlot = focusSlotAfterAttach(nextSlots);
    if (focusSlot) {
      setActiveSlotId(focusSlot.id);
      setCandidateQuery(focusSlot.query);
      setCandidateMode(primaryCandidateMode(focusSlot));
    }

    if (pickedCount > 0) {
      onSelectionChanged();
    }
    setBrollStatus({
      kind: missingCount > 0 ? "error" : "ready",
      message: missingCount > 0
        ? `Auto-attached ${pickedCount} B-roll pick${pickedCount === 1 ? "" : "s"}; ${missingCount} line${missingCount === 1 ? "" : "s"} still need a searchable candidate.`
        : `Auto-attached the best B-roll candidate for all ${pickedCount} visual slot${pickedCount === 1 ? "" : "s"}.`,
    });
  }, [brollPlanStale, companyId, onSelectionChanged, sourceUrl, visualSlots]);

  const searchCandidatesForSlot = useCallback(
    async (slot: StudioVisualSlot | null = activeSlot, mode = candidateMode, query = candidateQuery) => {
      if (!slot) {
        setBrollStatus({ kind: "error", message: "Select a B-roll slot first." });
        return;
      }
      const trimmedQuery = query.trim() || slot.query;
      setBrollStatus({ kind: "loading", message: `Searching ${mode.replace("_", " ")} candidates...` });
      try {
        const response = await fetch("/api/studio/broll/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            query: trimmedQuery,
            companyId,
            sourceUrl: sourceUrl.trim() || slot.candidates.find((candidate) => candidate.sourceUrl)?.sourceUrl,
          }),
        });
        const payload = await response.json().catch(() => ({})) as { candidates?: StudioBrollCandidate[]; error?: string };
        if (!response.ok || !Array.isArray(payload.candidates)) {
          throw new Error(payload.error ?? `Candidate search failed with HTTP ${response.status}.`);
        }
        setVisualSlots((current) =>
          current.map((item) => {
            if (item.id !== slot.id) return item;
            const merged = mergeCandidates(item.candidates, payload.candidates!.map((candidate) => ({
              ...candidate,
              slotId: item.id,
            })));
            return {
              ...item,
              query: trimmedQuery,
              candidates: merged,
            };
          }),
        );
        setBrollStatus({
          kind: "ready",
          message: payload.candidates.length === 0
            ? `No ${mode.replace("_", " ")} candidates found for line ${slot.lineNumber}. Try another mode or a more specific query.`
            : `Added ${payload.candidates.length} candidate${payload.candidates.length === 1 ? "" : "s"} to line ${slot.lineNumber}.`,
        });
      } catch (error) {
        setBrollStatus({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      }
    },
    [activeSlot, candidateMode, candidateQuery, companyId, sourceUrl],
  );

  const selectCandidate = useCallback((slotId: string, candidateId: string) => {
    let attachedLineNumber: number | null = null;
    const nextSlots = visualSlots.map((slot) => {
      if (slot.id !== slotId) {
        return slot;
      }
      const candidate = slot.candidates.find((item) => item.id === candidateId);
      if (!isRenderableBrollCandidate(candidate)) {
        return {
          ...slot,
          selectedCandidateId: undefined,
          confirmed: false,
        };
      }
      attachedLineNumber = slot.lineNumber;
      return { ...slot, selectedCandidateId: candidateId, confirmed: true };
    });
    setVisualSlots(nextSlots);
    if (attachedLineNumber !== null) {
      const nextMissingSlot = nextSlots.find((slot) => slot.id !== slotId && !selectedRenderableCandidate(slot));
      if (nextMissingSlot) {
        setActiveSlotId(nextMissingSlot.id);
        setCandidateQuery(nextMissingSlot.query);
        setCandidateMode(primaryCandidateMode(nextMissingSlot));
        setBrollStatus({
          kind: "ready",
          message: `Attached line ${attachedLineNumber}. Next: line ${nextMissingSlot.lineNumber} still needs B-roll.`,
        });
      } else {
        setBrollStatus({
          kind: "ready",
          message: `Attached line ${attachedLineNumber}. All planned B-roll slots are ready.`,
        });
      }
    }
    onSelectionChanged();
  }, [onSelectionChanged, visualSlots]);

  const detachCandidate = useCallback((slotId: string) => {
    setVisualSlots((current) =>
      current.map((slot) =>
        slot.id === slotId
          ? { ...slot, selectedCandidateId: undefined, confirmed: false }
          : slot,
      ),
    );
    setBrollStatus({
      kind: "ready",
      message: "Detached the B-roll pick for this line. Choose another candidate before building the directed cut.",
    });
    onSelectionChanged();
  }, [onSelectionChanged]);

  const markCandidatePreviewFailed = useCallback((slotId: string, candidateId: string) => {
    let replacementLineNumber: number | null = null;
    let replacementTitle = "";
    let nonBlockingPreviewFailure = false;
    setVisualSlots((current) =>
      current.map((slot) => {
        if (slot.id !== slotId) {
          return slot;
        }
        const candidates = slot.candidates.map((candidate) => {
          if (candidate.id !== candidateId || candidate.status === "failed") {
            return candidate;
          }
          return {
            ...candidate,
            status: "failed" as const,
            note: candidate.note || "Preview failed to load, so this asset is blocked from B-roll attach and render.",
          };
        });
        const updatedSlot = { ...slot, candidates };
        if (slot.selectedCandidateId !== candidateId) {
          nonBlockingPreviewFailure = Boolean(selectedRenderableCandidate(updatedSlot));
          return updatedSlot;
        }
        const fallback = bestReadyCandidate(updatedSlot);
        if (fallback) {
          replacementLineNumber = slot.lineNumber;
          replacementTitle = fallback.title;
          return {
            ...updatedSlot,
            selectedCandidateId: fallback.id,
            confirmed: true,
          };
        }
        return {
          ...slot,
          candidates,
          confirmed: false,
          selectedCandidateId: undefined,
        };
      }),
    );
    if (replacementLineNumber !== null) {
      setBrollStatus({
        kind: "ready",
        message: `B-roll preview failed on line ${replacementLineNumber}; replaced it with ${replacementTitle}.`,
      });
    } else if (nonBlockingPreviewFailure) {
      return;
    } else {
      setBrollStatus({
        kind: "error",
        message: "A B-roll preview failed to load and was blocked. Pick another candidate or search again.",
      });
    }
    onSelectionChanged();
  }, [onSelectionChanged]);

  const markCandidatesPreflightFailed = useCallback((issues: StudioBrollPreflightIssue[]) => {
    if (issues.length === 0) {
      return;
    }
    setVisualSlots((current) => markFailedBrollCandidatesFromPreflight(current, issues));
    setBrollStatus({
      kind: "error",
      message: "B-roll preflight blocked one or more selected assets. Pick another candidate or search again.",
    });
    onSelectionChanged();
  }, [onSelectionChanged]);

  return {
    activeSlot,
    autoPickBestCandidates,
    brollStatus,
    candidateMode,
    candidateQuery,
    confirmedSlotCount,
    brollPlanStale,
    visualSlots,
    planBrollSlots,
    resetBrollWorkbench,
    searchCandidatesForSlot,
    markCandidatePreviewFailed,
    markCandidatesPreflightFailed,
    detachCandidate,
    selectCandidate,
    selectSlot,
    setCandidateMode,
    setCandidateQuery,
  };
}
