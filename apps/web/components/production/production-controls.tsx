"use client";

import type { ReactNode } from "react";
import { AlertTriangle, Pause, Play, RefreshCw, Search, Square, StepForward } from "lucide-react";
import { toast } from "sonner";
import type { ProductionWorkerStatus } from "@/components/production/worker-status";
import { ACTIVE_PRODUCTION_COMPANY_CONFIGS, type CompanyId } from "@/config/brand";
import { useLanguage, useT, type Translator, type UiLanguage } from "@/lib/i18n";
import { trackUiEvent } from "@/lib/uiTelemetry";

export type ProductionQueueDepths = {
  source: number;
  script: number;
  prepare: number;
  render: number;
  repair: number;
  upload: number;
};

export type ProductionJobClient = {
  id: string;
  status: "running" | "completed" | "failed" | "stopped";
  companyId?: CompanyId;
  targetVideos?: number;
  batchSize?: number;
  maxBatches?: number;
  productionMode?: "fast" | "quality" | "growth";
  renderQuality?: "draft" | "final";
  scanFirst?: boolean;
  producedCount?: number;
  readyToPostCount?: number;
  viralCandidateCount?: number;
  failedBatchCount?: number;
  currentBatch?: number;
  queueDepths?: Partial<ProductionQueueDepths>;
  lastMessage?: string;
  stopRequested?: boolean;
  renderPaused?: boolean;
  recentEvents?: Array<{
    timestamp: string;
    stage: string;
    message: string;
    batch?: number;
    candidateId?: string;
    title?: string | null;
    progress?: number;
  }>;
};

export type ProductionSettings = {
  companyId: CompanyId;
  targetVideos: number;
  batchSize: number;
  maxBatches: number;
  productionMode: "fast" | "quality" | "growth";
  renderQuality: "draft" | "final";
  scanFirst: boolean;
};

type ProductionControlsProps = {
  job: ProductionJobClient | null;
  productionWorkerStatus: ProductionWorkerStatus;
  settings: ProductionSettings;
  loading: boolean;
  workerStarting: boolean;
  error: string | null;
  onSettingsChange: (settings: ProductionSettings) => void;
  onRefresh: () => void;
  onStart: () => void;
  onStartProductionWorker: () => void;
  onStop: () => void;
  onPauseRender: () => void;
  onResumeRender: () => void;
};

const volumeTargets = [
  { label: "Daily10", value: 10 },
  { label: "Daily25", value: 25 },
  { label: "Daily50", value: 50 },
  { label: "Daily100", value: 100 },
  { label: "Daily210", value: 210 },
];
const workflowPresets: Array<{
  id: string;
  label: string;
  detail: string;
  values: Pick<ProductionSettings, "targetVideos" | "batchSize" | "maxBatches" | "productionMode" | "renderQuality" | "scanFirst">;
}> = [
  {
    id: "test-10",
    label: "10-video test",
    detail: "Fast draft run without a new idea scan.",
    values: { targetVideos: 10, batchSize: 5, maxBatches: 10, productionMode: "fast", renderQuality: "draft", scanFirst: false },
  },
  {
    id: "growth-70",
    label: "70-video growth batch",
    detail: "Idea scan, non-ad growth mode, and post-ready output.",
    values: { targetVideos: 70, batchSize: 5, maxBatches: 22, productionMode: "growth", renderQuality: "final", scanFirst: true },
  },
  {
    id: "scale-210",
    label: "210-video scale run",
    detail: "Large growth run with idea scan and post-ready output.",
    values: { targetVideos: 210, batchSize: 5, maxBatches: 50, productionMode: "growth", renderQuality: "final", scanFirst: true },
  },
];
const renderModes: Array<{ id: ProductionSettings["productionMode"]; label: string }> = [
  { id: "fast", label: "Fast preview" },
  { id: "quality", label: "Final quality" },
  { id: "growth", label: "Non-ad growth" },
];
const outputModes: Array<{ id: ProductionSettings["renderQuality"]; label: string }> = [
  { id: "draft", label: "Test renders" },
  { id: "final", label: "Post-ready renders" },
];

function selectionClass(active: boolean) {
  return active
    ? "border-[#7F8EFF]/45 bg-[#6375F5]/16 text-[#DDE1FF] [.light_&]:border-[#4E63C6]/28 [.light_&]:bg-[#4E63C6]/10 [.light_&]:text-[#4054B9]"
    : "border-white/[0.09] text-[#AAB2BE] hover:bg-white/[0.04] hover:text-[#F3F5F7] [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 [.light_&]:hover:text-[#202630]";
}

