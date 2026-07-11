import type { SourceVideo } from "@/types";
import type { ViralRewriteAcceptedResponse, SocialSourcePost, ScriptMode } from "@/lib/types";
import { normalizeSourceMedia, type SourceMediaItem } from "@/lib/sourceMedia";
import type { VideoVariant } from "@/lib/variant";
import type { VariantCard } from "@/app/_components/VariantCardGrid";
import type { StudioBrollCandidate, StudioVisualSlot } from "@/lib/studioBrollTypes";

function createVariantRunId() {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().split("-")[0]
      : Math.random().toString(36).slice(2, 10);

  return `run-${Date.now().toString(36)}-${random}`;
}

export function buildCardsFromAcceptedRewrite(
  response: ViralRewriteAcceptedResponse,
  sourcePost: SocialSourcePost,
): VariantCard[] {
  const variantRunId = createVariantRunId();
  const sourceMedia = normalizeSourceMedia(sourcePost.media);
  const recommended =
    response.variants.find((variant) => variant.id === response.recommendedVariantId) ??
    response.variants[0];

  if (!recommended) {
    return [];
  }

  return [
    {
      variant: {
        id: `${variantRunId}-clean-cut`,
        title: "Clean Cut",
        script: recommended.script,
        caption: recommended.caption,
        dmTemplate: recommended.dmTemplate,
        keyword: recommended.keyword,
        sourceUrl: sourcePost.sourceUrl,
        postText: sourcePost.postText,
        sourceMedia,
        enableBroll: false,
        recommended: true,
      },
      preview: { kind: "idle" },
      render: { kind: "idle" },
    },
    {
      variant: {
        id: `${variantRunId}-directed-broll-cut`,
        title: "Directed B-roll Cut",
        script: recommended.script,
        caption: recommended.caption,
        dmTemplate: recommended.dmTemplate,
        keyword: recommended.keyword,
        sourceUrl: sourcePost.sourceUrl,
        postText: sourcePost.postText,
        sourceMedia,
        enableBroll: true,
        recommended: true,
      },
      preview: { kind: "idle" },
      render: { kind: "idle" },
    },
  ];
}

export function createVariantCards(
  baseScriptInput: string,
  fallbackScript = "",
  sourceMedia?: SourceMediaItem[],
): VariantCard[] {
  const variantRunId = createVariantRunId();
  const baseScript = baseScriptInput.trim() || fallbackScript;
  const normalizedSourceMedia = normalizeSourceMedia(sourceMedia);

  return [
    {
      variant: {
        id: `${variantRunId}-clean-cut`,
        title: "Clean Cut",
        script: baseScript,
        sourceMedia: normalizedSourceMedia,
        enableBroll: false,
        recommended: true,
      },
      preview: { kind: "idle" },
      render: { kind: "idle" },
    },
    {
      variant: {
        id: `${variantRunId}-directed-broll-cut`,
        title: "Directed B-roll Cut",
        script: baseScript,
        sourceMedia: normalizedSourceMedia,
        enableBroll: true,
        recommended: true,
      },
      preview: { kind: "idle" },
      render: { kind: "idle" },
    },
  ];
}

export function sourceLabelForPost(post: SocialSourcePost) {
  const platform = post.sourcePlatform ?? "source";
  if (platform === "x") return "X";
  if (platform === "reddit") return "Reddit";
  if (platform === "github") return "GitHub";
  if (platform === "linkedin") return "LinkedIn";
  if (platform === "instagram") return "Instagram";
  return "source";
}

