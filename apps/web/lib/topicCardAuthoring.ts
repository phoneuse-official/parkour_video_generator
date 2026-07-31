import "server-only";

import { readFile } from "node:fs/promises";

import type { ExclusiveGoldenProductionAssignment } from "@/lib/exclusiveGoldenCorpus";
import {
  isTopicCardsEnabled,
  resolveIntegrationStyleWeights,
  selectIntegrationStyle,
  type IntegrationStyle,
} from "@/lib/integrationStyle";
import {
  isTopicCompanyId,
  topicCardFilePath,
  utcDateKey,
  validateTopicCardFile,
  type TopicCard,
  type TopicCardFile,
  type TopicReceiptGrade,
} from "@/lib/topicCards/topicCardSchema";

/**
 * Topic-card authoring — component B of the nutritious-front-content pipeline
 * (docs/selfimprove/topic-card-design.md §3): the single flag-gated swap that
 * turns harvested topic cards into golden-shaped assignment briefs for
 * generateCompanyScripts, plus the per-number authoring bindings (integration
 * style, receipt ids, reviewer FACTS) the generator threads through its
 * existing gates.
 *
 * PARKOURFORGE_TOPIC_CARDS off => applyExclusiveTopicCardAssignments returns
 * the caller's assignment array object-identical with zero bindings and never
 * touches the filesystem or any topic env knob, keeping every legacy call
 * byte-identical (design L0).
 *
 * Degradation ladder here (§6): L1 no/stale/invalid card -> 100% golden
 * briefs, one warn; L2 topic without full screenshot-grade receipts -> topic
 * brief with narrative-grade FACTS and no receipt ids (claims gate stays
 * fully strict); L3 all-screenshot topic -> FACTS carry [receipt:fact_id]
 * tags and the fact ids flow into the existing source-receipt mechanism.
 */

export type ExclusiveTopicAssignmentBinding = {
  integrationStyle: IntegrationStyle;
  /** Analytics dimension for forgeFeatureSync's pre-wired HOOK_FAMILY_KEYS
   * contract scan; topic-bound scripts open on the card's curiosity gap. */
  hookFamily: "curiosity_gap" | "golden_reference";
  /** Present only for topic-bound numbers; golden-bound numbers under the
   * flag still draw an integration style but carry no topic. */
  topic?: {
    topicId: string;
    nicheFrame: string;
    score: number;
    receiptGrade: TopicReceiptGrade;
    /** fact_ids usable as source receipts — non-empty only when EVERY fact
     * exposed in the bounded writer brief is screenshot-grade (L3). */
    receiptIds: readonly string[];
    /** Exact receipt -> proof-asset bindings. The visual contract uses these
     * to prevent an unrelated approved screenshot from satisfying a factual
     * line merely because both are in the proof_source pool. */
    receipts: readonly ExclusiveTopicReceiptBinding[];
    /** Claims for the reviewer's per-script FACTS block. */
    factClaims: readonly string[];
  };
};

export type ExclusiveTopicReceiptBinding = {
  receiptId: string;
  proofAssetId: string;
  claim: string;
};

export type ExclusiveTopicAuthoring = {
  assignments: readonly ExclusiveGoldenProductionAssignment[];
  /** Keyed by reserved script number. Empty when the flag is off. */
  bindings: ReadonlyMap<number, ExclusiveTopicAssignmentBinding>;
};

const TOPIC_CARD_MAX_AGE_MS = 36 * 60 * 60 * 1000;
const TOPIC_CARD_MAX_BYTES = 512 * 1024;
const TOPIC_BRIEF_MAX_FACTS = 5;
const TOPIC_PROMPT_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]|\p{Cf}/u;

/** Mix ratio (§3): share of reserved script numbers that receive a topic
 * brief, deterministic by script number so re-runs and partial batches
 * agree. PARKOURFORGE_NEWS_RATIO_<COMPANY> falls back to
 * PARKOURFORGE_NEWS_RATIO, default 0.6, clamped to [0, 1]. */
export function exclusiveNewsRatio(
  companyId: string,
  env: Record<string, string | undefined> = process.env,
): number {
  const perCompany = env[
    `PARKOURFORGE_NEWS_RATIO_${companyId.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`
  ]?.trim();
  const parsed = Number.parseFloat(perCompany || env.PARKOURFORGE_NEWS_RATIO?.trim() || "0.6");
  if (!Number.isFinite(parsed)) return 0.6;
  return Math.max(0, Math.min(1, parsed));
}

