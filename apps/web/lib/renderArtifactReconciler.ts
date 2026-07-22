import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import { parseTrailingRepairSuffix } from "@/lib/renderArtifactMaintenance";
import {
  evaluatePublishGate,
  insertRenderArtifactIfMissing,
  reconcileRenderArtifactAvailability,
  type ArtifactPipeline,
  type RenderArtifact,
} from "@/lib/renderArtifactStore";
import type { TwelveLabsGateReport } from "@/lib/types";

type ReconcileSummary = {
  scanned: number;
  indexed: number;
  unchanged: number;
  pass: number;
  repair: number;
  fail: number;
  unscored: number;
  superseded: number;
  availability: {
    checked: number;
    missing: number;
    restored: number;
    unchanged: number;
  };
  errors: string[];
  artifacts: RenderArtifact[];
};

type HistoricalRenderCandidate = HistoricalRenderClassification & {
  filePath: string;
  variantId: string;
  baseVariantId: string;
  repairRound: number;
};

export type HistoricalRenderClassification = {
  pipeline: ArtifactPipeline;
  companyId?: string;
  groupId: string;
};

export function classifyHistoricalRender(
  filePath: string,
  exclusiveCompanyHint?: string,
): HistoricalRenderClassification {
  const file = path.basename(filePath).toLowerCase();
  const productionMatch = /^([a-z0-9][a-z0-9_-]*)-auto-/.exec(file);
  if (productionMatch) {
    const companyId = productionMatch[1];
    return { pipeline: "production", companyId, groupId: `production:${companyId}` };
  }
  const exclusiveMatch = /^(dapital|cluely)-/.exec(file);
  if (exclusiveMatch) {
    const companyId = exclusiveMatch[1];
    return { pipeline: "exclusive", companyId, groupId: `exclusive:${companyId}` };
  }
  if (exclusiveCompanyHint) {
    return {
      pipeline: "exclusive",
      companyId: exclusiveCompanyHint,
      groupId: `exclusive:${exclusiveCompanyHint}`,
    };
  }
  const companyId = file.split("-")[0] || undefined;
  return {
    pipeline: "production",
    companyId,
    groupId: `production:${companyId ?? "historical"}`,
  };
}

function stableId(pipeline: ArtifactPipeline, filePath: string): string {
  return `${pipeline}:${createHash("sha1").update(path.resolve(filePath)).digest("hex").slice(0, 24)}`;
}

function isFinalMp4(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".mp4") &&
    !lower.includes(".vetoed.mp4") &&
    !lower.includes("qa-neutral") &&
    !lower.includes("-muted.mp4") &&
    !lower.includes("-motion.mp4") &&
    !lower.includes(".aivideo");
}

export function isHistoricalRenderCandidate(filePath: string): boolean {
  return !path.resolve(filePath).split(path.sep).includes("_smoke") && isFinalMp4(path.basename(filePath));
}

async function listFinalMp4s(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const rows = await Promise.all(entries.map(async (entry): Promise<string[]> => {
      const target = path.join(root, entry.name);
      if (entry.isDirectory()) return listFinalMp4s(target);
      return entry.isFile() && isFinalMp4(entry.name) ? [target] : [];
    }));
    return rows.flat();
  } catch {
    return [];
  }
}

async function readGate(videoPath: string): Promise<TwelveLabsGateReport | null> {
  try {
    const payload = JSON.parse(await readFile(videoPath.replace(/\.mp4$/i, ".twelvelabs-qa.json"), "utf8"));
    return payload && typeof payload === "object" ? payload as TwelveLabsGateReport : null;
  } catch {
    return null;
  }
}

function variantFromFile(file: string, companyId?: string): string {
  return file
    .replace(/\.mp4$/i, "")
    .replace(companyId ? new RegExp(`^${companyId}-`, "i") : /^/, "")
    .toLowerCase();
}

async function indexFile(params: {
  filePath: string;
  pipeline: ArtifactPipeline;
  companyId?: string;
  groupId: string;
  batchId?: string;
  variantId: string;
  repairRound: number;
  parentArtifactId?: string;
}): Promise<{ artifact: RenderArtifact; inserted: boolean }> {
  const info = await stat(params.filePath);
  const report = await readGate(params.filePath);
  const gate = evaluatePublishGate(report);
  return insertRenderArtifactIfMissing({
    id: stableId(params.pipeline, params.filePath),
    variantId: params.variantId,
    companyId: params.companyId,
    pipeline: params.pipeline,
    role: params.repairRound > 0 ? "repair" : "render",
    parentArtifactId: params.parentArtifactId,
    batchId: params.batchId,
    groupId: params.groupId,
    title: params.variantId.replace(/-/g, " "),
    filePath: params.filePath,
    sizeBytes: info.size,
    qaStatus: gate.status,
    gateScore: gate.score ?? undefined,
    gateDecision: report?.decision,
    gateIssues: report?.issues ?? [],
    gateReportPath: report ? params.filePath.replace(/\.mp4$/i, ".twelvelabs-qa.json") : undefined,
    readyToPost: gate.readyToPost,
    repairRound: params.repairRound,
    metadata: {
      fileModifiedAt: info.mtime.toISOString(),
      reconciliation: true,
      publishGateReasons: gate.reasons,
    },
  });
}

