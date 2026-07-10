import "server-only";

import { createHash } from "node:crypto";
import { cacheToDisk } from "@/lib/_node/mediaDownload";
import { GENERATED_BROLL_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import { generateImageWithOpenAI } from "@/lib/openai";
import type {
  FrameBroll,
  FrameSegment,
  MainCompositionInputProps,
  TwelveLabsGateIssue,
  TwelveLabsGateReport,
} from "@/lib/types";

export type GrowthRepairAction = {
  issueIndex: number;
  issueType: string;
  lineNumber?: number;
  segmentId?: string;
  action: "replace_broll" | "tighten_caption" | "manual_review";
  status: "applied" | "skipped" | "manual_review";
  reason?: string;
  replacementUrl?: string;
};

export type GrowthRepairPlan = {
  sourceVariantId: string;
  repairVariantId: string;
  round: number;
  createdAt: string;
  sourceGate: {
    decision?: string;
    publishScore?: number;
  };
  actions: GrowthRepairAction[];
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function segmentWindows(props: MainCompositionInputProps) {
  let frame = 0;
  return props.segments.map((segment) => {
    const startSec = frame / props.fps;
    frame += segment.durationInFrames;
    return { segment, startSec, endSec: frame / props.fps };
  });
}

function segmentForIssue(props: MainCompositionInputProps, issue: TwelveLabsGateIssue): FrameSegment | undefined {
  const windows = segmentWindows(props);
  const mid = (issue.startSec + issue.endSec) / 2;
  return windows.find((item) => mid >= item.startSec && mid <= item.endSec)?.segment ??
    windows.find((item) => issue.lineNumber !== undefined && item.segment.lineNumber === issue.lineNumber)?.segment;
}

function isVisualIssue(issue: TwelveLabsGateIssue): boolean {
  return issue.type === "broll_mismatch" || issue.type === "generic_visual" || issue.type === "hook_weak" || issue.suggestedAction === "replace_broll";
}

function isProofLine(text: string, evidence: string): boolean {
  return /\b(proof|study|report|data|percent|%|timestamp|receipt|record|survey|research|according|found|result|number|rate|chart)\b/i.test(`${text} ${evidence}`);
}

function repairPrompt(segment: FrameSegment, issue: TwelveLabsGateIssue): string {
  const proof = isProofLine(segment.text, issue.evidence);
  return [
    "Create one polished 16:9 B-roll image for a fast, non-ad educational short video.",
    `Exact narration: \"${segment.text.replace(/\s+/g, " ").trim()}\"`,
    `QA mismatch to correct: ${issue.evidence}`,
    proof
      ? "Show real, concrete evidence that directly supports the sentence: a credible real-world document, article, study result, timestamped record, comparison, or photographed screen. Any essential English text must be large, correctly spelled, and readable in under two seconds."
      : "Show the exact real-world action, object, place, or specific metaphor described by the sentence. The meaning must be obvious in under two seconds.",
    "Do not show the client product, brand logo, sales CTA, discount, promo, or guaranteed claim.",
    "Do not create a generic dashboard, fake HUD, VGS card, title card, proof panel, decorative UI rectangle, or floating bullet-list graphic.",
    "Do not use tiny or garbled text. If readable text is not necessary, use no text.",
    "Photorealistic, editorial documentary quality, clean composition, safe for center crop in a vertical video.",
  ].join("\n");
}

function repairBrollTemplate(segment: FrameSegment): FrameBroll {
  const existing = segment.brolls?.[0] ?? segment.broll;
  return existing
    ? { ...existing, startFrame: 0, endFrame: segment.durationInFrames }
    : {
        url: "",
        source: "generated",
        mediaType: "image",
        startFrame: 0,
        endFrame: segment.durationInFrames,
      };
}

async function replaceVisual(params: {
  segment: FrameSegment;
  issue: TwelveLabsGateIssue;
  repairVariantId: string;
  issueIndex: number;
}): Promise<string> {
  const seed = createHash("sha1")
    .update(`${params.repairVariantId}|${params.segment.id}|${params.issueIndex}|${params.issue.evidence}`)
    .digest("hex")
    .slice(0, 20);
  const filename = `growth-repair-${seed}.png`;
  const bytes = await generateImageWithOpenAI(`${repairPrompt(params.segment, params.issue)}\nUnique seed: ${seed}`, {
    size: "1536x1024",
  });
  await cacheToDisk({ bytes, dir: GENERATED_BROLL_DIR, filename });
  const replacement: FrameBroll = {
    ...repairBrollTemplate(params.segment),
    url: generatedAssetUrl("broll", filename),
    source: "generated",
    mediaType: "image",
    title: `Growth QA repair for line ${params.segment.lineNumber}`,
    query: params.segment.text.slice(0, 180),
    attributionSource: "openai_growth_qa_repair",
    attributionUrl: undefined,
  };
  params.segment.broll = replacement;
  params.segment.brolls = undefined;
  return replacement.url;
}

function tightenCaptions(segment: FrameSegment): boolean {
  let changed = false;
  segment.captionGroups = segment.captionGroups.map((group) => {
    if (group.words.length === 0) return group;
    const midpoint = Math.ceil(group.words.length / 2);
    const lines = group.words.length <= 3
      ? [group.words.map((word) => word.text).join(" ")]
      : [
          group.words.slice(0, midpoint).map((word) => word.text).join(" "),
          group.words.slice(midpoint).map((word) => word.text).join(" "),
        ];
    changed = true;
    return {
      ...group,
      layout: {
        ...group.layout,
        fontSize: Math.max(92, group.layout.fontSize),
        maxWidth: Math.min(900, group.layout.maxWidth ?? 900),
        lines,
        tooDense: false,
      },
    };
  });
  return changed;
}

export async function repairGrowthRenderProps(params: {
  props: MainCompositionInputProps;
  report: TwelveLabsGateReport;
  sourceVariantId: string;
  repairVariantId: string;
  round: number;
  maxActions?: number;
}): Promise<{ props: MainCompositionInputProps; plan: GrowthRepairPlan; applied: number }> {
  const props = clone(params.props);
  const actions: GrowthRepairAction[] = [];
  let applied = 0;
  for (const [issueIndex, issue] of params.report.issues.entries()) {
    if (applied >= (params.maxActions ?? 3)) break;
    const segment = segmentForIssue(props, issue);
    if (!segment) {
      actions.push({ issueIndex, issueType: issue.type, lineNumber: issue.lineNumber, action: "manual_review", status: "manual_review", reason: "No segment matched the QA time window." });
      continue;
    }
    if (isVisualIssue(issue)) {
      const action: GrowthRepairAction = { issueIndex, issueType: issue.type, lineNumber: segment.lineNumber, segmentId: segment.id, action: "replace_broll", status: "skipped" };
      actions.push(action);
      try {
        action.replacementUrl = await replaceVisual({ segment, issue, repairVariantId: params.repairVariantId, issueIndex });
        action.status = "applied";
        applied += 1;
      } catch (error) {
        action.reason = error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
      }
      continue;
    }
    if (issue.type === "caption_unreadable" || issue.type === "caption_blocking" || issue.suggestedAction === "adjust_captions") {
      const didApply = tightenCaptions(segment);
      actions.push({
        issueIndex,
        issueType: issue.type,
        lineNumber: segment.lineNumber,
        segmentId: segment.id,
        action: "tighten_caption",
        status: didApply ? "applied" : "skipped",
        reason: didApply ? undefined : "No caption groups were available.",
      });
      if (didApply) applied += 1;
      continue;
    }
    actions.push({
      issueIndex,
      issueType: issue.type,
      lineNumber: segment.lineNumber,
      segmentId: segment.id,
      action: "manual_review",
      status: "manual_review",
      reason: "This issue requires script, audio, or operator judgment and is not auto-patched.",
    });
  }
  return {
    props,
    applied,
    plan: {
      sourceVariantId: params.sourceVariantId,
      repairVariantId: params.repairVariantId,
      round: params.round,
      createdAt: new Date().toISOString(),
      sourceGate: { decision: params.report.decision, publishScore: params.report.publishScore },
      actions,
    },
  };
}
