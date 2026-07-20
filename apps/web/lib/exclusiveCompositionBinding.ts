import "server-only";

import { createHash } from "node:crypto";

import {
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  exclusiveVisualContractDigest,
  isExclusiveVisualContractAuthority,
  validateExclusiveVisualContractBinding,
  type ExclusiveVisualContract,
} from "@/lib/exclusiveVisualContract";
import { prepareTtsText } from "@/lib/ttsText";
import type { FrameBroll, MainCompositionInputProps } from "@/lib/types";

export type CompositionContractLineBinding = {
  lineNumber: number;
  spokenTextSha256: string;
  actualSpokenTextSha256: string | null;
  expectation: string;
  slot: string;
  authorizedAssetIds: string[];
  actualAssetIds: string[];
  generatedVisualCount: number;
  unboundVisualCount: number;
  allowAiConcept: boolean;
  continuePreviousVisual: boolean;
  valid: boolean;
};

export type CompositionContractBindingAudit = {
  version: ExclusiveVisualContract["version"];
  companyId: string;
  scriptSha256: string;
  contractDigest: string;
  bindingValid: boolean;
  issues: string[];
  lines: CompositionContractLineBinding[];
};

export type CompositionSelection = {
  companyId: string;
  script: string;
  qualityContract?: ExclusiveVisualContract;
};

type CompositionProps = Pick<MainCompositionInputProps, "segments" | "spanningBrolls"> & {
  authoritativeQualityContract?: unknown;
};

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizedTextHash(value: string): string {
  return sha256(value.replace(/\s+/g, " ").trim());
}

/** Hashes a contract line's spoken text may legitimately render as.
 *
 * Renders persist segment.text AFTER caption normalization
 * (prepareTtsText().captionText — e.g. "&" becomes "and", curly quotes
 * straighten), while contracts store the writer's raw line. Comparing raw
 * against normalized made any line containing such a character fail its
 * binding audit forever. Accept the raw form OR its caption-normalized
 * form; both are deterministic images of the same reserved line. */
export function expectedSpokenTextHashes(spokenText: string): Set<string> {
  const hashes = new Set([normalizedTextHash(spokenText)]);
  try {
    hashes.add(normalizedTextHash(prepareTtsText(spokenText).captionText));
  } catch {
    // Caption normalization is best-effort; the raw hash always applies.
  }
  return hashes;
}

function segmentBrolls(
  segment: MainCompositionInputProps["segments"][number] | undefined,
): FrameBroll[] {
  if (!segment) return [];
  if (segment.brolls && segment.brolls.length > 0) return segment.brolls;
  return segment.broll ? [segment.broll] : [];
}

function compositionScript(props: CompositionProps): string {
  const maxLineNumber = props.segments.reduce(
    (max, segment) => Math.max(max, segment.lineNumber),
    0,
  );
  const lines = Array.from({ length: maxLineNumber }, () => "");
  for (const segment of props.segments) {
    if (segment.lineNumber > 0 && segment.lineNumber <= lines.length) {
      const normalizedSpeaker = segment.speaker.toLowerCase() === "peter"
        ? "Peter"
        : segment.speaker.toLowerCase() === "stewie"
          ? "Stewie"
          : segment.speaker;
      lines[segment.lineNumber - 1] = `${normalizedSpeaker}: ${segment.text}`;
    }
  }
  return lines.join("\n");
}

