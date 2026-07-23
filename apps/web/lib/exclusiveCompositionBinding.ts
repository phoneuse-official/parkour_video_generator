import "server-only";

import { createHash } from "node:crypto";

import {
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  exclusiveVisualContractDigest,
  isExclusiveVisualContractAuthority,
  validateExclusiveVisualContractBinding,
  type ExclusiveVisualContract,
} from "@/lib/exclusiveVisualContract";
import {
  dapitalCandidateSemanticRelevance,
  resolveBrandLibraryClipAuthority,
  type BrandLibraryClipAuthority,
} from "@/lib/dapitalBrollLibrary";
import { prepareTtsText } from "@/lib/ttsText";
import type { FrameBroll, MainCompositionInputProps } from "@/lib/types";

export type CompositionAssetAuthorityBinding = {
  clipId: string;
  url: string;
  contentSha256: string;
  sourceManifestSha256: string;
  valid: boolean;
  issues: string[];
};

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
  assetAuthorityBindings?: CompositionAssetAuthorityBinding[];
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
  speedMode?: boolean;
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
  speedMode: boolean,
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
    selection.speedMode ?? process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1",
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
  return buildBindingAudit(
    props,
    companyId,
    contract,
    issues,
    process.env.PARKOURFORGE_SKIP_FINAL_GATE === "1",
  );
}

function normalizedAssetPath(value: string): string | null {
  try {
    const pathname = new URL(value, "http://parkourforge.local").pathname;
    return pathname
      .split("/")
      .map((part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          return part;
        }
      })
      .join("/");
  } catch {
    return null;
  }
}

function authorityMetadataIssues(
  broll: FrameBroll,
  authority: BrandLibraryClipAuthority,
  expectedSlot: string,
): string[] {
  const issues: string[] = [];
  if (normalizedAssetPath(broll.url) !== normalizedAssetPath(authority.canonicalUrl)) {
    issues.push(`URL is not the canonical served file for ${authority.clipId}.`);
  }
  if (broll.source !== "manual") {
    issues.push(`Library clip ${authority.clipId} is not marked as a manual curated asset.`);
  }
  if (broll.sourceManifest !== authority.sourceManifest) {
    issues.push(`Library clip ${authority.clipId} carries the wrong source manifest.`);
  }
  if (broll.rightsStatus !== authority.rightsStatus ||
      broll.allowedUse !== authority.allowedUse ||
      broll.qaStatus !== authority.qaStatus ||
      broll.approvalBasis !== authority.approvalBasis) {
    issues.push(`Library clip ${authority.clipId} carries non-authoritative rights or QA metadata.`);
  }
  if (!authority.librarySlotTypes.includes(expectedSlot as never)) {
    issues.push(`Library clip ${authority.clipId} is not approved for slot ${expectedSlot}.`);
  }
  if (broll.sopSlotType !== expectedSlot) {
    issues.push(`Library clip ${authority.clipId} is mounted as ${broll.sopSlotType ?? "untyped"}, not ${expectedSlot}.`);
  }
  const claimedSlots = [...new Set(broll.librarySlotTypes ?? [])].sort();
  const authoritySlots = [...authority.librarySlotTypes].sort();
  if (
    claimedSlots.length !== authoritySlots.length ||
    claimedSlots.some((slot, index) => slot !== authoritySlots[index])
  ) {
    issues.push(`Library clip ${authority.clipId} carries non-authoritative slot metadata.`);
  }
  return issues;
}

/** Async production binding audit. In addition to the structural contract
 * rules, every library clip id is resolved through the server-owned manifest,
 * canonical cache URL, rights snapshot, and physical content digest. */
export async function buildVerifiedCompositionContractBindingAudit(
  props: CompositionProps,
  selection: CompositionSelection,
): Promise<CompositionContractBindingAudit | undefined> {
  const audit = buildCompositionContractBindingAudit(props, selection);
  const contract = selection.qualityContract;
  if (!audit || !contract) return audit;
  const segmentsByLine = new Map(props.segments.map((segment) => [segment.lineNumber, segment]));
  for (const contractLine of contract.lines) {
    const storedLine = audit.lines.find((line) => line.lineNumber === contractLine.lineNumber);
    const segment = segmentsByLine.get(contractLine.lineNumber);
    if (!storedLine || !segment) continue;
    const bindings: CompositionAssetAuthorityBinding[] = [];
    for (const broll of segmentBrolls(segment)) {
      const clipId = broll.libraryClipId?.trim();
      if (!clipId) continue;
      const authority = await resolveBrandLibraryClipAuthority(selection.companyId, clipId);
      const bindingIssues = authority
        ? authorityMetadataIssues(broll, authority, contractLine.slot)
        : [`Library clip id ${clipId} does not resolve in the current ${selection.companyId} authority.`];
      if (
        authority &&
        contractLine.assetIds.length === 0 &&
        contractLine.allowAiConcept === true &&
        contractLine.slot === "concept_visual"
      ) {
        const relevance = dapitalCandidateSemanticRelevance(authority, contractLine.spokenText);
        if (relevance.keywordOverlap < 1) {
          bindingIssues.push(
            `Speed fallback clip ${clipId} has no deterministic semantic overlap with line ${contractLine.lineNumber}.`,
          );
        }
      }
      bindings.push({
        clipId,
        url: broll.url,
        contentSha256: authority?.contentSha256 ?? "",
        sourceManifestSha256: authority?.sourceManifestSha256 ?? "",
        valid: bindingIssues.length === 0,
        issues: bindingIssues,
      });
      if (bindingIssues.length > 0) {
        storedLine.valid = false;
        audit.issues.push(...bindingIssues.map((issue) => `Line ${contractLine.lineNumber}: ${issue}`));
      }
    }
    storedLine.assetAuthorityBindings = bindings;
  }
  audit.issues = [...new Set(audit.issues)];
  audit.bindingValid = audit.issues.length === 0 && audit.lines.every((line) => line.valid);
  return audit;
}