function productionMessageForUi(message: string, t: Translator, lang: UiLanguage): string {
  const trimmed = message.trim();
  const prepareMatch = trimmed.match(/^prepare worker failed:\s*(.+)$/i);
  if (prepareMatch) {
    return t("Prepare worker failed: {detail}", {
      detail: productionMessageForUi(prepareMatch[1] ?? "", t, lang),
    });
  }
  const timedOutMatch = trimmed.match(/^(.+?)\s+timed out after\s+(\d+)s\.?$/i);
  if (timedOutMatch) {
    return t("{task} timed out after {seconds}s.", {
      task: timedOutMatch[1] ?? "",
      seconds: timedOutMatch[2] ?? "",
    });
  }
  const translated = t(trimmed);
  if (translated !== trimmed || lang === "en") return translated;
  if (/\b(fail|failed|error|timeout|timed out)\b/i.test(trimmed)) {
    return t("Production task failed. Review the activity details and retry.");
  }
  if (/\b(complete|completed|ready|finished|uploaded|prepared)\b/i.test(trimmed)) {
    return t("Production task completed.");
  }
  if (/\b(queue|queued|start|started|running|processing|scanning|generating|rendering)\b/i.test(trimmed)) {
    return t("Production task is running.");
  }
  return t("Production task status updated.");
}

