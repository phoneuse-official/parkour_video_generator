import "server-only";

import type { CompanyConfig } from "@/config/brand";
import { getBrandPlaybook } from "@/lib/brandPlaybooks";
import {
  exclusiveContractLineAllowsAiFallback,
  isTopicAuthoredExclusiveContract,
  type ExclusiveVisualContract,
} from "@/lib/exclusiveVisualContract";
import type {
  FrameBroll,
  FrameSegment,
  GenerateResponse,
  RenderedBroll,
  RenderedSegment,
} from "@/lib/types";

type SopCompliance = NonNullable<NonNullable<GenerateResponse["qualityReport"]>["sopCompliance"]>;
type QaBroll = RenderedBroll | FrameBroll;
type QaSegment = RenderedSegment | FrameSegment;

type AttachedAssetSummary = {
  url: string;
  source: RenderedBroll["source"];
  mediaType: RenderedBroll["mediaType"];
  title?: string;
  attributionUrl?: string;
  attributionSource?: string;
};

export type BrollAssetQaIssue = {
  severity: "warning" | "error";
  lineNumber: number;
  slotType: string;
  message: string;
  asset?: AttachedAssetSummary;
};

export type BrollAssetQaReport = {
  status: "pass" | "needs_review" | "fail";
  score: number;
  issues: BrollAssetQaIssue[];
  checkedSlots: number;
  attachedAssets: Array<AttachedAssetSummary & {
    lineNumber: number;
    slotType: string;
  }>;
};

function segmentBrolls(segment: QaSegment): QaBroll[] {
  if (segment.brolls && segment.brolls.length > 0) {
    return segment.brolls;
  }
  return segment.broll ? [segment.broll] : [];
}

function cardKindFromUrl(url: string): string | null {
  if (!url.startsWith("card://")) {
    return null;
  }
  try {
    const raw = url.slice("card://".length);
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="), "base64").toString("utf8");
    const parsed = JSON.parse(json) as { kind?: unknown };
    return typeof parsed.kind === "string" ? parsed.kind : null;
  } catch {
    return null;
  }
}

function assetSummary(asset: QaBroll): AttachedAssetSummary {
  return {
    url: asset.url,
    source: asset.source,
    mediaType: asset.mediaType,
    title: asset.title,
    attributionUrl: asset.attributionUrl,
    attributionSource: asset.attributionSource,
  };
}

function companyPattern(company: CompanyConfig): RegExp {
  const aliases = [company.name, ...company.mentionAliases, company.id, company.followHandle]
    .filter(Boolean)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`\\b(?:${aliases.join("|")})\\b`, "i");
}

function assetText(asset: QaBroll): string {
  return [
    asset.url,
    asset.title ?? "",
    asset.query ?? "",
    asset.attributionUrl ?? "",
    asset.attributionSource ?? "",
  ].join(" ");
}

function isReactionAsset(asset: QaBroll): boolean {
  return (
    asset.source === "giphy" ||
    asset.source === "klipy" ||
    asset.mediaType === "gif" ||
    /(?:^|[\W_])(reaction|reaction_meme|user_meme|dapital_user_meme|meme|panic|confused|shocked|facepalm|stewie|peter)(?:[\W_]|$)/i.test(assetText(asset))
  );
}

function isRealProofAsset(asset: QaBroll): boolean {
  if (asset.source === "generated") return false;
  if (asset.url.startsWith("card://")) return false;
  if (asset.source === "giphy" || asset.source === "klipy") return false;
  return asset.mediaType === "image" || asset.mediaType === "video";
}

function isApprovedProductAsset(asset: QaBroll, company: CompanyConfig): boolean {
  if (asset.source !== "manual") return false;
  if (asset.url.startsWith("card://")) return false;
  if (asset.url.includes(`/assets/${company.assetFolder}/`)) return true;
  return companyPattern(company).test(assetText(asset));
}

function isFullPageHomepageAsset(asset: QaBroll): boolean {
  const text = assetText(asset);
  return /(?:^|\/)homepage\.png\b/i.test(text) || /\bfull[-_\s]?page\s+homepage\b/i.test(text);
}

function addIssue(
  issues: BrollAssetQaIssue[],
  params: Omit<BrollAssetQaIssue, "asset"> & { asset?: QaBroll },
): void {
  issues.push({
    severity: params.severity,
    lineNumber: params.lineNumber,
    slotType: params.slotType,
    message: params.message,
    asset: params.asset ? assetSummary(params.asset) : undefined,
  });
}

