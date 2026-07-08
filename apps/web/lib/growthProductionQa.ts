import { COMPANY_CONFIGS, type CompanyId } from "@/config/brand";
import type { TwelveLabsGateIssue, TwelveLabsGateReport } from "@/lib/types";

export type GrowthProductionQaStatus = "pass" | "repair" | "manual_review" | "not_applicable";

export type GrowthProductionQaIssue = {
  type:
    | "ad_pollution"
    | "twelvelabs_not_completed"
    | "twelvelabs_verdict"
    | "visual_mismatch"
    | "caption"
    | "hook"
    | "audio"
    | "brand_safety"
    | "visual_coverage"
    | "render_warning"
    | "manual_review";
  severity: "low" | "medium" | "high";
  message: string;
  startSec?: number;
  endSec?: number;
  lineNumber?: number;
  suggestedAction:
    | "replace_broll"
    | "regenerate_ai_evidence_broll"
    | "swap_to_library_proof_asset"
    | "tighten_caption"
    | "rewrite_hook"
    | "remove_ad_language"
    | "manual_review"
    | "none";
};

export type GrowthProductionQaDecision = {
  status: GrowthProductionQaStatus;
  readyToPost: boolean;
  publishScore: number;
  notes: string[];
  issues: GrowthProductionQaIssue[];
  repairActions: string[];
};

type RenderPayloadLike = {
  warnings?: Array<{ message: string }>;
  renderFrameQa?: {
    qaScore: number;
    issues: string[];
  };
};

type GeneratePayloadLike = {
  qualityReport?: {
    visualBeats?: {
      planned: number;
      resolved: number;
      fallbackCards: number;
      meaningfulVisualBeats?: number;
      genericCardCount?: number;
      maxVisualGapSeconds?: number;
      brollDistribution?: {
        totalDurationSec?: number;
        beatStartsSec?: number[];
        firstBeatSec?: number;
        lastBeatSec?: number;
        maxGapSeconds?: number;
        frontLoaded?: boolean;
      };
    };
    captionCoverage?: {
      coveragePercent: number;
      gapFrames: number;
      emptyCaptionSegments: number;
    };
  };
};

type VariantLike = {
  script: string;
  caption?: string;
  dmTemplate?: string;
  viralCandidate?: boolean;
  firstThreeSecondsScore?: number;
  socialResponseScore?: number;
  viralPotentialScore?: number;
  scriptQualityReport?: {
    issues?: string[];
    firstThreeSecondsScore?: number;
    socialResponseScore?: number;
    viralPotentialScore?: number;
    viralCandidate?: boolean;
  };
};

export function growthNonAdGate(content: string, companyId: CompanyId): string[] {
  const company = COMPANY_CONFIGS[companyId];
  const lower = content.toLowerCase();
  const bannedTerms = [
    ...company.mentionAliases,
    company.discountCode,
    company.websiteUrl ?? "",
    "comment below",
    "dm you",
    "use code",
    "discount",
    "promo",
    "sign up",
    "start your free trial",
    "book a demo",
    "link in bio",
  ]
    .map((item) => item.toLowerCase().trim())
    .filter(Boolean);
  const issues = bannedTerms
    .filter((term) => lower.includes(term))
    .map((term) => `Growth content contains ad or brand term: ${term}`);
  const speakerLines = content.split(/\r?\n/).filter((line) => /^(Peter|Stewie):\s+\S/i.test(line));
  if (speakerLines.length > 0 && speakerLines.length < 6) {
    issues.push("Growth script must have at least 6 Peter/Stewie dialogue lines.");
  }
  return [...new Set(issues)];
}

function isGrowthIgnoredTwelveLabsIssue(issue: TwelveLabsGateIssue): boolean {
  return issue.type === "cta_missing" || issue.type === "cta_unclear";
}

function mapTwelveLabsIssue(issue: TwelveLabsGateIssue): GrowthProductionQaIssue {
  if (issue.type === "caption_blocking" || issue.type === "caption_unreadable") {
    return {
      type: "caption",
      severity: issue.severity,
      message: issue.evidence,
      startSec: issue.startSec,
      endSec: issue.endSec,
      lineNumber: issue.lineNumber,
      suggestedAction: "tighten_caption",
    };
  }
  if (issue.type === "hook_weak") {
    return {
      type: "hook",
      severity: issue.severity,
      message: issue.evidence,
      startSec: issue.startSec,
      endSec: issue.endSec,
      lineNumber: issue.lineNumber,
      suggestedAction: "rewrite_hook",
    };
  }
  if (issue.type === "audio_desync") {
    return {
      type: "audio",
      severity: issue.severity,
      message: issue.evidence,
      startSec: issue.startSec,
      endSec: issue.endSec,
      lineNumber: issue.lineNumber,
      suggestedAction: "manual_review",
    };
  }
  if (issue.type === "brand_mismatch") {
    return {
      type: "brand_safety",
      severity: issue.severity,
      message: issue.evidence,
      startSec: issue.startSec,
      endSec: issue.endSec,
      lineNumber: issue.lineNumber,
      suggestedAction: "remove_ad_language",
    };
  }
  return {
    type: issue.type === "broll_mismatch" || issue.type === "generic_visual" ? "visual_mismatch" : "manual_review",
    severity: issue.severity,
    message: issue.evidence,
    startSec: issue.startSec,
    endSec: issue.endSec,
    lineNumber: issue.lineNumber,
    suggestedAction: issue.type === "broll_mismatch"
      ? "regenerate_ai_evidence_broll"
      : issue.type === "generic_visual"
        ? "swap_to_library_proof_asset"
        : "manual_review",
  };
}

