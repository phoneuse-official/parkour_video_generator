import "server-only";

import { stat } from "node:fs/promises";

import { COMPANY_CONFIGS } from "@/config/brand";
import {
  getRenderArtifactStats,
  listRenderArtifacts,
  type ArtifactQaStatus,
  type RenderArtifact,
} from "@/lib/renderArtifactStore";
import { signedDownloadUrl } from "@/lib/signedDownload";
import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  WORKER_PROXY_TOKEN_HEADER,
} from "@/lib/workerProxyAccess";

export type LibraryPipeline = "remix" | "exclusive" | "production";

export type LibraryRender = {
  id: string;
  title: string;
  engine: "remotion" | "worker-ffmpeg";
  pipeline: LibraryPipeline;
  sourceLabel: string;
  groupId: string;
  groupTitle: string;
  href: string;
  sizeBytes: number;
  updatedAt: string;
  parentJobId?: string;
  jobId?: string;
  role: "master" | "variant" | "render" | "repair";
  clientId?: string;
  number?: number | null;
  gate?: ArtifactQaStatus | null;
  gateScore?: number;
  readyToPost: boolean;
  coverUrl?: string | null;
  batchId?: string;
  supersededBy?: string;
};

export type LibrarySummary = {
  total: number;
  byPipeline: Record<LibraryPipeline, number>;
  pass: number;
  repair: number;
  fail: number;
  unscored: number;
  readyToPost: number;
};

export type LibraryPage = {
  renders: LibraryRender[];
  summary: LibrarySummary;
  nextCursor: string | null;
};

type LibraryCursor = {
  updatedAt: string;
  id?: string;
};

function decodeLibraryCursor(value?: string): LibraryCursor | null {
  const cursor = value?.trim();
  if (!cursor) return null;
  const separator = cursor.indexOf("|");
  if (separator < 1) return { updatedAt: cursor };
  try {
    return {
      updatedAt: cursor.slice(0, separator),
      id: decodeURIComponent(cursor.slice(separator + 1)),
    };
  } catch {
    return { updatedAt: cursor.slice(0, separator) };
  }
}

function encodeLibraryCursor(render: LibraryRender): string {
  return `${render.updatedAt}|${encodeURIComponent(render.id)}`;
}

function isBeforeLibraryCursor(render: LibraryRender, cursor: LibraryCursor | null): boolean {
  if (!cursor) return true;
  if (render.updatedAt !== cursor.updatedAt) return render.updatedAt < cursor.updatedAt;
  return cursor.id ? render.id < cursor.id : false;
}

type WorkerJob = {
  id?: string;
  title?: string;
  status?: string;
  parentJobId?: string;
  parent_job_id?: string;
  variantIndex?: number;
  variant_index?: number;
  sourceLabel?: string;
  source_label?: string;
  sourceRef?: string;
  source_ref?: string;
  finalPath?: string;
  final_path?: string;
  updatedAt?: string;
  updated_at?: string;
  createdAt?: string;
  created_at?: string;
};

const VIDEO_WORKER_BASE = (
  process.env.VIDEO_WORKER_BASE ||
  process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE ||
  "http://127.0.0.1:8789"
).replace(/\/+$/, "");

function workerHeaders(): HeadersInit {
  const result: Record<string, string> = { [WORKER_PROXY_HEADER]: WORKER_PROXY_HEADER_VALUE };
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) result[WORKER_PROXY_TOKEN_HEADER] = token;
  return result;
}

function downloadOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE || process.env.PUBLIC_GENERATED_ORIGIN || "";
  try {
    const url = new URL(raw);
    return url.origin;
  } catch {
    return null;
  }
}

function companyLabel(id?: string): string {
  if (!id) return "Production";
  return COMPANY_CONFIGS[id as keyof typeof COMPANY_CONFIGS]?.name ?? id.charAt(0).toUpperCase() + id.slice(1);
}

function scriptNumber(variantId: string): number | null {
  const match = /(?:^|-)xlsx-0*(\d+)(?:-|$)/i.exec(variantId);
  return match ? Number(match[1]) : null;
}

function artifactGroupTitle(artifact: RenderArtifact): string {
  if (artifact.pipeline === "exclusive") return `${companyLabel(artifact.companyId)} client batches`;
  const mode = typeof artifact.metadata.productionMode === "string" ? artifact.metadata.productionMode : "production";
  return `${companyLabel(artifact.companyId)} ${mode}`;
}

