import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

import {
  getRenderArtifact,
  listRenderArtifacts,
  markArtifactSuperseded,
  upsertRenderArtifact,
  withRenderArtifactTransaction,
  type ArtifactPipeline,
  type RenderArtifact,
} from "@/lib/renderArtifactStore";

const MAINTAINED_PIPELINES = new Set<ArtifactPipeline>(["exclusive", "production"]);

export type RepairLineageMaintenanceAction = {
  artifactId: string;
  variantId: string;
  previousParentArtifactId?: string;
  parentArtifactId?: string;
  previousRepairRound: number;
  repairRound: number;
};

export type DuplicateArtifactMaintenanceAction = {
  artifactId: string;
  supersededBy: string;
  sha256: string;
  artifactMtimeMs: number;
  successorMtimeMs: number;
};

export type RenderArtifactMaintenancePlan = {
  safeToApply: boolean;
  scannedArtifacts: number;
  checkedActiveFiles: number;
  repairLineage: RepairLineageMaintenanceAction[];
  duplicateArtifacts: DuplicateArtifactMaintenanceAction[];
  errors: string[];
};

export type RenderArtifactMaintenanceResult = {
  appliedRepairLineage: number;
  appliedDuplicateArtifacts: number;
  plan: RenderArtifactMaintenancePlan;
};

type RepairSuffix = {
  baseVariantId: string;
  repairRound: number;
};

