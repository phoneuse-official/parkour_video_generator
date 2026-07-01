import type { FrameBroll, FrameSegment, MainCompositionInputProps } from "@/lib/types";

export type DapitalRenderQaIssue = {
  severity: "warning" | "error";
  lineNumber: number;
  message: string;
};

export type DapitalRenderQaReport = {
  applicable: boolean;
  score: number;
  issues: DapitalRenderQaIssue[];
  notes: string;
};

type BrollSlotKind = "product" | "cta" | "proof" | "hook" | "generic";

const DAPITAL_BLOCKED_CONTEXT_PATTERN = /\b(02e11a9a91b0|elon musk|trillionaire|spacex|net worth|neicywoo20)\b/i;
const DAPITAL_STRICT_SELF_MADE_PATTERN =
  /\b(generated:\/\/|parkourforge_generated|clean_market_context|vgs|self[-_ ]?made|generic_explainer_card|vgs_self_made_card)\b/i;

function assetText(broll: Pick<FrameBroll, "url" | "title" | "query" | "attributionUrl" | "attributionSource">): string {
  return [
    broll.url,
    broll.title ?? "",
    broll.query ?? "",
    broll.attributionUrl ?? "",
    broll.attributionSource ?? "",
  ].join(" ");
}

export function classifyDapitalRenderBroll(broll: FrameBroll): BrollSlotKind {
  const descriptor = assetText(broll).toLowerCase();
  if (/\b(cta_card|qr|start trading)\b/.test(descriptor)) {
    return "cta";
  }
  if (/\b(proof_source|source_receipt|receipt|article)\b/.test(descriptor)) {
    return "proof";
  }
  if (/\b(hook_graphic|hook_eligible|authority)\b/.test(descriptor)) {
    return "hook";
  }
  if (
    /\b(product_bridge|trydapital|app ui|watchlist)\b/.test(descriptor) ||
    /\/generated\/broll\/dapital-dapital_clip_/i.test(broll.url)
  ) {
    return "product";
  }
  return "generic";
}

function segmentBrolls(segment: FrameSegment): FrameBroll[] {
  if (segment.brolls && segment.brolls.length > 0) {
    return segment.brolls;
  }
  return segment.broll ? [segment.broll] : [];
}

function isHorizontalConcept(broll: FrameBroll): boolean {
  return /\bhorizontal\b|\b16:9\b|\bwidescreen\b/i.test(assetText(broll));
}

function isOfficialDapitalProduct(broll: FrameBroll): boolean {
  return broll.source === "manual" &&
    !broll.url.startsWith("card://") &&
    (
      /\btrydapital\b/i.test(assetText(broll)) ||
      /\/assets\/dapital\//i.test(broll.url) ||
      /\/generated\/broll\/dapital-dapital_clip_/i.test(broll.url)
    );
}

function addIssue(
  issues: DapitalRenderQaIssue[],
  severity: DapitalRenderQaIssue["severity"],
  lineNumber: number,
  message: string,
): void {
  issues.push({ severity, lineNumber, message });
}

function maxUncoveredGapSec(segment: FrameSegment, brolls: FrameBroll[], fps: number): number {
  const segmentDurationSec = segment.durationInFrames / fps;
  if (segmentDurationSec <= 0) return 0;
  const intervals = brolls
    .map((broll) => {
      const maxVisibleFrames = Math.round(fps * (broll.mediaType === "video" || broll.mediaType === "gif" ? 4.1 : 4.6));
      const start = Math.max(0, broll.startFrame / fps);
      const end = Math.min(segmentDurationSec, Math.min(broll.endFrame, broll.startFrame + maxVisibleFrames) / fps);
      return end > start ? [start, end] as const : null;
    })
    .filter((interval): interval is readonly [number, number] => interval !== null)
    .sort((a, b) => a[0] - b[0]);

  if (intervals.length === 0) {
    return segmentDurationSec;
  }

  let cursor = 0;
  let maxGap = 0;
  for (const [start, end] of intervals) {
    maxGap = Math.max(maxGap, start - cursor);
    cursor = Math.max(cursor, end);
  }
  maxGap = Math.max(maxGap, segmentDurationSec - cursor);
  return maxGap;
}

function scoreFromIssues(issues: DapitalRenderQaIssue[]): number {
  const penalty = issues.reduce((sum, issue) => sum + (issue.severity === "error" ? 18 : 6), 0);
  return Math.max(0, Math.min(100, 100 - penalty));
}

