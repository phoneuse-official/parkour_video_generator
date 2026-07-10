"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BarChart3,
  Bot,
  CheckCircle2,
  CircleDashed,
  Database,
  HardDrive,
  Pause,
  Play,
  RefreshCw,
  Server,
  XCircle,
} from "lucide-react";

import { useLanguage, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type HealthStatus = "online" | "offline" | "review";

type Overview = {
  generatedAt: string;
  generatedRoot: string;
  health: {
    webApp: { status: HealthStatus; detail: string };
    videoWorker: { status: HealthStatus; detail: string };
    system?: {
      vcpu: number;
      loadAverage1m: number;
      cpuLoadPercent: number;
      ramUsedBytes: number;
      ramTotalBytes: number;
      ramUsedPercent: number;
    };
    providerKeys: {
      configured: number;
      total: number;
      healthy?: number;
      requiredProblems?: number;
      providers: Array<{
        name: string;
        configured: boolean;
        required: boolean;
        status: "healthy" | "configured" | "degraded" | "exhausted" | "missing" | "optional";
        detail: string;
        checkedAt: string;
      }>;
    };
    productionWorkers: {
      count: number;
      workers: Array<{ workerId: string; updatedAt: string; concurrency?: Record<string, number> }>;
    };
  };
  today: {
    projects: number;
    readyToReview: number;
    failedJobs: number;
    readyToPost: number;
  };
  queueSummary: {
    total: number;
    queued: number;
    processing: number;
    completed: number;
    failed: number;
    active: number;
  };
  workload?: {
    overall: {
      progress: number;
      total: number;
      completed: number;
      waiting: number;
      running: number;
      failed: number;
      vpsStatus: HealthStatus;
      workerCount: number;
    };
    lanes: Array<{
      id: "remix" | "exclusive" | "production";
      label: string;
      href: string;
      status: "running" | "queued" | "idle" | "review";
      progress: number;
      total: number;
      completed: number;
      waiting: number;
      running: number;
      failed: number;
      detail: string;
      updatedAt?: string;
    }>;
  };
  brandActivity: Array<{
    companyId: string;
    name: string;
    activeJobs: number;
    queuedJobs: number;
    processingJobs: number;
    completedJobs: number;
    failedJobs: number;
    productionRunning: boolean;
    readyToPost: number;
  }>;
  activeProductionJobs: Array<{
    id: string;
    status: string;
    companyId: string;
    productionMode?: string;
    renderQuality?: string;
    producedCount?: number;
    readyToPostCount?: number;
    targetVideos?: number;
    queueDepths?: Record<string, number>;
    preparedQueueCount?: number;
    renderQueueCount?: number;
    bottleneckStage?: string;
    lastMessage?: string;
    updatedAt?: string;
  }>;
  storage: {
    totalScannedBytes: number;
    truncated: boolean;
    buckets: Array<{
      id: string;
      label: string;
      path: string;
      bytes: number;
      files: number;
      truncated: boolean;
    }>;
    videoFolders: Array<{
      id: string;
      title: string;
      bytes: number;
      files: number;
      truncated: boolean;
      itemCount: number;
      activeCount: number;
      completedCount: number;
      failedCount: number;
      updatedAt?: string;
    }>;
  };
  recommendations: Array<{
    tone: "success" | "info" | "warning" | "danger";
    title: string;
    body: string;
    href: string;
  }>;
  scheduler?: {
    updatedAt: string;
    queued: number;
    running: number;
    paused: number;
    tasks: Array<{
      id: string;
      label: string;
      kind: "exclusive-batch" | "remix" | "growth" | "generic";
      status: "queued" | "running" | "paused" | "failed";
      priority: number;
      resourceUnits: number;
      createdAt: string;
      startedAt?: string;
      updatedAt: string;
      lastError?: string;
    }>;
    resources: {
      checkedAt: string;
      availableRamGb: number;
      totalRamGb: number;
      availableDiskGb: number;
      diskUsedPercent: number;
      activeRenderProcesses: number;
    };
  };
};

type Workload = NonNullable<Overview["workload"]>;
type WorkloadLane = Workload["lanes"][number];

type OperatorInsight = {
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

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

function formatTime(value: string | undefined, locale?: string): string {
  if (!value) {
    return "Not checked";
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return "Not checked";
  }
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

function percent(value: number, total: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((value / total) * 100)));
}

function healthTone(status: HealthStatus): string {
  if (status === "online") return "border-green-500/30 text-green-400";
  if (status === "offline") return "border-red-500/30 text-red-400";
  return "border-amber-500/30 text-amber-400";
}

function recommendationTone(tone: string): string {
  if (tone === "success") return "border-green-500/30 bg-green-500/10 text-green-200";
  if (tone === "danger") return "border-red-500/30 bg-red-500/10 text-red-100";
  if (tone === "warning") return "border-amber-500/30 bg-amber-500/10 text-amber-100";
  return "border-blue-500/30 bg-blue-500/10 text-blue-100";
}

function workloadStatusTone(status: "running" | "queued" | "idle" | "review"): string {
  if (status === "running") return "border-green-500/30 bg-green-500/10 text-green-200";
  if (status === "queued") return "border-amber-500/30 bg-amber-500/10 text-amber-100";
  if (status === "review") return "border-red-500/30 bg-red-500/10 text-red-100";
  return "border-border bg-background text-muted-foreground";
}

function workloadStatusLabel(status: "running" | "queued" | "idle" | "review"): string {
  if (status === "review") return "Needs attention";
  return status;
}

function laneDetail(
  lane: WorkloadLane,
  t: ReturnType<typeof useT>,
): string {
  if (lane.id === "remix") {
    return t("{running} running, {waiting} waiting", {
      running: lane.running,
      waiting: lane.waiting,
    });
  }
  if (lane.id === "exclusive") {
    return lane.running > 0
      ? t("{running} exclusive batch runs active", { running: lane.running })
      : t("No active exclusive batch.");
  }
  return lane.running > 0
    ? t("{running} Daily100 runs active", { running: lane.running })
    : t("{workers} production workers active", {
        workers: lane.detail.match(/^(\d+)/)?.[1] ?? 0,
    });
}

function translatedDetail(detail: string, t: ReturnType<typeof useT>): string {
  if (detail.startsWith("Reachable at ")) {
    return t("Reachable at {url}", { url: detail.slice("Reachable at ".length) });
  }
  return t(detail);
}

function schedulerReasonLabel(reason: string, t: ReturnType<typeof useT>): string {
  const clean = reason.replace(/^held:\s*/, "");
  const patterns: Array<[RegExp, string, string[]]> = [
    [/available RAM ([\d.]+)GB < ([\d.]+)GB/, "Available RAM {current}GB is below the {limit}GB reserve.", ["current", "limit"]],
    [/available disk ([\d.]+)GB < ([\d.]+)GB/, "Available disk {current}GB is below the {limit}GB reserve.", ["current", "limit"]],
    [/disk used ([\d.]+)% > ([\d.]+)%/, "Disk usage {current}% is above the {limit}% limit.", ["current", "limit"]],
    [/load1 ([\d.]+) > ([\d.]+)/, "One-minute load {current} is above the {limit} limit.", ["current", "limit"]],
    [/render slots busy \((\d+)\/(\d+) processes\)/, "Render processes are at {current}/{limit}.", ["current", "limit"]],
    [/managed render-heavy slot is occupied \((\d+)\)/, "Managed heavy-task slots are full ({current}).", ["current"]],
    [/managed resource budget is full \((\d+)\+(\d+)\/(\d+)\)/, "Resource budget is full ({current}+{requested}/{limit}).", ["current", "requested", "limit"]],
    [/exclusive CLI batch already active \(([^)]+)\)/, "An Exclusive batch is already active.", []],
  ];
  for (const [pattern, key, names] of patterns) {
    const match = pattern.exec(clean);
    if (!match) continue;
    return t(key, Object.fromEntries(names.map((name, index) => [name, match[index + 1] ?? ""] as const)));
  }
  if (clean === "no queued scheduler task" || clean === "no queued task") return t("No queued scheduler task.");
  if (clean === "ready") return t("Ready");
  return t(clean);
}

