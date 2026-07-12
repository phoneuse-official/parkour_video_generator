import "server-only";

import { COMPANY_CONFIGS } from "@/config/brand";
import { syncRemixArtifactsFromWorker } from "@/lib/remixArtifactSync";
import {
  getRenderArtifact,
  getRenderArtifactDownloadSummaries,
  getRenderArtifactStats,
  listRenderArtifactAliases,
  listRenderArtifactAliasesByGroup,
  listRenderArtifacts,
  type ArtifactQaStatus,
  type RenderArtifact,
  type RenderArtifactAlias,
  type RenderArtifactDownloadSummary,
} from "@/lib/renderArtifactStore";
import { signedDownloadUrl } from "@/lib/signedDownload";

export type LibraryPipeline = "remix" | "exclusive" | "production";

export type LibraryGroupDownloadSummary = {
  total: number;
  downloaded: number;
  lastDownloadedAt?: string;
};

export type LibraryRender = {
  id: string;
  title: string;
  engine: "remotion" | "worker-ffmpeg";
  pipeline: LibraryPipeline;
  sourceLabel: string;
  groupId: string;
  groupTitle: string;
  href: string;
  downloadHref: string;
  sizeBytes: number;
  updatedAt: string;
  downloadedAt?: string;
  downloadCount: number;
  groupDownload: LibraryGroupDownloadSummary;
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
  if (artifact.pipeline === "remix") {
    return typeof artifact.metadata.remixGroupTitle === "string" && artifact.metadata.remixGroupTitle.trim()
      ? artifact.metadata.remixGroupTitle.trim()
      : artifact.groupId.replace(/^remix:/, "") || "Remix";
  }
  if (artifact.pipeline === "exclusive") return `${companyLabel(artifact.companyId)} client batches`;
  const mode = typeof artifact.metadata.productionMode === "string" ? artifact.metadata.productionMode : "production";
  return `${companyLabel(artifact.companyId)} ${mode}`;
}

async function artifactToLibraryRender(
  artifact: RenderArtifact,
  groupMembership?: RenderArtifactAlias,
  downloadSummary?: RenderArtifactDownloadSummary,
): Promise<LibraryRender> {
  const remixAliases = artifact.pipeline === "remix" ? listRenderArtifactAliases(artifact.id) : [];
  const workerJobId = artifact.pipeline === "remix"
    ? (groupMembership ? [groupMembership] : remixAliases)
        .map((alias) => alias.aliasId)
        .find((aliasId) => aliasId.startsWith("remix:"))
        ?.slice("remix:".length) ??
      (typeof artifact.metadata.workerJobId === "string" ? artifact.metadata.workerJobId : undefined)
    : undefined;
  const pathname = workerJobId
    ? `/api/library/file/remix/${encodeURIComponent(workerJobId)}`
    : `/api/library/file/artifact/${encodeURIComponent(artifact.id)}`;
  const href = await signedDownloadUrl(pathname, downloadOrigin());
  // Library rows are immutable canonical artifacts. Keep Remix preview's
  // semantic job alias, but pin the attachment to the exact row shown so an
  // alias repoint cannot make a stale card download a newer file silently.
  const attachmentPathname = `/api/library/file/artifact/${encodeURIComponent(artifact.id)}`;
  const attachmentHref = attachmentPathname === pathname
    ? href
    : await signedDownloadUrl(attachmentPathname, downloadOrigin());
  return {
    id: artifact.id,
    title: artifact.title,
    engine: artifact.pipeline === "remix" ? "worker-ffmpeg" : "remotion",
    pipeline: artifact.pipeline,
    sourceLabel: artifact.pipeline === "remix" ? "Remix" : companyLabel(artifact.companyId),
    groupId: groupMembership?.groupId ?? artifact.groupId,
    groupTitle: groupMembership?.groupTitle ?? artifactGroupTitle(artifact),
    href,
    downloadHref: `${attachmentHref}&download=1`,
    sizeBytes: artifact.sizeBytes,
    updatedAt: artifact.updatedAt,
    downloadedAt: downloadSummary?.downloadedAt,
    downloadCount: downloadSummary?.downloadCount ?? 0,
    groupDownload: { total: 0, downloaded: 0 },
    parentJobId: artifact.pipeline === "remix" && typeof artifact.metadata.workerParentJobId === "string"
      ? artifact.metadata.workerParentJobId
      : undefined,
    jobId: workerJobId,
    role: artifact.pipeline === "remix"
      ? artifact.role === "variant" ? "variant" : artifact.role === "repair" ? "repair" : "master"
      : artifact.role === "repair" ? "repair" : "render",
    clientId: artifact.pipeline === "exclusive" ? artifact.companyId : undefined,
    number: scriptNumber(artifact.variantId),
    gate: artifact.qaStatus,
    gateScore: artifact.gateScore,
    readyToPost: artifact.readyToPost,
    batchId: artifact.batchId,
    supersededBy: artifact.supersededBy,
  };
}