function clampScore(score: number): number {
  return Math.max(0, Math.min(100, Math.round(score)));
}

function issueNote(issue: GrowthProductionQaIssue): string {
  const where = issue.startSec !== undefined
    ? ` at ${issue.startSec.toFixed(1)}s${issue.lineNumber !== undefined ? ` line ${issue.lineNumber}` : ""}`
    : "";
  return `Growth QA ${issue.type}${where}: ${issue.message.slice(0, 160)}`;
}

export function evaluateGrowthProductionQa(params: {
  companyId: CompanyId;
  renderQuality: "draft" | "final";
  variant: VariantLike;
  generatePayload?: GeneratePayloadLike;
  renderPayload?: RenderPayloadLike;
  twelveLabsGate: TwelveLabsGateReport | null;
}): GrowthProductionQaDecision {
  const issues: GrowthProductionQaIssue[] = [];
  const repairActions = new Set<string>();

  if (params.renderQuality !== "final") {
    return {
      status: "not_applicable",
      readyToPost: false,
      publishScore: 55,
      notes: ["Growth QA not applied: renderQuality is draft."],
      issues: [],
      repairActions: [],
    };
  }

  for (const message of growthNonAdGate(
    [params.variant.script, params.variant.caption ?? "", params.variant.dmTemplate ?? ""].join("\n"),
    params.companyId,
  )) {
    issues.push({
      type: "ad_pollution",
      severity: "high",
      message,
      suggestedAction: "remove_ad_language",
    });
    repairActions.add("remove_ad_language");
  }

  const gate = params.twelveLabsGate;
  if (!gate || gate.status !== "completed") {
    issues.push({
      type: "twelvelabs_not_completed",
      severity: "high",
      message: `TwelveLabs growth gate did not complete (${gate?.reason ?? gate?.status ?? "missing"}).`,
      suggestedAction: "manual_review",
    });
    repairActions.add("manual_review");
  } else {
    const relevantIssues = gate.issues.filter((issue) => !isGrowthIgnoredTwelveLabsIssue(issue));
    if (gate.decision === "fail") {
      issues.push({
        type: "twelvelabs_verdict",
        severity: "high",
        message: `TwelveLabs growth gate failed: ${gate.summary ?? "no summary"}`,
        suggestedAction: "manual_review",
      });
      repairActions.add("manual_review");
    } else if (gate.decision === "repair" || (gate.publishScore ?? 0) < 85) {
      issues.push({
        type: "twelvelabs_verdict",
        severity: gate.decision === "repair" ? "medium" : "low",
        message: `TwelveLabs growth gate needs review: decision=${gate.decision ?? "unknown"}, score=${gate.publishScore ?? "n/a"}.`,
        suggestedAction: "manual_review",
      });
    }
    for (const issue of relevantIssues) {
      const mapped = mapTwelveLabsIssue(issue);
      issues.push(mapped);
      if (mapped.suggestedAction !== "none") {
        repairActions.add(mapped.suggestedAction);
      }
    }
    if (gate.checks) {
      if (!gate.checks.hookClearIn2s) {
        issues.push({ type: "hook", severity: "medium", message: "TwelveLabs says the hook is not clear in the first 2 seconds.", suggestedAction: "rewrite_hook" });
        repairActions.add("rewrite_hook");
      }
      if (!gate.checks.scriptMatchesVisuals) {
        issues.push({ type: "visual_mismatch", severity: "medium", message: "TwelveLabs says script and overlay visuals do not match.", suggestedAction: "regenerate_ai_evidence_broll" });
        repairActions.add("regenerate_ai_evidence_broll");
      }
      if (!gate.checks.captionsReadable) {
        issues.push({ type: "caption", severity: "medium", message: "TwelveLabs says captions are not readable enough.", suggestedAction: "tighten_caption" });
        repairActions.add("tighten_caption");
      }
      if (!gate.checks.brandSafe) {
        issues.push({ type: "brand_safety", severity: "high", message: "TwelveLabs says the growth video is not brand-safe.", suggestedAction: "manual_review" });
        repairActions.add("manual_review");
      }
      if (!gate.checks.musicNotOverpowering) {
        issues.push({ type: "audio", severity: "medium", message: "TwelveLabs says music may overpower the narration.", suggestedAction: "manual_review" });
        repairActions.add("manual_review");
      }
      if (!gate.checks.looksPublishReady) {
        issues.push({ type: "manual_review", severity: "medium", message: "TwelveLabs says this does not look publish-ready.", suggestedAction: "manual_review" });
        repairActions.add("manual_review");
      }
    }
  }

  const visualBeats = params.generatePayload?.qualityReport?.visualBeats;
  if (visualBeats) {
    const meaningful = visualBeats.meaningfulVisualBeats ?? visualBeats.resolved;
    if (visualBeats.planned > 0 && meaningful < Math.min(3, visualBeats.planned)) {
      issues.push({
        type: "visual_coverage",
        severity: "medium",
        message: `Growth visuals are too thin: ${meaningful}/${visualBeats.planned} meaningful visual beats.`,
        suggestedAction: "regenerate_ai_evidence_broll",
      });
      repairActions.add("regenerate_ai_evidence_broll");
    }
    if ((visualBeats.genericCardCount ?? 0) > 1) {
      issues.push({
        type: "visual_mismatch",
        severity: "medium",
        message: `Growth video has ${visualBeats.genericCardCount} generic visual cards.`,
        suggestedAction: "swap_to_library_proof_asset",
      });
      repairActions.add("swap_to_library_proof_asset");
    }
    if ((visualBeats.maxVisualGapSeconds ?? visualBeats.brollDistribution?.maxGapSeconds ?? 0) > 10) {
      issues.push({
        type: "visual_coverage",
        severity: "medium",
        message: `Growth video has a long visual gap (${visualBeats.maxVisualGapSeconds ?? visualBeats.brollDistribution?.maxGapSeconds}s).`,
        suggestedAction: "regenerate_ai_evidence_broll",
      });
      repairActions.add("regenerate_ai_evidence_broll");
    }
  }

  const captionCoverage = params.generatePayload?.qualityReport?.captionCoverage;
  if (captionCoverage && (captionCoverage.coveragePercent < 99 || captionCoverage.emptyCaptionSegments > 0)) {
    issues.push({
      type: "caption",
      severity: "medium",
      message: `Caption coverage is incomplete: ${captionCoverage.coveragePercent}% coverage, ${captionCoverage.emptyCaptionSegments} empty segments.`,
      suggestedAction: "tighten_caption",
    });
    repairActions.add("tighten_caption");
  }

  for (const warning of params.renderPayload?.warnings ?? []) {
    issues.push({
      type: "render_warning",
      severity: "medium",
      message: warning.message,
      suggestedAction: "manual_review",
    });
    repairActions.add("manual_review");
  }

  const frameQa = params.renderPayload?.renderFrameQa;
  if (frameQa && frameQa.qaScore < 70) {
    issues.push({
      type: "render_warning",
      severity: "medium",
      message: `Render frame QA score is ${frameQa.qaScore}: ${frameQa.issues.slice(0, 2).join(" ")}`,
      suggestedAction: "manual_review",
    });
    repairActions.add("manual_review");
  }

  const uniqueIssues = issues.filter((issue, index, list) =>
    list.findIndex((other) =>
      other.type === issue.type &&
      other.severity === issue.severity &&
      other.message === issue.message
    ) === index,
  );
  const hasHigh = uniqueIssues.some((issue) => issue.severity === "high");
  const hasMedium = uniqueIssues.some((issue) => issue.severity === "medium");
  const status: GrowthProductionQaStatus = hasHigh
    ? "manual_review"
    : hasMedium
      ? "repair"
      : "pass";
  const gateScore = gate?.status === "completed" && typeof gate.publishScore === "number"
    ? gate.publishScore
    : 70;
  const publishScore = clampScore(
    gateScore -
    uniqueIssues.filter((issue) => issue.severity === "high").length * 20 -
    uniqueIssues.filter((issue) => issue.severity === "medium").length * 8 -
    uniqueIssues.filter((issue) => issue.severity === "low").length * 3,
  );
  const notes = [
    `Growth QA: ${status} (score ${publishScore}, ${uniqueIssues.length} issue${uniqueIssues.length === 1 ? "" : "s"})`,
    ...uniqueIssues.slice(0, 6).map(issueNote),
  ];
  return {
    status,
    readyToPost: status === "pass" && publishScore >= 85,
    publishScore,
    notes,
    issues: uniqueIssues,
    repairActions: Array.from(repairActions),
  };
}
