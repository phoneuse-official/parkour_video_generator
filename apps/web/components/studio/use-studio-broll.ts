"use client";

import { useCallback, useMemo, useState } from "react";
import type { StudioBrollCandidate, StudioVisualSlot } from "@/lib/studioBrollTypes";
import { isBrollPlanStale, mergeCandidates } from "./studio-utils";
import type { BrollWorkbenchStatus, StudioCandidateMode } from "./types";

type UseStudioBrollOptions = {
  script: string;
  sourceUrl: string;
  onSelectionChanged: () => void;
  onSlotsPlanned: () => void;
};

const MIN_AUTO_ATTACH_SCORE = 72;
const STOP_WORDS = new Set([
  "about",
  "after",
  "before",
  "below",
  "because",
  "could",
  "from",
  "gets",
  "have",
  "just",
  "like",
  "need",
  "only",
  "still",
  "that",
  "their",
  "there",
  "they",
  "this",
  "through",
  "with",
  "your",
]);

function relevanceTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4 && !STOP_WORDS.has(token));
}

function semanticOverlap(slot: StudioVisualSlot, candidate: StudioBrollCandidate): number {
  const slotTokens = new Set(relevanceTokens(`${slot.scriptText} ${slot.query}`));
  if (slotTokens.size === 0) {
    return 0;
  }
  const candidateTokens = new Set(relevanceTokens([
    candidate.title,
    candidate.evidenceText ?? "",
    candidate.sourceUrl ?? "",
    candidate.attributionSource ?? "",
  ].join(" ")));
  let hits = 0;
  for (const token of slotTokens) {
    if (candidateTokens.has(token)) {
      hits++;
    }
  }
  return hits;
}

function candidateAutoScore(slot: StudioVisualSlot, candidate: StudioBrollCandidate): number {
  return candidate.relevanceScore +
    (candidate.memeScore ?? 0) * 0.25 +
    (candidate.freshnessScore ?? 0) * 0.1 +
    semanticOverlap(slot, candidate) * 8;
}

function canAutoAttach(slot: StudioVisualSlot, candidate: StudioBrollCandidate): boolean {
  if (candidate.url.startsWith("card://") || (candidate.status && candidate.status !== "ready")) {
    return false;
  }
  if (slot.timingHint === "meme" || slot.timingHint === "reaction" || candidate.type === "meme") {
    return candidateAutoScore(slot, candidate) >= MIN_AUTO_ATTACH_SCORE;
  }
  return semanticOverlap(slot, candidate) > 0 && candidateAutoScore(slot, candidate) >= MIN_AUTO_ATTACH_SCORE;
}

function bestReadyCandidate(slot: StudioVisualSlot): StudioBrollCandidate | undefined {
  return [...slot.candidates]
    .filter((candidate) => canAutoAttach(slot, candidate))
    .sort((left, right) => candidateAutoScore(slot, right) - candidateAutoScore(slot, left))[0];
}

