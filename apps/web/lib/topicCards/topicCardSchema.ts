/**
 * Topic cards — schema + validation (PARKOURFORGE_TOPIC_CARDS lane).
 *
 * A topic card is the harvester/distiller output consumed by script
 * generation when the flag is on. Every card is schema-validated on read;
 * an invalid card is treated as missing (degradation ladder L1), so this
 * validator is the single authority on what "a card exists" means.
 *
 * The 7/13 rail: external facts are only usable with per-fact receipts
 * (source URL + verbatim excerpt + retrieved_at). A fact without a valid
 * receipt shape fails validation here — deterministically, not by LLM trust.
 */
import path from "node:path";

export const TOPIC_CARD_SCHEMA_VERSION = 2;
export const TOPIC_SEMANTIC_FIDELITY_CONTRACT_VERSION = 3;
export const TOPIC_COMPANY_IDS = ["dapital", "cluely"] as const;
export type TopicCompanyId = (typeof TOPIC_COMPANY_IDS)[number];

export function isTopicCompanyId(value: string): value is TopicCompanyId {
  return (TOPIC_COMPANY_IDS as readonly string[]).includes(value);
}

/** Receipts are verbatim quotes from the fetched payload, never paraphrase. */
export const TOPIC_EXCERPT_MAX_CHARS = 280;

export type TopicReceiptGrade = "screenshot" | "text_only";

export type TopicFact = {
  fact_id: string;
  claim: string;
  source_name: string;
  source_url: string;
  /** ≤280-char verbatim quote from the fetched payload. */
  excerpt: string;
  retrieved_at: string;
  receipt_grade: TopicReceiptGrade;
  /** Present iff receipt_grade === "screenshot" (library clip_id of the proof PNG). */
  proof_asset_id?: string;
};

export type TopicIntegrationStyleWeights = {
  receipt: number;
  cameo: number;
  punchline: number;
  none: number;
};

export type TopicCard = {
  topic_id: string;
  headline: string;
  score: number;
  /** 好奇 — concrete number/paradox for the 0-2s open. */
  curiosity_seed: string;
  /** 梗 — Peter/Stewie conflict ON this event, not a generic bit. */
  comedy_axis: string;
  /** 营养 — the one save-trigger mechanism, explained concretely. */
  mechanism: string;
  /** 分享 — side-taking closer with two named sides. */
  closer: string;
  niche_frame: string;
  integration_style_weights: TopicIntegrationStyleWeights;
  facts: TopicFact[];
};

export type TopicCardFile = {
  schema: typeof TOPIC_CARD_SCHEMA_VERSION;
  /** Proves the file was produced after source-entailment review became
   * mandatory. Schema-v1 files are deliberately invalidated on deploy so an
   * already-written, semantically stretched card cannot survive the fix. */
  semantic_fidelity_contract: typeof TOPIC_SEMANTIC_FIDELITY_CONTRACT_VERSION;
  companyId: TopicCompanyId;
  harvestedAt: string;
  topics: TopicCard[];
};

export function topicCardsRuntimeDir(): string {
  return (
    process.env.PARKOURFORGE_TOPIC_CARDS_DIR?.trim() ||
    "/data/parkourforge/runtime/topic-cards"
  );
}

