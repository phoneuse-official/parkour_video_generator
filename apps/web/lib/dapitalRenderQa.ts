import { loadBrandPlaybook } from "@/lib/brandPlaybook";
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
  metrics?: {
    brollBeats: number;
    visualChangesPerMinute: number;
    brollCoveragePercent: number;
  };
};

type BrollSlotKind = "product" | "cta" | "proof" | "hook" | "generic";

/** Per-company classifier/rule set for the deterministic render gate. The
 * density bands themselves (beat count, changes/min, coverage) are
 * brand-agnostic reference-reel research and live in buildDapitalRenderQa;
 * this profile carries only what differs per brand. */
type RenderQaBrandProfile = {
  companyId: string;
  displayName: string;
  /** Tested against the lowercased descriptor text. */
  ctaPattern: RegExp;
  proofPattern: RegExp;
  hookPattern: RegExp;
  productPattern: RegExp;
  /** Tested against broll.url (cached library-clip naming). */
  productClipUrlPattern: RegExp | null;
  /** Official-product markers tested against the full asset text. */
  officialTextPatterns: RegExp[];
  /** Official-product markers tested against broll.url only. */
  officialUrlPatterns: RegExp[];
  /** Dapital-only blocked topical context; other playbooks declare no
   * equivalent blocked-phrase list (cluely's scriptClaimCaps are dialogue
   * caps, not visual-context bans). */
  blockedContextPattern: RegExp | null;
  /** Dapital strict mode: VGS cards / self-made b-roll are forbidden. Other
   * playbook engines may legitimately emit beat evidence cards, so this stays
   * dapital-only. */
  strictSelfMadePattern: RegExp | null;
  forbidsCards: boolean;
  /** Dapital-only: generated concept images must render as generic
   * mid-panels. Playbook engines (e.g. cluely) declare aiBriefs on product
   * slots, so the same rule would wrongly penalize them. */
  restrictGeneratedConceptToGeneric: boolean;
};

const DAPITAL_BLOCKED_CONTEXT_PATTERN = /\b(02e11a9a91b0|elon musk|trillionaire|spacex|net worth|neicywoo20)\b/i;
const DAPITAL_STRICT_SELF_MADE_PATTERN =
  /\b(generated:\/\/|parkourforge_generated|clean_market_context|vgs|self[-_ ]?made|generic_explainer_card|vgs_self_made_card)\b/i;

