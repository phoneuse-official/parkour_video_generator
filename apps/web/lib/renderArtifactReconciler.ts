import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import {
  evaluatePublishGate,
  insertRenderArtifactIfMissing,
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
  errors: string[];
  artifacts: RenderArtifact[];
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
}): Promise<{ artifact: RenderArtifact; inserted: boolean }> {
  const info = await stat(params.filePath);
  const file = path.basename(params.filePath);
  const variantId = variantFromFile(file, params.companyId);
  const report = await readGate(params.filePath);
  const gate = evaluatePublishGate(report);
  const repairRound = Number(/-repair(\d+)/i.exec(variantId)?.[1] ?? 0);
  return insertRenderArtifactIfMissing({
    id: stableId(params.pipeline, params.filePath),
    variantId,
    companyId: params.companyId,
    pipeline: params.pipeline,
    role: repairRound > 0 ? "repair" : "render",
    batchId: params.batchId,
    groupId: params.groupId,
    title: variantId.replace(/-/g, " "),
    filePath: params.filePath,
    sizeBytes: info.size,
    qaStatus: gate.status,
    gateScore: gate.score ?? undefined,
    gateDecision: report?.decision,
    gateIssues: report?.issues ?? [],
    gateReportPath: report ? params.filePath.replace(/\.mp4$/i, ".twelvelabs-qa.json") : undefined,
    readyToPost: gate.readyToPost,
    repairRound,
    metadata: {
      fileModifiedAt: info.mtime.toISOString(),
      reconciliation: true,
      publishGateReasons: gate.reasons,
    },
  });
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

  const artifacts: RenderArtifact[] = [];
  const errors: string[] = [];
  const seenPaths = new Set<string>();
  let scanned = 0;
  let indexed = 0;
  let unchanged = 0;
  for (const [root, hints] of roots) {
    const exclusiveCompanyHint = hints.size === 1 ? [...hints][0] : undefined;
    for (const rawFilePath of await listFinalMp4s(root)) {
      const filePath = path.resolve(rawFilePath);
      if (seenPaths.has(filePath) || !isHistoricalRenderCandidate(filePath)) continue;
      seenPaths.add(filePath);
      scanned += 1;
      const classification = classifyHistoricalRender(filePath, exclusiveCompanyHint);
      try {
        const result = await indexFile({ ...classification, filePath });
        artifacts.push(result.artifact);
        if (result.inserted) indexed += 1;
        else unchanged += 1;
      } catch (error) {
        errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return {
    scanned,
    indexed,
    unchanged,
    pass: artifacts.filter((item) => item.qaStatus === "pass").length,
    repair: artifacts.filter((item) => item.qaStatus === "repair").length,
    fail: artifacts.filter((item) => item.qaStatus === "fail").length,
    unscored: artifacts.filter((item) => item.qaStatus === "unscored").length,
    superseded: artifacts.filter((item) => item.qaStatus === "superseded").length,
    errors,
    artifacts,
  };
}
