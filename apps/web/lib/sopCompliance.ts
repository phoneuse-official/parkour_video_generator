import "server-only";

import type { CompanyConfig } from "@/config/brand";
import { getBrandPlaybook } from "@/lib/brandPlaybooks";
import { isCallToActionText } from "@/lib/ctaText";
export { formatSopComplianceNotes } from "@/lib/sopComplianceNotes";
import type { VisualQualityRules } from "@/lib/brandPlaybooks";
import type { PlannedBroll, PlannedSegment, ScriptMode } from "@/lib/types";

export type SopSlotType =
  | "hook_graphic"
  | "proof_source"
  | "concept_visual"
  | "reaction_meme"
  | "product_bridge"
  | "cta_card"
  | "none";

type SopLineLabel =
  | "hook"
  | "reaction"
  | "proof"
  | "value"
  | "misconception"
  | "tension"
  | "pressure_scenario"
  | "product_bridge"
  | "product_mechanism"
  | "cta";

type ClaimType = "sourced" | "official" | "opinion" | "no_claim";

type SopIssue = {
  area: "script" | "broll";
  severity: "warning" | "error";
  message: string;
  lineNumber?: number;
};

type DistributionCategory =
  | "hook_graphic"
  | "proof_source"
  | "screen_recording_ui"
  | "concept_diagram"
  | "reaction_meme"
  | "product_cta";

type DistributionRange = {
  min_pct: number;
  max_pct: number;
};

type BrollDistributionGrade = "excellent" | "good" | "needs_work" | "poor";

type BrollDistributionScore = {
  score: number;
  grade: BrollDistributionGrade;
  scriptMode: ScriptMode;
  slotCount: number;
  counts: Record<string, number>;
  percentages: Record<string, number>;
  modeCounts: Record<string, number>;
  modePercentages: Record<string, number>;
  strengths: string[];
  weaknesses: string[];
  notes: string[];
};

export type SopComplianceReport = {
  status: "pass" | "needs_review" | "fail";
  issues: SopIssue[];
  script: {
    status: "pass" | "needs_review" | "fail";
    scriptMode: ScriptMode;
    productPlacementPct: number | null;
    firstProductLineNumber: number | null;
    ctaKeyword: string | null;
    lines: Array<{
      lineNumber: number;
      label: SopLineLabel;
      claimType: ClaimType;
      sourceRequired: boolean;
    }>;
  };
  broll: {
    status: "pass" | "needs_review" | "fail";
    distribution: BrollDistributionScore;
    slots: Array<{
      lineNumber: number;
      sopSlotType: SopSlotType;
      visualType: PlannedBroll["visualType"];
      sourceRequired: boolean;
      generatedProofRisk: boolean;
      productAssetRisk: boolean;
      reuseReason?: PlannedBroll["reuseReason"];
    }>;
  };
};

function companyPattern(company: CompanyConfig): RegExp {
  const aliases = [company.name, ...company.mentionAliases]
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .filter((value) => value.toLowerCase() !== "levels")
    .filter(Boolean);
  return new RegExp(`\\b(?:${aliases.join("|")})\\b`, "i");
}

function hasCompanyMention(text: string, company: CompanyConfig): boolean {
  return companyPattern(company).test(text);
}

