import "server-only";

import { COMPANY_CONFIGS } from "@/config/brand";
import {
  getRenderArtifact,
  getRenderArtifactDownloadSummaries,
  getRenderDelivery,
  getRenderArtifactStats,
  listRenderArtifactAliases,
  listRenderArtifactAliasesByGroup,
  listRenderArtifacts,
  probeRenderArtifactFiles,
  type ArtifactQaStatus,
  type RenderArtifact,
  type RenderArtifactAlias,
  type RenderArtifactDownloadSummary,
} from "@/lib/renderArtifactStore";
import { signedDownloadUrl } from "@/lib/signedDownload";
import { peterAssetIdFromCharacterIds } from "@/lib/remixIdentity";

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
  /** Stable operator-facing unit downloaded as one delivery. */
  deliveryBatchId?: string;
  /** The hand-over this belongs to; a top-up carries the original's id. */
  deliveryRootId?: string;
  groupTitle: string;
  groupBatchLabel?: string;
  /** Shared across every lineage cut from the same original source. */
  sourceKey?: string;
  href: string;
  downloadHref: string;
  sizeBytes: number;
  updatedAt: string;
  downloadedAt?: string;
  downloadCount: number;
  groupDownload: LibraryGroupDownloadSummary;
  parentJobId?: string;
  /** Exact Peter/company asset used by this immutable Remix artifact. */
  peterAssetId?: string;
  jobId?: string;
  role: "master" | "variant" | "render" | "repair";
  clientId?: string;
  number?: number | null;
  gate?: ArtifactQaStatus | null;
  gateScore?: number;
  readyToPost: boolean;
  availability: "available" | "missing";
  missingSince?: string;
  coverUrl?: string | null;
  durationSec?: number;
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
  missing: number;
  superseded: number;
  archived: number;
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