function isDapitalApprovedHookAsset(asset: QaBroll): boolean {
  return /\bdapital-approved-library\b/i.test(assetText(asset)) &&
    /\bhook_graphic\b/i.test(assetText(asset)) &&
    /\bhook_eligible\b/i.test(assetText(asset));
}

/**
 * A harvested-news opener cannot honestly use the static hook meme pool: the
 * signed line is the news fact itself and its visual contract explicitly owns
 * a semantic AI scene. Admit only the exact image family produced by the
 * script-context fallback, and only behind a digest-valid, script-bound topic
 * authority. A bare caller-supplied topicId or a generated evergreen hook
 * remains fail-closed.
 */
function isAuthorizedTopicGeneratedHookAsset(params: {
  asset: QaBroll;
  contract?: ExclusiveVisualContract;
  lineNumber: number;
}): boolean {
  const { asset, contract, lineNumber } = params;
  const line = contract?.lines.find((candidate) => candidate.lineNumber === lineNumber);
  return Boolean(
    contract?.approved &&
      isTopicAuthoredExclusiveContract(contract) &&
      line?.slot === "hook_graphic" &&
      line.expectation === "semantic" &&
      line.allowAiConcept === true &&
      asset.source === "generated" &&
      asset.mediaType === "image" &&
      asset.attributionSource === "openai_script_context_fallback" &&
      /^\/generated\/broll\/dapital-ai-[a-f0-9]{16}\.png$/i.test(asset.url),
  );
}

function isHorizontalGeneratedConcept(asset: QaBroll): boolean {
  return /\bhorizontal\b|\b16:9\b|\bwidescreen\b/i.test(assetText(asset));
}

function isBlockedDapitalContextAsset(asset: QaBroll): boolean {
  return /\b(02e11a9a91b0|elon musk|trillionaire|spacex|net worth|neicywoo20|dapital_market_chart|dapital_market_order_flow|dapital_market_global_signal_lag|pump_dump_v01|order_flow_v01|global_signal_lag_v01)\b/i.test(assetText(asset));
}

function slotTextMatch(asset: QaBroll, slotType: string): boolean {
  const text = assetText(asset);
  if (slotType === "hook_graphic") {
    return /\bhook_graphic\b/i.test(text);
  }
  if (slotType === "proof_source") {
    return /\bproof_source\b/i.test(text);
  }
  if (slotType === "product_bridge") {
    return /\bproduct_bridge\b/i.test(text);
  }
  if (slotType === "cta_card") {
    return /\bcta_card\b/i.test(text);
  }
  if (slotType === "concept_visual") {
    return /\bconcept_visual\b|\bhorizontal\b|\b16:9\b|\bgenerated scene\b/i.test(text);
  }
  if (slotType === "reaction_meme") {
    return isReactionAsset(asset);
  }
  return false;
}

function selectAssetForSlot(params: {
  assets: QaBroll[];
  slotType: string;
  company: CompanyConfig;
}): QaBroll | null {
  const { assets, slotType, company } = params;
  if (assets.length === 0) return null;
  const explicit = assets.find((asset) => slotTextMatch(asset, slotType));
  if (explicit) return explicit;
  if (slotType === "hook_graphic") {
    return assets.find((asset) => isDapitalApprovedHookAsset(asset)) ?? assets[0] ?? null;
  }
  if (slotType === "proof_source") {
    return assets.find((asset) => isRealProofAsset(asset)) ?? assets[0] ?? null;
  }
  if (slotType === "product_bridge" || slotType === "cta_card") {
    return assets.find((asset) => isApprovedProductAsset(asset, company)) ?? assets[0] ?? null;
  }
  if (slotType === "concept_visual") {
    return assets.find((asset) => asset.source === "generated" || !isRealProofAsset(asset)) ?? assets[0] ?? null;
  }
  if (slotType === "reaction_meme") {
    return assets.find((asset) => isReactionAsset(asset)) ?? assets[0] ?? null;
  }
  return assets[0] ?? null;
}

function scoreFromIssues(issues: BrollAssetQaIssue[]): number {
  const penalty = issues.reduce((sum, issue) => sum + (issue.severity === "error" ? 25 : 8), 0);
  return Math.max(0, Math.min(100, 100 - penalty));
}

function productPlacementRule(params: {
  company: CompanyConfig;
  sopCompliance?: SopCompliance | null;
}): { min: number; max: number } | null {
  const playbook = getBrandPlaybook(params.company);
  const scriptMode = params.sopCompliance?.script.scriptMode;
  if (!playbook || !scriptMode) return null;
  return playbook.script_rules.script_modes[scriptMode]?.product_placement_pct ??
    playbook.script_rules.product_placement_pct ??
    null;
}

