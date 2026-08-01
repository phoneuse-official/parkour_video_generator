import { resolveAnthropicMessagesUrl } from "@/lib/_node/anthropicClient";
import { resolveOpenAIBaseUrl } from "@/lib/_node/openaiConfig";
import type { ExclusiveScriptRow } from "@/lib/exclusiveBatchWorkbook";
import {
  exclusiveScriptFingerprint,
  validateExclusiveBatchScript,
} from "@/lib/exclusiveBatchQuality";
import {
  ExclusiveRenderPreflightError,
  rebuildExclusiveRenderQualityContract,
} from "@/lib/exclusiveRenderQuality";
import { exclusiveGoldenProductionAssignments } from "@/lib/exclusiveGoldenCorpus";
import { exclusiveScriptProvenanceIssues } from "@/lib/exclusiveScriptProvenance";
import {
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  isTopicAuthoredExclusiveContract,
  validateExclusiveVisualContractBinding,
} from "@/lib/exclusiveVisualContract";
import { parseScript } from "@/lib/parseScript";
import {
  sourceFreeInventoryModel,
  sourceFreeInventoryReviewModel,
  validateProductionInventoryScript,
} from "@/lib/scriptGeneration";

export type ExclusiveProductionInventoryRejection = {
  number: number;
  issues: string[];
};

export type ExclusiveProductionInventoryAssessment = {
  total: number;
  producible: number;
  invalid: number;
  producibleRows: ExclusiveScriptRow[];
  rejected: ExclusiveProductionInventoryRejection[];
};

export type ExclusiveCurrentInventoryAssessmentOptions = {
  rebuildCurrentContract?: typeof rebuildExclusiveRenderQualityContract;
};

function requiresVisualQualityContract(clientId: string): boolean {
  return clientId === "dapital" || clientId === "cluely";
}

function requiredAuthoringAuthorityIssues(
  clientId: string,
  row: ExclusiveScriptRow,
): string[] {
  if (!requiresVisualQualityContract(clientId)) return [];
  if (!row.qualityContract) {
    return ["An approved visual quality contract bound to this script is required for production inventory."];
  }
  const issues: string[] = [];
  if (
    row.qualityContract.authoringPlanVersion !==
      EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION
  ) {
    issues.push(
      `Production inventory requires explicit ${EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION} authoring authority.`,
    );
  }
  if (parseScript(row.script).length !== 12) {
    issues.push(
      `Production inventory under ${EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION} requires exactly 12 dialogue lines.`,
    );
  }
  if (!Number.isInteger(row.number) || row.number < 1) return issues;
  const expectedReferenceId = exclusiveGoldenProductionAssignments(
    clientId,
    row.number,
    1,
  )[0]?.referenceId;
  if (!expectedReferenceId) {
    return [
      ...issues,
      "Production inventory cannot resolve the reserved golden reference for this script number.",
    ];
  }
  const angleReferenceId = /^(G\d{2})\b/i.exec(row.angle.trim())?.[1]?.toUpperCase();
  return [
    ...issues,
    ...(angleReferenceId === expectedReferenceId
      ? []
      : [`Production inventory angle must begin with reserved reference ${expectedReferenceId} for script #${row.number}.`]),
    ...(row.qualityContract.referenceId === expectedReferenceId
      ? []
      : [`Visual contract reference ${row.qualityContract.referenceId || "(blank)"} does not match reserved reference ${expectedReferenceId} for script #${row.number}.`]),
  ];
}

/** The single pre-render authority for deciding whether a workbook row may
 * enter Exclusive production. A legacy row remains readable in its workbook,
 * but it cannot consume a production reservation until it has a structurally
 * valid, approved contract bound to this exact company and script text. */
export function exclusiveProductionInventoryRowIssues(
  clientId: string,
  row: ExclusiveScriptRow,
): string[] {
  const quality = validateExclusiveBatchScript(
    clientId,
    row.script,
    // Topic-card scope: `topicId` (script authored from a harvested news card)
    // grants the external-fact allowance on its own; a screenshot receipt is an
    // optional upgrade, not the entry condition.
    isTopicAuthoredExclusiveContract(row.qualityContract) ||
      row.qualityContract?.lines.some((line) => Boolean(line.sourceReceiptId))
      ? {
          allowReceiptedExternalFacts: true,
          ...(row.qualityContract?.integrationStyle === "none" ? { contentOnly: true } : {}),
        }
      : (row.qualityContract?.integrationStyle === "none" ? { contentOnly: true } : {}),
  );
  return [...new Set([
    ...quality.errors,
    ...validateProductionInventoryScript(clientId, row.script, row.qualityContract),
    ...requiredAuthoringAuthorityIssues(clientId, row),
  ])];
}

/** Mirrors batch selection's duplicate semantics: an invalid historical row
 * does not prevent a later valid replacement from becoming producible. */
export function assessExclusiveProductionInventory(
  clientId: string,
  rows: readonly ExclusiveScriptRow[],
): ExclusiveProductionInventoryAssessment {
  const seenNumbers = new Set<number>();
  const seenFingerprints = new Set<string>();
  const producibleRows: ExclusiveScriptRow[] = [];
  const rejected: ExclusiveProductionInventoryRejection[] = [];

  for (const row of rows) {
    const fingerprint = exclusiveScriptFingerprint(row.script);
    const issues = exclusiveProductionInventoryRowIssues(clientId, row);
    if (!Number.isInteger(row.number) || row.number < 1) {
      issues.push("The workbook row has an invalid production number.");
    }
    if (!fingerprint) {
      issues.push("The workbook row has no script fingerprint.");
    } else if (seenFingerprints.has(fingerprint)) {
      issues.push("The workbook row duplicates a producible script.");
    }
    if (seenNumbers.has(row.number)) {
      issues.push("The workbook row duplicates a producible script number.");
    }

    const uniqueIssues = [...new Set(issues)];
    if (uniqueIssues.length > 0) {
      rejected.push({ number: row.number, issues: uniqueIssues });
      continue;
    }

    seenNumbers.add(row.number);
    seenFingerprints.add(fingerprint);
    producibleRows.push(row);
  }

  return {
    total: rows.length,
    producible: producibleRows.length,
    invalid: rejected.length,
    producibleRows,
    rejected,
  };
}