/** `(number-1) % 10 < round(ratio*10)` (§3): the first round(ratio*10)
 * numbers of every decade are topic slots. */
export function isExclusiveTopicSlot(scriptNumber: number, ratio: number): boolean {
  const boundedRatio = Math.max(0, Math.min(1, ratio));
  return (Math.max(1, Math.trunc(scriptNumber)) - 1) % 10 < Math.round(boundedRatio * 10);
}

/** Card text enters a paid writer prompt; anything that survives schema
 * validation but is not plain single-line prose fails here and demotes the
 * slot to its golden brief. */
function topicPromptText(value: string, maxLength: number, label: string): string {
  const normalized = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (
    normalized.length === 0 ||
    normalized.length > maxLength ||
    TOPIC_PROMPT_CONTROL.test(normalized) ||
    normalized.includes("\\")
  ) {
    throw new Error(`topic card field ${label} is not prompt-safe`);
  }
  return normalized;
}

/** Screenshot-grade fact ids for the source-receipt path. A single text_only
 * fact degrades the whole topic to narrative-grade (L2) so the strict claims
 * gate stays fully closed for it. */
export function topicReceiptIds(topic: TopicCard): readonly string[] {
  const visibleFacts = topic.facts.slice(0, TOPIC_BRIEF_MAX_FACTS);
  return visibleFacts.every((fact) => fact.receipt_grade === "screenshot")
    ? visibleFacts.map((fact) => fact.fact_id)
    : [];
}

export function topicReceiptBindings(
  topic: TopicCard,
): readonly ExclusiveTopicReceiptBinding[] {
  if (topicReceiptIds(topic).length === 0) return [];
  return topic.facts.slice(0, TOPIC_BRIEF_MAX_FACTS).map((fact) => ({
    receiptId: fact.fact_id,
    proofAssetId: fact.proof_asset_id!,
    claim: fact.claim,
  }));
}

function normalizedNumberTokens(text: string): string[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) =>
    match[0]
      .replace(/,/g, "")
      .replace(/\.0+$/, "")
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "")
  );
}

/** Deterministic second factual rail after the writer. The distiller already
 * proves its brief numbers against source receipts; this proves the paid
 * writer did not add a new number while turning that brief into dialogue.
 * Semantic/named-event fidelity remains Luna's job, but fabricated numeric
 * detail cannot ship even if the reviewer is unavailable. */
export function validateTopicBoundScriptFacts(
  script: string,
  factClaims: readonly string[],
): string[] {
  const allowed = new Set(factClaims.flatMap(normalizedNumberTokens));
  const invented = [...new Set(normalizedNumberTokens(script).filter((token) => !allowed.has(token)))];
  return invented.length > 0
    ? [`topic-bound script names numbers absent from its FACTS receipts: ${invented.join(", ")}`]
    : [];
}

/** Read the freshest valid card: today's UTC file, then yesterday's (an
 * evening harvest is still inside the 36h window). Missing, oversized,
 * unparseable, schema-invalid, company-mismatched, stale, or empty cards all
 * yield null (design L1: invalid = missing). */
export async function loadFreshExclusiveTopicCardFile(
  companyId: string,
  nowMs = Date.now(),
): Promise<TopicCardFile | null> {
  if (!isTopicCompanyId(companyId)) return null;
  for (const dayOffset of [0, 1]) {
    const cardPath = topicCardFilePath(
      companyId,
      utcDateKey(new Date(nowMs - dayOffset * 24 * 60 * 60 * 1000)),
    );
    let raw: string;
    try {
      raw = await readFile(cardPath, "utf8");
    } catch {
      continue;
    }
    if (raw.length === 0 || raw.length > TOPIC_CARD_MAX_BYTES) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (validateTopicCardFile(parsed).length > 0) continue;
    const file = parsed as TopicCardFile;
    if (file.companyId !== companyId || file.topics.length === 0) continue;
    const ageMs = nowMs - Date.parse(file.harvestedAt);
    if (ageMs < 0 || ageMs > TOPIC_CARD_MAX_AGE_MS) continue;
    return file;
  }
  return null;
}