export function useStudioBroll({
  script,
  sourceUrl,
  onSelectionChanged,
  onSlotsPlanned,
}: UseStudioBrollOptions) {
  const [visualSlots, setVisualSlots] = useState<StudioVisualSlot[]>([]);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);
  const [candidateMode, setCandidateMode] = useState<StudioCandidateMode>("proof");
  const [candidateQuery, setCandidateQuery] = useState("");
  const [brollStatus, setBrollStatus] = useState<BrollWorkbenchStatus>({ kind: "idle" });
  const [plannedScript, setPlannedScript] = useState<string | null>(null);

  const activeSlot = useMemo(
    () => visualSlots.find((slot) => slot.id === activeSlotId) ?? visualSlots[0] ?? null,
    [activeSlotId, visualSlots],
  );
  const confirmedSlotCount = useMemo(
    () => visualSlots.filter((slot) => slot.confirmed && slot.selectedCandidateId).length,
    [visualSlots],
  );
  const brollPlanStale = useMemo(
    () => isBrollPlanStale({
      currentScript: script,
      plannedScript,
      visualSlotCount: visualSlots.length,
    }),
    [plannedScript, script, visualSlots.length],
  );

  const resetBrollWorkbench = useCallback(() => {
    setVisualSlots([]);
    setActiveSlotId(null);
    setPlannedScript(null);
    setBrollStatus({ kind: "idle" });
  }, []);

  const selectSlot = useCallback((slot: StudioVisualSlot) => {
    setActiveSlotId(slot.id);
    setCandidateQuery(slot.query);
    setCandidateMode(slot.preferredTypes.includes("proof") ? "proof" : "meme");
  }, []);

  const planBrollSlots = useCallback(async () => {
    const currentScript = script.trim();
    if (!currentScript) {
      setBrollStatus({ kind: "error", message: "Add or generate a script before planning B-roll." });
      return;
    }
    setBrollStatus({ kind: "loading", message: "Planning B-roll slots and collecting first-pass candidates..." });
    try {
      const response = await fetch("/api/studio/broll/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          script: currentScript,
          includeCandidates: true,
          sourceUrl: sourceUrl.trim(),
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
      setVisualSlots(payload.slots);
      setPlannedScript(currentScript);
      setActiveSlotId(payload.slots[0]?.id ?? null);
      setCandidateQuery(payload.slots[0]?.query ?? "");
      setCandidateMode(payload.slots[0]?.preferredTypes.includes("proof") ? "proof" : "meme");
      setBrollStatus({
        kind: "ready",
        message: `Planned ${payload.slots.length} visual slot${payload.slots.length === 1 ? "" : "s"} with ${payload.planSource === "claude" ? "Claude B-roll director" : "rule planner"} and first-pass candidates.`,
      });
      onSlotsPlanned();
    } catch (error) {
      setBrollStatus({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [onSlotsPlanned, script, sourceUrl]);

  const autoPickBestCandidates = useCallback(() => {
    if (visualSlots.length === 0) {
      setBrollStatus({ kind: "error", message: "Plan B-roll slots before auto-attaching picks." });
      return;
    }
    let pickedCount = 0;
    let missingCount = 0;
    const nextSlots = visualSlots.map((slot) => {
      const best = bestReadyCandidate(slot);
      if (!best) {
        missingCount++;
        return { ...slot, confirmed: false };
      }
      pickedCount++;
      return {
        ...slot,
        selectedCandidateId: best.id,
        confirmed: true,
      };
    });

    setVisualSlots(nextSlots);

    if (pickedCount > 0) {
      onSelectionChanged();
    }
    setBrollStatus({
      kind: missingCount > 0 ? "error" : "ready",
      message: missingCount > 0
        ? `Auto-attached ${pickedCount} B-roll pick${pickedCount === 1 ? "" : "s"}; ${missingCount} line${missingCount === 1 ? "" : "s"} still need a searchable candidate.`
        : `Auto-attached the best B-roll candidate for all ${pickedCount} visual slot${pickedCount === 1 ? "" : "s"}.`,
    });
  }, [onSelectionChanged, visualSlots]);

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
              selectedCandidateId: item.selectedCandidateId ?? merged[0]?.id,
            };
          }),
        );
        setBrollStatus({
          kind: "ready",
          message: `Added ${payload.candidates.length} candidate${payload.candidates.length === 1 ? "" : "s"} to line ${slot.lineNumber}.`,
        });
      } catch (error) {
        setBrollStatus({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      }
    },
    [activeSlot, candidateMode, candidateQuery, sourceUrl],
  );

  const selectCandidate = useCallback((slotId: string, candidateId: string) => {
    setVisualSlots((current) =>
      current.map((slot) =>
        slot.id === slotId
          ? { ...slot, selectedCandidateId: candidateId, confirmed: true }
          : slot,
      ),
    );
    onSelectionChanged();
  }, [onSelectionChanged]);

  const confirmSlot = useCallback((slotId: string) => {
    setVisualSlots((current) =>
      current.map((slot) =>
        slot.id === slotId ? { ...slot, confirmed: Boolean(slot.selectedCandidateId) } : slot,
      ),
    );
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
    confirmSlot,
    planBrollSlots,
    resetBrollWorkbench,
    searchCandidatesForSlot,
    selectCandidate,
    selectSlot,
    setCandidateMode,
    setCandidateQuery,
  };
}