function normalizeWorkload(overview: Overview): Workload {
  if (overview.workload) {
    return overview.workload;
  }
  const fallbackLanes: WorkloadLane[] = [];
  const providedExclusive = fallbackLanes.find((lane) => lane.id === "exclusive");
  const providedProduction = fallbackLanes.find((lane) => lane.id === "production");
  const activeRemixTotal = overview.queueSummary.queued + overview.queueSummary.processing;

  const productionCompleted = overview.activeProductionJobs.reduce(
    (sum, job) => sum + Number(job.producedCount ?? job.readyToPostCount ?? 0),
    0,
  );
  const productionTotal = overview.activeProductionJobs.reduce(
    (sum, job) => sum + Number(job.targetVideos ?? 0),
    0,
  );
  const productionWaiting = overview.activeProductionJobs.reduce(
    (sum, job) => sum + Math.max(0, Number(job.targetVideos ?? 0) - Number(job.producedCount ?? 0)),
    0,
  );
  const lanes: Workload["lanes"] = [
    {
      id: "remix",
      label: "Remix",
      href: "/create",
      status:
        overview.queueSummary.processing > 0
          ? "running"
          : overview.queueSummary.queued > 0
            ? "queued"
            : "idle",
      progress: 0,
      total: activeRemixTotal,
      completed: 0,
      waiting: overview.queueSummary.queued,
      running: overview.queueSummary.processing,
      failed: 0,
      detail: `${overview.queueSummary.processing} processing, ${overview.queueSummary.queued} queued`,
      updatedAt: overview.generatedAt,
    },
    {
      id: "exclusive",
      label: "Exclusive / Create",
      href: "/create",
      status: providedExclusive && providedExclusive.running > 0 ? "running" : "idle",
      progress: providedExclusive && providedExclusive.running > 0 ? providedExclusive.progress : 0,
      total: providedExclusive && providedExclusive.running > 0 ? providedExclusive.total : 0,
      completed: providedExclusive && providedExclusive.running > 0 ? providedExclusive.completed : 0,
      waiting: providedExclusive && providedExclusive.running > 0 ? providedExclusive.waiting : 0,
      running: providedExclusive && providedExclusive.running > 0 ? providedExclusive.running : 0,
      failed: 0,
      detail: providedExclusive && providedExclusive.running > 0 ? providedExclusive.detail : "No active exclusive batch",
      updatedAt: providedExclusive?.updatedAt ?? overview.generatedAt,
    },
    {
      id: "production",
      label: "Production / Daily100",
      href: "/production",
      status: overview.activeProductionJobs.length > 0 || (providedProduction?.running ?? 0) > 0
        ? "running"
        : overview.health.productionWorkers.count > 0
          ? "idle"
          : "review",
      progress: percent(productionCompleted, productionTotal),
      total: productionTotal,
      completed: productionCompleted,
      waiting: productionWaiting,
      running: Math.max(overview.activeProductionJobs.length, providedProduction?.running ?? 0),
      failed: 0,
      detail: `${overview.health.productionWorkers.count} production workers active`,
      updatedAt: overview.activeProductionJobs[0]?.updatedAt ?? overview.generatedAt,
    },
  ];
  const completed = lanes.reduce((sum, lane) => sum + lane.completed, 0);
  const total = lanes.reduce((sum, lane) => sum + lane.total, 0);
  const waiting = lanes.reduce((sum, lane) => sum + lane.waiting, 0);
  const running = lanes.reduce((sum, lane) => sum + lane.running, 0);
  const failed = lanes.reduce((sum, lane) => sum + lane.failed, 0);

  return {
    overall: {
      progress: percent(completed, total),
      total,
      completed,
      waiting,
      running,
      failed,
      vpsStatus: overview.health.videoWorker.status === "online" && overview.health.productionWorkers.count > 0
        ? "online"
        : overview.health.videoWorker.status,
      workerCount: overview.health.productionWorkers.count,
    },
    lanes,
  };
}

