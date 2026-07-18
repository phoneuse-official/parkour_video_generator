import { NextRequest, NextResponse } from "next/server";

import { isCompanyId } from "@/config/brand";
import { listCompanyCharacterReferences } from "@/lib/companyCharacterAssets";
import { markDecision } from "@/lib/discovery/store";
import { createLibraryBundle } from "@/lib/libraryBundles";
import { generateAccountAvatar, generatePublishingCopy } from "@/lib/publishingAssetGeneration";
import {
  enqueueReadyArtifacts,
  listAccountAvatars,
  listPublicationTasks,
  listPublishingCopyAssets,
  listPublishingAccounts,
  publishingStats,
  updatePublicationTask,
  type PublicationStatus,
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
  const accounts = listPublishingAccounts();
  const companyIds = Array.from(new Set(accounts.map((account) => account.companyId))).filter(isCompanyId);
  const avatarCharacters = (await Promise.all(companyIds.map(async (companyId) =>
    (await listCompanyCharacterReferences(companyId)).map((reference) => ({
      id: reference.id,
      companyId: reference.companyId,
      kind: reference.kind,
      label: reference.label,
      description: reference.description,
      source: reference.source,
    })),
  ))).flat();
  const stats = publishingStats();
  return NextResponse.json({
    accounts,
    avatarCharacters,
    avatars: listAccountAvatars({ limit: 500 }),
    copyAssets: listPublishingCopyAssets({ limit: 500 }),
    tasks: listPublicationTasks({ limit: 300 }),
    stats: {
      taskStatus: stats.taskStatus,
      accountStatus: stats.accountStatus,
      avatars: stats.avatars,
      copyAssets: stats.copyAssets,
    },
  });
}

async function post(request: NextRequest) {
  const denied = await guard(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  const action = String(body.action ?? "");
  try {
    if (action === "generate-avatar") {
      if (typeof body.accountId !== "string" || !body.accountId.trim()) {
        throw new Error("accountId is required.");
      }
      const avatar = await generateAccountAvatar({
        accountId: body.accountId,
        brief: typeof body.brief === "string" ? body.brief : undefined,
        characterKind: body.characterKind === "peter" || body.characterKind === "stewie" || body.characterKind === "auto"
          ? body.characterKind
          : undefined,
        characterReferenceId: typeof body.characterReferenceId === "string"
          ? body.characterReferenceId
          : undefined,
      });
      return NextResponse.json({ avatar });
    }
    if (action === "generate-copy") {
      const taskIds = Array.from(new Set(
        (Array.isArray(body.taskIds) ? body.taskIds : [body.taskId])
          .filter((id): id is string => typeof id === "string" && Boolean(id.trim())),
      ));
      if (taskIds.length === 0) throw new Error("taskId or taskIds is required.");
      if (taskIds.length > 20) throw new Error("Generate publishing copy in batches of at most 20 tasks.");
      const generated = [];
      const errors: Array<{ taskId: string; error: string }> = [];
      for (const taskId of taskIds) {
        try {
          generated.push(await generatePublishingCopy(taskId));
        } catch (error) {
          errors.push({ taskId, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (generated.length === 0 && errors.length > 0) throw new Error(errors[0]!.error);
      return NextResponse.json({ generated, errors });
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
      const missingCopy = selected.filter((task) => !task.copyAssetId);
      if (missingCopy.length > 0) {
        throw new Error(`${missingCopy.length} selected task(s) need generated caption and hashtags before packaging.`);
      }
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
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export const POST = auditedOperatorRoute(post);