function encodeLibraryCursor(render: Pick<LibraryRender, "updatedAt" | "id">): string {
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

/** Exclusive client hand-overs happen per day, but the render pipeline posts
 * many small batches per day (slices of 15-30), which shredded the Library
 * into a card per slice. Fold every exclusive batch from the same UTC day
 * into one day card per client (operator request 2026-07-28). */
function exclusiveDayKey(artifact: RenderArtifact): string {
  const day = String(artifact.updatedAt ?? "").slice(0, 10) || "undated";
  return `exday:${artifact.companyId}:${day}`;
}

const EXCLUSIVE_DAY_KEY_PATTERN = /^exday:([a-z0-9_-]+):(\d{4}-\d{2}-\d{2}|undated)$/i;

function artifactGroupTitle(artifact: RenderArtifact): string {
  if (artifact.pipeline === "remix") {
    return typeof artifact.metadata.remixGroupTitle === "string" && artifact.metadata.remixGroupTitle.trim()
      ? artifact.metadata.remixGroupTitle.trim()
      : artifact.groupId.replace(/^remix:/, "") || "Remix";
  }
  if (artifact.pipeline === "exclusive") {
    if (!artifact.batchId) return `${companyLabel(artifact.companyId)} historical renders`;
    const day = String(artifact.updatedAt ?? "").slice(0, 10);
    return day
      ? `${companyLabel(artifact.companyId)} · ${day}`
      : `${companyLabel(artifact.companyId)} client batches`;
  }
  const mode = typeof artifact.metadata.productionMode === "string" ? artifact.metadata.productionMode : "production";
  return `${companyLabel(artifact.companyId)} ${mode}`;
}

async function artifactToLibraryRender(
  artifact: RenderArtifact,
  groupMembership?: RenderArtifactAlias,
  downloadSummary?: RenderArtifactDownloadSummary,
): Promise<LibraryRender> {
  const remixAliases = artifact.pipeline === "remix" ? listRenderArtifactAliases(artifact.id) : [];
  const metadataWorkerJobId = typeof artifact.metadata.workerJobId === "string"
    ? artifact.metadata.workerJobId
    : undefined;
  const preferredRemixMembership = groupMembership ?? remixAliases.find((alias) =>
    alias.aliasId === `remix:${metadataWorkerJobId}`) ?? remixAliases[0];
  const workerJobId = artifact.pipeline === "remix"
    ? (preferredRemixMembership ? [preferredRemixMembership] : remixAliases)
        .map((alias) => alias.aliasId)
        .find((aliasId) => aliasId.startsWith("remix:"))
        ?.slice("remix:".length) ??
      metadataWorkerJobId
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
  // Exclusive hand-overs are per client-day, so the day key is the delivery
  // identity — otherwise every slice batch of the same day becomes its own
  // card while all of them share the day-wide download summary.
  const deliveryId = artifact.deliveryRootId ?? preferredRemixMembership?.groupId ?? (
    artifact.pipeline === "exclusive" && artifact.batchId ? exclusiveDayKey(artifact) : artifact.groupId
  );
  const delivery = getRenderDelivery(deliveryId);
  const coverUrl = delivery?.coverPath
    ? await signedDownloadUrl(
        `/api/library/file/delivery-cover/${encodeURIComponent(deliveryId)}`,
        downloadOrigin(),
      )
    : null;
  return {
    id: artifact.id,
    title: artifact.title,
    engine: artifact.pipeline === "remix" ? "worker-ffmpeg" : "remotion",
    pipeline: artifact.pipeline,
    sourceLabel: artifact.pipeline === "remix" ? "Remix" : companyLabel(artifact.companyId),
    groupId: preferredRemixMembership?.groupId ?? (
      artifact.pipeline === "exclusive" && artifact.batchId ? exclusiveDayKey(artifact) : artifact.groupId
    ),
    // A top-up run rejoins the delivery it was filling out; everything else is
    // its own hand-over.
    deliveryBatchId: deliveryId,
    deliveryRootId: artifact.deliveryRootId,
    groupTitle: preferredRemixMembership?.groupTitle ?? artifactGroupTitle(artifact),
    sourceKey: artifact.sourceKey,
    // Day cards fold several slice batches, so a single slice's label would
    // mislabel the whole card — the day in the group title carries identity.
    groupBatchLabel: undefined,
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
    peterAssetId: artifact.pipeline === "remix"
      ? typeof artifact.metadata.workerPeterAssetId === "string" && artifact.metadata.workerPeterAssetId.trim()
        ? artifact.metadata.workerPeterAssetId.trim()
        : peterAssetIdFromCharacterIds(artifact.metadata.workerSelectedCharacterIds)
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
    coverUrl,
    durationSec: artifact.durationSec,
    availability: artifact.availability,
    missingSince: artifact.missingSince,
    batchId: artifact.batchId,
    supersededBy: artifact.supersededBy,
  };
}

function listAllArtifactIdsForGroup(
  pipeline: LibraryPipeline,
  groupId: string,
): string[] {
  const collectIds = (options: { groupId?: string; batchId?: string | null }): string[] => {
    const ids: string[] = [];
    let before: string | undefined;
    let beforeId: string | undefined;
    while (true) {
      const page = listRenderArtifacts({
        pipeline,
        ...options,
        before,
        beforeId,
        limit: 500,
        excludeSuperseded: true,
        excludeMissing: true,
      });
      ids.push(...page.map((artifact) => artifact.id));
      if (page.length < 500) break;
      const last = page.at(-1);
      if (!last || (last.updatedAt === before && last.id === beforeId)) break;
      before = last.updatedAt;
      beforeId = last.id;
    }
    return ids;
  };
  // Day-group cards resolve to every batched artifact the client produced on
  // that UTC day, so a group download bundles the whole hand-over rather than
  // one 15-video slice.
  const dayMatch = pipeline === "exclusive" ? EXCLUSIVE_DAY_KEY_PATTERN.exec(groupId) : null;
  if (dayMatch) {
    const [, companyId, day] = dayMatch;
    const ids: string[] = [];
    let before: string | undefined;
    let beforeId: string | undefined;
    while (true) {
      const page = listRenderArtifacts({
        pipeline,
        companyId,
        before,
        beforeId,
        limit: 500,
        excludeSuperseded: true,
        excludeMissing: true,
      });
      ids.push(...page
        .filter((artifact) => Boolean(artifact.batchId))
        .filter((artifact) => (String(artifact.updatedAt ?? "").slice(0, 10) || "undated") === day)
        .map((artifact) => artifact.id));
      if (page.length < 500) break;
      const last = page.at(-1);
      if (!last || (last.updatedAt === before && last.id === beforeId)) break;
      before = last.updatedAt;
      beforeId = last.id;
    }
    return ids;
  }
  const ids = collectIds(pipeline === "exclusive" ? { batchId: groupId } : { groupId });
  if (ids.length > 0 || pipeline !== "exclusive") return ids;
  // Historical reconciler rows intentionally have no batch_id. Never widen a
  // missing/unknown batch to every artifact for the client.
  return collectIds({ batchId: null, groupId });
}

/** Resolves a whole Library group on the server so a paged client cannot
 * accidentally create a partial archive from only the rows it has loaded. */
export async function listLibraryGroupRenderIds(
  pipeline: LibraryPipeline,
  groupId: string,
): Promise<string[]> {
  const normalizedGroupId = groupId.trim();
  if (!normalizedGroupId) return [];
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
        artifact?.pipeline === "remix" && artifact.qaStatus !== "superseded" &&
        artifact.availability === "available")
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
  view?: "active" | "archive";
} = {}): Promise<LibraryPage> {
  const pipeline = options.pipeline ?? "all";
  const cursor = decodeLibraryCursor(options.before);
  const aliasGroupId = options.groupId && (
    pipeline === "remix" || (pipeline === "all" && options.groupId.startsWith("remix:"))
  ) ? options.groupId : undefined;
  const groupMembershipByArtifactId = new Map(
    aliasGroupId
      ? listRenderArtifactAliasesByGroup(aliasGroupId).map((alias) => [alias.artifactId, alias] as const)
      : [],
  );
  const view = options.view ?? "active";
  const requestedLimit = Math.max(1, Math.min(100, options.limit ?? 36));
  const fetchedArtifacts = listRenderArtifacts({
    pipeline: pipeline === "all" ? undefined : pipeline,
    groupId: aliasGroupId ? undefined : options.groupId,
    aliasGroupId,
    qaStatus: options.gate,
    lifecycle: options.includeSuperseded ? undefined : view,
    query: options.query,
    before: cursor?.updatedAt,
    beforeId: cursor?.id,
    limit: requestedLimit + 1,
  });
  const hasMore = fetchedArtifacts.length > requestedLimit;
  const artifacts = hasMore ? fetchedArtifacts.slice(0, requestedLimit) : fetchedArtifacts;
  // GET is strictly read-only. A definitive miss hides only this response;
  // persistence and consecutive-miss accounting belong to explicit reconcile.
  const fileProbes = probeRenderArtifactFiles(artifacts);
  const currentArtifacts = artifacts.filter((artifact) => {
    if (options.includeSuperseded) return fileProbes.get(artifact.id)?.state !== "missing";
    if (view === "archive") {
      return artifact.availability === "missing" || artifact.qaStatus === "superseded";
    }
    return artifact.availability === "available" && artifact.qaStatus !== "superseded" &&
      fileProbes.get(artifact.id)?.state !== "missing";
  });
  const downloadSummaries = getRenderArtifactDownloadSummaries(currentArtifacts.map((artifact) => artifact.id));
  const artifactRenders = await Promise.all(currentArtifacts.map((artifact) =>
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
    missing: artifactStats.missing,
    superseded: artifactStats.superseded,
    archived: artifactStats.archived,
  };
  const filtered = allRows
    .filter((render) => isBeforeLibraryCursor(render, cursor))
    // Keep these guards for callers using a legacy timestamp-only cursor, while
    // the authoritative query above remains the source of truth.
    .filter((render) => !options.groupId || render.groupId === options.groupId)
    .filter((render) => !options.gate || render.gate === options.gate)
    .filter((render) => includesQuery(render, options.query?.trim() ?? ""));
  const limit = requestedLimit;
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
    nextCursor: hasMore && artifacts.length > 0
      ? encodeLibraryCursor(artifacts.at(-1)!)
      : null,
  };
}

/** Compatibility helper for older server-rendered callers. New UI uses the paged API. */
export async function buildLibraryRenderList(): Promise<LibraryRender[]> {
  return (await buildLibraryPage({ limit: 100 })).renders;
}
