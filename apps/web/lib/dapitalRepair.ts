import "server-only";

import { createHash } from "node:crypto";
import path from "node:path";

import { cacheToDisk } from "@/lib/_node/mediaDownload";
import { loadBrandPlaybook } from "@/lib/brandPlaybook";
import { GENERATED_BROLL_DIR, generatedAssetUrl } from "@/lib/generatedPaths";
import { validateLocalImageFile } from "@/lib/localImageDecode";
import { generateImageWithOpenAI } from "@/lib/openai";
import { rebuildExclusiveRenderQualityContract } from "@/lib/exclusiveRenderQuality";
import { prepareTtsText } from "@/lib/ttsText";
import {
  exclusiveContractLineAllowsAiFallback,
  exclusiveVisualContractDigest,
  isExclusiveVisualContractAuthority,
  validateExclusiveVisualContractBinding,
  type ExclusiveVisualContractAuthority,
} from "@/lib/exclusiveVisualContract";
import type {
  FrameBroll,
  FrameSegment,
  MainCompositionInputProps,
  TwelveLabsGateIssue,
  TwelveLabsGateReport,
} from "@/lib/types";

export type DapitalRepairVisualMode = "evidence" | "concept" | "hybrid";

type RepairCompanyId = MainCompositionInputProps["companyId"];

/** Human brand label for prompts/messages; dapital stays the literal
 * "Dapital" so its prompts and error strings are byte-identical. */
function repairBrandLabel(companyId: RepairCompanyId): string {
  if (companyId === "dapital") {
    return "Dapital";
  }
  return loadBrandPlaybook(companyId)?.displayName ?? companyId;
}

export type DapitalRepairAction = {
  issueIndex: number;
  lineNumber: number;
  segmentId: string;
  issueType: string;
  severity: string;
  startSec: number;
  endSec: number;
  visualMode: DapitalRepairVisualMode;
  targetBrollIndex: number;
  originalTitle?: string;
  originalUrl?: string;
  replacementTitle?: string;
  replacementUrl?: string;
  status: "planned" | "replaced" | "kept_original" | "skipped";
  reason?: string;
};

export type DapitalRepairPlan = {
  companyId: RepairCompanyId;
  sourceVariantId: string;
  repairVariantId: string;
  createdAt: string;
  sourceGate?: {
    decision?: string;
    publishScore?: number;
    issueCount: number;
  };
  actions: DapitalRepairAction[];
  accepted?: boolean;
  repairGate?: {
    decision?: string;
    publishScore?: number;
    issueCount: number;
  };
};

function hashValue(value: string): string {
  return createHash("sha1").update(value).digest("hex");
}

function isRepairableIssue(issue: TwelveLabsGateIssue): boolean {
  return (
    issue.suggestedAction === "replace_broll" ||
    issue.type === "broll_mismatch" ||
    issue.type === "generic_visual" ||
    issue.type === "cta_unclear" ||
    issue.type === "hook_weak"
  );
}

function issueVisualMode(
  issue: TwelveLabsGateIssue,
  segment: FrameSegment,
  companyId: RepairCompanyId,
): DapitalRepairVisualMode {
  const text = `${segment.text} ${issue.evidence}`.toLowerCase();
  if (
    // The readable-evidence mode (and its keyword trigger below) is dapital
    // trading vocabulary; other brands repair with hybrid/concept visuals.
    companyId === "dapital" &&
    /\b(timestamps?|receipts?|pnl|p&l|entries|entry|exits?|positions?|verified|proof|invite|telegram|org chart|last ten|trade ideas|winners|posts every entry|send it|loaded their bags|9:14|9:15)\b/i.test(text)
  ) {
    return issue.type === "hook_weak" || issue.startSec < 3.5 ? "hybrid" : "evidence";
  }
  if (issue.type === "generic_visual" || issue.type === "hook_weak") {
    return "hybrid";
  }
  return "concept";
}

