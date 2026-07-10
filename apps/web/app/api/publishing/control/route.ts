import { NextRequest, NextResponse } from "next/server";

import { isCompanyId } from "@/config/brand";
import { csvObjects } from "@/lib/csv";
import { markDecision } from "@/lib/discovery/store";
import { readPerformanceFeedback, rebuildPerformanceFeedback } from "@/lib/discovery/performanceFeedback";
import { createLibraryBundle } from "@/lib/libraryBundles";
import {
  enqueueReadyArtifacts,
  importPerformanceSnapshots,
  listPublicationTasks,
  listPublishingAccounts,
  publishingStats,
  updatePublicationTask,
  upsertPublishingAccounts,
  type PublicationStatus,
  type PublishingAccountStatus,
  type PublishingPlatform,
} from "@/lib/publishingStore";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { signedDownloadUrl } from "@/lib/signedDownload";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function publicOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE || process.env.PUBLIC_GENERATED_ORIGIN || "";
  try { return new URL(raw).origin; } catch { return null; }
}

function platform(value: unknown): PublishingPlatform | null {
  return value === "tiktok" || value === "instagram" || value === "youtube" ? value : null;
}

function taskStatus(value: unknown): PublicationStatus | null {
  return ["queued", "packaged", "posting", "posted", "failed", "cancelled"].includes(String(value))
    ? value as PublicationStatus
    : null;
}

async function guard(request: Request): Promise<Response | null> {
  const proxied = await proxyToProductionWorker(request, new URL(request.url).pathname);
  if (proxied) return proxied;
  return requireWorkerProxyAuthForLocalFallback(request);
}

export async function GET(request: NextRequest) {
  const denied = await guard(request);
  if (denied) return denied;
  if (request.nextUrl.searchParams.get("template") === "accounts") {
    return new Response("companyId,platform,handle,deviceLabel,vertical,dailyLimit,status\n", {
      headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=publishing-accounts-template.csv" },
    });
  }
  if (request.nextUrl.searchParams.get("template") === "metrics") {
    return new Response("taskId,artifactId,platform,accountHandle,snapshotAt,views,avgWatchSec,avgWatchPct,completionRate,likes,comments,shares,saves,profileVisits,linkClicks,conversions\n", {
      headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=performance-import-template.csv" },
    });
  }
  return NextResponse.json({
    accounts: listPublishingAccounts(),
    tasks: listPublicationTasks({ limit: 300 }),
    stats: publishingStats(),
    feedback: await readPerformanceFeedback(),
  });
}

async function post(request: NextRequest) {
  const denied = await guard(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  const action = String(body.action ?? "");
  try {
    if (action === "import-accounts") {
      const rawRows = Array.isArray(body.accounts)
        ? body.accounts as Array<Record<string, unknown>>
        : typeof body.csv === "string" ? csvObjects(body.csv) : [];
      const result = upsertPublishingAccounts(rawRows.flatMap((row) => {
        const resolvedPlatform = platform(row.platform);
        if (!resolvedPlatform) return [];
        return [{
          id: typeof row.id === "string" ? row.id : undefined,
          companyId: String(row.companyId ?? row.company_id ?? ""),
          platform: resolvedPlatform,
          handle: String(row.handle ?? ""),
          deviceLabel: String(row.deviceLabel ?? row.device_label ?? ""),
          vertical: String(row.vertical ?? ""),
          dailyLimit: Number(row.dailyLimit ?? row.daily_limit ?? 3),
          status: (["active", "paused", "retired"].includes(String(row.status)) ? row.status : "active") as PublishingAccountStatus,
        }];
      }));
      return NextResponse.json(result);
    }
    if (action === "enqueue") {
      const platforms = Array.isArray(body.platforms)
        ? body.platforms.map(platform).filter((item): item is PublishingPlatform => Boolean(item))
        : undefined;
      return NextResponse.json(enqueueReadyArtifacts({
        artifactIds: Array.isArray(body.artifactIds) ? body.artifactIds.filter((id): id is string => typeof id === "string") : undefined,
        platforms,
        limit: Number(body.limit ?? 100),
      }));
    }
    if (action === "update-task") {
      const status = taskStatus(body.status);
      if (typeof body.taskId !== "string" || !status) throw new Error("taskId and a valid status are required.");
      const task = updatePublicationTask({
        taskId: body.taskId,
        status,
        postedUrl: typeof body.postedUrl === "string" ? body.postedUrl : undefined,
        publishedAt: typeof body.publishedAt === "string" ? body.publishedAt : undefined,
        error: typeof body.error === "string" ? body.error : undefined,
      });
      if (status === "posted" && task.artifact?.sourceId && task.artifact.companyId && isCompanyId(task.artifact.companyId)) {
        await markDecision({
          candidateId: task.artifact.sourceId,
          companyId: task.artifact.companyId,
          decision: "published",
        }).catch(() => undefined);
      }
      return NextResponse.json({ task });
    }
    if (action === "package") {
      const ids = Array.isArray(body.taskIds) ? body.taskIds.filter((id): id is string => typeof id === "string") : [];
      const selected = listPublicationTasks({ limit: 500 }).filter((task) => ids.includes(task.id));
      if (selected.length === 0) throw new Error("No publication tasks were selected.");
      const manifest = await createLibraryBundle([], "posting-package", {
        postingEntries: selected.flatMap((task) => task.account ? [{
          artifactId: task.artifactId,
          posting: {
            taskId: task.id,
            platform: task.platform,
            accountHandle: task.account.handle,
            deviceLabel: task.account.deviceLabel,
            caption: task.caption,
          },
        }] : []),
      });
      for (const task of selected) updatePublicationTask({ taskId: task.id, status: "packaged" });
      const pathname = `/api/library/file/bundle/${manifest.id}`;
      return NextResponse.json({
        bundle: {
          id: manifest.id,
          count: manifest.files.length,
          expiresAt: manifest.expiresAt,
          href: await signedDownloadUrl(pathname, publicOrigin()),
        },
      });
    }
    if (action === "import-metrics") {
      const rawRows = Array.isArray(body.entries)
        ? body.entries as Array<Record<string, unknown>>
        : typeof body.csv === "string" ? csvObjects(body.csv) : [];
      const result = importPerformanceSnapshots(rawRows.map((row) => ({
        taskId: typeof row.taskId === "string" && row.taskId ? row.taskId : undefined,
        artifactId: typeof row.artifactId === "string" && row.artifactId ? row.artifactId : undefined,
        platform: platform(row.platform) ?? undefined,
        accountHandle: typeof row.accountHandle === "string" ? row.accountHandle : undefined,
        snapshotAt: typeof row.snapshotAt === "string" ? row.snapshotAt : undefined,
        views: Number(row.views ?? 0), avgWatchSec: row.avgWatchSec === "" ? undefined : Number(row.avgWatchSec),
        avgWatchPct: row.avgWatchPct === "" ? undefined : Number(row.avgWatchPct),
        completionRate: row.completionRate === "" ? undefined : Number(row.completionRate),
        likes: Number(row.likes ?? 0), comments: Number(row.comments ?? 0), shares: Number(row.shares ?? 0),
        saves: Number(row.saves ?? 0), profileVisits: Number(row.profileVisits ?? 0),
        linkClicks: Number(row.linkClicks ?? 0), conversions: Number(row.conversions ?? 0),
      })));
      const feedback = await rebuildPerformanceFeedback();
      return NextResponse.json({ ...result, feedback });
    }
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export const POST = auditedOperatorRoute(post);
