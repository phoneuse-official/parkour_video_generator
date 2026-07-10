import { NextResponse } from "next/server";

import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";
import {
  collectVpsResourceSnapshot,
  DEFAULT_VPS_SCHEDULER_POLICY,
  readVpsSchedulerState,
  tickVpsRenderScheduler,
  updateVpsSchedulerTask,
  type VpsSchedulerTaskAction,
} from "@/lib/vpsRenderScheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function localAccess(request: Request): Promise<Response | null> {
  const proxied = await proxyToProductionWorker(request, "/api/scheduler");
  if (proxied) return proxied;
  return requireWorkerProxyAuthForLocalFallback(request);
}

export async function GET(request: Request) {
  const denied = await localAccess(request);
  if (denied) return denied;
  const [state, snapshot] = await Promise.all([
    readVpsSchedulerState(),
    collectVpsResourceSnapshot(),
  ]);
  return NextResponse.json({ state, snapshot, policy: DEFAULT_VPS_SCHEDULER_POLICY });
}

async function post(request: Request) {
  const denied = await localAccess(request);
  if (denied) return denied;
  let body: {
    action?: VpsSchedulerTaskAction | "tick";
    taskId?: string;
    priority?: number;
  } = {};
  try {
    body = await request.json() as typeof body;
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  if (body.action === "tick") {
    return NextResponse.json(await tickVpsRenderScheduler());
  }
  if (!body.taskId || !body.action || !["pause", "resume", "cancel", "reprioritize"].includes(body.action)) {
    return NextResponse.json({ error: "taskId and a valid scheduler action are required." }, { status: 400 });
  }
  try {
    const task = await updateVpsSchedulerTask({
      taskId: body.taskId,
      action: body.action as VpsSchedulerTaskAction,
      priority: body.priority,
    });
    return NextResponse.json({ task });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: message.includes("not found") ? 404 : 409 });
  }
}

export const POST = auditedOperatorRoute(post);