function segmentWindows(props: MainCompositionInputProps): Array<{ segment: FrameSegment; startSec: number; endSec: number }> {
  const fps = props.fps ?? 30;
  const windows: Array<{ segment: FrameSegment; startSec: number; endSec: number }> = [];
  let cursor = 0;
  for (const segment of props.segments) {
    const startSec = cursor / fps;
    cursor += segment.durationInFrames;
    windows.push({ segment, startSec, endSec: cursor / fps });
  }
  return windows;
}

function windowForIssue(
  windows: Array<{ segment: FrameSegment; startSec: number; endSec: number }>,
  issue: TwelveLabsGateIssue,
): { segment: FrameSegment; startSec: number; endSec: number } | undefined {
  const issueMid = (issue.startSec + issue.endSec) / 2;
  const byTime =
    windows.find((item) => issueMid >= item.startSec && issueMid < item.endSec) ??
    windows.find((item) => issue.startSec >= item.startSec && issue.startSec < item.endSec);
  if (!issue.lineNumber) {
    return byTime;
  }
  const byLine = windows.find((item) => item.segment.lineNumber === issue.lineNumber);
  if (!byLine) {
    return byTime;
  }
  const lineContainsIssue =
    issue.startSec >= byLine.startSec &&
    issue.startSec < byLine.endSec &&
    issueMid >= byLine.startSec &&
    issueMid <= byLine.endSec + 0.35;
  return lineContainsIssue ? byLine : byTime ?? byLine;
}

function brollsForSegment(segment: FrameSegment): FrameBroll[] {
  return segment.brolls?.length ? segment.brolls : segment.broll ? [segment.broll] : [];
}

function targetBrollIndex(params: {
  segment: FrameSegment;
  segmentStartSec: number;
  issue: TwelveLabsGateIssue;
}): number {
  const fps = 30;
  const brolls = brollsForSegment(params.segment);
  if (brolls.length === 0) return -1;
  const issueMid = (params.issue.startSec + params.issue.endSec) / 2;
  let bestIndex = 0;
  let bestDistance = Infinity;
  brolls.forEach((broll, index) => {
    const startSec = params.segmentStartSec + broll.startFrame / fps;
    const endSec = params.segmentStartSec + broll.endFrame / fps;
    const contains = issueMid >= startSec && issueMid <= endSec;
    const mid = (startSec + endSec) / 2;
    const distance = contains ? 0 : Math.abs(mid - issueMid);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  });
  return bestIndex;
}

function promptForRepair(params: {
  companyId: RepairCompanyId;
  mode: DapitalRepairVisualMode;
  segment: FrameSegment;
  issue: TwelveLabsGateIssue;
  scriptContext: string;
}): string {
  const brand = repairBrandLabel(params.companyId);
  const line = params.segment.text.replace(/\s+/g, " ").trim();
  const fixed = [
    `Create a realistic horizontal 16:9 B-roll image for a ${brand} short.`,
    params.companyId === "dapital"
      ? "This image will replace a failed QA panel. It must match the exact narration, not just the general trading theme."
      : "This image will replace a failed QA panel. It must match the exact narration, not just the general brand theme.",
    "",
    `Narration line: "${line}"`,
    `QA problem to fix: ${params.issue.evidence}`,
    "",
    "Nearby script context:",
    params.scriptContext,
    "",
  ];
  if (params.mode === "evidence") {
    fixed.push(
      "Visual mode: READABLE EVIDENCE.",
      "Make the main subject a clean, legible evidence artifact: a phone/app screenshot, receipt table, timestamped position card, Telegram invite/post, org-chart board, or verified trader profile that directly proves the line.",
      "Use large readable English text where useful. Include concrete fields such as timestamp, entry, exit, size, PnL, verified badge, invite count, or hierarchy rows when the line needs them.",
      "Avoid generic candlestick charts, blurry screens, tiny text, unrelated stock footage, and decorative trading desks.",
    );
  } else if (params.mode === "hybrid") {
    fixed.push(
      "Visual mode: HYBRID CONCEPT + READABLE EVIDENCE.",
      "Combine a cinematic real-world scene with one clear foreground evidence layer. The evidence layer must be readable and directly tied to the narration.",
      "For hooks, the image must be instantly understandable in under 2 seconds and should not look like a generic finance stock image.",
      "Avoid tiny text, fake app clutter, unrelated logos, and generic candlestick-only panels.",
    );
  } else {
    fixed.push(
      "Visual mode: CONCEPTUAL BUT SPECIFIC.",
      "Render the concrete scene or metaphor from the line. Keep it cinematic and specific to the narration.",
      "Do not show generic stock charts unless the line is actually about a chart.",
    );
  }
  fixed.push(
    "",
    params.companyId === "dapital"
      ? "Safe style: photorealistic, modern trading/social-finance context, vertical-video overlay safe, no guaranteed-profit claims, no unrelated third-party brand logos."
      : `Safe style: photorealistic, modern ${brand} product context, vertical-video overlay safe, no invented product claims or fake UI text, no unrelated third-party brand logos.`,
  );
  return fixed.join("\n");
}