export function buildBrollAssetQaReport(params: {
  segments: QaSegment[];
  company: CompanyConfig;
  sopCompliance?: SopCompliance | null;
  qualityContract?: ExclusiveVisualContract;
  speedMode?: boolean;
}): BrollAssetQaReport {
  // A signed visual contract is the final semantic/slot authority. Reusing
  // the earlier SOP heuristic here can reclassify a contract-approved
  // concept line as proof_source and reject the exact AI visual that the
  // binding audit approved. Legacy non-contract paths still use SOP slots.
  const slots = params.qualityContract
    ? params.qualityContract.lines.map((line) => ({
        lineNumber: line.lineNumber,
        sopSlotType: line.continuePreviousVisual ? "none" as const : line.slot,
      }))
    : params.sopCompliance?.broll.slots ?? [];
  const segmentByLine = new Map(params.segments.map((segment) => [segment.lineNumber, segment]));
  const issues: BrollAssetQaIssue[] = [];
  const attachedAssets: BrollAssetQaReport["attachedAssets"] = [];
  const isDapital = params.company.id === "dapital";

  if (isDapital) {
    const productPlacementPct = params.sopCompliance?.script.productPlacementPct;
    const placement = productPlacementRule(params);
    if (
      placement &&
      typeof productPlacementPct === "number" &&
      (productPlacementPct < placement.min || productPlacementPct > placement.max)
    ) {
      const clearlyOutsideWindow =
        productPlacementPct < Math.max(0, placement.min - 10) ||
        productPlacementPct > placement.max + 10;
      addIssue(issues, {
        severity: clearlyOutsideWindow ? "error" : "warning",
        lineNumber: params.sopCompliance?.script.firstProductLineNumber ?? 0,
        slotType: "product_bridge",
        message: `Dapital product bridge appears at ${productPlacementPct}% of script lines; expected ${placement.min}%-${placement.max}% for ${params.sopCompliance?.script.scriptMode ?? "active"} format.`,
      });
    }
  }

  for (const slot of slots) {
    if (slot.sopSlotType === "none") continue;
    const segment = segmentByLine.get(slot.lineNumber);
    const assets = segment ? segmentBrolls(segment) : [];
    const asset = selectAssetForSlot({
      assets,
      slotType: slot.sopSlotType,
      company: params.company,
    });

    if (!asset) {
      const speedModeEmptyAiConcept =
        isDapital &&
        params.speedMode === true &&
        slot.sopSlotType === "concept_visual" &&
        exclusiveContractLineAllowsAiFallback(
          params.qualityContract?.lines.find((line) => line.lineNumber === slot.lineNumber),
        );
      if (
        slot.sopSlotType === "proof_source" ||
        slot.sopSlotType === "product_bridge" ||
        slot.sopSlotType === "cta_card" ||
        (isDapital && slot.sopSlotType === "concept_visual")
      ) {
        addIssue(issues, {
          severity: isDapital && !speedModeEmptyAiConcept ? "error" : "warning",
          lineNumber: slot.lineNumber,
          slotType: slot.sopSlotType,
          message: speedModeEmptyAiConcept
            ? "Dapital speed-mode AI concept could not materialize and remains intentionally empty instead of attaching unrelated B-roll."
            : isDapital && slot.sopSlotType === "concept_visual"
            ? "Dapital mid-video concept visual slot has no attached AI-generated horizontal B-roll. Do not silently leave the middle with no B-roll."
            : `${slot.sopSlotType} slot has no attached B-roll asset.`,
        });
      }
      continue;
    }

    attachedAssets.push({
      lineNumber: slot.lineNumber,
      slotType: slot.sopSlotType,
      ...assetSummary(asset),
    });

    const cardKind = cardKindFromUrl(asset.url);
    if (isDapital && asset.url.startsWith("card://")) {
      addIssue(issues, {
        severity: "error",
        lineNumber: slot.lineNumber,
        slotType: slot.sopSlotType,
        message: "Dapital B-roll resolved to a generated/VGS card. Dapital production must use approved hook assets, horizontal AI mid visuals, or official product clips.",
        asset,
      });
    }

    if (isDapital && isBlockedDapitalContextAsset(asset)) {
      addIssue(issues, {
        severity: "error",
        lineNumber: slot.lineNumber,
        slotType: slot.sopSlotType,
        message: "Dapital B-roll used a blocked off-topic/high-risk or self-made explainer asset. Use official product/ad clips, approved real market clips, or AI storyboard images instead.",
        asset,
      });
    }

    if (slot.sopSlotType === "proof_source") {
      if (!isRealProofAsset(asset)) {
        addIssue(issues, {
          severity: "error",
          lineNumber: slot.lineNumber,
          slotType: slot.sopSlotType,
          message: cardKind
            ? "Proof/source slot resolved to a generated card instead of a readable real source."
            : "Proof/source slot resolved to a generated, meme, or non-source asset.",
          asset,
        });
      } else if ((asset.source === "google" || asset.source === "brave") && !asset.attributionUrl && !asset.attributionSource) {
        addIssue(issues, {
          severity: "warning",
          lineNumber: slot.lineNumber,
          slotType: slot.sopSlotType,
          message: "Proof/source search asset is missing attribution metadata.",
          asset,
        });
      }
    }

    if (
      slot.sopSlotType === "hook_graphic" &&
      isApprovedProductAsset(asset, params.company) &&
      !(isDapital && isDapitalApprovedHookAsset(asset))
    ) {
      addIssue(issues, {
        severity: "warning",
        lineNumber: slot.lineNumber,
        slotType: slot.sopSlotType,
        message: "Hook slot attached a product/brand asset. Soft-ad hooks should use a user problem, source-style graphic, or concept visual before product reveal.",
        asset,
      });
    }

    if (
      isDapital &&
      slot.sopSlotType === "hook_graphic" &&
      !isDapitalApprovedHookAsset(asset) &&
      !isAuthorizedTopicGeneratedHookAsset({
        asset,
        contract: params.qualityContract,
        lineNumber: slot.lineNumber,
      })
    ) {
      addIssue(issues, {
        severity: "error",
        lineNumber: slot.lineNumber,
        slotType: slot.sopSlotType,
        message: "Dapital hook slot is not from the approved hook library or hook meme pool.",
        asset,
      });
    }

    if (
      isDapital &&
      slot.sopSlotType === "concept_visual" &&
      asset.source === "generated" &&
      asset.mediaType === "image" &&
      !isHorizontalGeneratedConcept(asset)
    ) {
      addIssue(issues, {
        severity: "warning",
        lineNumber: slot.lineNumber,
        slotType: slot.sopSlotType,
        message: "Dapital generated mid-video concept image is not marked as horizontal/16:9.",
        asset,
      });
    }

    if (isFullPageHomepageAsset(asset)) {
      addIssue(issues, {
        severity: slot.sopSlotType === "product_bridge" ? "warning" : "error",
        lineNumber: slot.lineNumber,
        slotType: slot.sopSlotType,
        message: "Full-page homepage screenshot is too tall for B-roll. Use a focused crop or short screen recording segment instead.",
        asset,
      });
    }

    if (slot.sopSlotType === "product_bridge") {
      if (asset.source === "generated" || asset.url.startsWith("card://")) {
        addIssue(issues, {
          severity: "error",
          lineNumber: slot.lineNumber,
          slotType: slot.sopSlotType,
          message: "Product bridge resolved to generated/card asset instead of approved brand UI or brand asset.",
          asset,
        });
      } else if (!isApprovedProductAsset(asset, params.company)) {
        addIssue(issues, {
          severity: "warning",
          lineNumber: slot.lineNumber,
          slotType: slot.sopSlotType,
          message: "Product bridge asset is not clearly an approved brand asset or product UI.",
          asset,
        });
      }
      if (isDapital && /\/assets\/brand-reference\/dapital\/homepage\.png\b/i.test(asset.url)) {
        addIssue(issues, {
          severity: "error",
          lineNumber: slot.lineNumber,
          slotType: slot.sopSlotType,
          message: "Dapital product bridge used the old full homepage fallback. Use an official product clip or focused product workflow capture.",
          asset,
        });
      }
    }

    if (slot.sopSlotType === "cta_card" && isReactionAsset(asset)) {
      addIssue(issues, {
        severity: "warning",
        lineNumber: slot.lineNumber,
        slotType: slot.sopSlotType,
        message: "CTA slot attached a reaction/meme asset instead of a branded CTA visual.",
        asset,
      });
    }

    if (slot.sopSlotType === "reaction_meme" && !isReactionAsset(asset)) {
      addIssue(issues, {
        severity: "warning",
        lineNumber: slot.lineNumber,
        slotType: slot.sopSlotType,
        message: "Reaction meme slot attached a non-reaction asset.",
        asset,
      });
    }
  }

  const score = scoreFromIssues(issues);
  const status = issues.some((issue) => issue.severity === "error")
    ? "fail"
    : issues.length > 0 || score < 80
      ? "needs_review"
      : "pass";

  return {
    status,
    score,
    issues,
    checkedSlots: slots.filter((slot) => slot.sopSlotType !== "none").length,
    attachedAssets,
  };
}
