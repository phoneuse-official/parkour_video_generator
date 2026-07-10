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
  model?: string;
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

function schedulerDecisionForChinese(decision: string): string {
  if (decision === "ready") return "资源可用";
  if (decision === "no queued scheduler task" || decision === "no queued task") return "当前没有排队任务";
  return "VPS 资源门槛暂未满足";
}

function buildRulesPayload(
  overview: OverviewLike,
  schedulerDecision: string,
  queued: number,
  running: number,
  language: "en" | "zh",
): OperatorPayload {
  const remix = lane(overview, "remix");
  const exclusive = lane(overview, "exclusive");
  const production = lane(overview, "production");
  const productionJob = overview.activeProductionJobs?.[0];
  const warnings: string[] = [];
  const recommendedActions: string[] = [];

  if (schedulerDecision !== "ready") {
    warnings.push(language === "zh"
      ? `调度器暂缓启动新的重型任务：${schedulerDecisionForChinese(schedulerDecision)}。`
      : `Scheduler is holding new heavy work: ${schedulerDecision}.`);
  }
  if ((exclusive?.running ?? 0) === 0 && queued === 0) {
    recommendedActions.push(language === "zh" ? "请把 Exclusive 批次加入 VPS 调度队列。" : "Queue exclusive batches through the VPS scheduler instead of starting them directly.");
  }
  if ((production?.running ?? 0) > 0 && productionJob?.lastMessage) {
    recommendedActions.push(language === "zh" ? "Production 正在运行，请查看其当前阶段。" : `Watch Production: ${productionJob.lastMessage}`);
  }
  if ((remix?.running ?? 0) >= 6) {
    recommendedActions.push(language === "zh" ? "保持 Remix 当前利用率；调度器会在资源允许时启动 Exclusive。" : "Keep Remix at high utilization; only start exclusive work when the scheduler opens a render slot.");
  }
  if (recommendedActions.length === 0) {
    recommendedActions.push(language === "zh" ? "目前不需要人工操作，等待调度器下一轮检查。" : "No manual action needed; let the scheduler tick again.");
  }

  return {
    mode: "rules",
    headline: language === "zh"
      ? schedulerDecision === "ready" ? "VPS 可以接收排队任务" : "VPS 当前繁忙，暂缓新的重型任务"
      : schedulerDecision === "ready" ? "VPS can accept one queued task" : "VPS is busy; hold heavy launches",
    summary: language === "zh"
      ? `Remix：${remix?.running ?? 0} 个运行中，${remix?.waiting ?? 0} 个等待中。Exclusive：${exclusive?.running ?? 0} 个运行中。Production：${production?.running ?? 0} 个运行中。`
      : [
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