export type DapitalRepairImageDependencies = {
  generateImage?: typeof generateImageWithOpenAI;
  cacheImage?: typeof cacheToDisk;
  validateImage?: typeof validateLocalImageFile;
};

async function generateRepairBroll(params: {
  companyId: RepairCompanyId;
  repairVariantId: string;
  issue: TwelveLabsGateIssue;
  issueIndex: number;
  mode: DapitalRepairVisualMode;
  segment: FrameSegment;
  original: FrameBroll;
  scriptContext: string;
  imageDependencies?: DapitalRepairImageDependencies;
}): Promise<FrameBroll | null> {
  const seed = hashValue([
    params.repairVariantId,
    params.issueIndex,
    params.segment.id,
    params.segment.text,
    params.issue.evidence,
  ].join("|")).slice(0, 18);
  const baseName = `${params.companyId}-repair-${seed}`;
  const imageName = `${baseName}.png`;
  const imagePath = path.join(GENERATED_BROLL_DIR, imageName);
  const validateImage = params.imageDependencies?.validateImage ?? validateLocalImageFile;
  const generateImage = params.imageDependencies?.generateImage ?? generateImageWithOpenAI;
  const cacheImage = params.imageDependencies?.cacheImage ?? cacheToDisk;

  const existingImageOk = await validateImage(imagePath).catch(() => false);
  if (existingImageOk !== true) {
    // One repair issue maps to at most one image request. Motion is applied by
    // the local Remotion/Ken-Burns path; no AI image-to-video provider is used.
    const bytes = await generateImage(
      `${promptForRepair(params)}\n\nUnique repair seed: ${seed}`,
      {
        size: "1536x1024",
        requestAttempts: 1,
        allowModelFallback: false,
      },
    );
    await cacheImage({ bytes, dir: GENERATED_BROLL_DIR, filename: imageName });
    const decodeOk = await validateImage(imagePath).catch(() => false);
    if (decodeOk !== true) {
      return null;
    }
  }

  return {
    ...params.original,
    url: generatedAssetUrl("broll", imageName),
    source: "generated",
    mediaType: "image",
    sourceDurationSec: undefined,
    title:
      params.mode === "evidence"
        ? "AI repair: readable evidence panel"
        : params.mode === "hybrid"
          ? "AI repair: concept plus readable evidence"
          : "AI repair: specific concept visual",
    query: `${params.companyId} repair | ${params.mode} | ${params.segment.text.slice(0, 120)}`,
    attributionSource: `openai_repair_${params.mode}`,
    attributionUrl: undefined,
  };
}

function scriptContext(props: MainCompositionInputProps, segment: FrameSegment): string {
  const index = props.segments.findIndex((item) => item.id === segment.id);
  const start = Math.max(0, index - 2);
  const end = Math.min(props.segments.length, index + 3);
  return props.segments
    .slice(start, end)
    .map((item) => `${item.speaker}: ${item.text}`)
    .join("\n")
    .slice(0, 1200);
}

