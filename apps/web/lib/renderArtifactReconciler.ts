import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { GENERATED_RENDERS_DIR } from "@/lib/generatedPaths";
import {
  evaluatePublishGate,
  upsertRenderArtifact,
  type ArtifactPipeline,
  type RenderArtifact,
} from "@/lib/renderArtifactStore";
import type { TwelveLabsGateReport } from "@/lib/types";

type ReconcileSummary = {
  scanned: number;
  indexed: number;
  pass: number;
  repair: number;
  fail: number;
  unscored: number;
  errors: string[];
  artifacts: RenderArtifact[];
};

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
}): Promise<RenderArtifact> {
  const info = await stat(params.filePath);
  const file = path.basename(params.filePath);
  const variantId = variantFromFile(file, params.companyId);
  const report = await readGate(params.filePath);
  const gate = evaluatePublishGate(report);
  const repairRound = Number(/-repair(\d+)/i.exec(variantId)?.[1] ?? 0);
  return upsertRenderArtifact({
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
  const locations = [
    process.env.DAPITAL_RENDER_DIR?.trim()
      ? { root: process.env.DAPITAL_RENDER_DIR.trim(), pipeline: "exclusive" as const, companyId: "dapital", groupId: "exclusive:dapital" }
      : null,
    process.env.CLUELY_RENDER_DIR?.trim()
      ? { root: process.env.CLUELY_RENDER_DIR.trim(), pipeline: "exclusive" as const, companyId: "cluely", groupId: "exclusive:cluely" }
      : null,
    { root: GENERATED_RENDERS_DIR, pipeline: "production" as const, companyId: undefined, groupId: "production:historical" },
  ].filter((location): location is NonNullable<typeof location> => location !== null);
  const artifacts: RenderArtifact[] = [];
  const errors: string[] = [];
  let scanned = 0;
  for (const location of locations) {
    for (const filePath of await listFinalMp4s(location.root)) {
      scanned += 1;
      const file = path.basename(filePath).toLowerCase();
      if (location.pipeline === "production" && /^(dapital|cluely)-xlsx-/.test(file)) continue;
      const companyId = location.companyId ?? (file.split("-")[0] || undefined);
      try {
        artifacts.push(await indexFile({ ...location, companyId, filePath }));
      } catch (error) {
        errors.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return {
    scanned,
    indexed: artifacts.length,
    pass: artifacts.filter((item) => item.qaStatus === "pass").length,
    repair: artifacts.filter((item) => item.qaStatus === "repair").length,
    fail: artifacts.filter((item) => item.qaStatus === "fail").length,
    unscored: artifacts.filter((item) => item.qaStatus === "unscored").length,
    errors,
    artifacts,
  };
}
