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
import { exclusiveScriptProvenanceIssues } from "@/lib/exclusiveScriptProvenance";
import { validateExclusiveVisualContractBinding } from "@/lib/exclusiveVisualContract";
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

/** The single pre-render authority for deciding whether a workbook row may
 * enter Exclusive production. A legacy row remains readable in its workbook,
 * but it cannot consume a production reservation until it has a structurally
 * valid, approved contract bound to this exact company and script text. */
export function exclusiveProductionInventoryRowIssues(
  clientId: string,
  row: ExclusiveScriptRow,
): string[] {
  const quality = validateExclusiveBatchScript(clientId, row.script);
  return [...new Set([
    ...quality.errors,
    ...validateProductionInventoryScript(clientId, row.script, row.qualityContract),
    ...(requiresVisualQualityContract(clientId) && !row.qualityContract
      ? ["An approved visual quality contract bound to this script is required for production inventory."]
      : []),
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
    // Historical contract shape is not authority here. Missing, malformed, or
    // script-misbound legacy contracts may still be salvaged when the current
    // server can build a complete plan without provider/TTS/media spend.
    const issues = requiresVisualQualityContract(clientId)
      ? [
          ...validateExclusiveBatchScript(clientId, row.script).errors,
          ...validateProductionInventoryScript(clientId, row.script),
        ]
      : exclusiveProductionInventoryRowIssues(clientId, row);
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
          // A historical contract can be malformed or bound to another script.
          // Preserve only its descriptive reference; rebuild all authority from
          // the current approved asset inventory.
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