async function artifactToLibraryRender(artifact: RenderArtifact): Promise<LibraryRender> {
  const pathname = `/api/library/file/artifact/${encodeURIComponent(artifact.id)}`;
  return {
    id: artifact.id,
    title: artifact.title,
    engine: "remotion",
    pipeline: artifact.pipeline === "exclusive" ? "exclusive" : "production",
    sourceLabel: companyLabel(artifact.companyId),
    groupId: artifact.groupId,
    groupTitle: artifactGroupTitle(artifact),
    href: await signedDownloadUrl(pathname, downloadOrigin()),
    sizeBytes: artifact.sizeBytes,
    updatedAt: artifact.updatedAt,
    role: artifact.role === "repair" ? "repair" : "render",
    clientId: artifact.pipeline === "exclusive" ? artifact.companyId : undefined,
    number: scriptNumber(artifact.variantId),
    gate: artifact.qaStatus,
    gateScore: artifact.gateScore,
    readyToPost: artifact.readyToPost,
    batchId: artifact.batchId,
    supersededBy: artifact.supersededBy,
  };
}

async function fetchWorkerJobs(): Promise<WorkerJob[]> {
  try {
    const response = await fetch(`${VIDEO_WORKER_BASE}/api/bootstrap`, {
      cache: "no-store",
      headers: workerHeaders(),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return [];
    const payload = await response.json() as { jobs?: WorkerJob[] };
    return Array.isArray(payload.jobs) ? payload.jobs : [];
  } catch {
    return [];
  }
}

function rootJob(job: WorkerJob, byId: Map<string, WorkerJob>): WorkerJob {
  let current = job;
  const seen = new Set<string>();
  while (current.parentJobId || current.parent_job_id) {
    const parentId = current.parentJobId || current.parent_job_id;
    if (!parentId || seen.has(parentId)) break;
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    current = parent;
  }
  return current;
}

async function workerJobToLibraryRender(job: WorkerJob, byId: Map<string, WorkerJob>): Promise<LibraryRender | null> {
  if (!job.id || job.status !== "COMPLETED") return null;
  const finalPath = job.finalPath || job.final_path;
  if (!finalPath) return null;
  const root = rootJob(job, byId);
  const rootId = root.id || job.id;
  const parentJobId = job.parentJobId || job.parent_job_id || undefined;
  const source = root.title || root.sourceLabel || root.source_label || root.sourceRef || root.source_ref || rootId;
  let sizeBytes = 0;
  try { sizeBytes = (await stat(finalPath)).size; } catch { sizeBytes = 0; }
  const pathname = `/api/library/file/remix/${encodeURIComponent(job.id)}`;
  return {
    id: `remix:${job.id}`,
    title: job.title || job.id,
    engine: "worker-ffmpeg",
    pipeline: "remix",
    sourceLabel: "Remix",
    groupId: `remix:${rootId}`,
    groupTitle: String(source).replace(/\s+[·-]\s*variant\s+\d+.*$/i, "").trim() || rootId,
    href: await signedDownloadUrl(pathname, downloadOrigin()),
    sizeBytes,
    updatedAt: job.updatedAt || job.updated_at || job.createdAt || job.created_at || new Date(0).toISOString(),
    parentJobId,
    jobId: job.id,
    role: parentJobId || job.variantIndex || job.variant_index ? "variant" : "master",
    gate: null,
    readyToPost: false,
  };
}

function remixGroupId(job: WorkerJob, byId: Map<string, WorkerJob>): string | null {
  if (!job.id || job.status !== "COMPLETED" || !(job.finalPath || job.final_path)) return null;
  return `remix:${rootJob(job, byId).id || job.id}`;
}

function listAllArtifactIdsForGroup(
  pipeline: "exclusive" | "production",
  groupId: string,
): string[] {
  const ids: string[] = [];
  let before: string | undefined;
  let beforeId: string | undefined;
  while (true) {
    const page = listRenderArtifacts({ pipeline, groupId, before, beforeId, limit: 500 });
    ids.push(...page.filter((artifact) => artifact.qaStatus !== "superseded").map((artifact) => artifact.id));
    if (page.length < 500) break;
    const last = page.at(-1);
    if (!last || (last.updatedAt === before && last.id === beforeId)) break;
    before = last.updatedAt;
    beforeId = last.id;
  }
  return ids;
}

/** Resolves a whole Library group on the server so a paged client cannot
 * accidentally create a partial archive from only the rows it has loaded. */
export async function listLibraryGroupRenderIds(
  pipeline: LibraryPipeline,
  groupId: string,
): Promise<string[]> {
  const normalizedGroupId = groupId.trim();
  if (!normalizedGroupId) return [];
  if (pipeline === "exclusive" || pipeline === "production") {
    return listAllArtifactIdsForGroup(pipeline, normalizedGroupId);
  }
  const jobs = await fetchWorkerJobs();
  const byId = new Map(jobs.flatMap((job) => job.id ? [[job.id, job] as const] : []));
  return Array.from(new Set(jobs
    .filter((job) => remixGroupId(job, byId) === normalizedGroupId)
    .flatMap((job) => job.id ? [`remix:${job.id}`] : [])));
}

function includesQuery(render: LibraryRender, query: string): boolean {
  if (!query) return true;
  const haystack = [render.title, render.sourceLabel, render.groupTitle, render.jobId, render.batchId]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(query.toLowerCase());
}

export async function buildLibraryPage(options: {
  pipeline?: "all" | LibraryPipeline;
  query?: string;
  gate?: ArtifactQaStatus;
  groupId?: string;
  before?: string;
  limit?: number;
  includeSuperseded?: boolean;
} = {}): Promise<LibraryPage> {
  const pipeline = options.pipeline ?? "all";
  const cursor = decodeLibraryCursor(options.before);
  const wantsArtifacts = pipeline === "all" || pipeline === "exclusive" || pipeline === "production";
  const wantsRemix = pipeline === "all" || pipeline === "remix";
  const artifacts = wantsArtifacts
    ? listRenderArtifacts({
        pipeline: pipeline === "exclusive" || pipeline === "production" ? pipeline : undefined,
        qaStatus: options.gate,
        query: options.query,
        before: cursor?.updatedAt,
        beforeId: cursor?.id,
        limit: 500,
      }).filter((item) => options.includeSuperseded || item.qaStatus !== "superseded")
    : [];
  const artifactRenders = await Promise.all(artifacts.map(artifactToLibraryRender));

  const jobs = await fetchWorkerJobs();
  const byId = new Map(jobs.flatMap((job) => job.id ? [[job.id, job] as const] : []));
  const allRemixRows = (await Promise.all(jobs.map((job) => workerJobToLibraryRender(job, byId))))
    .filter((item): item is LibraryRender => item !== null);
  const remixRows = wantsRemix ? allRemixRows : [];

  const unique = new Map<string, LibraryRender>();
  for (const render of [...artifactRenders, ...remixRows]) unique.set(render.id, render);
  const allRows = Array.from(unique.values()).sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
  );
  const artifactStats = getRenderArtifactStats();
  const summary: LibrarySummary = {
    total: artifactStats.total + allRemixRows.length,
    byPipeline: {
      remix: allRemixRows.length,
      exclusive: artifactStats.byPipeline.exclusive,
      production: artifactStats.byPipeline.production,
    },
    pass: artifactStats.byQaStatus.pass ?? 0,
    repair: (artifactStats.byQaStatus.repair ?? 0) + (artifactStats.byQaStatus.manual_review ?? 0),
    fail: artifactStats.byQaStatus.fail ?? 0,
    unscored: (artifactStats.byQaStatus.unscored ?? 0) + (artifactStats.byQaStatus.generated ?? 0) +
      (artifactStats.byQaStatus.gate_running ?? 0) + allRemixRows.length,
    readyToPost: artifactStats.readyToPost,
  };
  const filtered = allRows
    .filter((render) => isBeforeLibraryCursor(render, cursor))
    .filter((render) => !options.groupId || render.groupId === options.groupId)
    .filter((render) => !options.gate || render.gate === options.gate)
    .filter((render) => includesQuery(render, options.query?.trim() ?? ""));
  const limit = Math.max(1, Math.min(100, options.limit ?? 36));
  const renders = filtered.slice(0, limit);
  return {
    renders,
    summary,
    nextCursor: filtered.length > limit && renders.length > 0
      ? encodeLibraryCursor(renders.at(-1)!)
      : null,
  };
}

/** Compatibility helper for older server-rendered callers. New UI uses the paged API. */
export async function buildLibraryRenderList(): Promise<LibraryRender[]> {
  return (await buildLibraryPage({ limit: 100 })).renders;
}