export function currentExclusiveScriptProvenanceIssues(
  clientId: string,
  row: ExclusiveScriptRow,
): string[] {
  if (!requiresVisualQualityContract(clientId)) return [];
  try {
    const expectedWriterModel = sourceFreeInventoryModel(
      clientId,
      process.env.EXCLUSIVE_SCRIPT_GENERATION_MODEL,
    );
    const expectedReviewerModel = sourceFreeInventoryReviewModel(
      clientId,
      process.env.EXCLUSIVE_SCRIPT_REVIEW_MODEL,
    );
    if (!expectedWriterModel || !expectedReviewerModel) {
      return ["The required Exclusive script model route could not be resolved."];
    }
    return exclusiveScriptProvenanceIssues({
      value: row.scriptProvenance,
      script: row.script,
      expectedWriterModel,
      expectedReviewerModel,
      expectedWriterEndpointOrigin: new URL(resolveAnthropicMessagesUrl()).origin,
      expectedReviewerEndpointOrigin: new URL(resolveOpenAIBaseUrl()).origin,
    });
  } catch (error) {
    return [
      `Current script model route assessment failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    ];
  }
}

function currentInventoryRebuildIssues(error: unknown): string[] {
  if (error instanceof ExclusiveRenderPreflightError) {
    return [...new Set([
      `Current server asset inventory cannot produce this script: ${error.message}`,
      ...error.issues,
    ])];
  }
  return [
    `Current server asset inventory assessment failed: ${
      error instanceof Error ? error.message : String(error)
    }`,
  ];
}

/** Production reservation assessment. Unlike the synchronous structural
 * check above (kept for freshly generated supply chunks), this rebuilds every
 * script/provenance-eligible Dapital/Cluely row against the server's current
 * approved asset inventory. It performs no provider, TTS, or media calls.
 * Successful rows are cloned with the rebuilt contract; workbook rows remain
 * untouched historical input. */
export async function assessCurrentExclusiveProductionInventory(
  clientId: string,
  rows: readonly ExclusiveScriptRow[],
  options: ExclusiveCurrentInventoryAssessmentOptions = {},
): Promise<ExclusiveProductionInventoryAssessment> {
  const rebuild = options.rebuildCurrentContract ?? rebuildExclusiveRenderQualityContract;
  const seenNumbers = new Set<number>();
  const seenFingerprints = new Set<string>();
  const producibleRows: ExclusiveScriptRow[] = [];
  const rejected: ExclusiveProductionInventoryRejection[] = [];

  for (const row of rows) {
    const fingerprint = exclusiveScriptFingerprint(row.script);
    // Legacy rows remain readable history, but current paid production still
    // requires an exact script-bound current-version authority before it may
    // be rebuilt against the server's approved inventory.
    const issues = exclusiveProductionInventoryRowIssues(clientId, row);
    issues.push(...currentExclusiveScriptProvenanceIssues(clientId, row));
    if (!Number.isInteger(row.number) || row.number < 1) {
      issues.push("The workbook row has an invalid production number.");
    }
    if (!fingerprint) {
      issues.push("The workbook row has no script fingerprint.");
    } else if (seenFingerprints.has(fingerprint)) {
      issues.push("The workbook row duplicates a producible script.");
    }
    if (seenNumbers.has(row.number)) {
      issues.push("The workbook row duplicates a producible script number.");
    }
    if (issues.length > 0) {
      rejected.push({ number: row.number, issues: [...new Set(issues)] });
      continue;
    }

    let currentRow = row;
    if (requiresVisualQualityContract(clientId)) {
      try {
        const currentContract = await rebuild({
          companyId: clientId,
          script: row.script,
          scriptMode: "soft_ad_short",
          enableBroll: true,
          submittedContract: row.qualityContract,
          referenceId: row.qualityContract?.referenceId ?? "production-inventory",
        });
        if (!currentContract) {
          throw new Error("The current exclusive visual contract was not produced.");
        }
        const currentIssues = validateExclusiveVisualContractBinding(
          currentContract,
          clientId,
          row.script,
        );
        if (currentIssues.length > 0) {
          throw new Error(currentIssues.join(" "));
        }
        if (
          currentContract.referenceId !== row.qualityContract?.referenceId ||
          currentContract.authoringPlanVersion !==
            EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION ||
          currentContract.authoringPlanVersion !==
            row.qualityContract?.authoringPlanVersion
        ) {
          throw new Error(
            "Current inventory rebuild did not preserve the exact same-reference semantic visual authority.",
          );
        }
        currentRow = { ...row, qualityContract: currentContract };
      } catch (error) {
        rejected.push({
          number: row.number,
          issues: currentInventoryRebuildIssues(error),
        });
        continue;
      }
    }

    seenNumbers.add(row.number);
    seenFingerprints.add(fingerprint);
    producibleRows.push(currentRow);
  }

  return {
    total: rows.length,
    producible: producibleRows.length,
    invalid: rejected.length,
    producibleRows,
    rejected,
  };
}