export function ProductionControls({
  job,
  productionWorkerStatus,
  settings,
  loading,
  workerStarting,
  error,
  onSettingsChange,
  onRefresh,
  onStart,
  onStartProductionWorker,
  onStop,
  onPauseRender,
  onResumeRender,
}: ProductionControlsProps) {
  const t = useT();
  const { lang } = useLanguage();
  const isRunning = job?.status === "running";
  const startLabel = t("Start Daily{n}", { n: settings.targetVideos });
  const settingsDisabledReason = isRunning ? t("Stop the current Daily100 run before changing settings.") : null;
  const workerStatusCheckFailed = Boolean(productionWorkerStatus.error);
  const productionWorkerMissing =
    !workerStatusCheckFailed &&
    productionWorkerStatus.count === 0 &&
    productionWorkerStatus.runtime !== "json-fallback";
  const usingLegacyRunner = productionWorkerStatus.runtime === "json-fallback";
  const productionWorkerStarting = productionWorkerMissing && productionWorkerStatus.starting === true;
  const workerBlocked = isRunning && productionWorkerMissing;
  const busyReason = loading ? t("A Production request is already running.") : null;
  const renderControlDisabledReason = usingLegacyRunner
    ? t("Pause and resume render require the sqlite production worker runtime.")
    : busyReason;
  const startDisabledReason = workerStatusCheckFailed
    ? t("Fix the production worker status check before starting Daily100.")
    : productionWorkerStarting
    ? t("Waiting for the production worker heartbeat.")
    : busyReason;
  const workerStartDisabledReason = workerStarting || productionWorkerStarting
    ? t("Waiting for the production worker heartbeat.")
    : busyReason;
  const confirmStop = () => {
    const confirmed = window.confirm(
      t("Stop the current Daily100 run?\n\nQueued Remix worker jobs are separate and will not be stopped by this action."),
    );
    if (confirmed) {
      onStop();
    }
  };

  // Collapse the overlapping worker-status cards into a single alert showing the
  // most severe state only (error > starting > missing/blocked > legacy).
  type WorkerAlert = {
    tone: "error" | "warning" | "info";
    title: string;
    body: ReactNode;
    showStartWorker: boolean;
  };
  const workerAlert: WorkerAlert | null = workerStatusCheckFailed
    ? {
        tone: "error",
        title: t("Production worker status check failed"),
        body: (
          <>
            {lang === "zh"
              ? t("Daily100 cannot confirm production worker availability. Check the server logs.")
              : t("Daily100 cannot tell whether production workers are available: {error}", {
                error: productionWorkerStatus.error ?? "",
              })}
            {" "}{t("Use Refresh after fixing the worker status endpoint or server logs.")}
          </>
        ),
        showStartWorker: false,
      }
    : workerBlocked || (!isRunning && productionWorkerMissing)
    ? {
        tone: "warning",
        title: productionWorkerStarting
          ? t("Production worker starting")
          : workerBlocked
            ? t("Waiting for a production worker")
            : t("Production worker required"),
        body: (
          <>
            {productionWorkerStarting
              ? t("A local production worker process was started. The console will unlock after its first heartbeat.")
              : workerBlocked
              ? t("The Daily100 queue is running, but no worker has heartbeated.")
              : t("Daily100 needs the separate production runner before starting a batch.")}
            {" "}{t("Run")} <code className="rounded-[6px] border border-current/10 bg-black/15 px-1.5 py-0.5 font-mono text-xs [.light_&]:bg-white/45">pnpm production:worker</code>
            {" "}{t("from the project root, or use")} <code className="rounded-[6px] border border-current/10 bg-black/15 px-1.5 py-0.5 font-mono text-xs [.light_&]:bg-white/45">pnpm dev</code>
            {" "}{t("to start web, video worker, and production workers together. Refresh after the worker heartbeats.")}
          </>
        ),
        showStartWorker: true,
      }
    : usingLegacyRunner
    ? {
        tone: "info",
        title: t("Legacy Daily100 runner active"),
        body: (
          <>
            {t("This server cannot launch the separate sqlite production worker, so Start Daily uses the web-process fallback runner. A production worker heartbeat will not appear in this mode.")}
          </>
        ),
        showStartWorker: false,
      }
    : null;
  const workerAlertToneClass = {
    error: "border-[#F06F73]/30 bg-[#F06F73]/8 text-[#FFD7D9] [.light_&]:border-[#B53A45]/22 [.light_&]:bg-[#B53A45]/7 [.light_&]:text-[#8E2E38]",
    warning: "border-[#D7A63C]/30 bg-[#D7A63C]/8 text-[#F3DDAA] [.light_&]:border-[#956C12]/22 [.light_&]:bg-[#956C12]/7 [.light_&]:text-[#76540E]",
    info: "border-[#7F8EFF]/24 bg-[#6375F5]/8 text-[#DDE1FF] [.light_&]:border-[#4E63C6]/20 [.light_&]:bg-[#4E63C6]/7 [.light_&]:text-[#4054B9]",
  } as const;

  return (
    <section
      data-spatial-surface="content"
      className="min-w-0 rounded-[24px] border border-white/[0.1] p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.01em] text-[#F3F5F7] [.light_&]:text-[#202630]">{t("Daily100 run")}</h2>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-[#929CAA] [.light_&]:text-[#526071]">
            {t("Queue source discovery, script generation, render prep, upload, and posting review for the Daily100 runner only.")}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          title={busyReason ?? undefined}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-[11px] border border-white/[0.09] px-3 text-sm font-medium text-[#C9D0D9] transition hover:bg-white/[0.04] hover:text-white disabled:cursor-not-allowed disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55 [.light_&]:hover:text-[#202630]"
        >
          <RefreshCw className="h-4 w-4" />
          {t("Refresh")}
        </button>
      </div>

      <div className="mt-6 grid gap-5">
        <label className="grid gap-2">
          <span className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Company")}</span>
          <select
            className="h-11 rounded-[11px] border border-white/[0.1] bg-black/10 px-3 text-sm font-medium text-[#F3F5F7] outline-none disabled:cursor-not-allowed disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:bg-white/45 [.light_&]:text-[#202630]"
            value={settings.companyId}
            disabled={Boolean(settingsDisabledReason)}
            title={settingsDisabledReason ?? undefined}
            onChange={(event) =>
              onSettingsChange({ ...settings, companyId: event.target.value as CompanyId })
            }
          >
            {ACTIVE_PRODUCTION_COMPANY_CONFIGS.map((company) => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
          </select>
        </label>

        <div>
          <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Quick plans")}</div>
          <div className="mt-2 grid gap-2 md:grid-cols-3">
            {workflowPresets.map((preset) => {
              const active = Object.entries(preset.values).every(([key, value]) => settings[key as keyof ProductionSettings] === value);
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  disabled={Boolean(settingsDisabledReason)}
                  title={settingsDisabledReason ?? undefined}
                  onClick={() => {
                    onSettingsChange({ ...settings, ...preset.values });
                    trackUiEvent("control_clicked", { control: `production_preset:${preset.id}` });
                    toast.success(t("Plan selected: {label}", { label: t(preset.label) }));
                  }}
                  className={`min-h-[76px] rounded-[12px] border p-3 text-left transition ${selectionClass(active)} disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  <span className="block text-sm font-semibold">{t(preset.label)}</span>
                  <span className="mt-1 block text-xs leading-5 opacity-70">{t(preset.detail)}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Target videos")}</div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
            {volumeTargets.map((target) => (
              <button
                key={target.label}
                type="button"
                aria-pressed={settings.targetVideos === target.value}
                disabled={Boolean(settingsDisabledReason)}
                title={settingsDisabledReason ?? undefined}
                onClick={() => {
                  onSettingsChange({
                    ...settings,
                    targetVideos: target.value,
                    maxBatches: Math.ceil(target.value / settings.batchSize) + 8,
                  });
                  toast.success(t("Target set to {label}", { label: target.label }));
                }}
                className={`h-10 rounded-[10px] border px-3 text-sm font-medium transition ${selectionClass(
                  settings.targetVideos === target.value,
                )} disabled:cursor-not-allowed disabled:opacity-60`}
              >
                {t(target.label)}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-[12px] border border-white/[0.08] bg-white/[0.025] px-4 py-3 text-sm [.light_&]:border-black/[0.08] [.light_&]:bg-white/35">
          <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Execution plan")}</div>
          <p className="mt-1 font-medium text-[#E7EAF0] [.light_&]:text-[#263142]">
            {t("{count} videos · {mode} · {output} · {scan}", {
              count: settings.targetVideos,
              mode: t(renderModes.find((mode) => mode.id === settings.productionMode)?.label ?? settings.productionMode),
              output: t(outputModes.find((mode) => mode.id === settings.renderQuality)?.label ?? settings.renderQuality),
              scan: t(settings.scanFirst ? "scan ideas first" : "use existing ideas"),
            })}
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Render mode")}</div>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {renderModes.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={settings.productionMode === mode.id}
                  disabled={Boolean(settingsDisabledReason)}
                  title={settingsDisabledReason ?? undefined}
                  onClick={() => {
                    onSettingsChange({ ...settings, productionMode: mode.id });
                    toast.success(t("Render mode: {label}", { label: t(mode.label) }));
                  }}
                  className={`min-h-10 rounded-[10px] border px-2.5 py-2 text-sm font-medium leading-tight transition ${selectionClass(
                    settings.productionMode === mode.id,
                  )} disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  {t(mode.label)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Output")}</div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {outputModes.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={settings.renderQuality === mode.id}
                  disabled={Boolean(settingsDisabledReason)}
                  title={settingsDisabledReason ?? undefined}
                  onClick={() => {
                    onSettingsChange({ ...settings, renderQuality: mode.id });
                    toast.success(t("Output: {label}", { label: t(mode.label) }));
                  }}
                  className={`min-h-10 rounded-[10px] border px-3 py-2 text-sm font-medium leading-tight transition ${selectionClass(
                    settings.renderQuality === mode.id,
                  )} disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  {t(mode.label)}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Options")}</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              aria-pressed={settings.scanFirst}
              disabled={Boolean(settingsDisabledReason)}
              title={settingsDisabledReason ?? undefined}
              onClick={() => {
                onSettingsChange({ ...settings, scanFirst: !settings.scanFirst });
                toast.success(settings.scanFirst ? t("Idea scan disabled") : t("Idea scan enabled"));
              }}
              className={`inline-flex h-10 items-center justify-center gap-2 rounded-[10px] border px-3 text-sm font-medium transition ${selectionClass(
                settings.scanFirst,
              )} disabled:cursor-not-allowed disabled:opacity-60`}
            >
              <Search className="h-4 w-4" />
              {t("Find new ideas first")}
            </button>
          </div>
        </div>

        <div className="border-t border-white/[0.08] pt-5 [.light_&]:border-black/[0.08]">
          <div className="text-xs font-medium text-[#929CAA] [.light_&]:text-[#687383]">{t("Actions")}</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {!isRunning && !productionWorkerMissing && (
              <button
                type="button"
                onClick={onStart}
                disabled={loading || workerStatusCheckFailed || productionWorkerStarting}
                title={startDisabledReason ?? undefined}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-[10px] border border-transparent bg-[#6375F5] px-4 text-sm font-semibold text-white transition hover:bg-[#7383F7] disabled:cursor-not-allowed disabled:bg-[#2A303A] disabled:text-[#818A97] [.light_&]:bg-[#4E63C6] [.light_&]:disabled:bg-[#E4E8EE] [.light_&]:disabled:text-[#7A8492]"
              >
                <Play className="h-4 w-4" />
                {startLabel}
              </button>
            )}
            {isRunning && !job?.renderPaused && (
              <button
                type="button"
                onClick={onPauseRender}
                disabled={Boolean(renderControlDisabledReason)}
                title={renderControlDisabledReason ?? undefined}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-sm font-medium text-[#C9D0D9] transition hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55"
              >
                <Pause className="h-4 w-4" />
                {t("Pause render")}
              </button>
            )}
            {isRunning && job?.renderPaused && (
              <button
                type="button"
                onClick={onResumeRender}
                disabled={Boolean(renderControlDisabledReason)}
                title={renderControlDisabledReason ?? undefined}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-[10px] border border-white/[0.09] px-3 text-sm font-medium text-[#C9D0D9] transition hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-45 [.light_&]:border-black/[0.1] [.light_&]:text-[#526071] [.light_&]:hover:bg-white/55"
              >
                <StepForward className="h-4 w-4" />
                {t("Resume render")}
              </button>
            )}
            {isRunning && (
              <button
                type="button"
                onClick={confirmStop}
                disabled={loading}
                title={busyReason ?? undefined}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-[10px] border border-[#F06F73]/28 px-3 text-sm font-medium text-[#F59397] transition hover:bg-[#F06F73]/8 disabled:cursor-not-allowed disabled:opacity-45 [.light_&]:border-[#B53A45]/22 [.light_&]:text-[#B53A45] [.light_&]:hover:bg-[#B53A45]/7"
              >
                <Square className="h-4 w-4" />
                {t("Stop")}
              </button>
            )}
          </div>
        </div>

        {workerAlert && (
          <div className={`rounded-[14px] border p-4 text-sm ${workerAlertToneClass[workerAlert.tone]}`}>
            <div className="flex items-start gap-2">
              {workerAlert.tone !== "info" && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
              <div>
                <div className="font-semibold">{workerAlert.title}</div>
                <p className="mt-1 leading-5 opacity-80">{workerAlert.body}</p>
                {workerAlert.showStartWorker && (
                  <button
                    type="button"
                    onClick={onStartProductionWorker}
                    disabled={loading || workerStarting || productionWorkerStarting}
                    title={workerStartDisabledReason ?? undefined}
                    className="mt-3 inline-flex h-9 items-center justify-center gap-2 rounded-[9px] border border-current/25 px-3 text-xs font-medium transition hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-45 [.light_&]:hover:bg-white/45"
                  >
                    {workerStarting || productionWorkerStarting ? <RefreshCw className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {workerStarting
                      ? t("Starting worker...")
                      : productionWorkerStarting
                        ? t("Waiting for heartbeat")
                        : t("Start production worker")}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {job?.status === "failed" && (
          <div className="rounded-[14px] border border-[#F06F73]/30 bg-[#F06F73]/8 p-4 text-sm text-[#FFD7D9] [.light_&]:border-[#B53A45]/22 [.light_&]:bg-[#B53A45]/7 [.light_&]:text-[#8E2E38]">
            <div className="font-semibold">{t("Daily100 run failed")}</div>
            <p className="mt-1 leading-5 opacity-80">
              {job.lastMessage
                ? productionMessageForUi(job.lastMessage, t, lang)
                : t("Review the latest Daily100 activity, fix the blocking issue, then start a fresh run.")}
            </p>
          </div>
        )}

        {error && (
          <div className="rounded-[14px] border border-[#F06F73]/30 bg-[#F06F73]/8 p-4 text-sm text-[#FFD7D9] [.light_&]:border-[#B53A45]/22 [.light_&]:bg-[#B53A45]/7 [.light_&]:text-[#8E2E38]">
            {lang === "zh" ? t("Production request failed. Check the current status and retry.") : error}
          </div>
        )}

        <div data-spatial-inset className="grid gap-3 rounded-[16px] border border-white/[0.08] p-4 text-sm [.light_&]:border-black/[0.08] sm:grid-cols-4">
          <div>
            <div className="text-xs text-[#929CAA] [.light_&]:text-[#687383]">{t("Daily100 status")}</div>
            <div className="mt-1 font-semibold capitalize text-[#F3F5F7] [.light_&]:text-[#202630]">{t(job?.status ?? "No job")}</div>
          </div>
          <div>
            <div className="text-xs text-[#929CAA] [.light_&]:text-[#687383]">{t("Daily100 produced")}</div>
            <div className="mt-1 font-semibold">
              {job?.producedCount ?? 0}/{job?.targetVideos ?? settings.targetVideos}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#929CAA] [.light_&]:text-[#687383]">{t("Ready to post")}</div>
            <div className="mt-1 font-semibold">{job?.readyToPostCount ?? 0}</div>
          </div>
          <div>
            <div className="text-xs text-[#929CAA] [.light_&]:text-[#687383]">{t("Batch")}</div>
            <div className="mt-1 font-semibold">
              {job?.currentBatch ?? 0}/{job?.maxBatches ?? settings.maxBatches}
            </div>
          </div>
        </div>

        {job?.lastMessage && (
          <p data-spatial-inset className="rounded-[14px] border border-white/[0.08] p-3 text-sm leading-6 text-[#929CAA] [.light_&]:border-black/[0.08] [.light_&]:text-[#526071]">
            {productionMessageForUi(job.lastMessage, t, lang)}
          </p>
        )}
      </div>
    </section>
  );
}
