import { NextResponse } from "next/server";

import { openaiText } from "@/lib/openai";
import {
  collectVpsResourceSnapshot,
  evaluateVpsSchedulerGate,
  readVpsSchedulerState,
  DEFAULT_VPS_SCHEDULER_POLICY,
} from "@/lib/vpsRenderScheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type OverviewLike = {
  workload?: {
    overall?: {
      running?: number;
      waiting?: number;
      completed?: number;
      total?: number;
    };
    lanes?: Array<{
      id?: string;
      status?: string;
      running?: number;
      waiting?: number;
      completed?: number;
      total?: number;
      detail?: string;
    }>;
  };
  activeProductionJobs?: Array<{
    id?: string;
    companyId?: string;
    bottleneckStage?: string;
    lastMessage?: string;
    queueDepths?: Record<string, number>;
  }>;
};

type OperatorPayload = {
  mode: "ai" | "rules";
  headline: string;
  summary: string;
  recommendedActions: string[];
  warnings: string[];
  scheduler: {
    queued: number;
    running: number;
    decision: string;
  };
};

function lane(overview: OverviewLike, id: string) {
  return overview.workload?.lanes?.find((item) => item.id === id);
}

function buildRulesPayload(overview: OverviewLike, schedulerDecision: string, queued: number, running: number): OperatorPayload {
  const remix = lane(overview, "remix");
  const exclusive = lane(overview, "exclusive");
  const production = lane(overview, "production");
  const productionJob = overview.activeProductionJobs?.[0];
  const warnings: string[] = [];
  const recommendedActions: string[] = [];

  if (schedulerDecision !== "ready") {
    warnings.push(`Scheduler is holding new heavy work: ${schedulerDecision}.`);
  }
  if ((exclusive?.running ?? 0) === 0 && queued === 0) {
    recommendedActions.push("Queue exclusive batches through the VPS scheduler instead of starting them directly.");
  }
  if ((production?.running ?? 0) > 0 && productionJob?.lastMessage) {
    recommendedActions.push(`Watch Production: ${productionJob.lastMessage}`);
  }
  if ((remix?.running ?? 0) >= 6) {
    recommendedActions.push("Keep Remix at high utilization; only start exclusive work when the scheduler opens a render slot.");
  }
  if (recommendedActions.length === 0) {
    recommendedActions.push("No manual action needed; let the scheduler tick again.");
  }

  return {
    mode: "rules",
    headline: schedulerDecision === "ready" ? "VPS can accept one queued task" : "VPS is busy; hold heavy launches",
    summary: [
      `Remix: ${remix?.running ?? 0} running, ${remix?.waiting ?? 0} waiting.`,
      `Exclusive: ${exclusive?.running ?? 0} running.`,
      `Production: ${production?.running ?? 0} running.`,
    ].join(" "),
    recommendedActions,
    warnings,
    scheduler: { queued, running, decision: schedulerDecision },
  };
}

function stripCodeFence(value: string): string {
  return value
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

export async function POST(request: Request) {
  let overview: OverviewLike = {};
  try {
    const body = await request.json() as { overview?: OverviewLike };
    overview = body.overview ?? {};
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
  const rulesPayload = buildRulesPayload(overview, schedulerDecision, queued, running);

  if (!process.env.OPENAI_API_KEY && !process.env.VECTORENGINE_API_KEY) {
    return NextResponse.json({ ...rulesPayload, snapshot });
  }

  try {
    const text = await openaiText({
      model: process.env.OPENAI_OPERATOR_MODEL ?? process.env.OPENAI_STRUCTURED_MODEL ?? "gpt-4.1-mini",
      temperature: 0.2,
      maxOutputTokens: 700,
      system: "You are an operations assistant for a video rendering VPS. Be concise, concrete, and conservative. Never claim a task is running unless the JSON says it is. Return only JSON.",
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
      scheduler: rulesPayload.scheduler,
      snapshot,
    });
  } catch (error) {
    return NextResponse.json({
      ...rulesPayload,
      warnings: [
        ...rulesPayload.warnings,
        `AI assistant fallback used: ${error instanceof Error ? error.message : String(error)}`,
      ],
      snapshot,
    });
  }
}
