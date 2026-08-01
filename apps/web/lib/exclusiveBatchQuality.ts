import "server-only";

import { parseScript } from "@/lib/parseScript";
import { resolveCompanyConfig } from "@/lib/playbookCompanyConfig";
import { buildSopComplianceReport } from "@/lib/sopCompliance";
import type { FrameBroll, MainCompositionInputProps, PlannedSegment } from "@/lib/types";

export type ExclusiveScriptQualityReport = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  lineCount: number;
  wordCount: number;
  productPlacementPct: number | null;
};

const PROMPT_LEAK = /\b(?:cta slot|hook direction|placement tier|source material standards|b[- ]?roll slot|screenshottable|prompt|system message|as an ai)\b/i;
// Certainty vocabulary alone is not the promise. "you will double your money",
// "you print money every single time", "walked away richer, with no
// exceptions" and "pays for itself in a week, every week, without fail" contain
// none of the words below, so the second half detects promise SEMANTICS:
// second-person/impersonal future gain, and a universal-frequency framing
// attached to a gain. Company-independent — this is a floor, not a knob.
const UNSAFE_ABSOLUTE_CLAIM = /\b(?:guaranteed (?:profit|returns|results|income|job|offer)|risk[- ]free|100% (?:win|success|accurate)|cannot lose|can't lose)\b/i;
const RETURN_PROMISE = /\b(?:you|we|they|anyone|everyone|people|users?|traders?|viewers?|candidates?|students?|clients?)\s*(?:['’]ll|will|would|are going to|is going to|gonna|always|automatically|end up)\b[^\n.!?]{0,30}?\b(?:doubl(?:e|ing)|tripl(?:e|ing)|quadruple|10 ?x|multiply|earn|make|makes|making|profit|win|land|score|bank|pocket|clear|print|cash out|get paid|get rich|come out ahead|walk away|ace|nail)\b|\b(?:doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|10 ?x|multiply|grow)\s+(?:your|their|his|her|its|the)\s+(?:money|cash|account|portfolio|bag|returns?|income|salary|offers?|profits?)\b|\bprints? money\b|\bprinting money\b|\bmoney printer\b|\bfree money\b|\bpays? for (?:it|him|her|them)self\b|\bwalk(?:s|ed|ing)? away (?:richer|rich|paid|up|with (?:more|cash|money|a bag|the bag))\b|\bmakes? (?:you|me|us|them|him|her|people|anyone|everyone) (?:money|rich|richer|paid|profitable|bank|a profit|profits?|returns?)\b/i;
const UNIVERSAL_FREQUENCY = /\b(?:every (?:single )?(?:time|week|month|day|year|trade|call|interview|round|session|attempt|filing)|each (?:and every )?time|with(?: absolutely)? no exceptions?|no exceptions?|without fail|never fails?|100 ?(?:%|percent) of the time|all the time|like clockwork)\b/i;
const UNIVERSAL_FREQUENCY_GAIN = /\b(?:money|cash|profits?|profitable|returns?|gains?|income|revenue|payday|paydays|rich|richer|paid|pays?|win(?:s|ning)?|won|ace[sd]?|nail(?:s|ed)?|land(?:s|ed)?|offers?|raises?|hired|doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|print(?:s|ing)?|works?|worked|bag(?:s)?|green)\b/i;

function hasUnsafeAbsoluteClaim(script: string): boolean {
  if (UNSAFE_ABSOLUTE_CLAIM.test(script) || RETURN_PROMISE.test(script)) return true;
  return script.split(/\n|(?<=[.!?])\s+/u).some((sentence) =>
    UNIVERSAL_FREQUENCY.test(sentence) && UNIVERSAL_FREQUENCY_GAIN.test(sentence)
  );
}
const SOFT_HOOK = /^(?:sometimes\b|i wish\b|you ever\b|did you know\b|have you ever\b|so,?\s|okay,?\s)/i;
const LAZY_REVEAL = /\b(?:what(?:'s| is) (?:that|dapital|cluely)|never heard of (?:dapital|cluely)|what does (?:dapital|cluely) do)\b/i;

function unsupportedSourceClaim(companyId: string, script: string): string | null {
  // Dapital may use an exact price or percentage as fictional market gossip.
  // Exact personal/product performance still requires authority. Other
  // companies retain the broad metric gate.
  const exactMetric = companyId === "dapital"
    ? /(?:\b(?:Dapital|app|product|tool|service)\b[^\n.!?]{0,45}\$\s*\d|\$\s*\d[^\n.!?]{0,30}\b(?:profit|returns?|gains?|income|revenue|earnings?|pnl|loss(?:es)?)\b|\b(?:profit|returns?|gains?|income|revenue|earnings?|pnl|loss(?:es)?|win rate|accuracy|leverage)\b[^\n.!?]{0,45}\b(?:\$\s*)?\d+(?:\.\d+)?\s*(?:%|percent|x\b|dollars?)?)/i
    : /(?:\$\s*\d|\b\d+(?:\.\d+)?\s*(?:%|x\b)|\b(?:revenue|salary|earnings?|followers?|win rate|accuracy|returns?|pnl|leverage)\b[^\n.!?]{0,45}\b\d)/i;
  if (exactMetric.test(script)) {
    return "Script contains an exact metric or performance claim without a per-script source receipt.";
  }
  if (
    companyId === "dapital" &&
    /\b(?:SpaceX|Neuralink|Anduril)\b[^\n.!?]{0,60}\b(?:access|buy|trade|invest|allocation|available)\b|\b(?:access|buy|trade|invest|allocation|available)\b[^\n.!?]{0,60}\b(?:SpaceX|Neuralink|Anduril)\b/i.test(script)
  ) {
    return "Dapital private-market access claims require a per-script source receipt.";
  }
  if (
    companyId === "cluely" &&
    /\b(?:Google|Meta|Amazon|Microsoft|Apple|OpenAI)\b[^\n.!?]{0,70}\b(?:policy|allows?|bans?|requires?|records?|detects?)\b/i.test(script)
  ) {
    return "Named-company policy claims require a per-script source receipt.";
  }
  return null;
}

function normalizedWords(script: string): string[] {
  return script.match(/[A-Za-z0-9']+/g) ?? [];
}

export function exclusiveScriptFingerprint(script: string): string {
  return script
    .toLowerCase()
    .replace(/^(?:peter|stewie):/gm, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type ExclusiveBatchScriptValidationOptions = {
  /** Topic-card L3 only: exact external facts are backed by screenshot-grade
   * receipts and receive their own deterministic fact/visual checks. */
  allowReceiptedExternalFacts?: boolean;
  /** integration_style=none editorial script: brand and CTA are deliberately
   * absent; all factual and safety checks still run. */
  contentOnly?: boolean;
};

export function validateExclusiveBatchScript(
  companyId: string,
  script: string,
  options: ExclusiveBatchScriptValidationOptions = {},
): ExclusiveScriptQualityReport {
  const company = resolveCompanyConfig(companyId as never);
  if (!company) {
    return { ok: false, errors: [`Unknown company ${companyId}.`], warnings: [], lineCount: 0, wordCount: 0, productPlacementPct: null };
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  let parsed;
  try {
    parsed = parseScript(script);
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : String(error)],
      warnings,
      lineCount: 0,
      wordCount: normalizedWords(script).length,
      productPlacementPct: null,
    };
  }
  if (parsed.length < 8 || parsed.length > 20) errors.push(`Dialogue has ${parsed.length} lines; expected 8-20.`);
  if (parsed.some((segment) => segment.manualSpeaker !== "peter" && segment.manualSpeaker !== "stewie")) {
    errors.push("Every dialogue line must explicitly start with Peter: or Stewie:.");
  }
  const wordCount = normalizedWords(script).length;
  if (wordCount < 100 || wordCount > 230) errors.push(`Script has ${wordCount} words; expected 100-230.`);
  if (PROMPT_LEAK.test(script)) errors.push("Script contains production/prompt instructions in spoken dialogue.");
  if (hasUnsafeAbsoluteClaim(script)) errors.push("Script contains an unsafe or unsupported absolute claim.");
  if (LAZY_REVEAL.test(script)) errors.push("Script uses a lazy 'what is that?' product reveal instead of a natural bridge.");
  if (parsed[0] && SOFT_HOOK.test(parsed[0].text.trim())) {
    errors.push("Opening hook is a soft warm-up instead of a concrete scroll-stopper.");
  }
  if (parsed.some((segment, index) => index > 0 && segment.manualSpeaker === parsed[index - 1]?.manualSpeaker)) {
    errors.push("Peter and Stewie must alternate; consecutive lines use the same speaker.");
  }
  const otherBrands = companyId === "dapital"
    ? /\b(?:cluely|interviewcoder|interview coder)\b/i
    : /\b(?:dapital|interviewcoder|interview coder)\b/i;
  if (otherBrands.test(script)) errors.push("Script mentions a different configured brand.");
  const sourceClaimIssue = options.allowReceiptedExternalFacts === true
    ? null
    : unsupportedSourceClaim(companyId, script);
  if (sourceClaimIssue) errors.push(sourceClaimIssue);

  const planned: PlannedSegment[] = parsed.map((segment) => ({
    id: segment.id,
    lineNumber: segment.lineNumber,
    rawLine: segment.rawLine,
    text: segment.text,
    speaker: segment.manualSpeaker ?? "peter",
    speakerSource: "manual",
    manualBroll: segment.manualBroll,
    highlightPhrases: segment.manualHighlightPhrases,
    highlightSource: segment.manualHighlightPhrases.length > 0 ? "manual" : "none",
    brollPlan: null,
  }));
  const sop = buildSopComplianceReport({ plannedSegments: planned, company, scriptMode: "soft_ad_short" });
  for (const issue of sop.issues.filter((item) => item.area === "script")) {
    const message = `${issue.lineNumber ? `Line ${issue.lineNumber}: ` : ""}${issue.message}`;
    if (issue.severity === "warning" && /Product appears before an inferred tension line\./i.test(issue.message)) {
      // A late bridge can be structurally valid even when the lightweight
      // tension vocabulary misses natural conflict such as opposite readings,
      // a wrong call, or a journal with no reasons. Keep the signal for the
      // semantic reviewer; only an actually early bridge remains a hard error.
      warnings.push(message);
      continue;
    }
    // The general SOP report uses warnings for editor-review workflows, but an
    // unattended Exclusive batch has no human review stop between selection
    // and rendering. Other script SOP issues remain hard inventory failures so
    // early product bridges and unrecognized CTAs cannot ship silently.
    const contentOnlyStructuralIssue = options.contentOnly === true &&
      /\b(?:CTA|Product|brand|placement)\b/i.test(issue.message);
    if (!contentOnlyStructuralIssue) errors.push(message);
  }
  const hasBrandMention = new RegExp(`\\b(?:${[company.name, ...company.mentionAliases]
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})\\b`, "i").test(script);
  if (options.contentOnly === true && hasBrandMention) {
    errors.push(`Content-only script must not mention ${company.name}.`);
  } else if (options.contentOnly !== true && !hasBrandMention) {
    errors.push(`Script never mentions ${company.name}.`);
  }
  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)],
    lineCount: parsed.length,
    wordCount,
    productPlacementPct: sop.script.productPlacementPct,
  };
}

function segmentBrolls(segment: MainCompositionInputProps["segments"][number]): FrameBroll[] {
  if (segment.brolls?.length) return segment.brolls;
  return segment.broll ? [segment.broll] : [];
}

function isGalleryAsset(asset: FrameBroll): boolean {
  const text = `${asset.url} ${asset.title ?? ""} ${asset.query ?? ""} ${asset.attributionSource ?? ""}`;
  const approvedRights = asset.rightsStatus === "stock_free_license" ||
    asset.rightsStatus === "official_brand_content" ||
    asset.rightsStatus === "user_supplied_approved";
  const libraryRoles = asset.librarySlotTypes ?? [];
  const isNonPromotionalContentRole = libraryRoles.some((role) =>
    role === "hook_graphic" ||
    role === "proof_source" ||
    role === "concept_visual" ||
    role === "reaction_meme"
  ) && !libraryRoles.some((role) => role === "product_bridge" || role === "cta_card");
  const isFinalContentSlot = asset.sopSlotType !== "product_bridge" && asset.sopSlotType !== "cta_card";
  return asset.source === "manual" &&
    Boolean(asset.libraryClipId && asset.sourceManifest) &&
    approvedRights && asset.allowedUse === "production" && asset.qaStatus === "pass" &&
    isNonPromotionalContentRole && isFinalContentSlot &&
    !/\b(?:cta_card|first product reveal|brand close|logo tagline|outro)\b/i.test(text);
}

export type ExclusiveBrollMixReport = {
  ok: boolean;
  generatedCount: number;
  generatedConceptCount: number;
  galleryCount: number;
  errors: string[];
};

/** Hard pre-render safety gate. The authoritative visual contract decides the
 * per-line gallery/AI mix; neither source has a global minimum. */
export function validateExclusiveBrollMix(props: MainCompositionInputProps): ExclusiveBrollMixReport {
  const assets = [...props.segments.flatMap(segmentBrolls), ...(props.spanningBrolls ?? [])];
  const generatedCount = assets.filter((asset) => asset.source === "generated").length;
  const generatedConceptCount = assets.filter((asset) =>
    asset.source === "generated" && asset.sopSlotType === "concept_visual"
  ).length;
  const galleryCount = assets.filter(isGalleryAsset).length;
  const errors: string[] = [];
  if (props.qualityReport?.sopCompliance?.script.status === "fail") {
    errors.push("Script SOP compliance failed.");
  }
  const invalidGenerated = assets.find((asset) =>
    asset.source === "generated" &&
    asset.sopSlotType !== "hook_graphic" &&
    asset.sopSlotType !== "concept_visual" &&
    asset.sopSlotType !== "reaction_meme"
  );
  if (invalidGenerated) {
    if (
      invalidGenerated.sopSlotType === "proof_source" ||
      invalidGenerated.sopSlotType === "product_bridge" ||
      invalidGenerated.sopSlotType === "cta_card"
    ) {
      errors.push("Generated B-roll is assigned to a proof, product, or CTA slot.");
    } else {
      errors.push("Generated B-roll must be assigned to a semantic hook, concept, or reaction slot.");
    }
  }
  return { ok: errors.length === 0, generatedCount, generatedConceptCount, galleryCount, errors };
}
