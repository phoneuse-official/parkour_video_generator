"use client";

import type { ReactNode } from "react";
import { AlertTriangle, Pause, Play, RefreshCw, Search, Square, StepForward } from "lucide-react";
import { toast } from "sonner";
import type { ProductionWorkerStatus } from "@/components/production/worker-status";
import { ACTIVE_PRODUCTION_COMPANY_CONFIGS, type CompanyId } from "@/config/brand";
import { useLanguage, useT, type Translator, type UiLanguage } from "@/lib/i18n";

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
    ? "border-blue-500 bg-blue-600 text-white"
    : "border-border text-foreground hover:bg-muted";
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
            {" "}{t("Run")} <code className="rounded bg-background px-1.5 py-0.5 font-mono text-xs">pnpm production:worker</code>
            {" "}{t("from the project root, or use")} <code className="rounded bg-background px-1.5 py-0.5 font-mono text-xs">pnpm dev</code>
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
    error: "border-red-500/40 bg-red-500/10 text-red-100",
    warning: "border-amber-500/40 bg-amber-500/10 text-amber-100",
    info: "border-blue-500/30 bg-blue-500/10 text-blue-100",
  } as const;

  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("Daily100 run")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Queue source discovery, script generation, render prep, upload, and posting review for the Daily100 runner only.")}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          title={busyReason ?? undefined}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw className="h-4 w-4" />
          {t("Refresh")}
        </button>
      </div>

      <div className="mt-5 grid gap-4">
        <label className="grid gap-2">
          <span className="text-xs font-semibold uppercase text-muted-foreground">{t("Company")}</span>
          <select
            className="h-10 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground disabled:cursor-not-allowed disabled:opacity-60"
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
          <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Target videos")}</div>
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
                className={`h-10 rounded-lg border px-3 text-sm font-semibold transition ${selectionClass(
                  settings.targetVideos === target.value,
                )} disabled:cursor-not-allowed disabled:opacity-60`}
              >
                {t(target.label)}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Render mode")}</div>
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
                  className={`h-10 rounded-lg border px-3 text-sm font-semibold transition ${selectionClass(
                    settings.productionMode === mode.id,
                  )} disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  {t(mode.label)}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Output")}</div>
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
                  className={`h-10 rounded-lg border px-3 text-sm font-semibold transition ${selectionClass(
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
          <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Options")}</div>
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
              className={`inline-flex h-10 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-semibold transition ${selectionClass(
                settings.scanFirst,
              )} disabled:cursor-not-allowed disabled:opacity-60`}
            >
              <Search className="h-4 w-4" />
              {t("Find new ideas first")}
            </button>
          </div>
        </div>

        <div className="border-t border-border pt-4">
          <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Actions")}</div>
          <div className="mt-2 flex flex-wrap gap-2">
          {!isRunning && !productionWorkerMissing && (
            <button
              type="button"
              onClick={onStart}
              disabled={loading || workerStatusCheckFailed || productionWorkerStarting}
              title={startDisabledReason ?? undefined}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-transparent bg-blue-600 px-4 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:hover:bg-muted"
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
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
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
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold text-foreground transition hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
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
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-red-500/50 px-3 text-sm font-semibold text-red-300 transition hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Square className="h-4 w-4" />
              {t("Stop")}
            </button>
          )}
          </div>
        </div>

        {workerAlert && (
          <div className={`rounded-lg border p-3 text-sm ${workerAlertToneClass[workerAlert.tone]}`}>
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
                    className="mt-3 inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-amber-300/50 px-3 text-xs font-semibold text-amber-50 transition hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:opacity-60"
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
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-100">
            <div className="font-semibold">{t("Daily100 run failed")}</div>
            <p className="mt-1 leading-5 text-red-100/80">
              {job.lastMessage
                ? productionMessageForUi(job.lastMessage, t, lang)
                : t("Review the latest Daily100 activity, fix the blocking issue, then start a fresh run.")}
            </p>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">
            {lang === "zh" ? t("Production request failed. Check the current status and retry.") : error}
          </div>
        )}

        <div className="grid gap-3 rounded-lg bg-background p-3 text-sm sm:grid-cols-4">
          <div>
            <div className="text-xs text-muted-foreground">{t("Daily100 status")}</div>
            <div className="mt-1 font-semibold capitalize">{t(job?.status ?? "No job")}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("Daily100 produced")}</div>
            <div className="mt-1 font-semibold">
              {job?.producedCount ?? 0}/{job?.targetVideos ?? settings.targetVideos}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("Ready to post")}</div>
            <div className="mt-1 font-semibold">{job?.readyToPostCount ?? 0}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("Batch")}</div>
            <div className="mt-1 font-semibold">
              {job?.currentBatch ?? 0}/{job?.maxBatches ?? settings.maxBatches}
            </div>
          </div>
        </div>

        {job?.lastMessage && (
          <p className="rounded-lg bg-background p-3 text-sm text-muted-foreground">
            {productionMessageForUi(job.lastMessage, t, lang)}
          </p>
        )}
      </div>
    </section>
  );
}
