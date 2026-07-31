import { createHash } from "node:crypto";

import type { IntegrationStyle } from "@/lib/integrationStyle";

export type ExclusiveScriptModelReceipt = {
  provider: "anthropic-messages" | "openai-responses";
  model: string;
  endpointOrigin: string;
  attempt: number;
  completedAt: string;
};

export type ExclusiveScriptGenerationProvenance = {
  version: "exclusive-script-provenance-v1";
  scriptSha256: string;
  writer: ExclusiveScriptModelReceipt & { provider: "anthropic-messages" };
  reviewer: ExclusiveScriptModelReceipt & {
    provider: "openai-responses";
    pass: true;
  };
  /** Topic-card brand-integration style (topic-card design §5), stamped at
   * accept time when PARKOURFORGE_TOPIC_CARDS is enabled. Absent on all
   * pre-flag provenance receipts; the shape validators deliberately ignore
   * extra keys, so flag-off rows stay byte-identical. */
  integrationStyle?: IntegrationStyle;
};

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function isHttpsOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value;
  } catch {
    return false;
  }
}

function isModelReceipt(
  value: unknown,
  provider: ExclusiveScriptModelReceipt["provider"],
): value is ExclusiveScriptModelReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const receipt = value as Partial<ExclusiveScriptModelReceipt>;
  return receipt.provider === provider &&
    typeof receipt.model === "string" && receipt.model.trim().length > 0 &&
    isHttpsOrigin(receipt.endpointOrigin) &&
    Number.isInteger(receipt.attempt) && Number(receipt.attempt) >= 1 &&
    isIsoTimestamp(receipt.completedAt);
}

export function exclusiveScriptSha256(script: string): string {
  return createHash("sha256").update(script).digest("hex");
}

export function isExclusiveScriptGenerationProvenance(
  value: unknown,
  script?: string,
): value is ExclusiveScriptGenerationProvenance {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const provenance = value as Partial<ExclusiveScriptGenerationProvenance>;
  return provenance.version === "exclusive-script-provenance-v1" &&
    typeof provenance.scriptSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(provenance.scriptSha256) &&
    (script === undefined || provenance.scriptSha256 === exclusiveScriptSha256(script)) &&
    isModelReceipt(provenance.writer, "anthropic-messages") &&
    isModelReceipt(provenance.reviewer, "openai-responses") &&
    (provenance.reviewer as { pass?: unknown }).pass === true;
}

export function exclusiveScriptProvenanceIssues(params: {
  value: unknown;
  script: string;
  expectedWriterModel: string;
  expectedReviewerModel: string;
  expectedWriterEndpointOrigin: string;
  expectedReviewerEndpointOrigin: string;
}): string[] {
  if (!isExclusiveScriptGenerationProvenance(params.value, params.script)) {
    return ["A valid model provenance receipt bound to this exact script is required."];
  }
  const issues: string[] = [];
  if (params.value.writer.model !== params.expectedWriterModel) {
    issues.push(
      `Script writer model ${params.value.writer.model} does not match required ${params.expectedWriterModel}.`,
    );
  }
  if (params.value.reviewer.model !== params.expectedReviewerModel) {
    issues.push(
      `Script reviewer model ${params.value.reviewer.model} does not match required ${params.expectedReviewerModel}.`,
    );
  }
  if (!isHttpsOrigin(params.expectedWriterEndpointOrigin)) {
    issues.push("The configured Exclusive script writer endpoint origin must be an exact HTTPS origin.");
  } else if (params.value.writer.endpointOrigin !== params.expectedWriterEndpointOrigin) {
    issues.push(
      `Script writer endpoint origin ${params.value.writer.endpointOrigin} does not match required ${params.expectedWriterEndpointOrigin}.`,
    );
  }
  if (!isHttpsOrigin(params.expectedReviewerEndpointOrigin)) {
    issues.push("The configured Exclusive script reviewer endpoint origin must be an exact HTTPS origin.");
  } else if (params.value.reviewer.endpointOrigin !== params.expectedReviewerEndpointOrigin) {
    issues.push(
      `Script reviewer endpoint origin ${params.value.reviewer.endpointOrigin} does not match required ${params.expectedReviewerEndpointOrigin}.`,
    );
  }
  return issues;
}