type CheckedFile = {
  artifact: RenderArtifact;
  mtimeMs: number;
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Only a contiguous tail of one or more `-repairN` suffixes is lineage.
 * Internal text such as `repair1-hook` is intentionally ignored. */
export function parseTrailingRepairSuffix(variantId: string): RepairSuffix | null {
  const tail = /((?:-repair\d+)+)$/i.exec(variantId)?.[1];
  if (!tail) return null;
  const rounds = [...tail.matchAll(/-repair(\d+)/gi)].map((match) => Number(match[1]));
  const repairRound = rounds.at(-1);
  const baseVariantId = variantId.slice(0, -tail.length);
  if (!baseVariantId || !Number.isSafeInteger(repairRound) || (repairRound ?? 0) < 1) return null;
  return { baseVariantId, repairRound: repairRound! };
}

function listAllArtifacts(): RenderArtifact[] {
  const artifacts: RenderArtifact[] = [];
  const seen = new Set<string>();
  let before: string | undefined;
  let beforeId: string | undefined;
  while (true) {
    const page = listRenderArtifacts({ before, beforeId, limit: 501 });
    if (page.length === 0) break;
    for (const artifact of page) {
      if (seen.has(artifact.id)) {
        throw new Error(`Artifact pagination repeated ${artifact.id}.`);
      }
      seen.add(artifact.id);
      artifacts.push(artifact);
    }
    if (page.length < 501) break;
    const last = page.at(-1)!;
    before = last.updatedAt;
    beforeId = last.id;
  }
  return artifacts;
}

function scopeKey(artifact: RenderArtifact, baseVariantId: string): string {
  return canonicalJson([
    artifact.pipeline,
    artifact.companyId?.trim().toLowerCase() ?? null,
    artifact.groupId.trim().toLowerCase(),
    baseVariantId.trim().toLowerCase(),
  ]);
}

function duplicateKey(artifact: RenderArtifact): string {
  return canonicalJson({
    pipeline: artifact.pipeline,
    companyId: artifact.companyId ?? null,
    groupId: artifact.groupId,
    variantId: artifact.variantId,
    role: artifact.role,
    qaStatus: artifact.qaStatus,
    gateScore: artifact.gateScore ?? null,
    gateDecision: artifact.gateDecision ?? null,
    gateIssues: artifact.gateIssues,
    readyToPost: artifact.readyToPost,
    repairRound: artifact.repairRound,
    sizeBytes: artifact.sizeBytes,
  });
}

function checkActiveFiles(artifacts: RenderArtifact[], errors: string[]): Map<string, CheckedFile> {
  const checked = new Map<string, CheckedFile>();
  for (const artifact of artifacts) {
    if (artifact.qaStatus === "superseded") continue;
    try {
      const info = statSync(artifact.filePath);
      if (!info.isFile()) {
        errors.push(`Artifact file is not a regular file: ${artifact.id} (${artifact.filePath}).`);
        continue;
      }
      if (info.size !== artifact.sizeBytes) {
        errors.push(
          `Artifact size mismatch: ${artifact.id} records ${artifact.sizeBytes}, file has ${info.size} (${artifact.filePath}).`,
        );
        continue;
      }
      checked.set(artifact.id, { artifact, mtimeMs: info.mtimeMs });
    } catch (error) {
      errors.push(
        `Artifact file cannot be inspected: ${artifact.id} (${artifact.filePath}): ${error instanceof Error ? error.message : String(error)}.`,
      );
    }
  }
  return checked;
}

function planDuplicateArtifacts(
  checked: Map<string, CheckedFile>,
  errors: string[],
): DuplicateArtifactMaintenanceAction[] {
  const strictGroups = new Map<string, CheckedFile[]>();
  for (const item of checked.values()) {
    const key = duplicateKey(item.artifact);
    const group = strictGroups.get(key) ?? [];
    group.push(item);
    strictGroups.set(key, group);
  }

  const actions: DuplicateArtifactMaintenanceAction[] = [];
  for (const group of strictGroups.values()) {
    if (group.length < 2) continue;
    const byHash = new Map<string, CheckedFile[]>();
    for (const item of group) {
      try {
        // Hash only strict metadata/size candidates. Stat every active artifact
        // above, but avoid reading every historical video twice during apply.
        const contents = readFileSync(item.artifact.filePath);
        const after = statSync(item.artifact.filePath);
        if (
          !after.isFile() || contents.length !== item.artifact.sizeBytes ||
          after.size !== item.artifact.sizeBytes || after.mtimeMs !== item.mtimeMs
        ) {
          throw new Error("file changed while it was being hashed");
        }
        const sha256 = createHash("sha256").update(contents).digest("hex");
        const matches = byHash.get(sha256) ?? [];
        matches.push(item);
        byHash.set(sha256, matches);
      } catch (error) {
        errors.push(
          `Artifact file cannot be hashed: ${item.artifact.id} (${item.artifact.filePath}): ${error instanceof Error ? error.message : String(error)}.`,
        );
      }
    }
    for (const [sha256, duplicates] of byHash) {
      if (duplicates.length < 2) continue;
      const newestMtime = Math.max(...duplicates.map((item) => item.mtimeMs));
      const newest = duplicates.filter((item) => item.mtimeMs === newestMtime);
      if (newest.length !== 1) {
        errors.push(
          `Duplicate artifacts have no unique newest file (${newest.map((item) => item.artifact.id).sort().join(", ")}).`,
        );
        continue;
      }
      const successor = newest[0];
      for (const duplicate of duplicates) {
        if (duplicate.artifact.id === successor.artifact.id) continue;
        actions.push({
          artifactId: duplicate.artifact.id,
          supersededBy: successor.artifact.id,
          sha256,
          artifactMtimeMs: duplicate.mtimeMs,
          successorMtimeMs: successor.mtimeMs,
        });
      }
    }
  }
  return actions.sort((left, right) => left.artifactId.localeCompare(right.artifactId));
}

function planRepairLineage(
  artifacts: RenderArtifact[],
  duplicateActions: DuplicateArtifactMaintenanceAction[],
  errors: string[],
): RepairLineageMaintenanceAction[] {
  const parsed = new Map<string, RepairSuffix>();
  const byScope = new Map<string, Map<number, RenderArtifact[]>>();
  const artifactById = new Map(artifacts.map((artifact) => [artifact.id, artifact] as const));
  for (const artifact of artifacts) {
    const suffix = parseTrailingRepairSuffix(artifact.variantId);
    const baseVariantId = suffix?.baseVariantId ?? artifact.variantId;
    const round = suffix?.repairRound ?? 0;
    if (suffix) parsed.set(artifact.id, suffix);
    const key = scopeKey(artifact, baseVariantId);
    const byRound = byScope.get(key) ?? new Map<number, RenderArtifact[]>();
    const candidates = byRound.get(round) ?? [];
    candidates.push(artifact);
    byRound.set(round, candidates);
    byScope.set(key, byRound);
  }

  const canonicalDuplicate = new Map(
    duplicateActions.map((action) => [action.artifactId, action.supersededBy] as const),
  );
  const actions: RepairLineageMaintenanceAction[] = [];
  for (const artifact of artifacts) {
    const suffix = parsed.get(artifact.id);
    if (!suffix) continue;
    const missingParent = !artifact.parentArtifactId?.trim();
    if (!missingParent && artifact.repairRound === suffix.repairRound) continue;

    let parentArtifactId = artifact.parentArtifactId;
    if (missingParent) {
      const rounds = byScope.get(scopeKey(artifact, suffix.baseVariantId));
      const lowerRounds = [...(rounds?.keys() ?? [])]
        .filter((round) => round < suffix.repairRound)
        .sort((left, right) => right - left);
      const parentRound = lowerRounds[0];
      if (parentRound === undefined) {
        errors.push(`Repair artifact has no lower-round parent: ${artifact.id} (${artifact.variantId}).`);
        continue;
      }
      const candidates = new Map<string, RenderArtifact>();
      for (const candidate of rounds?.get(parentRound) ?? []) {
        const canonicalId = canonicalDuplicate.get(candidate.id) ?? candidate.id;
        const canonical = artifactById.get(canonicalId) ?? candidate;
        candidates.set(canonical.id, canonical);
      }
      if (candidates.size !== 1) {
        errors.push(
          `Repair artifact has ambiguous round ${parentRound} parents: ${artifact.id} -> ${[...candidates.keys()].sort().join(", ")}.`,
        );
        continue;
      }
      parentArtifactId = [...candidates.keys()][0];
    }

    actions.push({
      artifactId: artifact.id,
      variantId: artifact.variantId,
      previousParentArtifactId: artifact.parentArtifactId,
      parentArtifactId,
      previousRepairRound: artifact.repairRound,
      repairRound: suffix.repairRound,
    });
  }
  return actions.sort((left, right) => left.artifactId.localeCompare(right.artifactId));
}

export function planRenderArtifactMaintenance(): RenderArtifactMaintenancePlan {
  const errors: string[] = [];
  let allArtifacts: RenderArtifact[];
  try {
    allArtifacts = listAllArtifacts();
  } catch (error) {
    return {
      safeToApply: false,
      scannedArtifacts: 0,
      checkedActiveFiles: 0,
      repairLineage: [],
      duplicateArtifacts: [],
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
  const artifacts = allArtifacts.filter((artifact) => MAINTAINED_PIPELINES.has(artifact.pipeline));
  const checked = checkActiveFiles(artifacts, errors);
  const duplicateArtifacts = planDuplicateArtifacts(checked, errors);
  const repairLineage = planRepairLineage(artifacts, duplicateArtifacts, errors);
  return {
    safeToApply: errors.length === 0,
    scannedArtifacts: artifacts.length,
    checkedActiveFiles: checked.size,
    repairLineage,
    duplicateArtifacts,
    errors: errors.sort(),
  };
}

function stablePlan(plan: RenderArtifactMaintenancePlan): string {
  return canonicalJson({
    safeToApply: plan.safeToApply,
    scannedArtifacts: plan.scannedArtifacts,
    checkedActiveFiles: plan.checkedActiveFiles,
    repairLineage: plan.repairLineage,
    duplicateArtifacts: plan.duplicateArtifacts,
    errors: plan.errors,
  });
}

export function applyRenderArtifactMaintenance(
  proposedPlan: RenderArtifactMaintenancePlan = planRenderArtifactMaintenance(),
): RenderArtifactMaintenanceResult {
  if (!proposedPlan.safeToApply) {
    throw new Error(`Render artifact maintenance is unsafe: ${proposedPlan.errors.join(" ")}`);
  }
  return withRenderArtifactTransaction(() => {
    // Rebuild the complete plan while holding the database write lock. This
    // catches stale DB rows, changed files and changed hashes before any write.
    const verifiedPlan = planRenderArtifactMaintenance();
    if (!verifiedPlan.safeToApply || stablePlan(verifiedPlan) !== stablePlan(proposedPlan)) {
      throw new Error("Render artifact maintenance plan changed before apply; no writes were committed.");
    }

    for (const action of verifiedPlan.repairLineage) {
      const current = getRenderArtifact(action.artifactId);
      if (!current) throw new Error(`Repair artifact disappeared before apply: ${action.artifactId}.`);
      upsertRenderArtifact({
        ...current,
        parentArtifactId: action.parentArtifactId,
        repairRound: action.repairRound,
      });
    }
    for (const action of verifiedPlan.duplicateArtifacts) {
      const current = getRenderArtifact(action.artifactId);
      const successor = getRenderArtifact(action.supersededBy);
      if (!current || !successor) {
        throw new Error(`Duplicate artifact changed before apply: ${action.artifactId}.`);
      }
      const updated = markArtifactSuperseded(current.id, successor.id);
      if (updated?.qaStatus !== "superseded" || updated.supersededBy !== successor.id) {
        throw new Error(`Duplicate artifact was not superseded: ${action.artifactId}.`);
      }
    }
    return {
      appliedRepairLineage: verifiedPlan.repairLineage.length,
      appliedDuplicateArtifacts: verifiedPlan.duplicateArtifacts.length,
      plan: verifiedPlan,
    };
  });
}