function HealthCard({
  label,
  status,
  statusLabel,
  detail,
}: {
  label: string;
  status: HealthStatus;
  statusLabel?: string;
  detail: string;
}) {
  const t = useT();
  return (
    <article className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">{t(label)}</div>
          <div className="mt-1 text-sm font-semibold capitalize">{t(statusLabel ?? status)}</div>
          <div className="mt-1 truncate text-xs text-muted-foreground">{translatedDetail(detail, t)}</div>
        </div>
        <div className={cn("rounded-full border p-1.5", healthTone(status))}>
          {status === "online" ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : status === "offline" ? (
            <AlertTriangle className="h-4 w-4" />
          ) : (
            <CircleDashed className="h-4 w-4" />
          )}
        </div>
      </div>
    </article>
  );
}

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof Activity;
}) {
  const t = useT();
  return (
    <article className="rounded-lg border border-border bg-background p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs text-muted-foreground">{t(label)}</div>
          <div className="mt-2 text-2xl font-semibold">{value}</div>
          <div className="mt-1 text-xs text-muted-foreground">{t(detail)}</div>
        </div>
        <Icon className="h-5 w-5 text-blue-400" />
      </div>
    </article>
  );
}

function WorkloadLaneCard({ lane }: { lane: WorkloadLane }) {
  const t = useT();
  const { lang } = useLanguage();
  const hasActiveWork = lane.total > 0 || lane.running > 0 || lane.waiting > 0;
  return (
    <article className="rounded-lg border border-border bg-background p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{t(lane.label)}</h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{laneDetail(lane, t)}</p>
        </div>
        <span className={cn("rounded-md border px-2 py-1 text-[11px] font-semibold", workloadStatusTone(lane.status))}>
          {t(workloadStatusLabel(lane.status))}
        </span>
      </div>

      <div className="mt-4">
        <div className="flex items-end justify-between gap-3">
          <div className="text-2xl font-semibold">{hasActiveWork ? `${lane.progress}%` : t("Idle")}</div>
          <div className="text-xs text-muted-foreground">
            {hasActiveWork
              ? t("{completed}/{total} complete", {
                  completed: lane.completed,
                  total: lane.total,
                })
              : t("No active run")}
          </div>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-blue-500" style={{ width: `${lane.progress}%` }} />
        </div>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2 text-xs">
        <div className="rounded-md bg-card p-2">
          <div className="text-muted-foreground">{t("Completed")}</div>
          <div className="mt-1 font-semibold">{lane.completed}</div>
        </div>
        <div className="rounded-md bg-card p-2">
          <div className="text-muted-foreground">{t("Waiting")}</div>
          <div className="mt-1 font-semibold">{lane.waiting}</div>
        </div>
        <div className="rounded-md bg-card p-2">
          <div className="text-muted-foreground">{t("Running")}</div>
          <div className="mt-1 font-semibold">{lane.running}</div>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="text-xs text-muted-foreground">
          {lane.updatedAt
            ? t("Updated {time}", { time: formatTime(lane.updatedAt, lang === "zh" ? "zh-CN" : undefined) })
            : t("No recent update")}
        </div>
        <Link href={lane.href} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-400 hover:text-blue-300">
          {t("Open")}
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </article>
  );
}