function lineageScope(
  candidate: Pick<HistoricalRenderCandidate, "pipeline" | "companyId" | "groupId" | "baseVariantId">,
): string {
  return JSON.stringify([
    candidate.pipeline,
    candidate.companyId?.trim().toLowerCase() ?? null,
    candidate.groupId.trim().toLowerCase(),
    candidate.baseVariantId.trim().toLowerCase(),
  ]);
}

export async function reconcileRenderArtifacts(): Promise<ReconcileSummary> {
  const roots = new Map<string, Set<string>>();
  const addRoot = (value: string | undefined, exclusiveCompanyHint?: string) => {
    if (!value?.trim()) return;
    const root = path.resolve(value.trim());
    const hints = roots.get(root) ?? new Set<string>();
    if (exclusiveCompanyHint) hints.add(exclusiveCompanyHint);
    roots.set(root, hints);
  };
  addRoot(process.env.DAPITAL_RENDER_DIR, "dapital");
  addRoot(process.env.CLUELY_RENDER_DIR, "cluely");
  addRoot(GENERATED_RENDERS_DIR);

  const candidates: HistoricalRenderCandidate[] = [];
  const errors: string[] = [];
  const seenPaths = new Set<string>();
  for (const [root, hints] of roots) {
    const exclusiveCompanyHint = hints.size === 1 ? [...hints][0] : undefined;
    for (const rawFilePath of await listFinalMp4s(root)) {
      const filePath = path.resolve(rawFilePath);
      if (seenPaths.has(filePath) || !isHistoricalRenderCandidate(filePath)) continue;
      seenPaths.add(filePath);
      const classification = classifyHistoricalRender(filePath, exclusiveCompanyHint);
      const variantId = variantFromFile(path.basename(filePath), classification.companyId);
      const repair = parseTrailingRepairSuffix(variantId);
      candidates.push({
        ...classification,
        filePath,
        variantId,
        baseVariantId: repair?.baseVariantId ?? variantId,
        repairRound: repair?.repairRound ?? 0,
      });
    }
  }

  candidates.sort((left, right) =>
    lineageScope(left).localeCompare(lineageScope(right)) ||
    left.repairRound - right.repairRound ||
    left.filePath.localeCompare(right.filePath));

  const artifacts: RenderArtifact[] = [];
  const canonicalByScopeAndRound = new Map<string, Map<number, Set<string>>>();
  let indexed = 0;
  let unchanged = 0;
  for (const candidate of candidates) {
    const scope = lineageScope(candidate);
    const byRound = canonicalByScopeAndRound.get(scope) ?? new Map<number, Set<string>>();
    let parentArtifactId: string | undefined;
    if (candidate.repairRound > 0) {
      const nearestLowerRound = [...byRound.keys()]
        .filter((round) => round < candidate.repairRound)
        .sort((left, right) => right - left)[0];
      const parents = nearestLowerRound === undefined ? undefined : byRound.get(nearestLowerRound);
      if (!parents || parents.size !== 1) {
        const reason = !parents
          ? "no lower-round parent was indexed"
          : `nearest lower round has ${parents.size} canonical candidates`;
        errors.push(`${candidate.filePath}: repair lineage is ambiguous (${reason}).`);
        continue;
      }
      parentArtifactId = [...parents][0];
    }
    try {
      const result = await indexFile({ ...candidate, parentArtifactId });
      artifacts.push(result.artifact);
      const canonicalIds = byRound.get(candidate.repairRound) ?? new Set<string>();
      canonicalIds.add(result.artifact.id);
      byRound.set(candidate.repairRound, canonicalIds);
      canonicalByScopeAndRound.set(scope, byRound);
      if (result.inserted) indexed += 1;
      else unchanged += 1;
    } catch (error) {
      errors.push(`${candidate.filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const availability = reconcileRenderArtifactAvailability();
  return {
    scanned: candidates.length,
    indexed,
    unchanged,
    pass: artifacts.filter((item) => item.qaStatus === "pass").length,
    repair: artifacts.filter((item) => item.qaStatus === "repair").length,
    fail: artifacts.filter((item) => item.qaStatus === "fail").length,
    unscored: artifacts.filter((item) => item.qaStatus === "unscored").length,
    superseded: artifacts.filter((item) => item.qaStatus === "superseded").length,
    availability,
    errors,
    artifacts,
  };
}