/** Dapital keeps its proven literal classifiers so its scoring is unchanged. */
const DAPITAL_RENDER_QA_PROFILE: RenderQaBrandProfile = {
  companyId: "dapital",
  displayName: "Dapital",
  ctaPattern: /\b(cta_card|qr|start trading)\b/,
  proofPattern: /\b(proof_source|source_receipt|receipt|article)\b/,
  hookPattern: /\b(hook_graphic|hook_eligible|authority)\b/,
  productPattern: /\b(product_bridge|trydapital|app ui|watchlist)\b/,
  productClipUrlPattern: /\/generated\/broll\/dapital-dapital_clip_/i,
  officialTextPatterns: [/\btrydapital\b/i],
  officialUrlPatterns: [/\/assets\/dapital\//i, /\/generated\/broll\/dapital-dapital_clip_/i],
  blockedContextPattern: DAPITAL_BLOCKED_CONTEXT_PATTERN,
  strictSelfMadePattern: DAPITAL_STRICT_SELF_MADE_PATTERN,
  forbidsCards: true,
  restrictGeneratedConceptToGeneric: true,
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Deterministic render-gate profile for a company. Dapital keeps its exact
 * historical rule set; any other company with a playbook gets the generic
 * profile parameterized from config/playbooks/<company>.json (officialHandles
 * + the /assets/<company>/ path convention). Companies without a playbook get
 * no deterministic gate. */
export function renderQaBrandProfile(companyId: string | undefined | null): RenderQaBrandProfile | null {
  if (!companyId) {
    return null;
  }
  if (companyId === "dapital") {
    return DAPITAL_RENDER_QA_PROFILE;
  }
  const playbook = loadBrandPlaybook(companyId);
  if (!playbook) {
    return null;
  }
  const handleAlternation = playbook.library.officialHandles.map(escapeRegExp).join("|");
  const clipIdPrefix = playbook.library.clipIdPrefix;
  // cacheClip() in dapitalBrollLibrary names every cached library clip
  // `dapital-<clipId>-<hash>` regardless of company, so the brand's clip-id
  // prefix appears after the literal `dapital-`.
  const productClipUrlPattern = clipIdPrefix
    ? new RegExp(`/generated/broll/dapital-${escapeRegExp(clipIdPrefix)}_`, "i")
    : null;
  return {
    companyId,
    displayName: playbook.displayName,
    ctaPattern: /\b(cta_card|qr)\b/,
    proofPattern: /\b(proof_source|source_receipt|receipt|article)\b/,
    hookPattern: /\b(hook_graphic|hook_eligible)\b/,
    productPattern: /\b(product_bridge)\b/,
    productClipUrlPattern,
    officialTextPatterns: [
      ...(handleAlternation ? [new RegExp(`\\b(${handleAlternation})\\b`, "i")] : []),
      // playbookBeatBroll marks official-manifest picks and the approved brand
      // reference with these attributionSource values.
      new RegExp(`\\b${escapeRegExp(companyId)}_(official|brand_reference)\\b`, "i"),
    ],
    officialUrlPatterns: [
      new RegExp(`/assets/${escapeRegExp(companyId)}/`, "i"),
      ...(productClipUrlPattern ? [productClipUrlPattern] : []),
    ],
    blockedContextPattern: null,
    strictSelfMadePattern: null,
    forbidsCards: false,
    restrictGeneratedConceptToGeneric: false,
  };
}

function assetText(broll: Pick<FrameBroll, "url" | "title" | "query" | "attributionUrl" | "attributionSource">): string {
  return [
    broll.url,
    broll.title ?? "",
    broll.query ?? "",
    broll.attributionUrl ?? "",
    broll.attributionSource ?? "",
  ].join(" ");
}

function classifyRenderBroll(broll: FrameBroll, profile: RenderQaBrandProfile): BrollSlotKind {
  const descriptor = assetText(broll).toLowerCase();
  if (profile.ctaPattern.test(descriptor)) {
    return "cta";
  }
  if (profile.proofPattern.test(descriptor)) {
    return "proof";
  }
  if (profile.hookPattern.test(descriptor)) {
    return "hook";
  }
  if (
    profile.productPattern.test(descriptor) ||
    (profile.productClipUrlPattern?.test(broll.url) ?? false)
  ) {
    return "product";
  }
  return "generic";
}

export function classifyDapitalRenderBroll(broll: FrameBroll): BrollSlotKind {
  return classifyRenderBroll(broll, DAPITAL_RENDER_QA_PROFILE);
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

function isOfficialBrandProduct(broll: FrameBroll, profile: RenderQaBrandProfile): boolean {
  const text = assetText(broll);
  return broll.source === "manual" &&
    !broll.url.startsWith("card://") &&
    (
      profile.officialTextPatterns.some((pattern) => pattern.test(text)) ||
      profile.officialUrlPatterns.some((pattern) => pattern.test(broll.url))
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
  const profile = renderQaBrandProfile(inputProps.companyId);
  if (!profile) {
    return {
      applicable: false,
      score: 100,
      issues: [],
      notes: "Deterministic render gate not applicable.",
    };
  }
  const brand = profile.displayName;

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
      const kind = classifyRenderBroll(broll, profile);
      if (
        (profile.forbidsCards && broll.url.startsWith("card://")) ||
        (profile.strictSelfMadePattern?.test(text) ?? false)
      ) {
        addIssue(issues, "error", segment.lineNumber, `${brand} strict mode forbids VGS cards or self-made B-roll.`);
      }
      if (profile.blockedContextPattern?.test(text)) {
        addIssue(issues, "error", segment.lineNumber, `${brand} render contains blocked Elon/SpaceX/trillionaire context.`);
      }
      if (
        profile.restrictGeneratedConceptToGeneric &&
        broll.source === "generated" &&
        broll.mediaType === "image" &&
        /concept visual|horizontal|16:9|widescreen/i.test(text)
      ) {
        if (kind !== "generic") {
          addIssue(
            issues,
            "error",
            segment.lineNumber,
            `Generated ${brand} concept image is classified as ${kind}; it must render as a generic mid-panel visual.`,
          );
        }
        if (!isHorizontalConcept(broll)) {
          addIssue(issues, "warning", segment.lineNumber, `Generated ${brand} concept image is not marked horizontal/16:9.`);
        }
      }
      if (kind === "product" && !isOfficialBrandProduct(broll, profile)) {
        addIssue(issues, "warning", segment.lineNumber, `Product render slot is not an official ${brand} product clip.`);
      }
    }

    if (slotType && !usesBeatTimeline) {
      const gap = maxUncoveredGapSec(segment, brolls, fps);
      if (segment.durationInFrames / fps >= 3.5 && gap > 2.4) {
        addIssue(issues, "error", segment.lineNumber, `B-roll coverage leaves a ${gap.toFixed(1)}s blank gap in a planned ${slotType} line.`);
      } else if (gap > 1.6) {
        addIssue(issues, "warning", segment.lineNumber, `B-roll coverage leaves a ${gap.toFixed(1)}s gap; ${brand} should stay visually dense.`);
      }
    }

    if (!usesBeatTimeline && slotType === "hook_graphic" && segment.durationInFrames / fps >= 4.2 && brolls.length < 2) {
      addIssue(issues, "warning", segment.lineNumber, `Long ${brand} hook line has only one hook visual; use denser approved hook coverage.`);
    }

    if (!usesBeatTimeline && slotType === "product_bridge" && segment.durationInFrames / fps >= 5 && brolls.filter((broll) => isOfficialBrandProduct(broll, profile)).length < 2) {
      addIssue(issues, "warning", segment.lineNumber, `Long ${brand} product bridge has fewer than two official product beats.`);
    }
  }

  let metrics: DapitalRenderQaReport["metrics"];
  if (usesBeatTimeline) {
    // Bands calibrated against the 12 top reference reels: b-roll on screen
    // 45-100% of runtime (median 75%) and ~24 meaningful visual changes per
    // minute. See research/tech-peter-instagram-30k/analysis/twelvelabs/.
    // The bands are format research, not brand research — they apply to every
    // playbook company as-is.
    const brollCount = inputProps.segments.reduce((sum, segment) => sum + segmentBrolls(segment).length, 0);
    const totalFrames = inputProps.segments.reduce((sum, segment) => sum + segment.durationInFrames, 0);
    const totalMinutes = totalFrames / fps / 60;
    const coveredFrames = inputProps.segments.reduce(
      (sum, segment) => sum + segmentCoveredFrames(segment),
      0,
    );
    const visualChangesPerMinute = totalMinutes > 0 ? Math.round(brollCount / totalMinutes) : 0;
    const brollCoveragePercent = totalFrames > 0 ? Math.round((coveredFrames / totalFrames) * 100) : 0;
    metrics = { brollBeats: brollCount, visualChangesPerMinute, brollCoveragePercent };
    if (brollCount < 6) {
      addIssue(issues, "warning", 0, `Beat timeline ${brand} render has only ${brollCount} gallery B-roll beats.`);
    }
    if (brollCount > 14) {
      addIssue(issues, "warning", 0, `Beat timeline ${brand} render has ${brollCount} B-roll beats; review for visual clutter.`);
    }
    if (visualChangesPerMinute < 20) {
      addIssue(
        issues,
        "warning",
        0,
        `Only ${visualChangesPerMinute} visual changes/min; reference winners average ~24 (one every 2.5s).`,
      );
    }
    if (brollCoveragePercent < 65) {
      addIssue(
        issues,
        "warning",
        0,
        `B-roll covers ${brollCoveragePercent}% of runtime; reference winners run 65-85%+.`,
      );
    }
  }

  return {
    applicable: true,
    score: scoreFromIssues(issues),
    issues,
    metrics,
    notes: issues.length === 0
      ? `${brand} deterministic render gate passed: no blocked cards/context, planned slots have B-roll, and renderer slot classification is consistent.`
      : `${brand} deterministic render gate found planned-slot or renderer-classification issues.`,
  };
}

/** Frames of a segment covered by at least one b-roll (merged intervals). */
function segmentCoveredFrames(segment: FrameSegment): number {
  const intervals = segmentBrolls(segment)
    .map((broll) => ({
      start: Math.max(0, broll.startFrame),
      end: Math.min(segment.durationInFrames, broll.endFrame),
    }))
    .filter((interval) => interval.end > interval.start)
    .sort((left, right) => left.start - right.start);
  let covered = 0;
  let cursor = 0;
  for (const interval of intervals) {
    const start = Math.max(cursor, interval.start);
    if (interval.end > start) {
      covered += interval.end - start;
      cursor = interval.end;
    }
  }
  return covered;
}
