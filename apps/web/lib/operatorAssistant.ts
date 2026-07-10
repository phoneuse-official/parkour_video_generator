export type OverviewLike = {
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

export type OperatorPayload = {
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

export function buildRulesPayload(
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
  const noQueuedTask = schedulerDecision === "no queued scheduler task" || schedulerDecision === "no queued task";
  const activeLaneWork = (remix?.running ?? 0) + (exclusive?.running ?? 0) + (production?.running ?? 0);
  const idle = noQueuedTask && running === 0 && activeLaneWork === 0;

  if (schedulerDecision !== "ready" && !noQueuedTask) {
    warnings.push(language === "zh"
      ? `调度器暂缓启动新的重型任务：${schedulerDecisionForChinese(schedulerDecision)}。`
      : `Scheduler is holding new heavy work: ${schedulerDecision}.`);
  }
  if (idle) {
    recommendedActions.push(language === "zh"
      ? "VPS 目前有空余容量；准备好后把下一批优先任务加入调度队列。"
      : "VPS has spare capacity; queue the next priority batch when ready.");
  } else if (noQueuedTask) {
    recommendedActions.push(language === "zh"
      ? "当前任务可以继续运行；调度队列中没有等待任务。"
      : "Let the current work continue; no scheduler task is waiting.");
  } else if (schedulerDecision === "ready" && queued > 0) {
    recommendedActions.push(language === "zh"
      ? "资源门槛已满足，让调度器在下一轮启动最高优先级任务。"
      : "Resource gates are clear; let the scheduler start the highest-priority task on its next tick.");
  } else if ((exclusive?.running ?? 0) === 0 && queued === 0) {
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
      ? idle
        ? "VPS 空闲，可以接收任务"
        : noQueuedTask
          ? "VPS 正在工作，调度队列为空"
          : schedulerDecision === "ready" ? "VPS 可以接收排队任务" : "VPS 当前繁忙，暂缓新的重型任务"
      : idle
        ? "VPS is idle and ready"
        : noQueuedTask
          ? "VPS is working; the scheduler queue is empty"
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