function WorkloadOverview({ overview }: { overview: Overview }) {
  const t = useT();
  const workload = normalizeWorkload(overview);
  const overall = workload.overall;
  const system = overview.health.system;
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h2 className="text-base font-semibold">{t("Active workload")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Current queue status for Remix, Exclusive client batches, and Daily100 production.")}
          </p>
        </div>
        <div className="grid w-full max-w-xl gap-2 sm:grid-cols-2">
          <div className="rounded-lg border border-border bg-background px-3 py-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
              <Server className="h-4 w-4 text-blue-400" />
              {t("vCPU load")}
            </div>
            <div className="mt-1 text-sm font-semibold">
              {system
                ? t("{percent}% · {load}/{vcpu} load", {
                    percent: system.cpuLoadPercent,
                    load: system.loadAverage1m.toFixed(2),
                    vcpu: system.vcpu,
                  })
                : t("VPS resource metrics unavailable")}
            </div>
          </div>
          <div className="rounded-lg border border-border bg-background px-3 py-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
              <Activity className="h-4 w-4 text-blue-400" />
              {t("RAM used")}
            </div>
            <div className="mt-1 text-sm font-semibold">
              {system
                ? t("{percent}% · {used}/{total}", {
                    percent: system.ramUsedPercent,
                    used: formatBytes(system.ramUsedBytes),
                    total: formatBytes(system.ramTotalBytes),
                  })
                : t("VPS resource metrics unavailable")}
            </div>
          </div>
        </div>
      </div>

      <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        <MetricCard
          label="Active progress"
          value={overall.total > 0 ? `${overall.progress}%` : t("Idle")}
          detail={
            overall.total > 0
              ? t("{completed}/{total} complete", {
                  completed: overall.completed,
                  total: overall.total,
                })
              : t("No active workload")
          }
          icon={Activity}
        />
        <MetricCard
          label="Finished in active runs"
          value={String(overall.completed)}
          detail="Only counts currently active batches"
          icon={CheckCircle2}
        />
        <MetricCard
          label="Waiting in queue"
          value={String(overall.waiting)}
          detail="Queued or not produced yet"
          icon={CircleDashed}
        />
        <MetricCard
          label="Running now"
          value={String(overall.running)}
          detail="Active jobs or batches"
          icon={RefreshCw}
        />
        <MetricCard
          label="Blocked now"
          value={String(overall.failed)}
          detail={overall.failed > 0 ? "Failed or blocked active work" : "No blocked active work"}
          icon={AlertTriangle}
        />
      </div>

      <div className="mt-5 h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-green-500" style={{ width: `${overall.progress}%` }} />
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        {workload.lanes.map((lane) => (
          <WorkloadLaneCard key={lane.id} lane={lane} />
        ))}
      </div>
    </section>
  );
}