function integrationStyleGuidance(companyId: string, style: IntegrationStyle): string {
  switch (style) {
    case "receipt":
      return companyId === "dapital"
        ? "the reported market post is the receipt for the story; after the problem is clear, the fixed canonical brand line lands as how the speaker keeps those market posts together while comparing them. Add no capability beyond the canonical line."
        : "show the original report as the receipt for the story; after the mechanism is clear, the fixed canonical brand line lands only as how the speaker keeps that relevant context organized while answering in a live conversation. Cluely is not the news source. Add no capability beyond the canonical line.";
    case "cameo":
      return companyId === "dapital"
        ? "the fixed canonical brand line appears as a natural aside while the characters compare market posts inside the same argument, not as a pitch. Add no capability beyond the canonical line."
        : "the fixed canonical brand line appears as a natural aside while the characters discuss the report in a meeting, interview, or call, not as a pitch. Add no capability beyond the canonical line.";
    case "punchline":
      return "keep the argument completely product-free until the fixed canonical brand line lands late as the scene's punchline. Add no capability beyond that exact canonical line.";
    case "none":
      return "this is a genuinely editorial, zero-ad script: never mention the brand or product, never use a comment/download CTA, and use all twelve turns for the event, mechanism, jokes, and side-taking ending.";
  }
}

/** Golden-bound scripts under the flag keep their golden brief and gain one
 * labeled line so the writer adapts the product-role voice to the drawn
 * integration style (§5). */
export function exclusiveGoldenBriefWithIntegrationStyle(
  brief: string,
  style: IntegrationStyle,
  companyId = "dapital",
): string {
  return `${brief}\nPRODUCT INTEGRATION STYLE (${style}): ${integrationStyleGuidance(companyId, style)}`;
}

/** Topic briefs keep the golden labeled-line shape (`Gxx: SCRIPT THESIS` /
 * `EXPLANATORY ANGLE` / `PRODUCT ROLE ...`) so formatInventoryAngleAssignment,
 * the `^G\d{2}$` binding regexes, and the writer's system prompt work
 * unchanged (§3). Throws when a card field is not prompt-safe; the caller
 * demotes that number to its golden brief. */
export function buildExclusiveTopicAssignmentBrief(params: {
  referenceId: string;
  topic: TopicCard;
  integrationStyle: IntegrationStyle;
  companyId?: string;
}): string {
  const { topic } = params;
  const headline = topicPromptText(topic.headline, 220, "headline");
  const curiositySeed = topicPromptText(topic.curiosity_seed, 220, "curiosity_seed");
  const comedyAxis = topicPromptText(topic.comedy_axis, 300, "comedy_axis");
  const mechanism = topicPromptText(topic.mechanism, 400, "mechanism");
  const closer = topicPromptText(topic.closer, 300, "closer");
  const receipted = topicReceiptIds(topic).length > 0;
  const factLines = topic.facts.slice(0, TOPIC_BRIEF_MAX_FACTS).map((fact) => {
    const claim = topicPromptText(fact.claim, 300, `facts.${fact.fact_id}.claim`);
    const factId = topicPromptText(fact.fact_id, 64, "fact_id");
    return receipted ? `- ${claim} [receipt:${factId}]` : `- ${claim}`;
  });
  return [
    `${params.referenceId}: SCRIPT THESIS — ${headline} Open line 1 directly on this concrete number or paradox: ${curiositySeed}`,
    `EXPLANATORY ANGLE: explain exactly one mechanism concretely enough that a viewer could repeat it to a friend: ${mechanism}`,
    `COMEDY AXIS: every joke must be ON this actual event — ${comedyAxis} A generic bit that could attach to any topic is a failure.`,
    `CLOSER: ${params.integrationStyle === "none" ? "the final turn" : "the last pre-CTA beat"} must take a side or pose a two-sided question that provokes replies: ${closer}`,
    `PRODUCT ROLE IN THIS STORY (${params.integrationStyle} integration): ${integrationStyleGuidance(params.companyId ?? "dapital", params.integrationStyle)}`,
    receipted
      ? `FACTS — every number, date, or named event spoken in the dialogue must come from this receipted list; never invent, round, or extend a stat:\n${factLines.join("\n")}`
      : `FACTS (narrative-grade, no receipts) — paraphrase these as the characters' own plain-language understanding; do NOT state literal numbers, dates, or named-source claims:\n${factLines.join("\n")}`,
    "HARD FLOOR: no named-third-party attacks, no guaranteed outcomes, no stat absent from the FACTS list above.",
  ].join("\n");
}

