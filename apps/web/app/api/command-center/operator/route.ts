import { NextResponse } from "next/server";

import { openaiText } from "@/lib/openai";
import {
  buildRulesPayload,
  type OperatorPayload,
  type OverviewLike,
} from "@/lib/operatorAssistant";
import {
  productionWorkerBaseUrl,
  proxyToProductionWorker,
} from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import {
  collectVpsResourceSnapshot,
  evaluateVpsSchedulerGate,
  readVpsSchedulerState,
  DEFAULT_VPS_SCHEDULER_POLICY,
} from "@/lib/vpsRenderScheduler";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function stripCodeFence(value: string): string {
  return value
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

async function post(request: Request) {
  const proxied = await proxyToProductionWorker(request, "/api/command-center/operator");
  if (proxied) {
    return proxied;
  }
  if (process.env.VERCEL && !productionWorkerBaseUrl()) {
    return NextResponse.json(
      { error: "PRODUCTION_WORKER_BASE_URL is required so operator analysis uses VPS resources." },
      { status: 503 },
    );
  }
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) {
    return denied;
  }

  let overview: OverviewLike = {};
  let language: "en" | "zh" = "en";
  try {
    const body = await request.json() as { overview?: OverviewLike; language?: unknown };
    overview = body.overview ?? {};
    language = body.language === "zh" ? "zh" : "en";
  } catch {
    overview = {};
  }

  const [snapshot, schedulerState] = await Promise.all([
    collectVpsResourceSnapshot(),
    readVpsSchedulerState(),
  ]);
  const runningHeavy = schedulerState.tasks.filter((task) => task.status === "running" && task.resourceClass === "render-heavy").length;
  const nextQueued = schedulerState.tasks
    .filter((task) => task.status === "queued")
    .sort((left, right) => right.priority - left.priority || left.createdAt.localeCompare(right.createdAt))[0];
  const gate = nextQueued
    ? evaluateVpsSchedulerGate(snapshot, DEFAULT_VPS_SCHEDULER_POLICY, nextQueued, runningHeavy)
    : { ok: false as const, reason: "no queued scheduler task" };
  const schedulerDecision = gate.ok ? "ready" : gate.reason;
  const queued = schedulerState.tasks.filter((task) => task.status === "queued").length;
  const running = schedulerState.tasks.filter((task) => task.status === "running").length;
  const rulesPayload = buildRulesPayload(overview, schedulerDecision, queued, running, language);

  if (!process.env.OPENAI_API_KEY && !process.env.VECTORENGINE_API_KEY) {
    return NextResponse.json({ ...rulesPayload, model: "rules-v1", snapshot });
  }

  try {
    const model = process.env.OPENAI_OPERATOR_MODEL ?? process.env.OPENAI_STRUCTURED_MODEL ?? "gpt-4.1-mini";
    const text = await openaiText({
      model,
      temperature: 0.2,
      maxOutputTokens: 700,
      // Leave enough headroom for the VPS proxy and JSON fallback before the
      // Vercel function's 60-second hard limit.
      timeoutMs: 42_000,
      system: `You are an operations assistant for a video rendering VPS. Be concise, concrete, and conservative. Never claim a task is running unless the JSON says it is. Return only JSON. Respond in ${language === "zh" ? "Simplified Chinese" : "English"}.`,
      prompt: JSON.stringify({
        instruction: "Return JSON with keys headline, summary, recommendedActions array, warnings array. Explain whether to start, hold, or queue work.",
        overview,
        scheduler: {
          queued,
          running,
          nextQueued: nextQueued ? {
            id: nextQueued.id,
            label: nextQueued.label,
            kind: nextQueued.kind,
            resourceClass: nextQueued.resourceClass,
            priority: nextQueued.priority,
          } : null,
          decision: schedulerDecision,
        },
        resources: {
          load1: snapshot.load1,
          cpuCount: snapshot.cpuCount,
          memAvailableGb: snapshot.memAvailableGb,
          diskAvailableGb: snapshot.diskAvailableGb,
          diskUsedPercent: snapshot.diskUsedPercent,
          activeRenderProcesses: snapshot.activeRenderPids.length,
          activeExclusiveBatches: snapshot.activeExclusiveBatchPids.length,
        },
      }),
    });
    const parsed = JSON.parse(stripCodeFence(text)) as Partial<OperatorPayload>;
    return NextResponse.json({
      ...rulesPayload,
      ...parsed,
      mode: "ai",
      model,
      scheduler: rulesPayload.scheduler,
      snapshot,
    });
  } catch (error) {
    return NextResponse.json({
      ...rulesPayload,
      model: "rules-v1",
      warnings: [
        ...rulesPayload.warnings,
        language === "zh"
          ? "AI 助手暂时不可用，当前显示规则分析结果。"
          : `AI assistant fallback used: ${error instanceof Error ? error.message : String(error)}`,
      ],
      snapshot,
    });
  }
}

export const POST = auditedOperatorRoute(post);