function SchedulerQueue({
  overview,
  onChanged,
}: {
  overview: Overview;
  onChanged: () => Promise<void>;
}) {
  const t = useT();
  const scheduler = overview.scheduler;
  const [busyTaskId, setBusyTaskId] = useState("");
  const [error, setError] = useState("");

  const updateTask = useCallback(async (
    taskId: string,
    action: "pause" | "resume" | "cancel" | "reprioritize",
    priority?: number,
  ) => {
    setBusyTaskId(taskId);
    setError("");
    try {
      const response = await fetch("/api/scheduler", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ taskId, action, priority }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
      await onChanged();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setBusyTaskId("");
    }
  }, [onChanged]);

  if (!scheduler) return null;
  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-base font-semibold">{t("VPS scheduler")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Heavy work is interleaved by priority and live VPS capacity.")}
          </p>
        </div>
        <div className="text-xs text-muted-foreground">
          {scheduler.running} {t("running")} · {scheduler.queued} {t("queued")} · {scheduler.paused} {t("paused")}
        </div>
      </div>
      <div className="mt-4 grid gap-2">
        {scheduler.tasks.length > 0 ? scheduler.tasks.map((task) => (
          <div key={task.id} className="flex flex-col gap-3 rounded-lg border border-border bg-background p-3 lg:flex-row lg:items-center">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-semibold">{task.label}</span>
                <span className={cn(
                  "rounded-md border px-2 py-0.5 text-[11px] font-semibold",
                  workloadStatusTone(
                    task.status === "failed" ? "review" : task.status === "paused" ? "idle" : task.status,
                  ),
                )}>
                  {t(task.status)}
                </span>
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                {t("Priority {priority} · {units} resource units", { priority: task.priority, units: task.resourceUnits })}
              </div>
              {task.lastError && (
                <div className="mt-1 truncate text-xs text-amber-300" title={task.lastError}>
                  {schedulerReasonLabel(task.lastError, t)}
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title={t("Raise priority")}
                aria-label={t("Raise priority")}
                disabled={busyTaskId === task.id}
                onClick={() => void updateTask(task.id, "reprioritize", task.priority + 10)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border hover:bg-muted disabled:opacity-50"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                title={t("Lower priority")}
                aria-label={t("Lower priority")}
                disabled={busyTaskId === task.id}
                onClick={() => void updateTask(task.id, "reprioritize", task.priority - 10)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border hover:bg-muted disabled:opacity-50"
              >
                <ArrowDown className="h-4 w-4" />
              </button>
              {task.status === "paused" || task.status === "failed" ? (
                <button
                  type="button"
                  title={t(task.status === "failed" ? "Retry" : "Resume")}
                  aria-label={t(task.status === "failed" ? "Retry" : "Resume")}
                  disabled={busyTaskId === task.id}
                  onClick={() => void updateTask(task.id, "resume")}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-green-500/30 text-green-300 hover:bg-green-500/10 disabled:opacity-50"
                >
                  <Play className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  title={t("Pause")}
                  aria-label={t("Pause")}
                  disabled={busyTaskId === task.id}
                  onClick={() => void updateTask(task.id, "pause")}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border hover:bg-muted disabled:opacity-50"
                >
                  <Pause className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                title={t("Cancel")}
                aria-label={t("Cancel")}
                disabled={busyTaskId === task.id}
                onClick={() => void updateTask(task.id, "cancel")}
                className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-red-500/30 text-red-300 hover:bg-red-500/10 disabled:opacity-50"
              >
                <XCircle className="h-4 w-4" />
              </button>
            </div>
          </div>
        )) : (
          <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
            {t("No scheduled work.")}
          </div>
        )}
      </div>
      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}
    </section>
  );
}

function OperatorAssistant({ overview }: { overview: Overview }) {
  const t = useT();
  const { lang } = useLanguage();
  const [insight, setInsight] = useState<OperatorInsight | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestedLanguage = useRef<string | null>(null);

  const loadInsight = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/command-center/operator", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ overview, language: lang }),
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      setInsight((await response.json()) as OperatorInsight);
      setError("");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, [lang, overview]);

  useEffect(() => {
    if (requestedLanguage.current === lang) return;
    requestedLanguage.current = lang;
    void loadInsight();
  }, [lang, loadInsight]);

  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-500/15 text-blue-300">
            <Bot className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">{t("Operator Assistant")}</h2>
              {insight && (
                <span className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                  {insight.mode === "ai" ? insight.model ?? t("AI") : t("Rules")}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("Reads VPS resources, scheduler holds, and active queues before recommending the next safe action.")}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadInsight()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50"
        >
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          {t("Analyze")}
        </button>
      </div>

      <div className="mt-4 rounded-lg border border-border bg-background p-4">
        {insight ? (
          <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
            <div>
              <h3 className="text-sm font-semibold">{t(insight.headline)}</h3>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">{t(insight.summary)}</p>
              <div className="mt-3 rounded-md bg-card px-3 py-2 text-xs text-muted-foreground">
                {t("Scheduler")}: {insight.scheduler.queued} {t("queued")} / {insight.scheduler.running} {t("running")} ·{" "}
                {schedulerReasonLabel(insight.scheduler.decision, t)}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Recommended actions")}</div>
                <div className="mt-2 grid gap-2">
                  {insight.recommendedActions.map((action) => (
                    <div key={action} className="rounded-md border border-border bg-card px-3 py-2 text-sm">
                      {t(action)}
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Warnings")}</div>
                <div className="mt-2 grid gap-2">
                  {insight.warnings.length > 0 ? insight.warnings.map((warning) => (
                    <div key={warning} className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
                      {t(warning)}
                    </div>
                  )) : (
                    <div className="rounded-md border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
                      {t("No active warnings.")}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-sm text-muted-foreground">
            {loading ? t("Analyzing current workload...") : error ? t("Operator Assistant could not load: {error}", { error }) : t("No analysis yet.")}
          </div>
        )}
      </div>
    </section>
  );
}

function BarRow({
  label,
  value,
  max,
  detail,
  tone = "blue",
}: {
  label: string;
  value: number;
  max: number;
  detail?: string;
  tone?: "blue" | "green" | "amber" | "red";
}) {
  const t = useT();
  const color =
    tone === "green"
      ? "bg-green-500"
      : tone === "amber"
        ? "bg-amber-500"
        : tone === "red"
          ? "bg-red-500"
          : "bg-blue-500";
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="min-w-0 truncate font-medium">{t(label)}</span>
        <span className="shrink-0 text-muted-foreground">{detail ?? value}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full", color)} style={{ width: `${percent(value, max)}%` }} />
      </div>
    </div>
  );
}

function QueueStack({ overview }: { overview: Overview }) {
  const t = useT();
  const total = Math.max(1, overview.queueSummary.total);
  const parts = [
    { label: "Processing", value: overview.queueSummary.processing, className: "bg-blue-500" },
    { label: "Queued", value: overview.queueSummary.queued, className: "bg-amber-500" },
    { label: "Completed", value: overview.queueSummary.completed, className: "bg-green-500" },
    { label: "Failed", value: overview.queueSummary.failed, className: "bg-red-500" },
  ];
  return (
    <div className="grid gap-3">
      <div className="flex h-3 overflow-hidden rounded-full bg-muted">
        {parts.map((part) => (
          <div
            key={part.label}
            className={part.className}
            style={{ width: `${percent(part.value, total)}%` }}
            title={`${t(part.label)}: ${part.value}`}
          />
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        {parts.map((part) => (
          <div key={part.label} className="rounded-lg bg-background px-3 py-2 text-xs">
            <div className="text-muted-foreground">{t(part.label)}</div>
            <div className="mt-1 font-semibold">{part.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function LoadingState() {
  const t = useT();
  return (
    <div className="rounded-lg border border-border bg-card p-8 text-center text-sm text-muted-foreground">
      {t("Loading command center monitor...")}
    </div>
  );
}

export function CommandCenterDashboard() {
  const t = useT();
  const { lang } = useLanguage();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadOverview = useCallback(async (force = false) => {
    setRefreshing(true);
    try {
      const response = await fetch(`/api/command-center/overview${force ? "?force=1" : ""}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      setOverview((await response.json()) as Overview);
      setError("");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
    const interval = window.setInterval(() => {
      void loadOverview();
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [loadOverview]);

  const maxBrandActive = useMemo(
    () => Math.max(1, ...(overview?.brandActivity.map((brand) => brand.activeJobs + brand.readyToPost) ?? [1])),
    [overview],
  );
  const maxStorage = useMemo(
    () => Math.max(1, ...(overview?.storage.buckets.map((bucket) => bucket.bytes) ?? [1])),
    [overview],
  );
  const maxFolderStorage = useMemo(
    () => Math.max(1, ...(overview?.storage.videoFolders.map((folder) => folder.bytes) ?? [1])),
    [overview],
  );

  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold">{t("Command Center")}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("Remix worker jobs, Daily100 readiness, local renders, storage pressure, and the next useful action.")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview(true)}
            disabled={refreshing}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
            {t("Refresh")}
          </button>
        </div>

        {loading && !overview ? (
          <LoadingState />
        ) : overview ? (
          <>
            <section className="grid gap-3 md:grid-cols-3">
              <HealthCard
                label="Web app"
                status={overview.health.webApp.status}
                detail={overview.health.webApp.detail}
              />
              <HealthCard
                label="Remix video worker"
                status={overview.health.videoWorker.status}
                detail={overview.health.videoWorker.detail}
              />
              <HealthCard
                label="Provider keys"
                status={(overview.health.providerKeys.requiredProblems ?? 0) === 0 ? "online" : "review"}
                statusLabel={(overview.health.providerKeys.requiredProblems ?? 0) === 0 ? "Healthy" : "Needs attention"}
                detail={t("{configured}/{total} providers healthy or configured", {
                  configured: overview.health.providerKeys.healthy ?? overview.health.providerKeys.configured,
                  total: overview.health.providerKeys.total,
                })}
              />
            </section>

            <WorkloadOverview overview={overview} />
            <SchedulerQueue overview={overview} onChanged={() => loadOverview(true)} />
            <OperatorAssistant overview={overview} />

            <section className="rounded-lg border border-border bg-card p-5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h2 className="text-base font-semibold">{t("Operations Monitor")}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t("Updated {time} from Remix worker jobs, Daily100 state, and local generated files.", {
                      time: formatTime(overview.generatedAt, lang === "zh" ? "zh-CN" : undefined),
                    })}
                  </p>
                </div>
                <div className="text-xs text-muted-foreground">{overview.generatedRoot}</div>
              </div>

              <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <MetricCard
                  label="Remix worker active"
                  value={String(overview.queueSummary.active)}
                  detail={t("{processing} processing, {queued} queued", {
                    processing: overview.queueSummary.processing,
                    queued: overview.queueSummary.queued,
                  })}
                  icon={Activity}
                />
                <MetricCard
                  label="Remix worker completed"
                  value={String(overview.queueSummary.completed)}
                  detail={t("{failed} failed in worker history", {
                    failed: overview.queueSummary.failed,
                  })}
                  icon={CheckCircle2}
                />
                <MetricCard
                  label="Scanned storage"
                  value={formatBytes(overview.storage.totalScannedBytes)}
                  detail={overview.storage.truncated ? "Bounded scan, partial sizes" : "Known generated + worker paths"}
                  icon={HardDrive}
                />
                <MetricCard
                  label="Daily100 workers"
                  value={String(overview.health.productionWorkers.count)}
                  detail={overview.activeProductionJobs.length > 0 ? "Daily100 running" : "No active Daily100 run"}
                  icon={Server}
                />
              </div>

              <div className="mt-5 grid gap-4 xl:grid-cols-2">
                <div className="rounded-lg border border-border bg-background p-4">
                  <div className="mb-4 flex items-center gap-2">
                    <BarChart3 className="h-4 w-4 text-blue-400" />
                    <h3 className="text-sm font-semibold">{t("Remix worker queue mix")}</h3>
                  </div>
                  <QueueStack overview={overview} />
                </div>

                <div className="rounded-lg border border-border bg-background p-4">
                  <div className="mb-4 flex items-center gap-2">
                    <Activity className="h-4 w-4 text-blue-400" />
                    <h3 className="text-sm font-semibold">{t("Remix and Daily100 brand activity")}</h3>
                  </div>
                  <div className="grid gap-3">
                    {overview.brandActivity.length > 0 ? (
                      overview.brandActivity.map((brand) => (
                        <BarRow
                          key={brand.companyId}
                          label={`${brand.name}${brand.productionRunning ? " - production" : ""}`}
                          value={brand.activeJobs + brand.readyToPost}
                          max={maxBrandActive}
                          detail={t("{active} active, {ready} ready", {
                            active: brand.activeJobs,
                            ready: brand.readyToPost,
                          })}
                          tone={brand.failedJobs > 0 ? "red" : brand.productionRunning ? "green" : "blue"}
                        />
                      ))
                    ) : (
                      <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                        {t("No brand activity detected.")}
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-background p-4">
                  <div className="mb-4 flex items-center gap-2">
                    <Database className="h-4 w-4 text-blue-400" />
                    <h3 className="text-sm font-semibold">{t("Storage by area")}</h3>
                  </div>
                  <div className="grid gap-3">
                    {overview.storage.buckets.map((bucket) => (
                      <BarRow
                        key={bucket.id}
                        label={bucket.label}
                        value={bucket.bytes}
                        max={maxStorage}
                        detail={t("{bytes} · {files} files{partial}", {
                          bytes: formatBytes(bucket.bytes),
                          files: bucket.files,
                          partial: bucket.truncated ? t(" · partial") : "",
                        })}
                        tone={bucket.id === "renders" ? "green" : bucket.id === "backgrounds" ? "amber" : "blue"}
                      />
                    ))}
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-background p-4">
                  <div className="mb-4 flex items-center gap-2">
                    <HardDrive className="h-4 w-4 text-blue-400" />
                    <h3 className="text-sm font-semibold">{t("Video folders by disk")}</h3>
                  </div>
                  <div className="grid gap-3">
                    {overview.storage.videoFolders.length > 0 ? (
                      overview.storage.videoFolders.map((folder) => (
                        <BarRow
                          key={folder.id}
                          label={folder.title}
                          value={folder.bytes}
                          max={maxFolderStorage}
                          detail={t("{bytes} · {running} running · {items} items{partial}", {
                            bytes: formatBytes(folder.bytes),
                            running: folder.activeCount,
                            items: folder.itemCount,
                            partial: folder.truncated ? t(" · partial") : "",
                          })}
                          tone={folder.failedCount > 0 ? "red" : folder.activeCount > 0 ? "blue" : "green"}
                        />
                      ))
                    ) : (
                      <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                        {t("No worker folders detected.")}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-5 grid gap-4 xl:grid-cols-[0.95fr_1.05fr]">
                <div className="rounded-lg border border-border bg-background p-4">
                  <h3 className="text-sm font-semibold">{t("Daily100 status")}</h3>
                  <div className="mt-4 grid gap-3">
                    {overview.activeProductionJobs.length > 0 ? (
                      overview.activeProductionJobs.map((job) => {
                        const produced = Number(job.producedCount ?? 0);
                        const target = Math.max(1, Number(job.targetVideos ?? 1));
                        return (
                          <div key={job.id} className="rounded-lg border border-border bg-card p-3">
                            <div className="flex items-center justify-between gap-3 text-sm">
                              <span className="font-semibold">{job.companyId}</span>
                              <span className="text-muted-foreground">{produced}/{target}</span>
                            </div>
                            <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                              <div className="h-full bg-green-500" style={{ width: `${percent(produced, target)}%` }} />
                            </div>
                            <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">
                              {job.lastMessage || job.bottleneckStage || t("Running")}
                            </p>
                          </div>
                        );
                      })
                    ) : (
                      <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                        {t("No Daily100 run is active. Remix worker jobs can still be queued or processing.")}
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-background p-4">
                  <h3 className="text-sm font-semibold">{t("Recommendations")}</h3>
                  <div className="mt-4 grid gap-3">
                    {overview.recommendations.map((recommendation) => (
                      <Link
                        key={`${recommendation.title}:${recommendation.href}`}
                        href={recommendation.href}
                        className={cn(
                          "group rounded-lg border p-3 transition hover:border-blue-500/50",
                          recommendationTone(recommendation.tone),
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold">{t(recommendation.title)}</div>
                            <p className="mt-1 text-xs leading-5 text-muted-foreground">{t(recommendation.body)}</p>
                          </div>
                          <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 opacity-60 transition group-hover:translate-x-0.5 group-hover:opacity-100" />
                        </div>
                      </Link>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          </>
        ) : (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-5 text-sm text-red-100">
            {error || t("Command Center monitor could not load.")}
          </div>
        )}

        {error && overview && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
            {t("Last refresh failed: {error}", { error })}
          </div>
        )}
      </div>
    </main>
  );
}