/**
 * The single flag-gated swap point used by generateCompanyScripts (§3). With
 * the flag off (or no assignments) it returns the caller's assignment array
 * object-identical with zero bindings. With the flag on it swaps the
 * deterministic topic share of briefs (round-robin over the card's topics),
 * draws an integration style for EVERY reserved number via the shared
 * selectIntegrationStyle seed, and never throws: any topic-path failure
 * demotes to the golden brief (§6).
 */
export async function applyExclusiveTopicCardAssignments(params: {
  companyId: string;
  assignments: readonly ExclusiveGoldenProductionAssignment[];
  nowMs?: number;
  /** Queue-owned UTC batch day. Supplying it keeps style selection stable
   * when a job created before midnight reaches the writer after midnight. */
  authoringDayKey?: string;
}): Promise<ExclusiveTopicAuthoring> {
  const { companyId, assignments } = params;
  if (!isTopicCardsEnabled() || assignments.length === 0) {
    return { assignments, bindings: new Map() };
  }
  try {
    const nowMs = params.nowMs ?? Date.now();
    const utcDayKey = /^\d{4}-\d{2}-\d{2}$/.test(params.authoringDayKey ?? "")
      ? params.authoringDayKey!
      : utcDateKey(new Date(nowMs));
    const card = await loadFreshExclusiveTopicCardFile(companyId, nowMs);
    if (!card) {
      console.warn(
        `[topic-cards:${companyId}] no fresh valid topic card; this batch uses 100% golden briefs`,
      );
    }
    const ratio = exclusiveNewsRatio(companyId);
    const bindings = new Map<number, ExclusiveTopicAssignmentBinding>();
    let topicSlotRank = 0;
    const mapped = assignments.map((assignment) => {
      const topic = card && isExclusiveTopicSlot(assignment.number, ratio)
        ? card.topics[topicSlotRank++ % card.topics.length]
        : undefined;
      try {
        const integrationStyle = selectIntegrationStyle({
          companyId,
          scriptNumber: assignment.number,
          utcDayKey,
          weights: resolveIntegrationStyleWeights({
            companyId,
            env: process.env,
            cardWeights: topic?.integration_style_weights,
          }),
        });
        if (!topic) {
          bindings.set(assignment.number, {
            integrationStyle,
            hookFamily: "golden_reference",
          });
          return {
            ...assignment,
            brief: exclusiveGoldenBriefWithIntegrationStyle(assignment.brief, integrationStyle, companyId),
          };
        }
        const brief = buildExclusiveTopicAssignmentBrief({
          referenceId: assignment.referenceId,
          topic,
          integrationStyle,
          companyId,
        });
        // The brief/reviewer expose at most TOPIC_BRIEF_MAX_FACTS. Keep the
        // visual authority on that identical prefix so a sixth hidden receipt
        // cannot win semantic matching for text the writer never received.
        const receiptIds = topicReceiptIds(topic);
        const receipts = topicReceiptBindings(topic);
        bindings.set(assignment.number, {
          integrationStyle,
          hookFamily: "curiosity_gap",
          topic: {
            topicId: topic.topic_id,
            nicheFrame: topic.niche_frame,
            score: topic.score,
            receiptGrade: receiptIds.length > 0 ? "screenshot" : "text_only",
            receiptIds,
            receipts,
            factClaims: topic.facts
              .slice(0, TOPIC_BRIEF_MAX_FACTS)
              .map((fact) => fact.claim.normalize("NFKC").replace(/\s+/g, " ").trim()),
          },
        });
        return { ...assignment, brief };
      } catch (error) {
        // Per-number demotion (§3, §6): keep the reserved slot renderable on
        // its untouched golden brief instead of failing the batch.
        console.warn(
          `[topic-cards:${companyId}] script #${assignment.number} demoted to its golden brief: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return assignment;
      }
    });
    return { assignments: mapped, bindings };
  } catch (error) {
    console.warn(
      `[topic-cards:${companyId}] topic authoring disabled for this batch: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { assignments, bindings: new Map() };
  }
}
