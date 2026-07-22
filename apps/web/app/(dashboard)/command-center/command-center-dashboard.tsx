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

function monitorUnavailableMessage(lang: "en" | "zh"): string {
  return lang === "zh"
    ? "暂时无法读取运行状态。请检查工作服务连接后重试。"
    : "Live status is temporarily unavailable. Check the worker connection, then try again.";
}

function assistantUnavailableMessage(lang: "en" | "zh"): string {
  return lang === "zh"
    ? "暂时无法生成运行建议。你仍可查看其余实时状态并稍后重试。"
    : "Recommendations are temporarily unavailable. You can still review live status and try again shortly.";
}

function retryActionLabel(lang: "en" | "zh"): string {
  return lang === "zh" ? "重试" : "Try again";
}

function technicalDetailsLabel(lang: "en" | "zh"): string {
  return lang === "zh" ? "技术详情" : "Technical details";
}

type Overview = {
  generatedAt: string;
  generatedRoot: string;
  health: {
    degradedSources?: Array<{ source: string; detail: string }>;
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
    paused?: number;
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

const LAST_OVERVIEW_STORAGE_KEY = "parkourforge.command-center.last-overview";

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
  if (status === "online") return "border-[#55C998]/25 bg-[#55C998]/7 text-[#55C998] [.light_&]:border-[#167A53]/20 [.light_&]:bg-[#167A53]/6 [.light_&]:text-[#167A53]";
  if (status === "offline") return "border-[#F06F73]/28 bg-[#F06F73]/7 text-[#F06F73] [.light_&]:border-[#B53A45]/22 [.light_&]:bg-[#B53A45]/6 [.light_&]:text-[#B53A45]";
  return "border-[#D7A63C]/28 bg-[#D7A63C]/7 text-[#D7A63C] [.light_&]:border-[#956C12]/22 [.light_&]:bg-[#956C12]/6 [.light_&]:text-[#956C12]";
}

function recommendationTone(tone: string): string {
  if (tone === "success") return "border-[#55C998]/22 bg-[#55C998]/7 text-[#C8F1DF] [.light_&]:border-[#167A53]/18 [.light_&]:bg-[#167A53]/6 [.light_&]:text-[#166A4A]";
  if (tone === "danger") return "border-[#F06F73]/25 bg-[#F06F73]/7 text-[#FFD7D9] [.light_&]:border-[#B53A45]/20 [.light_&]:bg-[#B53A45]/6 [.light_&]:text-[#8E2E38]";
  if (tone === "warning") return "border-[#D7A63C]/25 bg-[#D7A63C]/7 text-[#F3DDAA] [.light_&]:border-[#956C12]/20 [.light_&]:bg-[#956C12]/6 [.light_&]:text-[#76540E]";
  return "border-[#7F8EFF]/22 bg-[#6375F5]/7 text-[#DDE1FF] [.light_&]:border-[#4E63C6]/18 [.light_&]:bg-[#4E63C6]/6 [.light_&]:text-[#4054B9]";
}

function workloadStatusTone(status: "running" | "queued" | "idle" | "review"): string {
  if (status === "running") return "border-[#55C998]/22 bg-[#55C998]/7 text-[#79D7B0] [.light_&]:border-[#167A53]/18 [.light_&]:bg-[#167A53]/6 [.light_&]:text-[#167A53]";
  if (status === "queued") return "border-[#D7A63C]/24 bg-[#D7A63C]/7 text-[#E8CA83] [.light_&]:border-[#956C12]/20 [.light_&]:bg-[#956C12]/6 [.light_&]:text-[#76540E]";
  if (status === "review") return "border-[#F06F73]/25 bg-[#F06F73]/7 text-[#F59397] [.light_&]:border-[#B53A45]/20 [.light_&]:bg-[#B53A45]/6 [.light_&]:text-[#B53A45]";
  return "border-white/[0.08] bg-white/[0.035] text-[#929CAA] [.light_&]:border-black/[0.08] [.light_&]:bg-white/35 [.light_&]:text-[#687383]";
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
      href: "/jobs#remix-jobs",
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
      href: "/create?mode=production",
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
    <article data-spatial-surface="content" className="rounded-[20px] border border-white/[0.1] p-4.5 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t(label)}</div>
          <div className="mt-1.5 text-sm font-semibold capitalize text-[#F3F5F7] [.light_&]:text-[#202630]">{t(statusLabel ?? status)}</div>
          <div className="mt-1 truncate text-xs text-[#929CAA] [.light_&]:text-[#526071]">{translatedDetail(detail, t)}</div>
        </div>
        <div className={cn("rounded-full border p-2", healthTone(status))}>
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
    <article data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t(label)}</div>
          <div className="mt-2 text-2xl font-semibold tracking-[-0.025em] tabular-nums text-[#F3F5F7] [.light_&]:text-[#202630]">{value}</div>
          <div className="mt-1 text-xs leading-5 text-[#929CAA] [.light_&]:text-[#526071]">{t(detail)}</div>
        </div>
        <Icon className="h-5 w-5 text-[#9EAAFF] [.light_&]:text-[#4E63C6]" />
      </div>
    </article>
  );
}