function buildBindingAudit(
  props: CompositionProps,
  companyId: string,
  contract: ExclusiveVisualContract,
  contractIssues: readonly string[],
): CompositionContractBindingAudit {
  const issues = [...contractIssues];
  const spanningBrolls = props.spanningBrolls ?? [];
  if (spanningBrolls.length > 0) {
    issues.push("Contract-bound compositions cannot contain unassigned cross-line B-roll.");
  }
  const segmentsByLine = new Map<number, MainCompositionInputProps["segments"][number]>();
  for (const segment of props.segments) {
    if (Number.isInteger(segment.lineNumber) && !segmentsByLine.has(segment.lineNumber)) {
      segmentsByLine.set(segment.lineNumber, segment);
    }
  }
  const lines = contract.lines.map((line): CompositionContractLineBinding => {
    const segment = segmentsByLine.get(line.lineNumber);
    const brolls = segmentBrolls(segment);
    const actualAssetIds = [...new Set(
      brolls
        .map((broll) => typeof broll.libraryClipId === "string" ? broll.libraryClipId.trim() : "")
        .filter(Boolean),
    )].sort();
    const generatedVisualCount = brolls.filter((broll) => broll.source === "generated").length;
    const unboundVisualCount = brolls.filter((broll) =>
      broll.source !== "generated" &&
      !(typeof broll.libraryClipId === "string" && broll.libraryClipId.trim()),
    ).length;
    const authorizedAssetIds = [...new Set(line.assetIds.map((item) => item.trim()).filter(Boolean))].sort();
    const expectedTextHash = normalizedTextHash(line.spokenText);
    const expectedHashes = expectedSpokenTextHashes(line.spokenText);
    const actualText = typeof segment?.text === "string"
      ? segment.text.replace(/\s+/g, " ").trim()
      : null;
    const actualTextHash = actualText === null ? null : sha256(actualText);
    const continuation = line.continuePreviousVisual === true;
    const authorizedAssetsUsed = actualAssetIds.length > 0 &&
      actualAssetIds.every((assetId) => authorizedAssetIds.includes(assetId));
    // Operator speed mode: an AI-concept line whose generation was blocked by
    // the upstream content filter may be covered by a library clip instead
    // (the operator's broll hierarchy ranks library above AI). Only the
    // ai-concept rule relaxes; authorized-asset and continuation lines are
    // unaffected, and unbound visuals stay forbidden.
    const speedMode = process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1";
    // Speed mode also tolerates an EMPTY ai-concept line: when the filter
    // blocks generation and no library clip clears the relevance bar, a
    // gameplay gap beats pasting an irrelevant panel (operator's standing
    // relevance complaint) and beats failing the whole row.
    const aiConceptSatisfied = speedMode
      ? (generatedVisualCount >= 1 || actualAssetIds.length >= 1 || brolls.length === 0) && unboundVisualCount === 0
      : generatedVisualCount >= 1 && actualAssetIds.length === 0 && unboundVisualCount === 0;
    const visualBindingValid = continuation
      // Speed mode: a continuation line may carry a reaction meme from the
      // library instead of a bare gameplay gap (operator: too empty).
      ? (brolls.length === 0 ||
        (speedMode && actualAssetIds.length >= 1 && generatedVisualCount === 0 && unboundVisualCount === 0))
      : authorizedAssetIds.length > 0
        ? authorizedAssetsUsed && generatedVisualCount === 0 && unboundVisualCount === 0
        : line.allowAiConcept === true && aiConceptSatisfied;
    const valid = actualTextHash !== null && expectedHashes.has(actualTextHash) && visualBindingValid;
    if (!valid) {
      issues.push(`Rendered line ${line.lineNumber} does not match its reserved visual contract.`);
    }
    return {
      lineNumber: line.lineNumber,
      spokenTextSha256: expectedTextHash,
      actualSpokenTextSha256: actualTextHash,
      expectation: line.expectation,
      slot: line.slot,
      authorizedAssetIds,
      actualAssetIds,
      generatedVisualCount,
      unboundVisualCount,
      allowAiConcept: line.allowAiConcept,
      continuePreviousVisual: continuation,
      valid,
    };
  });
  if (
    props.segments.length !== contract.lines.length ||
    segmentsByLine.size !== contract.lines.length
  ) {
    issues.push("Rendered segment count does not match the reserved visual contract.");
  }
  return {
    version: contract.version,
    companyId,
    scriptSha256: contract.scriptSha256,
    contractDigest: exclusiveVisualContractDigest(contract),
    bindingValid: issues.length === 0 && lines.every((line) => line.valid),
    issues: [...new Set(issues)],
    lines,
  };
}

/** Binds every rendered line to the exact server-reserved contract row. */
export function buildCompositionContractBindingAudit(
  props: CompositionProps,
  selection: CompositionSelection,
): CompositionContractBindingAudit | undefined {
  const contract = selection.qualityContract;
  if (!contract) return undefined;
  return buildBindingAudit(
    props,
    selection.companyId,
    contract,
    validateExclusiveVisualContractBinding(contract, selection.companyId, selection.script),
  );
}

/** Validates the digest-bound authority embedded in persisted render props.
 * The original writer formatting is unavailable at render time, so the
 * authority is checked against the exact persisted line order, speakers,
 * spoken text, visual ownership, and current production plan. */
export function buildPersistedCompositionContractBindingAudit(
  props: CompositionProps,
  companyId: string,
): CompositionContractBindingAudit | undefined {
  const authority = props.authoritativeQualityContract;
  if (authority === undefined) return undefined;
  if (!isExclusiveVisualContractAuthority(authority)) {
    throw new Error("Persisted authoritative exclusive visual contract is malformed or has an invalid digest.");
  }
  const contract = authority.contract;
  const reconstructedScript = compositionScript(props);
  const issues = validateExclusiveVisualContractBinding(
    contract,
    companyId,
    reconstructedScript,
  );
  if (contract.authoringPlanVersion !== EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION) {
    issues.push("Persisted authoritative exclusive visual contract is not the current production plan.");
  }
  return buildBindingAudit(props, companyId, contract, issues);
}