function hasConcretePainSignal(text: string): boolean {
  const explicitCause = /\b(?:problem|issue|confusion)\s+(?:(?:is(?!\s+(?:fixed|resolved|solved|closed|gone|over)\b))|makes?|made|causes?|caused|creates?|created|leads?|led|pushes?|pushed|turns?|turned|leaves?|left|means?|meant|starts?|started|begins?|began)\b/i;
  const explicitProblemStatement = /\b(?:(?:that|this|it)\s+(?:is|becomes?)|(?:that|this|it)['’]s)\s+(?:(?:the|my|your|our)\s+)?(?:problem|issue|trap)\b/i;
  const worseningHumanState = /\b(?:confusion|pressure|uncertainty)\s+(?:takes?\s+over|builds?|grows?|worsens?|sets?\s+in)\b/i;
  const intrinsicDownside = /\b(?:(?:cannot|can't|could\s+not|couldn't)\s+(?:answer|choose|compare|decide|determine|explain|find|follow|identify|remember|separate|tell|trace|verify)|unable\s+to\s+(?:answer|choose|compare|decide|determine|explain|find|follow|identify|remember|separate|tell|trace|verify)|unsure|uncertain|confused|contradicts?|disagree(?:s|d|ing)?|(?:do|does|did)\s+not\s+match|don['’]t\s+match|doesn['’]t\s+match|didn['’]t\s+match|nothing\s+to\s+compare|no\s+(?:link|source|context|wording|notes?|reasoning))\b/i;
  const damagedResearchContext = /\b(?:(?:mangles?|mangled|flattens?|flattened|blurs?|blurred|drops?|dropped|skips?|skipped|loses?|lost|lacks?|missing)\s+(?:(?:the|a|an|that|this|your|my|its|our|their)\s+)?(?:original\s+post|post\s+link|meaning|tone|wording|context|link|source|qualifier|sentence|details?|claims?|notes?)|(?:original\s+post|post\s+link|meaning|tone|wording|context|link|source|qualifier|sentence|details?|claims?|notes?)\s+(?:(?:is|are|was|were|gets?|got|stays?|stayed|became|becomes?)\s+)?(?:missing|lost|mangled|flattened|blurs?|blurred))\b/i;
  const firstPersonFailure = /\b(?:I|we)\s+(?:blanked|froze|panicked|rambled|stalled|lost|missed)\b/i;
  return explicitCause.test(text) || explicitProblemStatement.test(text) || worseningHumanState.test(text) || intrinsicDownside.test(text) || damagedResearchContext.test(text) || firstPersonFailure.test(text);
}

function hasTensionSignal(text: string): boolean {
  return hasConcretePainSignal(text) ||
    /\b(but|rushed (?:choice|decision)|tension|danger|trap|still|not enough|without proof|without data|without context|late|noisy|noise|live|pressure|freeze|blank|panic|watched|timer|silent|off-script|range|lowball|underpaid|negotiat)\b/i.test(text);
}

function hasDapitalTensionSignal(text: string): boolean {
  return /\b(alpha|arbitrage|late|last to know|miss(?:ed|ing)?\s+(?:(?:the|a|an|that|this|your|my)\s+)?(?:source|link|context|wording|qualifier|sentence|claim|signal|trade|market move)|locked out|signal|same signal|copy[- ]?trade|copy trading|fake guru|gurus?|creator(?:s)?|pimped|private markets?|venture|vc|backing|zero experience|feed|chain|trade|trading|wallet|market|stock|stocks|shares|trillionaire|sell[- ]?off|status|brag|be late|for real|screenshots?|cherry[- ]?picked|selective posting|delete the l'?s|survivorship bias|bleeding money|tilting|fat[- ]?fingering|blow up|blows up|ngmi)\b/i.test(text);
}

function hasBrandTensionSignal(text: string, company: CompanyConfig): boolean {
  return hasTensionSignal(text) || (company.id === "dapital" && hasDapitalTensionSignal(text));
}

function hasProofSignal(text: string): boolean {
  return /\b(github|repo|source|article|reports?|stud(?:y|ies)|data|salary|compensation|salary\s+chart|salary\s+table|job board|website|site|course|news|google|openai|meta|microsoft|levels\.fyi|linkedin|recruiter)\b/i.test(text) ||
    /\b\d+(?:\.\d+)?\s*(?:%|percent|k|m|million|billion|x|jobs|roles|offers|dollars|usd)?\b/i.test(text);
}

function hasPressureSignal(text: string): boolean {
  return /\b(freeze|blank|panic|live|call|interview|meeting|screen|timer|watched|silent|rambling|pressure)\b/i.test(text);
}

function hasReactionSignal(text: string): boolean {
  return /\b(wait|bro|wonderful|great|so basically|that is when|insane|wild|what|dude|how quaint|precisely)\b/i.test(text);
}

function allowedCtaKeywords(company: CompanyConfig): string[] {
  const playbook = getBrandPlaybook(company);
  return [
    ...(playbook?.cta_library.comment_keywords.map((item) => item.keyword.toUpperCase()) ?? []),
    ...(playbook?.cta_library.discount_codes.map((item) => item.code.toUpperCase()) ?? []),
  ];
}

/** Identify an audience action, not a line that merely discusses a link or
 * checklist. Keeping this shared prevents the SOP report and B-roll repair
 * pass from assigning contradictory labels to the same spoken line. */
export function isSopCtaLine(text: string, company?: CompanyConfig): boolean {
  return isCallToActionText(text, company ? allowedCtaKeywords(company) : []);
}

function extractCtaKeyword(text: string, company: CompanyConfig): string | null {
  const upper = text.toUpperCase();
  const commentMatch = /\bCOMMENT\s+([A-Z0-9]{2,16})\b/i.exec(text);
  if (commentMatch?.[1]) {
    return commentMatch[1].toUpperCase();
  }
  for (const keyword of allowedCtaKeywords(company)) {
    if (new RegExp(`\\b${keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(upper)) {
      return keyword;
    }
  }
  return null;
}

export function inferScriptLineLabel(
  segment: Pick<PlannedSegment, "text" | "speaker">,
  index: number,
  totalLines: number,
  company: CompanyConfig,
): SopLineLabel {
  const text = segment.text;
  if (isSopCtaLine(text, company)) return "cta";
  if (hasCompanyMention(text, company)) {
    return index >= Math.max(0, Math.floor(totalLines * 0.55))
      ? "product_bridge"
      : "product_mechanism";
  }
  if (index === 0) return "hook";
  if (hasBrandTensionSignal(text, company)) return "tension";
  if (hasProofSignal(text)) return "proof";
  if (hasPressureSignal(text)) return "pressure_scenario";
  if (/\b(not just|not the same|instead|misconception|mistake|trap)\b/i.test(text)) {
    return "misconception";
  }
  if (segment.speaker.toLowerCase().includes("peter") || hasReactionSignal(text)) {
    return "reaction";
  }
  return "value";
}

function inferClaimType(label: SopLineLabel, text: string, company: CompanyConfig): ClaimType {
  if (label === "cta" || label === "reaction" || label === "pressure_scenario" || label === "tension") {
    return "no_claim";
  }
  if (hasCompanyMention(text, company)) return "official";
  if (hasProofSignal(text)) return "sourced";
  return "opinion";
}

function sourceRequiredFor(label: SopLineLabel, claimType: ClaimType): boolean {
  return label === "proof" || claimType === "sourced";
}

export function inferScriptMode(
  plannedSegments: Array<Pick<PlannedSegment, "text">>,
): ScriptMode {
  const text = plannedSegments.map((segment) => segment.text).join(" ").toLowerCase();
  if (/\b(stop paying|ditch|free|open[- ]source|no limits|alternative|repo|github|tool|website|site|resource)\b/i.test(text)) {
    return "tool_or_resource";
  }
  if (/\b(how does|what is|how do|server|database|docker|sync|system|algorithm|architecture|protocol|latency|cache|queue|load balanc)\b/i.test(text)) {
    return "technical_explainer";
  }
  if (/\b(settings|go to|turn off|toggle|fix|wifi|wi-fi|windows|ps5|router|internet|ping|download speed|cpu|gpu|laptop|step|menu)\b/i.test(text)) {
    return "fix_tutorial";
  }
  return "soft_ad_short";
}

function productPlacementRule(
  company: CompanyConfig,
  scriptMode: ScriptMode,
): { min: number; max: number } | null {
  const playbook = getBrandPlaybook(company);
  if (!playbook) return null;
  return playbook.script_rules.script_modes[scriptMode]?.product_placement_pct ??
    playbook.script_rules.product_placement_pct ??
    null;
}

function planText(plan: Pick<PlannedBroll, "visualType" | "generationPrompt" | "searchQuery" | "reactionQuery" | "visualReason">): string {
  return `${plan.visualType} ${plan.searchQuery} ${plan.reactionQuery} ${plan.generationPrompt} ${plan.visualReason}`;
}

function isMemeReactionContext(label: SopLineLabel, text: string): boolean {
  return label === "reaction" ||
    label === "tension" ||
    label === "pressure_scenario" ||
    hasReactionSignal(text) ||
    hasPressureSignal(text);
}

function bannedMemePattern(family: string): RegExp | null {
  const normalized = family.toLowerCase();
  if (normalized.includes("animal")) return /\b(animal|mouse|rat|cat|dog|hamster|pet)\b/i;
  if (normalized.includes("anime")) return /\b(anime|manga|naruto|goku|jojo)\b/i;
  if (normalized.includes("streamer")) return /\b(streamer|twitch|livestream|streaming|gamer)\b/i;
  if (normalized.includes("podcast")) return /\b(podcast|microphone|guest interview clip)\b/i;
  if (normalized.includes("random")) return /\b(random|unrelated|viral clip|reaction clip)\b/i;
  if (normalized.includes("proof")) return /\bproof meme|meme as proof\b/i;
  return null;
}

function isProofVisualType(visualType: PlannedBroll["visualType"]): boolean {
  return visualType === "screenshot" ||
    visualType === "source_receipt" ||
    visualType === "proof" ||
    visualType === "chart" ||
    visualType === "data_card" ||
    visualType === "proof_card" ||
    visualType === "data_visual" ||
    visualType === "company_visual" ||
    visualType === "playbook_visual";
}

function isProductBridgeVisualType(visualType: PlannedBroll["visualType"]): boolean {
  return visualType === "company_visual" ||
    visualType === "screenshot" ||
    visualType === "playbook_visual" ||
    visualType === "source_receipt";
}

function modeDistributionCategories(slot: {
  sopSlotType: SopSlotType;
  visualType: PlannedBroll["visualType"];
}): DistributionCategory[] {
  const categories: DistributionCategory[] = [];
  if (slot.sopSlotType === "hook_graphic") categories.push("hook_graphic");
  if (slot.sopSlotType === "proof_source") categories.push("proof_source");
  if (slot.sopSlotType === "concept_visual") categories.push("concept_diagram");
  if (slot.sopSlotType === "reaction_meme") categories.push("reaction_meme");
  if (slot.sopSlotType === "product_bridge" || slot.sopSlotType === "cta_card") categories.push("product_cta");
  if (slot.visualType === "screenshot" || slot.visualType === "source_receipt" || slot.visualType === "playbook_visual") {
    categories.push("screen_recording_ui");
  }
  return [...new Set(categories)];
}

function brollReuseKey(plan: PlannedBroll): string {
  return [
    plan.visualType,
    plan.sopSlotType ?? "",
    plan.searchQuery.trim().toLowerCase(),
    plan.reactionQuery.trim().toLowerCase(),
    plan.generationPrompt.trim().toLowerCase(),
  ].join("|");
}

export function inferBrollSopSlotType(params: {
  plan: Pick<PlannedBroll, "visualType" | "generationPrompt" | "searchQuery" | "reactionQuery">;
  segmentText: string;
  lineIndex: number;
  totalLines: number;
  company: CompanyConfig;
}): SopSlotType {
  const text = params.segmentText;
  if (params.plan.visualType === "none") return "none";
  if (isSopCtaLine(text, params.company)) return "cta_card";
  if (hasCompanyMention(text, params.company)) return "product_bridge";
  if (params.lineIndex === 0) return "hook_graphic";
  if (params.plan.visualType === "reaction_meme" || params.plan.visualType === "reaction") {
    return "reaction_meme";
  }
  if (params.plan.visualType === "generated" && hasTensionSignal(text) && !hasProofSignal(`${text} ${params.plan.searchQuery}`)) {
    return "concept_visual";
  }
  if (
    params.plan.visualType === "source_receipt" ||
    params.plan.visualType === "proof" ||
    params.plan.visualType === "screenshot" ||
    params.plan.visualType === "chart" ||
    params.plan.visualType === "data_card" ||
    params.plan.visualType === "proof_card" ||
    hasProofSignal(`${text} ${params.plan.searchQuery}`)
  ) {
    return "proof_source";
  }
  return "concept_visual";
}

function statusFromIssues(issues: SopIssue[]): "pass" | "needs_review" | "fail" {
  if (issues.some((issue) => issue.severity === "error")) return "fail";
  if (issues.length > 0) return "needs_review";
  return "pass";
}

function pct(count: number, total: number): number {
  return total > 0 ? Math.round((count / total) * 100) : 0;
}

function pctMap(counts: Record<string, number>, total: number): Record<string, number> {
  return Object.fromEntries(
    Object.entries(counts).map(([key, count]) => [key, pct(count, total)]),
  );
}

function expectedCountRange(range: DistributionRange, total: number): { min: number; max: number } {
  return {
    min: Math.floor((range.min_pct / 100) * total),
    max: Math.ceil((range.max_pct / 100) * total),
  };
}

function distributionGrade(score: number): BrollDistributionGrade {
  if (score >= 90) return "excellent";
  if (score >= 75) return "good";
  if (score >= 60) return "needs_work";
  return "poor";
}

function buildBrollDistributionScore(params: {
  slots: SopComplianceReport["broll"]["slots"];
  scriptMode: ScriptMode;
  qualityRules: VisualQualityRules | undefined;
}): BrollDistributionScore {
  const { slots, scriptMode, qualityRules } = params;
  const slotCount = slots.length;
  const counts = slots.reduce<Record<string, number>>((acc, slot) => {
    acc[slot.sopSlotType] = (acc[slot.sopSlotType] ?? 0) + 1;
    return acc;
  }, {});
  const modeCounts = slots.reduce<Record<string, number>>((acc, slot) => {
    for (const category of modeDistributionCategories(slot)) {
      acc[category] = (acc[category] ?? 0) + 1;
    }
    return acc;
  }, {});
  const percentages = pctMap(counts, slotCount);
  const modePercentages = pctMap(modeCounts, slotCount);
  const strengths: string[] = [];
  const weaknesses: string[] = [];
  const notes: string[] = [];
  let penalty = 0;

  if (!qualityRules) {
    return {
      score: 100,
      grade: "excellent",
      scriptMode,
      slotCount,
      counts,
      percentages,
      modeCounts,
      modePercentages,
      strengths: ["No brand distribution rules configured."],
      weaknesses,
      notes,
    };
  }

  if (slotCount === 0) {
    return {
      score: 0,
      grade: "poor",
      scriptMode,
      slotCount,
      counts,
      percentages,
      modeCounts,
      modePercentages,
      strengths,
      weaknesses: ["No B-roll slots were planned."],
      notes: ["Distribution score is observe-only and does not change SOP pass/fail status."],
    };
  }

  if (slotCount < 8) {
    notes.push("Distribution ranges are not enforced for scripts under 8 planned B-roll slots.");
  }

  const addAssessment = (params: {
    label: string;
    count: number;
    total: number;
    range: DistributionRange;
    weight: number;
    prefix?: string;
    scoreWhenShort?: boolean;
  }) => {
    if (params.total <= 0) return;
    if (params.total < 8 && params.scoreWhenShort !== true) return;
    const expected = expectedCountRange(params.range, params.total);
    const actualPct = pct(params.count, params.total);
    if (params.count < expected.min) {
      const missing = expected.min - params.count;
      penalty += missing * params.weight;
      weaknesses.push(
        `${params.prefix ?? "B-roll"} ${params.label} is low: ${params.count}/${params.total} (${actualPct}%), target ${expected.min}-${expected.max} slots.`,
      );
    } else if (params.count > expected.max) {
      const excess = params.count - expected.max;
      penalty += excess * params.weight;
      weaknesses.push(
        `${params.prefix ?? "B-roll"} ${params.label} is high: ${params.count}/${params.total} (${actualPct}%), target ${expected.min}-${expected.max} slots.`,
      );
    } else {
      strengths.push(
        `${params.prefix ?? "B-roll"} ${params.label} is within range: ${params.count}/${params.total} (${actualPct}%).`,
      );
    }
  };

  const memeCount = counts.reaction_meme ?? 0;
  const memeCap = qualityRules.meme_rules.max_slots_default;
  if (slotCount >= 8 && memeCount > memeCap) {
    const excess = memeCount - memeCap;
    penalty += excess * 8;
    weaknesses.push(`Reaction meme count is high: ${memeCount}/${slotCount}, default cap ${memeCap}.`);
  } else if (slotCount >= 8) {
    strengths.push(`Reaction meme count stays within cap: ${memeCount}/${slotCount}.`);
  }

  for (const [slotType, range] of Object.entries(qualityRules.recommended_slot_distribution)) {
    addAssessment({
      label: slotType,
      count: counts[slotType] ?? 0,
      total: slotCount,
      range,
      weight: 5,
    });
  }

  const modeDistribution = qualityRules.mode_slot_distribution?.[scriptMode];
  if (modeDistribution) {
    for (const [category, range] of Object.entries(modeDistribution)) {
      addAssessment({
        label: category,
        count: modeCounts[category] ?? 0,
        total: slotCount,
        range,
        weight: 3,
        prefix: `B-roll ${scriptMode}`,
      });
    }
  }

  if ((counts.proof_source ?? 0) > 0) {
    strengths.push("At least one proof/source slot is present.");
  } else if (slotCount >= 8) {
    penalty += 8;
    weaknesses.push("No proof/source slot is present in an 8+ slot plan.");
  }

  if ((counts.product_bridge ?? 0) > 0) {
    strengths.push("Product bridge slot is present.");
  } else if (slotCount >= 8) {
    penalty += 5;
    weaknesses.push("No product bridge slot is present in an 8+ slot plan.");
  }

  if ((counts.cta_card ?? 0) > 0) {
    strengths.push("CTA visual slot is present.");
  } else if (slotCount >= 8) {
    penalty += 4;
    weaknesses.push("No CTA visual slot is present in an 8+ slot plan.");
  }

  notes.push("Distribution score is observe-only and does not change SOP pass/fail status.");

  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  return {
    score,
    grade: distributionGrade(score),
    scriptMode,
    slotCount,
    counts,
    percentages,
    modeCounts,
    modePercentages,
    strengths: [...new Set(strengths)].slice(0, 8),
    weaknesses: [...new Set(weaknesses)].slice(0, 12),
    notes,
  };
}

export function buildSopComplianceReport(params: {
  plannedSegments: PlannedSegment[];
  company: CompanyConfig;
  scriptMode?: ScriptMode;
}): SopComplianceReport {
  const { plannedSegments, company } = params;
  const playbook = getBrandPlaybook(company);
  const scriptMode =
    params.scriptMode ??
    plannedSegments.find((segment) => segment.scriptMode)?.scriptMode ??
    inferScriptMode(plannedSegments);
  const scriptIssues: SopIssue[] = [];
  const brollIssues: SopIssue[] = [];
  const firstProductIndex = plannedSegments.findIndex((segment) =>
    hasCompanyMention(segment.text, company),
  );
  const firstProductLine = firstProductIndex >= 0 ? plannedSegments[firstProductIndex] : null;
  const productPlacementPct =
    firstProductIndex >= 0 && plannedSegments.length > 0
      ? Math.round((firstProductIndex / plannedSegments.length) * 100)
      : null;

  const scriptLines = plannedSegments.map((segment, index) => {
    const label = inferScriptLineLabel(segment, index, plannedSegments.length, company);
    const claimType = inferClaimType(label, segment.text, company);
    return {
      lineNumber: segment.lineNumber,
      label,
      claimType,
      sourceRequired: sourceRequiredFor(label, claimType),
    };
  });

  const labelledTensionIndex = scriptLines.findIndex((line) => line.label === "tension");
  // Line 1 remains a hook for editing/visual purposes, but a concrete pain
  // hook can still establish the unresolved problem before a late product
  // bridge. Requiring a second mechanically labelled tension line caused
  // coherent twelve-turn scripts to invent redundant props and explanations.
  const firstTensionIndex = plannedSegments[0] && hasConcretePainSignal(plannedSegments[0].text)
    ? 0
    : labelledTensionIndex;
  const firstHook = scriptLines[0];
  // Validate the actual closer. Earlier value lines may contain words such as
  // "download" and look CTA-like, but they must not hide an invalid final
  // `Comment KEYWORD` / discount-code line.
  let ctaLine: PlannedSegment | undefined;
  for (let index = plannedSegments.length - 1; index >= 0; index -= 1) {
    if (scriptLines[index]?.label === "cta") {
      ctaLine = plannedSegments[index];
      break;
    }
  }
  const ctaKeyword = ctaLine ? extractCtaKeyword(ctaLine.text, company) : null;
  const placement = productPlacementRule(company, scriptMode);

  if (firstHook && hasCompanyMention(plannedSegments[0]?.text ?? "", company)) {
    scriptIssues.push({
      area: "script",
      severity: "error",
      lineNumber: plannedSegments[0]?.lineNumber,
      message: "Hook appears to be product-first.",
    });
  }
  if (firstProductIndex >= 0 && (firstTensionIndex < 0 || firstTensionIndex > firstProductIndex)) {
    const clearlyEarlyProduct =
      productPlacementPct !== null &&
      (!placement || productPlacementPct < Math.max(0, placement.min - 10));
    scriptIssues.push({
      area: "script",
      severity: clearlyEarlyProduct ? "error" : "warning",
      lineNumber: firstProductLine?.lineNumber,
      message: "Product appears before an inferred tension line.",
    });
  }
  if (
    placement &&
    productPlacementPct !== null &&
    (productPlacementPct < placement.min || productPlacementPct > placement.max)
  ) {
    scriptIssues.push({
      area: "script",
      severity: "warning",
      lineNumber: firstProductLine?.lineNumber,
      message: `Product placement is ${productPlacementPct}%, outside ${placement.min}-${placement.max}%.`,
    });
  }
  if (ctaLine && ctaKeyword && playbook && !allowedCtaKeywords(company).includes(ctaKeyword)) {
    scriptIssues.push({
      area: "script",
      severity: "error",
      lineNumber: ctaLine.lineNumber,
      message: `CTA keyword ${ctaKeyword} is not in the brand playbook.`,
    });
  } else if (ctaLine && !ctaKeyword) {
    scriptIssues.push({
      area: "script",
      severity: "warning",
      lineNumber: ctaLine.lineNumber,
      message: "CTA line has no recognized playbook keyword.",
    });
  }

  const brollSlots = plannedSegments.flatMap((segment, lineIndex) => {
    const plans = segment.brollPlans?.length ? segment.brollPlans : segment.brollPlan ? [segment.brollPlan] : [];
    return plans.map((plan) => {
      const lineLabel = scriptLines[lineIndex]?.label ?? "value";
      const sopSlotType = plan.sopSlotType ?? inferBrollSopSlotType({
        plan,
        segmentText: segment.text,
        lineIndex,
        totalLines: plannedSegments.length,
        company,
      });
      const generatedProofRisk = sopSlotType === "proof_source" && plan.visualType === "generated";
      const productAssetRisk =
        sopSlotType === "product_bridge" &&
        (plan.visualType === "generated" || plan.generationPrompt.trim().length > 0);
      const visualText = planText(plan);
      if (generatedProofRisk) {
        brollIssues.push({
          area: "broll",
          severity: "error",
          lineNumber: segment.lineNumber,
          message: "Proof/source slot uses generated visual.",
        });
      }
      if (sopSlotType === "proof_source" && !isProofVisualType(plan.visualType)) {
        brollIssues.push({
          area: "broll",
          severity: "error",
          lineNumber: segment.lineNumber,
          message: "Proof/source slot uses a non-proof visual type.",
        });
      }
      if (productAssetRisk) {
        brollIssues.push({
          area: "broll",
          severity: "error",
          lineNumber: segment.lineNumber,
          message: "Product bridge slot appears to use generated product visual.",
        });
      }
      if (sopSlotType === "product_bridge" && !isProductBridgeVisualType(plan.visualType)) {
        brollIssues.push({
          area: "broll",
          severity: "warning",
          lineNumber: segment.lineNumber,
          message: "Product bridge should use brand asset, homepage, product UI, or screen recording.",
        });
      }
      if (
        sopSlotType === "reaction_meme" &&
        playbook?.visual_quality_rules.meme_rules.require_reaction_context &&
        !isMemeReactionContext(lineLabel, segment.text)
      ) {
        brollIssues.push({
          area: "broll",
          severity: "warning",
          lineNumber: segment.lineNumber,
          message: "Reaction meme appears on a non-reaction line.",
        });
      }
      if (sopSlotType === "reaction_meme" && playbook?.visual_quality_rules.meme_rules.banned_families.length) {
        const matchedFamily = playbook.visual_quality_rules.meme_rules.banned_families.find((family) => {
          const pattern = bannedMemePattern(family);
          return pattern ? pattern.test(visualText) : false;
        });
        if (matchedFamily) {
          brollIssues.push({
            area: "broll",
            severity: "error",
            lineNumber: segment.lineNumber,
            message: `Reaction meme uses banned visual family: ${matchedFamily}.`,
          });
        }
      }
      if (
        sopSlotType === "cta_card" &&
        plan.visualType === "reaction_meme" &&
        playbook?.visual_quality_rules.cta_visual_rules.prefer_branded_card
      ) {
        brollIssues.push({
          area: "broll",
          severity: "warning",
          lineNumber: segment.lineNumber,
          message: "CTA slot should use branded CTA card, comment visual, or approved local asset instead of a reaction meme.",
        });
      }
      return {
        lineNumber: segment.lineNumber,
        sopSlotType,
        visualType: plan.visualType,
        sourceRequired: sopSlotType === "proof_source",
        generatedProofRisk,
        productAssetRisk,
        reuseReason: plan.reuseReason ?? "none",
      };
    });
  });

  const qualityRules = playbook?.visual_quality_rules;

  if (qualityRules?.broll_reuse_rules.require_reuse_reason) {
    const seen = new Map<string, { lineNumber: number; reuseReason: string }>();
    for (const segment of plannedSegments) {
      const plans = segment.brollPlans?.length ? segment.brollPlans : segment.brollPlan ? [segment.brollPlan] : [];
      for (const plan of plans) {
        if (plan.visualType === "none") continue;
        const key = brollReuseKey(plan);
        const previous = seen.get(key);
        const reuseReason = plan.reuseReason ?? "none";
        if (previous && reuseReason === "none") {
          brollIssues.push({
            area: "broll",
            severity: "warning",
            lineNumber: segment.lineNumber,
            message: `B-roll visual appears reused from line ${previous.lineNumber} without a valid reuseReason.`,
          });
        }
        seen.set(key, { lineNumber: segment.lineNumber, reuseReason });
      }
    }
  }

  const scriptStatus = statusFromIssues(scriptIssues);
  const brollStatus = statusFromIssues(brollIssues);
  const issues = [...scriptIssues, ...brollIssues];
  const distribution = buildBrollDistributionScore({
    slots: brollSlots,
    scriptMode,
    qualityRules,
  });

  return {
    status: statusFromIssues(issues),
    issues,
    script: {
      status: scriptStatus,
      scriptMode,
      productPlacementPct,
      firstProductLineNumber: firstProductLine?.lineNumber ?? null,
      ctaKeyword,
      lines: scriptLines,
    },
    broll: {
      status: brollStatus,
      distribution,
      slots: brollSlots,
    },
  };
}