function WorkloadLaneCard({ lane }: { lane: WorkloadLane }) {
  const t = useT();
  const { lang } = useLanguage();
  const hasActiveWork = lane.total > 0 || lane.running > 0 || lane.waiting > 0;
  return (
    <article data-spatial-inset className="rounded-[18px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{t(lane.label)}</h3>
          <p className="mt-1 text-xs leading-5 text-[#929CAA] [.light_&]:text-[#526071]">{laneDetail(lane, t)}</p>
        </div>
        <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", workloadStatusTone(lane.status))}>
          {t(workloadStatusLabel(lane.status))}
        </span>
      </div>

      <div className="mt-4">
        <div className="flex items-end justify-between gap-3">
          <div className="text-2xl font-semibold tracking-[-0.025em] tabular-nums text-[#F3F5F7] [.light_&]:text-[#202630]">{hasActiveWork ? `${lane.progress}%` : t("Idle")}</div>
          <div className="text-xs tabular-nums text-[#929CAA] [.light_&]:text-[#687383]">
            {hasActiveWork
              ? t("{completed}/{total} complete", {
                  completed: lane.completed,
                  total: lane.total,
                })
              : t("No active run")}
          </div>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
          <div className="h-full rounded-full bg-[#6375F5] [.light_&]:bg-[#4E63C6]" style={{ width: `${lane.progress}%` }} />
        </div>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2 text-xs">
        <div className="rounded-[10px] border border-white/[0.06] bg-white/[0.025] p-2.5 [.light_&]:border-black/[0.06] [.light_&]:bg-white/30">
          <div className="text-[#929CAA] [.light_&]:text-[#687383]">{t("Completed")}</div>
          <div className="mt-1 font-semibold tabular-nums">{lane.completed}</div>
        </div>
        <div className="rounded-[10px] border border-white/[0.06] bg-white/[0.025] p-2.5 [.light_&]:border-black/[0.06] [.light_&]:bg-white/30">
          <div className="text-[#929CAA] [.light_&]:text-[#687383]">{t("Waiting")}</div>
          <div className="mt-1 font-semibold tabular-nums">{lane.waiting}</div>
        </div>
        <div className="rounded-[10px] border border-white/[0.06] bg-white/[0.025] p-2.5 [.light_&]:border-black/[0.06] [.light_&]:bg-white/30">
          <div className="text-[#929CAA] [.light_&]:text-[#687383]">{t("Running")}</div>
          <div className="mt-1 font-semibold tabular-nums">{lane.running}</div>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="text-xs text-muted-foreground">
          {lane.updatedAt
            ? t("Updated {time}", { time: formatTime(lane.updatedAt, lang === "zh" ? "zh-CN" : undefined) })
            : t("No recent update")}
        </div>
        <Link href={lane.href} className="inline-flex items-center gap-1 text-xs font-medium text-[#AAB5FF] transition hover:text-white [.light_&]:text-[#4E63C6] [.light_&]:hover:text-[#3144B8]">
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
    <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Active workload")}</h2>
          <p className="mt-1 text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
            {t("Current queue status for Remix, Exclusive client batches, and Daily100 production.")}
          </p>
        </div>
        <div className="grid w-full max-w-xl gap-2 sm:grid-cols-2">
          <div data-spatial-inset className="rounded-[14px] border border-white/[0.08] px-3.5 py-3 [.light_&]:border-black/[0.08]">
            <div className="flex items-center gap-2 text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">
              <Server className="h-4 w-4 text-[#9EAAFF] [.light_&]:text-[#4E63C6]" />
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
          <div data-spatial-inset className="rounded-[14px] border border-white/[0.08] px-3.5 py-3 [.light_&]:border-black/[0.08]">
            <div className="flex items-center gap-2 text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">
              <Activity className="h-4 w-4 text-[#9EAAFF] [.light_&]:text-[#4E63C6]" />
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

      <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
        <div className="h-full rounded-full bg-[#55C998] [.light_&]:bg-[#167A53]" style={{ width: `${overall.progress}%` }} />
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
    <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("VPS scheduler")}</h2>
          <p className="mt-1 text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
            {t("Heavy work is interleaved by priority and live VPS capacity.")}
          </p>
        </div>
        <div className="text-xs tabular-nums text-[#929CAA] [.light_&]:text-[#687383]">
          {scheduler.running} {t("running")} · {scheduler.queued} {t("queued")} · {scheduler.paused} {t("paused")}
        </div>
      </div>
      <div className="mt-4 grid gap-2">
        {scheduler.tasks.length > 0 ? scheduler.tasks.map((task) => (
          <div key={task.id} data-spatial-inset className="flex flex-col gap-3 rounded-[15px] border border-white/[0.08] p-3.5 [.light_&]:border-black/[0.08] lg:flex-row lg:items-center">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{task.label}</span>
                <span className={cn(
                  "rounded-full border px-2 py-0.5 text-[11px] font-medium",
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
                <div className="mt-1 truncate text-xs text-[#D7A63C] [.light_&]:text-[#956C12]" title={task.lastError}>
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
                className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-white/[0.09] text-[#AAB2BE] transition hover:bg-white/[0.04] hover:text-white disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 [.light_&]:hover:text-[#202630]"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                title={t("Lower priority")}
                aria-label={t("Lower priority")}
                disabled={busyTaskId === task.id}
                onClick={() => void updateTask(task.id, "reprioritize", task.priority - 10)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-white/[0.09] text-[#AAB2BE] transition hover:bg-white/[0.04] hover:text-white disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 [.light_&]:hover:text-[#202630]"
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
                  className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-[#55C998]/24 text-[#79D7B0] transition hover:bg-[#55C998]/8 disabled:opacity-45 [.light_&]:border-[#167A53]/20 [.light_&]:text-[#167A53] [.light_&]:hover:bg-[#167A53]/7"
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
                  className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-white/[0.09] text-[#AAB2BE] transition hover:bg-white/[0.04] hover:text-white disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 [.light_&]:hover:text-[#202630]"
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
                className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-[#F06F73]/25 text-[#F59397] transition hover:bg-[#F06F73]/8 disabled:opacity-45 [.light_&]:border-[#B53A45]/20 [.light_&]:text-[#B53A45] [.light_&]:hover:bg-[#B53A45]/7"
              >
                <XCircle className="h-4 w-4" />
              </button>
            </div>
          </div>
        )) : (
          <div className="rounded-[15px] border border-dashed border-white/[0.1] p-6 text-center text-sm text-[#929CAA] [.light_&]:border-black/[0.1] [.light_&]:text-[#687383]">
            {t("No scheduled work.")}
          </div>
        )}
      </div>
      {error && <p className="mt-3 text-sm text-[#F06F73] [.light_&]:text-[#B53A45]">{error}</p>}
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
    <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 gap-3">
          <div data-spatial-inset className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border border-white/[0.08] text-[#9EAAFF] [.light_&]:border-black/[0.08] [.light_&]:text-[#4E63C6]">
            <Bot className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Operator Assistant")}</h2>
              {insight && (
                <span className="rounded-full border border-white/[0.08] bg-white/[0.035] px-2 py-0.5 text-[11px] font-medium text-[#929CAA] [.light_&]:border-black/[0.08] [.light_&]:bg-white/35 [.light_&]:text-[#687383]">
                  {insight.mode === "ai" ? insight.model ?? t("AI") : t("Rules")}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
              {t("Reads VPS resources, scheduler holds, and active queues before recommending the next safe action.")}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadInsight()}
          disabled={loading}
          className="inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] border border-white/[0.09] px-3 py-2 text-sm font-medium text-[#C9D0D9] transition hover:bg-white/[0.04] hover:text-white disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 [.light_&]:hover:text-[#202630]"
        >
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
          {t("Analyze")}
        </button>
      </div>

      <div data-spatial-inset className="mt-4 rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
        {insight ? (
          <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
            <div>
              <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{t(insight.headline)}</h3>
              <p className="mt-2 text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">{t(insight.summary)}</p>
              <div className="mt-3 rounded-[10px] border border-white/[0.06] bg-white/[0.025] px-3 py-2.5 text-xs text-[#929CAA] [.light_&]:border-black/[0.06] [.light_&]:bg-white/30 [.light_&]:text-[#687383]">
                {t("Scheduler")}: {insight.scheduler.queued} {t("queued")} / {insight.scheduler.running} {t("running")} ·{" "}
                {schedulerReasonLabel(insight.scheduler.decision, t)}
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Recommended actions")}</div>
                <div className="mt-2 grid gap-2">
                  {insight.recommendedActions.map((action) => (
                    <div key={action} className="rounded-[10px] border border-white/[0.07] bg-white/[0.025] px-3 py-2.5 text-sm [.light_&]:border-black/[0.07] [.light_&]:bg-white/30">
                      {t(action)}
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Warnings")}</div>
                <div className="mt-2 grid gap-2">
                  {insight.warnings.length > 0 ? insight.warnings.map((warning) => (
                    <div key={warning} className="rounded-[10px] border border-[#D7A63C]/24 bg-[#D7A63C]/7 px-3 py-2.5 text-sm text-[#F3DDAA] [.light_&]:border-[#956C12]/20 [.light_&]:bg-[#956C12]/6 [.light_&]:text-[#76540E]">
                      {t(warning)}
                    </div>
                  )) : (
                    <div className="rounded-[10px] border border-white/[0.07] bg-white/[0.025] px-3 py-2.5 text-sm text-[#929CAA] [.light_&]:border-black/[0.07] [.light_&]:bg-white/30 [.light_&]:text-[#687383]">
                      {t("No active warnings.")}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-sm text-muted-foreground">
            {loading ? (
              t("Analyzing current workload...")
            ) : error ? (
              <div role="alert">
                <p>{assistantUnavailableMessage(lang)}</p>
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer select-none font-medium">
                    {technicalDetailsLabel(lang)}
                  </summary>
                  <p className="mt-2 break-all font-mono text-[11px] leading-5">{error}</p>
                </details>
              </div>
            ) : (
              t("No analysis yet.")
            )}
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
      ? "bg-[#55C998] [.light_&]:bg-[#167A53]"
      : tone === "amber"
        ? "bg-[#D7A63C] [.light_&]:bg-[#956C12]"
        : tone === "red"
          ? "bg-[#F06F73] [.light_&]:bg-[#B53A45]"
          : "bg-[#6375F5] [.light_&]:bg-[#4E63C6]";
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="min-w-0 truncate font-medium">{t(label)}</span>
        <span className="shrink-0 text-muted-foreground">{detail ?? value}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
        <div className={cn("h-full rounded-full", color)} style={{ width: `${percent(value, max)}%` }} />
      </div>
    </div>
  );
}

function QueueStack({ overview }: { overview: Overview }) {
  const t = useT();
  const total = Math.max(1, overview.queueSummary.total);
  const parts = [
    { label: "Processing", value: overview.queueSummary.processing, className: "bg-[#6375F5] [.light_&]:bg-[#4E63C6]" },
    { label: "Queued", value: overview.queueSummary.queued, className: "bg-[#D7A63C] [.light_&]:bg-[#956C12]" },
    { label: "Completed", value: overview.queueSummary.completed, className: "bg-[#55C998] [.light_&]:bg-[#167A53]" },
    { label: "Paused", value: overview.queueSummary.paused ?? 0, className: "bg-[#929AA7] [.light_&]:bg-[#687383]" },
    { label: "Failed", value: overview.queueSummary.failed, className: "bg-[#F06F73] [.light_&]:bg-[#B53A45]" },
  ];
  return (
    <div className="grid gap-3">
      <div className="flex h-2 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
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
          <div key={part.label} className="rounded-[10px] border border-white/[0.06] bg-white/[0.025] px-3 py-2.5 text-xs [.light_&]:border-black/[0.06] [.light_&]:bg-white/30">
            <div className="text-[#929CAA] [.light_&]:text-[#687383]">{t(part.label)}</div>
            <div className="mt-1 font-semibold tabular-nums">{part.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function LoadingState() {
  const t = useT();
  return (
    <div data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-10 text-center text-sm text-[#929CAA] [.light_&]:text-[#687383]">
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
  const [usingCachedOverview, setUsingCachedOverview] = useState(false);

  const loadOverview = useCallback(async (force = false) => {
    setRefreshing(true);
    try {
      const response = await fetch(`/api/command-center/overview${force ? "?force=1" : ""}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = (await response.json()) as Overview;
      setOverview(payload);
      setUsingCachedOverview(false);
      try {
        window.localStorage.setItem(LAST_OVERVIEW_STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // The live monitor remains usable when browser storage is unavailable.
      }
      setError("");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
      setOverview((current) => {
        if (current) return current;
        try {
          const cached = window.localStorage.getItem(LAST_OVERVIEW_STORAGE_KEY);
          if (!cached) return null;
          setUsingCachedOverview(true);
          return JSON.parse(cached) as Overview;
        } catch {
          return null;
        }
      });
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
    <main data-spatial-page className="min-h-screen p-4 text-[#F3F5F7] [.light_&]:text-[#202630] sm:p-6">
      <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-5 sm:gap-6">
        <header data-spatial-page-header className="flex flex-col gap-3 py-1 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3.5">
            <div
              data-spatial-surface="clear"
              className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-[15px] border border-white/[0.1] text-[#9EAAFF] [.light_&]:text-[#4E63C6]"
            >
              <Activity className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-[-0.025em] text-[#F3F5F7] [.light_&]:text-[#202630] sm:text-[1.7rem]">{t("Command Center")}</h1>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
                {t("Remix worker jobs, Daily100 readiness, local renders, storage pressure, and the next useful action.")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview(true)}
            disabled={refreshing}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] border border-white/[0.09] px-3 py-2 text-sm font-medium text-[#C9D0D9] transition hover:bg-white/[0.04] hover:text-white disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 [.light_&]:hover:text-[#202630]"
          >
            <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
            {t("Refresh")}
          </button>
        </header>

        {loading && !overview ? (
          <LoadingState />
        ) : overview ? (
          <>
            {(usingCachedOverview || (overview.health.degradedSources?.length ?? 0) > 0) && (
              <div role="status" className="rounded-[16px] border border-[#D7A63C]/25 bg-[#D7A63C]/8 p-4 text-sm text-[#F3DDAA] [.light_&]:border-[#956C12]/20 [.light_&]:bg-[#956C12]/7 [.light_&]:text-[#76540E]">
                <p className="font-medium">
                  {usingCachedOverview
                    ? (lang === "zh" ? "实时状态暂时不可用，当前展示上一次成功快照。" : "Live status is unavailable; showing the last successful snapshot.")
                    : (lang === "zh" ? "部分状态源暂时不可用，其余模块仍保持实时。" : "Some status sources are unavailable; the remaining modules are still live.")}
                </p>
                {(overview.health.degradedSources?.length ?? 0) > 0 && (
                  <p className="mt-1 text-xs opacity-75">
                    {overview.health.degradedSources?.map((source) => source.source).join(" · ")}
                  </p>
                )}
              </div>
            )}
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

            <section data-spatial-surface="content" className="rounded-[24px] border border-white/[0.1] p-5 sm:p-6">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Operations Monitor")}</h2>
                  <p className="mt-1 text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
                    {t("Updated {time} from Remix worker jobs, Daily100 state, and local generated files.", {
                      time: formatTime(overview.generatedAt, lang === "zh" ? "zh-CN" : undefined),
                    })}
                  </p>
                </div>
                <div className="max-w-full truncate text-xs text-[#929CAA] [.light_&]:text-[#687383] sm:max-w-sm">{overview.generatedRoot}</div>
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
                <div data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
                  <div className="mb-4 flex items-center gap-2">
                    <BarChart3 className="h-4 w-4 text-[#9EAAFF] [.light_&]:text-[#4E63C6]" />
                    <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Remix worker queue mix")}</h3>
                  </div>
                  <QueueStack overview={overview} />
                </div>

                <div data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
                  <div className="mb-4 flex items-center gap-2">
                    <Activity className="h-4 w-4 text-[#9EAAFF] [.light_&]:text-[#4E63C6]" />
                    <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Remix and Daily100 brand activity")}</h3>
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
                      <div className="rounded-[14px] border border-dashed border-white/[0.1] p-5 text-center text-sm text-[#929CAA] [.light_&]:border-black/[0.1] [.light_&]:text-[#687383]">
                        {t("No brand activity detected.")}
                      </div>
                    )}
                  </div>
                </div>

                <div data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
                  <div className="mb-4 flex items-center gap-2">
                    <Database className="h-4 w-4 text-[#9EAAFF] [.light_&]:text-[#4E63C6]" />
                    <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Storage by area")}</h3>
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

                <div data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
                  <div className="mb-4 flex items-center gap-2">
                    <HardDrive className="h-4 w-4 text-[#9EAAFF] [.light_&]:text-[#4E63C6]" />
                    <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Video folders by disk")}</h3>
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
                      <div className="rounded-[14px] border border-dashed border-white/[0.1] p-5 text-center text-sm text-[#929CAA] [.light_&]:border-black/[0.1] [.light_&]:text-[#687383]">
                        {t("No worker folders detected.")}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-5 grid gap-4 xl:grid-cols-[0.95fr_1.05fr]">
                <div data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
                  <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Daily100 status")}</h3>
                  <div className="mt-4 grid gap-3">
                    {overview.activeProductionJobs.length > 0 ? (
                      overview.activeProductionJobs.map((job) => {
                        const produced = Number(job.producedCount ?? 0);
                        const target = Math.max(1, Number(job.targetVideos ?? 1));
                        return (
                          <div key={job.id} className="rounded-[12px] border border-white/[0.07] bg-white/[0.025] p-3 [.light_&]:border-black/[0.07] [.light_&]:bg-white/30">
                            <div className="flex items-center justify-between gap-3 text-sm">
                              <span className="font-semibold">{job.companyId}</span>
                              <span className="text-muted-foreground">{produced}/{target}</span>
                            </div>
                            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.07] [.light_&]:bg-black/[0.07]">
                              <div className="h-full rounded-full bg-[#55C998] [.light_&]:bg-[#167A53]" style={{ width: `${percent(produced, target)}%` }} />
                            </div>
                            <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">
                              {job.lastMessage || job.bottleneckStage || t("Running")}
                            </p>
                          </div>
                        );
                      })
                    ) : (
                      <div className="rounded-[14px] border border-dashed border-white/[0.1] p-5 text-center text-sm text-[#929CAA] [.light_&]:border-black/[0.1] [.light_&]:text-[#687383]">
                        {t("No Daily100 run is active. Remix worker jobs can still be queued or processing.")}
                      </div>
                    )}
                  </div>
                </div>

                <div data-spatial-inset className="rounded-[16px] border border-white/[0.08] p-4 [.light_&]:border-black/[0.08]">
                  <h3 className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Recommendations")}</h3>
                  <div className="mt-4 grid gap-3">
                    {overview.recommendations.map((recommendation) => (
                      <Link
                        key={`${recommendation.title}:${recommendation.href}`}
                        href={recommendation.href}
                        className={cn(
                          "group rounded-[12px] border p-3 transition hover:border-[#6375F5]/45 [.light_&]:hover:border-[#4E63C6]/35",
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
          <div role="alert" className="rounded-[18px] border border-[#F06F73]/28 bg-[#F06F73]/8 p-5 text-sm text-[#FFD7D9] [.light_&]:border-[#B53A45]/22 [.light_&]:bg-[#B53A45]/7 [.light_&]:text-[#8E2E38]">
            <p className="font-medium">{monitorUnavailableMessage(lang)}</p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void loadOverview(true)}
                data-spatial-control
                data-spatial-button="glass"
                className="inline-flex h-9 items-center gap-2 px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
                {retryActionLabel(lang)}
              </button>
              {error && (
                <details className="text-xs text-[#FFD7D9]/75 [.light_&]:text-[#8E2E38]">
                  <summary className="cursor-pointer select-none font-medium">
                    {technicalDetailsLabel(lang)}
                  </summary>
                  <p className="mt-2 break-all font-mono text-[11px] leading-5">{error}</p>
                </details>
              )}
            </div>
          </div>
        )}

        {error && overview && (
          <div className="rounded-[16px] border border-[#D7A63C]/25 bg-[#D7A63C]/8 p-4 text-sm text-[#F3DDAA] [.light_&]:border-[#956C12]/20 [.light_&]:bg-[#956C12]/7 [.light_&]:text-[#76540E]">
            <p>{monitorUnavailableMessage(lang)}</p>
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer select-none font-medium">
                {technicalDetailsLabel(lang)}
              </summary>
              <p className="mt-2 break-all font-mono text-[11px] leading-5">{error}</p>
            </details>
          </div>
        )}
      </div>
    </main>
  );
}