function listAllArtifactIdsForGroup(
  pipeline: LibraryPipeline,
  groupId: string,
): string[] {
  const ids: string[] = [];
  let before: string | undefined;
  let beforeId: string | undefined;
  while (true) {
    const page = listRenderArtifacts({
      pipeline,
      groupId,
      before,
      beforeId,
      limit: 500,
      excludeSuperseded: true,
    });
    ids.push(...page.map((artifact) => artifact.id));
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
  if (pipeline === "remix") await syncRemixArtifactsFromWorker();
  return listLibraryGroupRenderIdsFromAuthority(pipeline, normalizedGroupId);
}

function listLibraryGroupRenderIdsFromAuthority(
  pipeline: LibraryPipeline,
  groupId: string,
): string[] {
  if (pipeline === "remix") {
    const aliasIds = Array.from(new Set(listRenderArtifactAliasesByGroup(groupId)
      .map((alias) => getRenderArtifact(alias.artifactId))
      .filter((artifact): artifact is RenderArtifact =>
        artifact?.pipeline === "remix" && artifact.qaStatus !== "superseded")
      .map((artifact) => artifact.id)));
    return aliasIds.length > 0 ? aliasIds : listAllArtifactIdsForGroup(pipeline, groupId);
  }
  return listAllArtifactIdsForGroup(pipeline, groupId);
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
  if (pipeline === "all" || pipeline === "remix") await syncRemixArtifactsFromWorker();
  const aliasGroupId = options.groupId && (
    pipeline === "remix" || (pipeline === "all" && options.groupId.startsWith("remix:"))
  ) ? options.groupId : undefined;
  const groupMembershipByArtifactId = new Map(
    aliasGroupId
      ? listRenderArtifactAliasesByGroup(aliasGroupId).map((alias) => [alias.artifactId, alias] as const)
      : [],
  );
  const artifacts = listRenderArtifacts({
    pipeline: pipeline === "all" ? undefined : pipeline,
    groupId: aliasGroupId ? undefined : options.groupId,
    aliasGroupId,
    qaStatus: options.gate,
    excludeSuperseded: !options.includeSuperseded,
    query: options.query,
    before: cursor?.updatedAt,
    beforeId: cursor?.id,
    limit: 500,
  });
  const downloadSummaries = getRenderArtifactDownloadSummaries(artifacts.map((artifact) => artifact.id));
  const artifactRenders = await Promise.all(artifacts.map((artifact) =>
    artifactToLibraryRender(
      artifact,
      groupMembershipByArtifactId.get(artifact.id),
      downloadSummaries.get(artifact.id),
    )));
  const allRows = artifactRenders.sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
  );
  const artifactStats = getRenderArtifactStats();
  const summary: LibrarySummary = {
    total: artifactStats.total,
    byPipeline: {
      remix: artifactStats.byPipeline.remix,
      exclusive: artifactStats.byPipeline.exclusive,
      production: artifactStats.byPipeline.production,
    },
    pass: artifactStats.byQaStatus.pass ?? 0,
    repair: (artifactStats.byQaStatus.repair ?? 0) + (artifactStats.byQaStatus.manual_review ?? 0),
    fail: artifactStats.byQaStatus.fail ?? 0,
    unscored: (artifactStats.byQaStatus.unscored ?? 0) + (artifactStats.byQaStatus.generated ?? 0) +
      (artifactStats.byQaStatus.gate_running ?? 0),
    readyToPost: artifactStats.readyToPost,
  };
  const filtered = allRows
    .filter((render) => isBeforeLibraryCursor(render, cursor))
    // Keep these guards for callers using a legacy timestamp-only cursor, while
    // the authoritative query above remains the source of truth.
    .filter((render) => !options.groupId || render.groupId === options.groupId)
    .filter((render) => !options.gate || render.gate === options.gate)
    .filter((render) => includesQuery(render, options.query?.trim() ?? ""));
  const limit = Math.max(1, Math.min(100, options.limit ?? 36));
  const pageRenders = filtered.slice(0, limit);
  const groupDownloads = new Map<string, LibraryGroupDownloadSummary>();
  for (const render of pageRenders) {
    const key = `${render.pipeline}:${render.groupId}`;
    if (groupDownloads.has(key)) continue;
    const ids = listLibraryGroupRenderIdsFromAuthority(render.pipeline, render.groupId);
    const summaries = getRenderArtifactDownloadSummaries(ids);
    const lastDownloadedAt = Array.from(summaries.values()).reduce<string | undefined>(
      (latest, summary) => !latest || summary.downloadedAt > latest ? summary.downloadedAt : latest,
      undefined,
    );
    groupDownloads.set(key, {
      total: ids.length,
      downloaded: summaries.size,
      lastDownloadedAt,
    });
  }
  const renders = pageRenders.map((render) => ({
    ...render,
    groupDownload: groupDownloads.get(`${render.pipeline}:${render.groupId}`) ?? {
      total: 0,
      downloaded: 0,
    },
  }));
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