export function utcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function topicCardFilePath(companyId: TopicCompanyId, dateKey: string, dir = topicCardsRuntimeDir()): string {
  return path.join(dir, `${companyId}-${dateKey}.json`);
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length >= 10 && Number.isFinite(Date.parse(value));
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function spokenWordCount(value: string): number {
  return value.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

function validateFact(fact: unknown, label: string): string[] {
  const errors: string[] = [];
  if (!fact || typeof fact !== "object" || Array.isArray(fact)) {
    return [`${label} must be an object`];
  }
  const record = fact as Record<string, unknown>;
  if (!nonEmptyString(record.fact_id)) errors.push(`${label}.fact_id must be a non-empty string`);
  if (!nonEmptyString(record.claim)) errors.push(`${label}.claim must be a non-empty string`);
  if (!nonEmptyString(record.source_name)) errors.push(`${label}.source_name must be a non-empty string`);
  if (!isHttpUrl(record.source_url)) errors.push(`${label}.source_url must be an http(s) URL`);
  if (!nonEmptyString(record.excerpt)) {
    errors.push(`${label}.excerpt must be a non-empty verbatim quote`);
  } else if ((record.excerpt as string).length > TOPIC_EXCERPT_MAX_CHARS) {
    errors.push(`${label}.excerpt exceeds ${TOPIC_EXCERPT_MAX_CHARS} chars`);
  }
  if (!isIsoTimestamp(record.retrieved_at)) errors.push(`${label}.retrieved_at must be an ISO timestamp`);
  if (record.receipt_grade !== "screenshot" && record.receipt_grade !== "text_only") {
    errors.push(`${label}.receipt_grade must be "screenshot" or "text_only"`);
  }
  if (record.receipt_grade === "screenshot" && !nonEmptyString(record.proof_asset_id)) {
    errors.push(`${label}.proof_asset_id is required for screenshot-grade receipts`);
  }
  if (record.receipt_grade === "text_only" && record.proof_asset_id !== undefined) {
    errors.push(`${label}.proof_asset_id must be absent for text_only receipts`);
  }
  return errors;
}

function validateWeights(value: unknown, label: string): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [`${label} must be an object`];
  }
  const record = value as Record<string, unknown>;
  const keys: Array<keyof TopicIntegrationStyleWeights> = ["receipt", "cameo", "punchline", "none"];
  const errors: string[] = [];
  let sum = 0;
  for (const key of keys) {
    const weight = record[key];
    if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) {
      errors.push(`${label}.${key} must be a non-negative number`);
    } else {
      sum += weight;
    }
  }
  const extraKeys = Object.keys(record).filter((key) => !(keys as string[]).includes(key));
  if (extraKeys.length > 0) errors.push(`${label} has unknown keys: ${extraKeys.join(", ")}`);
  if (errors.length === 0 && sum <= 0) errors.push(`${label} weights must sum above zero`);
  return errors;
}

function validateTopic(topic: unknown, label: string): string[] {
  if (!topic || typeof topic !== "object" || Array.isArray(topic)) {
    return [`${label} must be an object`];
  }
  const record = topic as Record<string, unknown>;
  const errors: string[] = [];
  for (const key of ["topic_id", "headline", "curiosity_seed", "comedy_axis", "mechanism", "closer", "niche_frame"] as const) {
    if (!nonEmptyString(record[key])) errors.push(`${label}.${key} must be a non-empty string`);
  }
  if (typeof record.mechanism === "string" && spokenWordCount(record.mechanism) > 24) {
    errors.push(`${label}.mechanism exceeds 24 spoken words`);
  }
  if (typeof record.score !== "number" || !Number.isFinite(record.score) || record.score < 0 || record.score > 1) {
    errors.push(`${label}.score must be a number in [0, 1]`);
  }
  errors.push(...validateWeights(record.integration_style_weights, `${label}.integration_style_weights`));
  if (!Array.isArray(record.facts) || record.facts.length === 0) {
    errors.push(`${label}.facts must be a non-empty array`);
  } else {
    record.facts.forEach((fact, index) => {
      errors.push(...validateFact(fact, `${label}.facts[${index}]`));
    });
    const factIds = record.facts
      .map((fact) => (fact && typeof fact === "object" ? (fact as Record<string, unknown>).fact_id : undefined))
      .filter((id): id is string => typeof id === "string");
    if (new Set(factIds).size !== factIds.length) errors.push(`${label}.facts fact_ids must be unique`);
  }
  return errors;
}

/** Returns [] when the value is a valid TopicCardFile; error strings otherwise. */
export function validateTopicCardFile(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return ["card root must be an object"];
  }
  const record = value as Record<string, unknown>;
  const errors: string[] = [];
  if (record.schema !== TOPIC_CARD_SCHEMA_VERSION) {
    errors.push(`schema must be ${TOPIC_CARD_SCHEMA_VERSION}`);
  }
  if (record.semantic_fidelity_contract !== TOPIC_SEMANTIC_FIDELITY_CONTRACT_VERSION) {
    errors.push(`semantic_fidelity_contract must be ${TOPIC_SEMANTIC_FIDELITY_CONTRACT_VERSION}`);
  }
  if (typeof record.companyId !== "string" || !isTopicCompanyId(record.companyId)) {
    errors.push(`companyId must be one of: ${TOPIC_COMPANY_IDS.join(", ")}`);
  }
  if (!isIsoTimestamp(record.harvestedAt)) errors.push("harvestedAt must be an ISO timestamp");
  if (!Array.isArray(record.topics)) {
    errors.push("topics must be an array");
  } else {
    record.topics.forEach((topic, index) => {
      errors.push(...validateTopic(topic, `topics[${index}]`));
    });
    const topicIds = record.topics
      .map((topic) => (topic && typeof topic === "object" ? (topic as Record<string, unknown>).topic_id : undefined))
      .filter((id): id is string => typeof id === "string");
    if (new Set(topicIds).size !== topicIds.length) errors.push("topic_ids must be unique");
  }
  return errors;
}