export function updateVariantCardAtIndex(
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

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function stringValue(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return fallback;
}

function sourceTypeValue(value: unknown): SourceVideo["sourceType"] {
  return value === "upload" || value === "profile" ? value : "video";
}

export function normalizeSourceVideo(raw: unknown): SourceVideo {
  const source = asRecord(raw);
  return {
    id: stringValue(source.id ?? source.shortcode, `source_${Date.now()}`),
    shortcode: typeof source.shortcode === "string" ? source.shortcode : undefined,
    caption: stringValue(source.caption ?? source.title),
    posterUrl: typeof source.posterUrl === "string" ? source.posterUrl : undefined,
    previewUrl: typeof source.previewUrl === "string" ? source.previewUrl : undefined,
    sourceType: sourceTypeValue(source.sourceType),
    sourceLabel: stringValue(source.sourceLabel, "Studio render"),
    sourceRef: stringValue(source.sourceRef),
    durationLabel: typeof source.durationLabel === "string" ? source.durationLabel : undefined,
    durationSec: typeof source.durationSec === "number" ? source.durationSec : undefined,
    timestamp: typeof source.timestamp === "string" ? source.timestamp : undefined,
    publishedAt: typeof source.publishedAt === "string" ? source.publishedAt : undefined,
    sourceKey: typeof source.sourceKey === "string" ? source.sourceKey : undefined,
    authorHandle: typeof source.authorHandle === "string" ? source.authorHandle : undefined,
    forbiddenCreatorTerms: Array.isArray(source.forbiddenCreatorTerms)
      ? source.forbiddenCreatorTerms.filter((item): item is string => typeof item === "string" && item.length > 0)
      : undefined,
    autoDiscovered: source.autoDiscovered === true,
    primaryMetric: typeof source.primaryMetric === "number" ? source.primaryMetric : undefined,
    plays: typeof source.plays === "number" ? source.plays : undefined,
    views: typeof source.views === "number" ? source.views : undefined,
    likes: typeof source.likes === "number" ? source.likes : undefined,
    comments: typeof source.comments === "number" ? source.comments : undefined,
  };
}

export function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function mergeCandidates(
  existing: StudioBrollCandidate[],
  incoming: StudioBrollCandidate[],
): StudioBrollCandidate[] {
  const seen = new Set<string>();
  const merged: StudioBrollCandidate[] = [];
  for (const candidate of [...existing, ...incoming]) {
    const key = `${candidate.id}:${candidate.url}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(candidate);
  }
  return merged.sort((left, right) => right.relevanceScore - left.relevanceScore).slice(0, 16);
}

function normalizeScriptSnapshot(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function isBrollPlanStale(params: {
  currentScript: string;
  plannedScript: string | null;
  currentScriptMode?: ScriptMode;
  plannedScriptMode?: ScriptMode | null;
  visualSlotCount: number;
}): boolean {
  if (params.visualSlotCount === 0) {
    return false;
  }
  if (!params.plannedScript) {
    return true;
  }
  if (
    params.currentScriptMode &&
    params.plannedScriptMode &&
    params.currentScriptMode !== params.plannedScriptMode
  ) {
    return true;
  }
  return normalizeScriptSnapshot(params.currentScript) !== normalizeScriptSnapshot(params.plannedScript);
}

export function canBuildStudioQualityPreviews(params: {
  visualSlotCount: number;
  confirmedSlotCount: number;
  brollPlanStale: boolean;
}): boolean {
  return params.visualSlotCount > 0 &&
    params.confirmedSlotCount >= params.visualSlotCount &&
    !params.brollPlanStale;
}

export function isRenderableBrollCandidate(candidate: StudioBrollCandidate | undefined): candidate is StudioBrollCandidate {
  return Boolean(
    candidate &&
    !candidate.url.startsWith("card://") &&
    !/\.svg(?:$|[?#])/i.test(candidate.url) &&
    (!candidate.status || candidate.status === "ready"),
  );
}

export function selectedRenderableCandidate(slot: StudioVisualSlot): StudioBrollCandidate | undefined {
  if (!slot.confirmed || !slot.selectedCandidateId) {
    return undefined;
  }
  return slot.candidates.find((candidate) =>
    candidate.id === slot.selectedCandidateId && isRenderableBrollCandidate(candidate),
  );
}

export function confirmedRenderableSlotCount(slots: StudioVisualSlot[]): number {
  return slots.filter((slot) => selectedRenderableCandidate(slot)).length;
}

export type StudioBrollReadiness = {
  kind: "empty" | "stale" | "needs_picks" | "ready";
  tone: "warning" | "ready";
  message: string;
  missingLineNumbers: number[];
};

export type StudioBrollPreflightIssue = {
  lineNumber: number;
  url?: string;
  title?: string;
  message: string;
};

function compactLineList(lineNumbers: number[]): string {
  const visible = lineNumbers.slice(0, 5).join(", ");
  const remaining = lineNumbers.length - 5;
  return remaining > 0 ? `${visible} +${remaining} more` : visible;
}

export function studioBrollReadiness(params: {
  visualSlots: StudioVisualSlot[];
  brollPlanStale: boolean;
}): StudioBrollReadiness {
  if (params.visualSlots.length === 0) {
    return {
      kind: "empty",
      tone: "warning",
      message: "Plan B-roll slots before building the clean and directed previews.",
      missingLineNumbers: [],
    };
  }
  if (params.brollPlanStale) {
    return {
      kind: "stale",
      tone: "warning",
      message: "Script changed after B-roll planning. Re-plan B-roll before building the directed cut.",
      missingLineNumbers: [],
    };
  }
  const missingLineNumbers = params.visualSlots
    .filter((slot) => !selectedRenderableCandidate(slot))
    .map((slot) => slot.lineNumber);
  if (missingLineNumbers.length > 0) {
    return {
      kind: "needs_picks",
      tone: "warning",
      message: `Attach B-roll picks for lines ${compactLineList(missingLineNumbers)} before building the directed cut.`,
      missingLineNumbers,
    };
  }
  return {
    kind: "ready",
    tone: "ready",
    message: `Ready to build clean and directed previews with ${params.visualSlots.length} confirmed B-roll pick${params.visualSlots.length === 1 ? "" : "s"}.`,
    missingLineNumbers: [],
  };
}

export function canStartStudioRender(card: VariantCard): boolean {
  return card.preview.kind === "ready" &&
    card.render.kind !== "queued" &&
    card.render.kind !== "rendering" &&
    card.render.kind !== "rendered";
}

export function canRequestStudioRender(card: VariantCard | undefined, activeRenderVariantId: string | null): boolean {
  if (!card || !canStartStudioRender(card)) {
    return false;
  }
  return activeRenderVariantId !== card.variant.id;
}

export function studioRenderDisabledReason(card: VariantCard): string | null {
  if (canStartStudioRender(card)) {
    return null;
  }
  if (card.render.kind === "queued") {
    return "This MP4 is queued. Wait for the active render to finish.";
  }
  if (card.render.kind === "rendering") {
    return "This MP4 is rendering now.";
  }
  if (card.render.kind === "rendered") {
    return "This MP4 is already rendered. Download it or use this script again before creating another MP4.";
  }
  if (card.preview.kind === "loading") {
    return "Preview is still generating. Create the MP4 after the preview is ready.";
  }
  if (card.preview.kind === "error") {
    return "Fix or regenerate the failed preview before creating the MP4.";
  }
  if (card.preview.kind === "idle") {
    return "Generate a preview first, then create the MP4.";
  }
  return null;
}

export function canGenerateStudioPreview(card: VariantCard): boolean {
  return card.preview.kind !== "loading" &&
    card.render.kind !== "queued" &&
    card.render.kind !== "rendering" &&
    card.render.kind !== "rendered" &&
    card.variant.script.trim() !== "";
}

export function canRequestStudioPreview(card: VariantCard | undefined, activePreviewVariantId: string | null): boolean {
  if (!card || !canGenerateStudioPreview(card)) {
    return false;
  }
  return activePreviewVariantId !== card.variant.id;
}

export function studioPreviewDisabledReason(card: VariantCard): string | null {
  if (canGenerateStudioPreview(card)) {
    return null;
  }
  if (card.variant.script.trim() === "") {
    return "Add script text before generating the preview.";
  }
  if (card.preview.kind === "loading") {
    return "Preview is already generating.";
  }
  if (card.render.kind === "queued") {
    return "Wait for the queued MP4 render before changing the preview.";
  }
  if (card.render.kind === "rendering") {
    return "Wait for the active MP4 render before changing the preview.";
  }
  if (card.render.kind === "rendered") {
    return "This cut is already rendered. Use this script again to make changes.";
  }
  return null;
}

export function studioScriptEditDisabledReason(card: VariantCard): string | null {
  if (card.preview.kind === "loading") {
    return "Wait for preview generation to finish before editing this script.";
  }
  if (card.render.kind === "queued") {
    return "Wait for the queued MP4 render before editing this script.";
  }
  if (card.render.kind === "rendering") {
    return "Wait for the active MP4 render before editing this script.";
  }
  if (card.render.kind === "rendered") {
    return "This cut is already rendered. Use this script again to make edits.";
  }
  return null;
}

export function studioPreviewBrollError(params: {
  enableBroll: boolean;
  selectedBrollCount: number;
  plannedSlotCount: number;
}): string | null {
  if (!params.enableBroll) {
    return null;
  }
  if (params.plannedSlotCount > 0 && params.selectedBrollCount >= params.plannedSlotCount) {
    return null;
  }
  return "Attach confirmed B-roll picks for every planned slot before generating the directed preview.";
}

export function selectedBrollPayload(slots: StudioVisualSlot[]) {
  return slots
    .map((slot) => {
      const candidate = selectedRenderableCandidate(slot);
      if (!candidate) {
        return null;
      }
      return {
        lineNumber: slot.lineNumber,
        url: candidate.url,
        mediaType: candidate.mediaType,
        provider: candidate.provider,
        aiGenerated: candidate.aiGenerated,
        title: candidate.title,
        query: slot.query,
        sourceUrl: candidate.sourceUrl,
        attributionSource: candidate.attributionSource,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

export function studioRenderErrorMessage(rawMessage: string): string {
  const message = rawMessage.trim() || "Render failed.";
  const lower = message.toLowerCase();
  const lineMatch = /audio\s+·\s+line\s+(\d+)/i.exec(message) ?? /audio[^\d]+line\s+(\d+)/i.exec(message);
  if (
    lower.includes("render media preflight failed") &&
    lower.includes("audio") &&
    (lower.includes("no seekable duration") || lower.includes("cannot be decoded"))
  ) {
    const line = lineMatch?.[1] ? ` on line ${lineMatch[1]}` : "";
    return `The generated voice audio${line} is not seekable, so Remotion cannot scrub or render it. Regenerate the preview to create fresh audio, then click Create MP4 again.`;
  }
  if (
    lower.includes("render media preflight failed") &&
    lower.includes("broll") &&
    lower.includes("cannot be decoded")
  ) {
    return `${message} Pick another B-roll candidate or re-run Auto attach best before creating the MP4 again.`;
  }
  return message;
}

export function markFailedBrollCandidatesFromPreflight(
  slots: StudioVisualSlot[],
  issues: StudioBrollPreflightIssue[],
): StudioVisualSlot[] {
  if (issues.length === 0) {
    return slots;
  }

  return slots.map((slot) => {
    const slotIssues = issues.filter((issue) => issue.lineNumber === slot.lineNumber);
    if (slotIssues.length === 0) {
      return slot;
    }

    let selectedCandidateFailed = false;
    const candidates = slot.candidates.map((candidate) => {
      const issue = slotIssues.find((item) => {
        if (item.url) {
          return candidate.url === item.url;
        }
        if (item.title) {
          return candidate.title === item.title;
        }
        return candidate.id === slot.selectedCandidateId;
      });
      if (!issue) {
        return candidate;
      }
      if (candidate.id === slot.selectedCandidateId) {
        selectedCandidateFailed = true;
      }
      return {
        ...candidate,
        status: "failed" as const,
        note: `Preflight failed: ${issue.message}`,
      };
    });

    return {
      ...slot,
      candidates,
      confirmed: selectedCandidateFailed ? false : slot.confirmed,
      selectedCandidateId: selectedCandidateFailed ? undefined : slot.selectedCandidateId,
    };
  });
}

export async function readSse<T>(
  response: Response,
  onProgress: (payload: { progress: number; stage: string }) => void,
  options: { inactivityTimeoutMs?: number } = {},
): Promise<T> {
  if (!response.body) {
    throw new Error("Response body is empty.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const inactivityTimeoutMs = options.inactivityTimeoutMs ?? 0;

  while (true) {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const readPromise = reader.read();
    const timeoutPromise = inactivityTimeoutMs > 0
      ? new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            void reader.cancel().catch(() => undefined);
            reject(new Error(`Stream stalled for ${Math.round(inactivityTimeoutMs / 1000)}s without progress.`));
          }, inactivityTimeoutMs);
        })
      : null;
    const { value, done } = await (timeoutPromise
      ? Promise.race([readPromise, timeoutPromise])
      : readPromise
    ).finally(() => {
      if (timeout) {
        clearTimeout(timeout);
      }
    });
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

export function resetVariantRuntimeState(card: VariantCard): VariantCard {
  return {
    ...card,
    preview: { kind: "idle" },
    render: { kind: "idle" },
    remixError: undefined,
  };
}

export function resetBrollVariantRuntimeState(card: VariantCard): VariantCard {
  return card.variant.enableBroll ? resetVariantRuntimeState(card) : card;
}

export function patchVariantScript(card: VariantCard, script: string): VariantCard {
  return {
    ...card,
    variant: { ...card.variant, script },
    preview: { kind: "idle" },
    render: { kind: "idle" },
    remixError: undefined,
  };
}

export function setVariantRemixErrorState(card: VariantCard, message: string): VariantCard {
  return {
    ...card,
    remixError: message,
  };
}

export function clearVariantRemixErrorState(card: VariantCard): VariantCard {
  return card.remixError ? { ...card, remixError: undefined } : card;
}

export function variantToRenderMetadata(variant: VideoVariant | undefined) {
  return {
    title: variant?.title,
    keyword: variant?.keyword,
    script: variant?.script,
    caption: variant?.caption,
    dmTemplate: variant?.dmTemplate,
    analysisMode: "fast",
    reuseExistingRender: true,
  };
}
