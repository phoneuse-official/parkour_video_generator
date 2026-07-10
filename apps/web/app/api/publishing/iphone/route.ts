import { NextRequest, NextResponse } from "next/server";

import { isCompanyId, type CompanyId } from "@/config/brand";
import {
  claimNextPublishingTask,
  enqueueReadyRenderedVideos,
  ensureIphonePublishingSetup,
  isPublishingPlatform,
  publishingErrorResponse,
  readPublishingTasks,
  shortcutAuthorized,
  toShortcutText,
  updatePublishingTaskStatus,
  type PublishingPlatform,
  type PublishingStatus,
} from "@/lib/iphonePublishing";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

function parseStatus(value: unknown): PublishingStatus | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().toUpperCase().replace(/\s+/g, "_");
  if (
    normalized === "READY" ||
    normalized === "POSTING" ||
    normalized === "POSTED" ||
    normalized === "FAILED" ||
    normalized === "NEEDS_REVIEW"
  ) {
    return normalized;
  }
  return null;
}

function parsePlatforms(value: unknown): PublishingPlatform[] | undefined {
  if (Array.isArray(value)) {
    const platforms = value.filter(isPublishingPlatform);
    return platforms.length ? platforms : undefined;
  }
  if (typeof value === "string") {
    const platforms = value
      .split(",")
      .map((item) => item.trim())
      .filter(isPublishingPlatform);
    return platforms.length ? platforms : undefined;
  }
  return undefined;
}

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(1, Math.min(max, Math.floor(parsed)));
}

async function get(req: NextRequest) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  const action = req.nextUrl.searchParams.get("action") ?? "tasks";
  const platformParam = req.nextUrl.searchParams.get("platform");
  const format = req.nextUrl.searchParams.get("format");

  if (platformParam && !isPublishingPlatform(platformParam)) {
    return NextResponse.json({ error: "Invalid platform." }, { status: 400 });
  }
  const platform = platformParam && isPublishingPlatform(platformParam) ? platformParam : undefined;

  try {
    if (action === "setup") {
      const setup = await ensureIphonePublishingSetup();
      return NextResponse.json({ setup });
    }

    if (action === "claim") {
      if (!shortcutAuthorized(req)) {
        return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
      }
      const { task, setup } = await claimNextPublishingTask({
        platform,
      });
      if (format === "text") {
        return new Response(task ? toShortcutText(task) : "NO_READY_TASK", {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      return NextResponse.json({ task, setup });
    }

    const tasks = await readPublishingTasks();
    return NextResponse.json({ tasks });
  } catch (error) {
    return NextResponse.json(publishingErrorResponse(error), { status: 500 });
  }
}

export const GET = auditedOperatorRoute(get);

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  let body: {
    action?: unknown;
    companyId?: unknown;
    platforms?: unknown;
    platform?: unknown;
    limit?: unknown;
    taskId?: unknown;
    status?: unknown;
    postedUrl?: unknown;
    error?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action : "enqueue";

  try {
    if (action === "setup") {
      const setup = await ensureIphonePublishingSetup();
      return NextResponse.json({ setup });
    }

    if (action === "enqueue") {
      const companyId =
        typeof body.companyId === "string" && isCompanyId(body.companyId)
          ? (body.companyId as CompanyId)
          : undefined;
      const result = await enqueueReadyRenderedVideos({
        companyId,
        platforms: parsePlatforms(body.platforms),
        limit: parsePositiveInt(body.limit, 30, 200),
      });
      return NextResponse.json(result);
    }

    if (action === "claim") {
      if (!shortcutAuthorized(req)) {
        return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
      }
      const platform =
        typeof body.platform === "string" && isPublishingPlatform(body.platform)
          ? body.platform
          : undefined;
      const result = await claimNextPublishingTask({ platform });
      return NextResponse.json(result);
    }

    if (action === "update") {
      if (!shortcutAuthorized(req)) {
        return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
      }
      const status = parseStatus(body.status);
      if (typeof body.taskId !== "string" || !body.taskId || !status) {
        return NextResponse.json(
          { error: "`taskId` and valid `status` are required." },
          { status: 400 },
        );
      }
      const result = await updatePublishingTaskStatus({
        taskId: body.taskId,
        status,
        postedUrl: typeof body.postedUrl === "string" ? body.postedUrl : undefined,
        error: typeof body.error === "string" ? body.error : undefined,
      });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return NextResponse.json(publishingErrorResponse(error), { status: 500 });
  }
}

export const POST = auditedOperatorRoute(post);