function timedRepairBrolls(
  replacement: FrameBroll,
  segment: FrameSegment,
  mode: DapitalRepairVisualMode,
): FrameBroll[] {
  if (mode !== "evidence") {
    return [replacement];
  }
  const maxHoldFrames = Math.round(30 * 5.6);
  const firstEnd = Math.min(segment.durationInFrames, maxHoldFrames);
  const first: FrameBroll = {
    ...replacement,
    startFrame: 0,
    endFrame: Math.max(42, firstEnd),
  };
  const tailStart = first.endFrame + 8;
  if (segment.durationInFrames - first.endFrame <= 36 || tailStart >= segment.durationInFrames - 10) {
    return [first];
  }
  return [
    first,
    {
      ...replacement,
      startFrame: tailStart,
      endFrame: Math.min(segment.durationInFrames, tailStart + maxHoldFrames),
      title: `${replacement.title ?? "AI repair evidence"} (continued)`,
    },
  ];
}

function normalizeRepairBrollTiming(segment: FrameSegment): void {
  const source = brollsForSegment(segment);
  if (source.length === 0) {
    return;
  }
  const minHoldFrames = 42;
  const normalized: FrameBroll[] = [];
  for (const broll of [...source].sort((left, right) => left.startFrame - right.startFrame || left.endFrame - right.endFrame)) {
    const startFrame = Math.max(0, Math.min(segment.durationInFrames - 1, broll.startFrame));
    const endFrame = Math.max(startFrame + 1, Math.min(segment.durationInFrames, broll.endFrame));
    const current = { ...broll, startFrame, endFrame };
    if (endFrame - startFrame < minHoldFrames && normalized.length > 0) {
      normalized[normalized.length - 1] = {
        ...normalized[normalized.length - 1],
        endFrame: Math.max(normalized[normalized.length - 1].endFrame, endFrame),
      };
      continue;
    }
    if (endFrame - startFrame < minHoldFrames) {
      current.endFrame = Math.min(segment.durationInFrames, startFrame + minHoldFrames);
    }
    normalized.push(current);
  }
  segment.broll = normalized[0] ?? null;
  segment.brolls = normalized.length > 1 ? normalized : undefined;
}

function cloneProps(props: MainCompositionInputProps): MainCompositionInputProps {
  return JSON.parse(JSON.stringify(props)) as MainCompositionInputProps;
}

function repairScriptForAuthority(
  props: MainCompositionInputProps,
  authority: ExclusiveVisualContractAuthority,
): { script?: string; issues: string[] } {
  const displaySpeaker = (speaker: string): string => {
    const normalized = speaker.trim().toLowerCase();
    if (normalized === "peter") return "Peter";
    if (normalized === "stewie") return "Stewie";
    return speaker.trim();
  };
  const issues: string[] = [];
  if (props.segments.length !== authority.contract.lines.length) {
    issues.push("The repair props and authority have different line counts.");
  }
  const scriptLines: string[] = [];
  for (const [index, contractLine] of authority.contract.lines.entries()) {
    const segment = props.segments[index];
    if (!segment) continue;
    if (segment.lineNumber !== contractLine.lineNumber) {
      issues.push(`Repair line ${segment.lineNumber} does not match authority line ${contractLine.lineNumber}.`);
      continue;
    }
    const expectedCaption = prepareTtsText(contractLine.spokenText).captionText;
    if (segment.text.trim() !== expectedCaption) {
      issues.push(`Repair line ${segment.lineNumber} caption text does not match its authority line.`);
    }
    // Props intentionally persist prepareTtsText(...).captionText, which may
    // differ from the original em dash/smart-quote/hash spelling. Rebuild the
    // SHA-bound source from contract spokenText, while separately proving the
    // persisted caption is the canonical rendering of that source above.
    scriptLines.push(`${displaySpeaker(segment.speaker)}: ${contractLine.spokenText}`);
  }
  return issues.length > 0
    ? { issues }
    : { script: scriptLines.join("\n"), issues: [] };
}

