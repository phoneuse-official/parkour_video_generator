import "server-only";

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { isCompanyId } from "@/config/brand";
import { listPerformanceSnapshots, listPublicationTasks } from "@/lib/publishingStore";
import { markDecision, readQueue, upsertPerformance } from "@/lib/discovery/store";
import { DISCOVERY_PERFORMANCE_FEEDBACK_PATH } from "@/lib/discovery/paths";
import type { DiscoveryPlatform } from "@/lib/discovery/types";

export type CompanyPerformanceFeedback = {
  sampleCount: number;
  averageScore: number;
  platformLift: Partial<Record<DiscoveryPlatform, number>>;
  winningTerms: string[];
  updatedAt: string;
};

export type PerformanceFeedback = {
  version: 1;
  generatedAt: string;
  snapshotCount: number;
  companies: Record<string, CompanyPerformanceFeedback>;
};

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "your", "you", "are", "was", "how",
  "what", "when", "why", "into", "about", "after", "before", "video", "repair", "xlsx", "script",
]);

function score(row: ReturnType<typeof listPerformanceSnapshots>[number]): number {
  const engagement = row.views > 0
    ? ((row.likes + row.comments * 2 + row.shares * 3 + row.saves * 2) / row.views) * 100
    : 0;
  const watch = row.avgWatchPct ?? (row.completionRate !== undefined ? row.completionRate * 100 : 0);
  return Math.log10(row.views + 1) * 20 + Math.min(100, watch) * 0.35 + Math.min(20, engagement) * 2;
}

function terms(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]{3,}/g)?.filter((word) => !STOP_WORDS.has(word)) ?? [];
}

async function writeAtomic(value: PerformanceFeedback): Promise<void> {
  await mkdir(path.dirname(DISCOVERY_PERFORMANCE_FEEDBACK_PATH), { recursive: true });
  const temp = `${DISCOVERY_PERFORMANCE_FEEDBACK_PATH}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2));
  await rename(temp, DISCOVERY_PERFORMANCE_FEEDBACK_PATH);
}

export async function readPerformanceFeedback(): Promise<PerformanceFeedback> {
  try {
    return JSON.parse(await readFile(DISCOVERY_PERFORMANCE_FEEDBACK_PATH, "utf8")) as PerformanceFeedback;
  } catch {
    return { version: 1, generatedAt: new Date(0).toISOString(), snapshotCount: 0, companies: {} };
  }
}

export async function rebuildPerformanceFeedback(): Promise<PerformanceFeedback> {
  const tasks = listPublicationTasks({ limit: 500 });
  const queue = await readQueue();
  const sourcePlatform = new Map(queue.map((entry) => [entry.candidate.id, entry.candidate.platform]));
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const latest = new Map<string, ReturnType<typeof listPerformanceSnapshots>[number]>();
  for (const snapshot of listPerformanceSnapshots(5000)) {
    if (!latest.has(snapshot.taskId)) latest.set(snapshot.taskId, snapshot);
  }
  const grouped = new Map<string, Array<{
    platform: string;
    score: number;
    title: string;
  }>>();
  for (const snapshot of latest.values()) {
    const task = taskById.get(snapshot.taskId);
    const artifact = task?.artifact;
    if (!task || !artifact?.companyId) continue;
    const list = grouped.get(artifact.companyId) ?? [];
    list.push({
      platform: artifact.sourceId ? sourcePlatform.get(artifact.sourceId) ?? "web" : "web",
      score: score(snapshot),
      title: artifact.title,
    });
    grouped.set(artifact.companyId, list);

    if (isCompanyId(artifact.companyId)) {
      await upsertPerformance({
        sourcePostId: artifact.sourceId || String(artifact.metadata.candidateId ?? artifact.id),
        bridgePlanId: String(artifact.metadata.bridgePlanId ?? "artifact"),
        variantId: artifact.variantId,
        companyId: artifact.companyId,
        publishedTo: task.platform,
        publishedUrl: task.postedUrl ?? "",
        publishedAt: task.publishedAt ?? task.updatedAt,
        measuredAt: snapshot.snapshotAt,
        metrics: {
          views: snapshot.views,
          avgWatchTimeSec: snapshot.avgWatchSec,
          completionRate: snapshot.completionRate,
          likes: snapshot.likes,
          comments: snapshot.comments,
          shares: snapshot.shares,
          saves: snapshot.saves,
        },
      });
      if (artifact.sourceId) {
        await markDecision({
          candidateId: artifact.sourceId,
          companyId: artifact.companyId,
          decision: "published",
        }).catch(() => undefined);
      }
    }
  }

  const generatedAt = new Date().toISOString();
  const companies: PerformanceFeedback["companies"] = {};
  for (const [companyId, rows] of grouped) {
    const averageScore = rows.reduce((sum, row) => sum + row.score, 0) / Math.max(1, rows.length);
    const platformLift: Partial<Record<DiscoveryPlatform, number>> = {};
    for (const platform of ["x", "instagram", "reddit", "linkedin", "web"] as DiscoveryPlatform[]) {
      const platformRows = rows.filter((row) => row.platform === platform);
      if (platformRows.length === 0) continue;
      const platformAverage = platformRows.reduce((sum, row) => sum + row.score, 0) / platformRows.length;
      platformLift[platform] = Math.max(-1, Math.min(1, (platformAverage - averageScore) / Math.max(10, averageScore)));
    }
    const topRows = rows.slice().sort((left, right) => right.score - left.score).slice(0, Math.max(1, Math.ceil(rows.length / 4)));
    const counts = new Map<string, number>();
    for (const row of topRows) for (const word of terms(row.title)) counts.set(word, (counts.get(word) ?? 0) + 1);
    companies[companyId] = {
      sampleCount: rows.length,
      averageScore: Math.round(averageScore * 100) / 100,
      platformLift,
      winningTerms: Array.from(counts.entries())
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, 20)
        .map(([word]) => word),
      updatedAt: generatedAt,
    };
  }
  const feedback: PerformanceFeedback = {
    version: 1,
    generatedAt,
    snapshotCount: latest.size,
    companies,
  };
  await writeAtomic(feedback);
  return feedback;
}