export function buildDapitalRenderQa(inputProps: MainCompositionInputProps): DapitalRenderQaReport {
  if (inputProps.companyId !== "dapital") {
    return {
      applicable: false,
      score: 100,
      issues: [],
      notes: "Dapital render gate not applicable.",
    };
  }

  const fps = inputProps.fps ?? 30;
  const issues: DapitalRenderQaIssue[] = [];
  const usesBeatTimeline = Boolean(inputProps.beatTimeline?.beats?.length);
  const slotByLine = new Map(
    inputProps.qualityReport?.sopCompliance?.broll.slots
      .filter((slot) => slot.sopSlotType !== "none")
      .map((slot) => [slot.lineNumber, slot.sopSlotType]) ?? [],
  );

  const assetQa = inputProps.qualityReport?.brollAssetQa;
  if (assetQa?.status === "fail") {
    for (const issue of assetQa.issues.filter((item) => item.severity === "error").slice(0, 4)) {
      addIssue(issues, "error", issue.lineNumber, `Asset QA failed before render: ${issue.message}`);
    }
  }

  for (const segment of inputProps.segments) {
    const brolls = segmentBrolls(segment);
    const slotType = slotByLine.get(segment.lineNumber);

    if (slotType && brolls.length === 0 && !usesBeatTimeline) {
      addIssue(
        issues,
        slotType === "reaction_meme" ? "warning" : "error",
        segment.lineNumber,
        `${slotType} slot has no B-roll in frame props, leaving the line visually empty.`,
      );
      continue;
    }

    for (const broll of brolls) {
      const text = assetText(broll);
      const kind = classifyDapitalRenderBroll(broll);
      if (
        broll.url.startsWith("card://") ||
        DAPITAL_STRICT_SELF_MADE_PATTERN.test(text)
      ) {
        addIssue(issues, "error", segment.lineNumber, "Dapital strict mode forbids VGS cards or self-made B-roll.");
      }
      if (DAPITAL_BLOCKED_CONTEXT_PATTERN.test(text)) {
        addIssue(issues, "error", segment.lineNumber, "Dapital render contains blocked Elon/SpaceX/trillionaire context.");
      }
      if (broll.source === "generated" && broll.mediaType === "image" && /concept visual|horizontal|16:9|widescreen/i.test(text)) {
        if (kind !== "generic") {
          addIssue(
            issues,
            "error",
            segment.lineNumber,
            `Generated Dapital concept image is classified as ${kind}; it must render as a generic mid-panel visual.`,
          );
        }
        if (!isHorizontalConcept(broll)) {
          addIssue(issues, "warning", segment.lineNumber, "Generated Dapital concept image is not marked horizontal/16:9.");
        }
      }
      if (kind === "product" && !isOfficialDapitalProduct(broll)) {
        addIssue(issues, "warning", segment.lineNumber, "Product render slot is not an official Dapital product clip.");
      }
    }

    if (slotType && !usesBeatTimeline) {
      const gap = maxUncoveredGapSec(segment, brolls, fps);
      if (segment.durationInFrames / fps >= 3.5 && gap > 2.4) {
        addIssue(issues, "error", segment.lineNumber, `B-roll coverage leaves a ${gap.toFixed(1)}s blank gap in a planned ${slotType} line.`);
      } else if (gap > 1.6) {
        addIssue(issues, "warning", segment.lineNumber, `B-roll coverage leaves a ${gap.toFixed(1)}s gap; Dapital should stay visually dense.`);
      }
    }

    if (!usesBeatTimeline && slotType === "hook_graphic" && segment.durationInFrames / fps >= 4.2 && brolls.length < 2) {
      addIssue(issues, "warning", segment.lineNumber, "Long Dapital hook line has only one hook visual; use denser approved hook coverage.");
    }

    if (!usesBeatTimeline && slotType === "product_bridge" && segment.durationInFrames / fps >= 5 && brolls.filter(isOfficialDapitalProduct).length < 2) {
      addIssue(issues, "warning", segment.lineNumber, "Long Dapital product bridge has fewer than two official product beats.");
    }
  }

  if (usesBeatTimeline) {
    const brollCount = inputProps.segments.reduce((sum, segment) => sum + segmentBrolls(segment).length, 0);
    if (brollCount < 6) {
      addIssue(issues, "warning", 0, `Beat timeline Dapital render has only ${brollCount} gallery B-roll beats.`);
    }
    if (brollCount > 10) {
      addIssue(issues, "warning", 0, `Beat timeline Dapital render has ${brollCount} B-roll beats; review for visual clutter.`);
    }
  }

  return {
    applicable: true,
    score: scoreFromIssues(issues),
    issues,
    notes: issues.length === 0
      ? "Dapital deterministic render gate passed: no blocked cards/context, planned slots have B-roll, and renderer slot classification is consistent."
      : "Dapital deterministic render gate found planned-slot or renderer-classification issues.",
  };
}