export async function resolveDapitalRepairAuthority(params: {
  props: MainCompositionInputProps;
  companyId?: RepairCompanyId;
  rebuildCurrentContract?: typeof rebuildExclusiveRenderQualityContract;
}): Promise<{
  authority?: ExclusiveVisualContractAuthority;
  reason?: string;
}> {
  const companyId = params.companyId ?? "dapital";
  const brand = repairBrandLabel(companyId);
  if (params.props.companyId !== companyId) {
    return { reason: `The repair props are not bound to ${brand}.` };
  }
  const authority = params.props.authoritativeQualityContract;
  if (!isExclusiveVisualContractAuthority(authority)) {
    return { reason: "No valid server-authoritative contract exists for this repair." };
  }
  const reconstructed = repairScriptForAuthority(params.props, authority);
  if (!reconstructed.script) {
    return {
      reason: `The server-authoritative contract is not bound to the current repair props: ${reconstructed.issues.join(" ")}`,
    };
  }
  const script = reconstructed.script;
  const bindingIssues = validateExclusiveVisualContractBinding(
    authority.contract,
    companyId,
    script,
  );
  if (bindingIssues.length > 0) {
    return {
      reason: `The server-authoritative contract is not bound to the current repair props: ${bindingIssues.join(" ")}`,
    };
  }

  try {
    // Rebuild from current inventory before any paid repair generation. A
    // structurally valid sidecar can still be stale after library changes.
    const rebuild = params.rebuildCurrentContract ?? rebuildExclusiveRenderQualityContract;
    const currentContract = await rebuild({
      companyId,
      script,
      scriptMode: params.props.scriptMode ?? params.props.segments[0]?.scriptMode,
      enableBroll: true,
      submittedContract: authority.contract,
      referenceId: authority.contract.referenceId,
    });
    if (!currentContract) {
      return { reason: `The current ${brand} quality contract could not be rebuilt for repair.` };
    }
    const currentDigest = exclusiveVisualContractDigest(currentContract);
    if (currentDigest !== authority.digest) {
      return {
        reason: `The repair authority is no longer current for the server inventory (${authority.digest} -> ${currentDigest}).`,
      };
    }
  } catch (error) {
    return {
      reason: `The current ${brand} quality contract failed its no-spend repair preflight: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  return { authority };
}

export async function repairDapitalProps(params: {
  props: MainCompositionInputProps;
  companyId?: RepairCompanyId;
  report: TwelveLabsGateReport;
  sourceVariantId: string;
  repairVariantId: string;
  maxActions?: number;
  planOnly?: boolean;
  rebuildCurrentContract?: typeof rebuildExclusiveRenderQualityContract;
  persistValidatedAuthority?: (authority: ExclusiveVisualContractAuthority) => Promise<void>;
  imageDependencies?: DapitalRepairImageDependencies;
}): Promise<{ props: MainCompositionInputProps; plan: DapitalRepairPlan }> {
  const companyId = params.companyId ?? "dapital";
  const props = cloneProps(params.props);
  const authorityValidation = await resolveDapitalRepairAuthority({
    props,
    companyId,
    rebuildCurrentContract: params.rebuildCurrentContract,
  });
  if (authorityValidation.authority && params.persistValidatedAuthority) {
    // Persist the repair variant's pre-spend receipt only after current
    // inventory binding succeeds, and before any issue can call AI below.
    await params.persistValidatedAuthority(authorityValidation.authority);
  }
  const windows = segmentWindows(props);
  const actions: DapitalRepairAction[] = [];
  const maxActions = params.maxActions ?? 4;
  const claimedSegments = new Set<string>();

  for (const [issueIndex, issue] of (params.report.issues ?? []).entries()) {
    if (actions.filter((action) => action.status === "replaced" || action.status === "planned").length >= maxActions) {
      break;
    }
    if (!isRepairableIssue(issue)) {
      continue;
    }
    const window = windowForIssue(windows, issue);
    if (!window) {
      continue;
    }
    const brolls = brollsForSegment(window.segment);
    const index = targetBrollIndex({ segment: window.segment, segmentStartSec: window.startSec, issue });
    const original = index >= 0 ? brolls[index] : null;
    const mode = issueVisualMode(issue, window.segment, companyId);
    const action: DapitalRepairAction = {
      issueIndex,
      lineNumber: window.segment.lineNumber,
      segmentId: window.segment.id,
      issueType: issue.type,
      severity: issue.severity,
      startSec: issue.startSec,
      endSec: issue.endSec,
      visualMode: mode,
      targetBrollIndex: index,
      originalTitle: original?.title,
      originalUrl: original?.url,
      status: "planned",
    };
    actions.push(action);
    if (!original || index < 0) {
      action.status = "skipped";
      action.reason = "No target b-roll slot found for issue window.";
      continue;
    }
    const contractLine = authorityValidation.authority?.contract.lines.find(
      (line) => line.lineNumber === window.segment.lineNumber,
    );
    if (!contractLine || !exclusiveContractLineAllowsAiFallback(contractLine)) {
      action.status = "skipped";
      action.reason = !contractLine
        ? authorityValidation.reason ?? "No valid server-authoritative contract exists for this repair line."
        : "The authoritative contract reserves approved real/official media for this line; AI repair is forbidden.";
      continue;
    }
    if (params.planOnly) {
      continue;
    }
    if (claimedSegments.has(`${window.segment.id}:${index}`)) {
      action.status = "skipped";
      action.reason = "Target b-roll slot already repaired by an earlier issue.";
      continue;
    }
    try {
      const replacement = await generateRepairBroll({
        companyId,
        repairVariantId: params.repairVariantId,
        issue,
        issueIndex,
        mode,
        segment: window.segment,
        original,
        scriptContext: scriptContext(props, window.segment),
        imageDependencies: params.imageDependencies,
      });
      if (!replacement) {
        action.status = "kept_original";
        action.reason = "AI repair generation returned no valid asset.";
        continue;
      }
      const replacements = timedRepairBrolls(replacement, window.segment, mode);
      if (window.segment.brolls?.length) {
        window.segment.brolls.splice(index, 1, ...replacements);
      } else {
        window.segment.broll = replacements[0];
        window.segment.brolls = replacements.length > 1 ? replacements : undefined;
      }
      claimedSegments.add(`${window.segment.id}:${index}`);
      action.status = "replaced";
      action.replacementTitle = replacements.length > 1 ? `${replacement.title} x${replacements.length}` : replacement.title;
      action.replacementUrl = replacement.url;
    } catch (error) {
      action.status = "kept_original";
      action.reason = error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
    }
  }

  for (const window of windows) {
    normalizeRepairBrollTiming(window.segment);
  }

  const plan: DapitalRepairPlan = {
    companyId,
    sourceVariantId: params.sourceVariantId,
    repairVariantId: params.repairVariantId,
    createdAt: new Date().toISOString(),
    sourceGate: {
      decision: params.report.decision,
      publishScore: params.report.publishScore,
      issueCount: params.report.issues?.length ?? 0,
    },
    actions,
  };
  return { props, plan };
}

export function markRepairPlanGate(params: {
  plan: DapitalRepairPlan;
  report: TwelveLabsGateReport;
}): DapitalRepairPlan {
  const repairScore = params.report.publishScore ?? -1;
  const highIssues = params.report.issues?.filter((issue) => issue.severity === "high") ?? [];
  const publishReady =
    params.report.status === "completed" &&
    params.report.decision === "pass" &&
    repairScore >= 85 &&
    params.report.checks?.looksPublishReady === true &&
    highIssues.length === 0;
  return {
    ...params.plan,
    repairGate: {
      decision: params.report.decision,
      publishScore: params.report.publishScore,
      issueCount: params.report.issues?.length ?? 0,
    },
    accepted: publishReady,
  };
}
