"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Archive,
  CheckCircle2,
  CircleDashed,
  CircleDollarSign,
  Clapperboard,
  Download,
  FolderOpen,
  ListChecks,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useLanguage, useT, type Translator } from "@/lib/i18n";

type ExclusiveClientId = string;

type DapitalBatchParams = {
  clientId: ExclusiveClientId;
  start: number;
  limit: number;
  renderConcurrency: number;
  xlsxPath: string;
  coverImagePath: string;
  outputDir: string;
  baseUrl: string;
};

type DapitalBatchRun = {
  runId: string;
  createdAt: string;
  status: "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  pid?: number;
  params: DapitalBatchParams;
  logTail: string;
  exitCode?: number;
  completedAt?: string;
  outputs: Array<{
    number: number;
    videoPath?: string;
    coverPath?: string;
    sizeBytes?: number;
  }>;
};

type ClientRenderEntry = {
  file: string;
  url: string;
  coverUrl: string | null;
  label: string;
  number: number | null;
  sizeBytes: number;
  modifiedAt: string;
  durationSec: number | null;
  gate: string;
  gateScore: number | null;
  readyToPost: boolean;
  artifactId: string | null;
  variantId: string | null;
};

type ClientBatchReport = {
  file: string;
  modifiedAt: string;
  done: number;
  failed: number;
};

const numberFormatter = new Intl.NumberFormat("en-US");

function formatSize(sizeBytes?: number) {
  if (!sizeBytes) return "";
  const mb = sizeBytes / 1024 / 1024;
  return `${numberFormatter.format(Math.round(mb))} MB`;
}

function formatDuration(durationSec: number | null) {
  if (!durationSec) return "";
  const total = Math.round(durationSec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function formatWhen(iso: string, locale?: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function gateBadge(gate: string) {
  if (gate === "pass") return { text: "PASS", className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/40" };
  if (gate === "repair") return { text: "REPAIR", className: "bg-amber-500/15 text-amber-400 border-amber-500/40" };
  if (gate === "fail") return { text: "FAIL", className: "bg-red-500/15 text-red-400 border-red-500/40" };
  if (gate === "manual_review") return { text: "MANUAL REVIEW", className: "bg-amber-500/15 text-amber-300 border-amber-500/40" };
  if (gate === "superseded") return { text: "SUPERSEDED", className: "bg-muted text-muted-foreground border-border" };
  if (gate === "gate_running") return { text: "QA RUNNING", className: "bg-blue-500/15 text-blue-300 border-blue-500/40" };
  return { text: "UNSCORED", className: "bg-muted text-muted-foreground border-border" };
}

function statusIcon(status: DapitalBatchRun["status"]) {
  if (status === "completed") return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
  if (status === "failed" || status === "cancelled") return <XCircle className="h-4 w-4 text-red-400" />;
  if (status === "queued" || status === "paused") return <CircleDashed className="h-4 w-4 text-amber-400" />;
  return <Loader2 className="h-4 w-4 animate-spin text-blue-400" />;
}

function outputSummary(run: DapitalBatchRun | null, t: Translator) {
  if (!run) return t("No active run");
  return t("{rendered}/{total} renders complete", {
    rendered: renderedCount(run),
    total: run.params.limit,
  });
}

function renderedCount(run: DapitalBatchRun | null) {
  return run?.outputs.filter((output) => output.videoPath).length ?? 0;
}

function progressPercent(run: DapitalBatchRun | null) {
  if (!run || run.params.limit <= 0) return 0;
  return Math.round((renderedCount(run) / run.params.limit) * 100);
}

function outputFileName(filePath: string): string {
  return filePath.replace(/\\/g, "/").split("/").at(-1) ?? filePath;
}

function activeRunFileSet(run: DapitalBatchRun | null): Set<string> {
  return new Set(
    run?.outputs.flatMap((output) => output.videoPath ? [outputFileName(output.videoPath)] : []) ?? [],
  );
}

function stageFromLog(logTail: string) {
  const lines = logTail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const latestStage = [...lines].reverse().find((line) =>
    /\b(generate|planning|broll-director|audio|render|audio mix|Twelve Labs|done|repair|density QA)\b/i.test(line),
  );
  return latestStage ?? "Waiting for batch log";
}

function stageLabel(logTail: string, lang: "en" | "zh", t: Translator): string {
  const stage = stageFromLog(logTail);
  if (lang === "en") return stage;
  if (stage === "Waiting for batch log") return t("Waiting for batch log");
  if (/Twelve Labs|density QA/i.test(stage)) return t("Running TwelveLabs QA");
  if (/repair/i.test(stage)) return t("Repairing failed QA");
  if (/render/i.test(stage)) return t("Rendering video");
  if (/audio/i.test(stage)) return t("Generating and mixing audio");
  if (/broll-director|b-?roll/i.test(stage)) return t("Planning and preparing B-roll");
  if (/generate|planning/i.test(stage)) return t("Generating video assets");
  if (/done/i.test(stage)) return t("Batch item completed");
  return t("Batch is running");
}

function runStageLabel(run: DapitalBatchRun, lang: "en" | "zh", t: Translator): string {
  if (run.status === "completed") return t("Batch completed");
  if (run.status === "failed") return t("Batch failed");
  if (run.status === "cancelled") return t("Batch cancelled");
  if (run.status === "queued") return t("Waiting for VPS scheduler");
  if (run.status === "paused") return t("Paused");
  return stageLabel(run.logTail, lang, t);
}

function operatorError(message: string, lang: "en" | "zh", t: Translator): string {
  return lang === "en"
    ? message
    : t("Exclusive batch request failed. Check the current stage and server log before retrying.");
}

function gateCounts(renders: ClientRenderEntry[]) {
  return renders.reduce(
    (counts, render) => {
      if (render.gate === "pass") counts.pass += 1;
      else if (render.gate === "repair") counts.repair += 1;
      else if (render.gate === "fail") counts.fail += 1;
      else if (render.gate === "manual_review") counts.manualReview += 1;
      else if (render.gate === "superseded") counts.superseded += 1;
      else counts.unscored += 1;
      return counts;
    },
    { pass: 0, repair: 0, fail: 0, manualReview: 0, superseded: 0, unscored: 0 },
  );
}

const clientCopy: Record<string, {
  name: string;
  icon: "money" | "sparkles";
  description: string;
  startLabel: string;
  emptyRuns: string;
}> = {
  dapital: {
    name: "Dapital",
    icon: "money",
    description: "Runs the fixed Dapital flow: workbook script order, Peter left, Dapital gallery plus fresh AI B-roll, keyword captions, music/SFX mix, official Dapital reveal, and CTA brand close.",
    startLabel: "Start Dapital batch",
    emptyRuns: "No Dapital batches yet.",
  },
  cluely: {
    name: "Cluely",
    icon: "sparkles",
    description: "Runs the Cluely exclusive flow from the 60-script workbook using the Cluely brand playbook, Cluely Peter asset, meeting/interview context B-roll, keyword captions, music/SFX mix, and client-specific output naming.",
    startLabel: "Start Cluely batch",
    emptyRuns: "No Cluely batches yet.",
  },
};

function genericCopy(clientId: string) {
  const name = clientId.charAt(0).toUpperCase() + clientId.slice(1);
  return {
    name,
    icon: "sparkles" as const,
    description: `Runs the ${name} exclusive flow from its script workbook using the ${name} brand playbook: playbook slots + gallery, AI B-roll fallback, keyword captions, music/SFX mix, and CTA brand close.`,
    startLabel: `Start ${name} batch`,
    emptyRuns: `No ${name} batches yet.`,
  };
}

export function DapitalClientPanel({ clientId = "dapital" }: { clientId?: ExclusiveClientId }) {
  const t = useT();
  const { lang } = useLanguage();
  const dateLocale = lang === "zh" ? "zh-CN" : undefined;
  const copy = clientCopy[clientId] ?? genericCopy(clientId);
  const [defaults, setDefaults] = useState<DapitalBatchParams | null>(null);
  const [form, setForm] = useState<DapitalBatchParams | null>(null);
  const [runs, setRuns] = useState<DapitalBatchRun[]>([]);
  const [activeRunId, setActiveRunId] = useState("");
  const [activeRun, setActiveRun] = useState<DapitalBatchRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [startedNotice, setStartedNotice] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [renders, setRenders] = useState<ClientRenderEntry[]>([]);
  const [reports, setReports] = useState<ClientBatchReport[]>([]);
  const [rendersLoading, setRendersLoading] = useState(true);
  const [rendersError, setRendersError] = useState("");
  const [visibleRenderCount, setVisibleRenderCount] = useState(9);
  const [showActiveOnly, setShowActiveOnly] = useState(false);

  const fetchRenders = useCallback(async () => {
    setRendersError("");
    try {
      const response = await fetch(`/api/clients/${clientId}/renders`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error ?? t("Failed to load renders."));
      }
      setRenders(payload.renders ?? []);
      setReports(payload.reports ?? []);
    } catch (fetchError) {
      setRendersError(fetchError instanceof Error ? fetchError.message : t("Failed to load renders."));
    } finally {
      setRendersLoading(false);
    }
  }, [clientId, t]);

  useEffect(() => {
    fetchRenders();
  }, [fetchRenders]);

  const fetchOverview = useCallback(async () => {
    setError("");
    const response = await fetch(`/api/clients/${clientId}/batch`, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      throw new Error(payload.error ?? `Failed to load ${copy.name} batch defaults.`);
    }
    setDefaults(payload.defaults);
    setForm((current) => current ?? payload.defaults);
    setRuns(payload.runs ?? []);
    const latest = (payload.runs ?? [])[0] as DapitalBatchRun | undefined;
    if (!activeRunId && latest) {
      setActiveRunId(latest.runId);
      setActiveRun(latest);
    }
  }, [activeRunId, clientId, copy.name]);

  const fetchRun = useCallback(async (runId: string) => {
    if (!runId) return;
    const response = await fetch(`/api/clients/${clientId}/batch?runId=${encodeURIComponent(runId)}`, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      throw new Error(payload.error ?? `Failed to refresh ${copy.name} batch.`);
    }
    setActiveRun(payload.run);
    setRuns((current) => {
      const next = current.filter((run) => run.runId !== payload.run.runId);
      return [payload.run, ...next].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    });
  }, [clientId, copy.name]);

  useEffect(() => {
    fetchOverview()
      .catch((fetchError) => setError(fetchError instanceof Error ? fetchError.message : `Failed to load ${copy.name} panel.`))
      .finally(() => setLoading(false));
  }, [copy.name, fetchOverview]);

  useEffect(() => {
    if (!activeRunId) return;
    fetchRun(activeRunId).catch((fetchError) => {
      setError(fetchError instanceof Error ? fetchError.message : `Failed to refresh ${copy.name} run.`);
    });
  }, [activeRunId, copy.name, fetchRun]);

  useEffect(() => {
    if (!activeRunId || ["completed", "failed", "cancelled"].includes(activeRun?.status ?? "")) return;
    const id = window.setInterval(() => {
      fetchRun(activeRunId).catch((fetchError) => {
        setError(fetchError instanceof Error ? fetchError.message : `Failed to refresh ${copy.name} run.`);
      });
      void fetchRenders();
    }, 5000);
    return () => window.clearInterval(id);
  }, [activeRun?.status, activeRunId, copy.name, fetchRenders, fetchRun]);

  const canStart = Boolean(form) && !starting;
  const runTitle = useMemo(() => {
    if (!activeRun) return t("No run selected");
    return `${activeRun.params.start}-${activeRun.params.start + activeRun.params.limit - 1} · ${t(activeRun.status)}`;
  }, [activeRun, t]);
  const activeFiles = useMemo(() => activeRunFileSet(activeRun), [activeRun]);
  const activeRunRenders = useMemo(
    () => renders.filter((render) => activeFiles.has(render.file)),
    [activeFiles, renders],
  );
  const displayedRenders = showActiveOnly && activeRun ? activeRunRenders : renders;
  const activeGateCounts = useMemo(() => gateCounts(activeRunRenders), [activeRunRenders]);
  const allGateCounts = useMemo(() => gateCounts(renders), [renders]);
  const activePublishReady = useMemo(
    () => activeRunRenders.filter((render) => render.readyToPost).length,
    [activeRunRenders],
  );
  const allPublishReady = useMemo(() => renders.filter((render) => render.readyToPost).length, [renders]);
  const activeDownloadUrl = activeRun
    ? `/api/clients/${clientId}/renders/download?runId=${encodeURIComponent(activeRun.runId)}`
    : "";
  const allDownloadUrl = `/api/clients/${clientId}/renders/download`;

  async function startRun() {
    if (!form) return;
    setStarting(true);
    setStartedNotice("");
    setError("");
    try {
      const response = await fetch(`/api/clients/${clientId}/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error ?? `Failed to start ${copy.name} batch.`);
      }
      setActiveRunId(payload.run.runId);
      setActiveRun(payload.run);
      setRuns((current) => [payload.run, ...current.filter((run) => run.runId !== payload.run.runId)]);
      setStartedNotice(t("Batch queued."));
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : `Failed to start ${copy.name} batch.`);
    } finally {
      setStarting(false);
    }
  }

  const updateForm = <Key extends keyof DapitalBatchParams>(key: Key, value: DapitalBatchParams[Key]) => {
    setForm((current) => current ? { ...current, [key]: value } : current);
  };

  if (loading || !form || !defaults) {
    return (
      <section role="tabpanel" aria-label={t("{name} client videos", { name: copy.name })} className="rounded-lg border border-border bg-card p-5">
        {error ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-red-400">{operatorError(error, lang, t)}</span>
            <button
              type="button"
              onClick={() => {
                setError("");
                setLoading(true);
                fetchOverview()
                  .catch((fetchError) => setError(fetchError instanceof Error ? fetchError.message : `Failed to load ${copy.name} panel.`))
                  .finally(() => setLoading(false));
              }}
              className="rounded-md border border-border px-3 py-1 text-xs hover:bg-muted"
            >
              {t("Retry")}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("Loading {name} client controls", { name: copy.name })}
          </div>
        )}
      </section>
    );
  }

  return (
    <section role="tabpanel" aria-label={t("{name} client videos", { name: copy.name })} className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex items-center gap-2">
            {copy.icon === "money" ? (
              <CircleDollarSign className="h-5 w-5 text-emerald-400" />
            ) : (
              <Sparkles className="h-5 w-5 text-sky-400" />
            )}
            <h2 className="text-lg font-semibold">{t("{name} client batch", { name: copy.name })}</h2>
          </div>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
            {t(copy.description)}
          </p>
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => {
            setRefreshing(true);
            setRendersLoading(true);
            Promise.all([
              fetchOverview().catch((refreshError) => setError(refreshError instanceof Error ? refreshError.message : "Refresh failed.")),
              fetchRenders(),
            ]).finally(() => setRefreshing(false));
          }}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
          {refreshing ? t("Refreshing...") : t("Refresh")}
        </button>
      </div>

      <div className="mt-5 grid gap-3 md:grid-cols-4">
        <div className="rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase text-muted-foreground">
            <Activity className="h-4 w-4 text-blue-400" />
            {t("Active progress")}
          </div>
          <div className="mt-2 text-2xl font-semibold">{activeRun ? `${progressPercent(activeRun)}%` : "--"}</div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-blue-500"
              style={{ width: `${progressPercent(activeRun)}%` }}
            />
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{outputSummary(activeRun, t)}</p>
        </div>
        <div className="rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase text-muted-foreground">
            <ListChecks className="h-4 w-4 text-emerald-400" />
            {t("Active gate")}
          </div>
          <div className="mt-2 text-sm">
            <span className="font-semibold text-emerald-400">{activeGateCounts.pass}</span> {t("pass")}
            <span className="mx-2 text-muted-foreground">/</span>
            <span className="font-semibold text-amber-400">{activeGateCounts.repair}</span> {t("repair")}
            <span className="mx-2 text-muted-foreground">/</span>
            <span className="font-semibold text-red-400">{activeGateCounts.fail}</span> {t("fail")}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {t("{ready} publish-ready · {review} manual review · {unscored} unscored", {
              ready: activePublishReady,
              review: activeGateCounts.manualReview,
              unscored: activeGateCounts.unscored,
            })}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-background p-3">
          <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Current stage")}</div>
          <p className="mt-2 line-clamp-3 text-sm font-medium">
            {activeRun ? runStageLabel(activeRun, lang, t) : t("No run selected")}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-background p-3">
          <div className="text-xs font-semibold uppercase text-muted-foreground">{t("Render files on disk")}</div>
          <div className="mt-2 text-2xl font-semibold">{renders.length}</div>
          <p className="mt-2 text-xs text-muted-foreground">
            {t("{ready} publish-ready · {review} manual review · {unscored} unscored", {
              ready: allPublishReady,
              review: allGateCounts.manualReview,
              unscored: allGateCounts.unscored,
            })}
          </p>
        </div>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="rounded-lg border border-border bg-background p-4">
          <h3 className="text-sm font-semibold">{t("Batch setup")}</h3>

          <div className="mt-4">
            <div className="flex items-baseline justify-between gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("Batch range")}</h4>
              <span className="text-xs text-muted-foreground">{t("Start 1-60")}</span>
            </div>
            <div className="mt-3 grid gap-4 sm:grid-cols-3">
              <label className="text-sm">
                <span className="mb-2 block font-semibold">{t("Start script")}</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={form.start}
                  onChange={(event) => updateForm("start", Number(event.target.value))}
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 outline-none focus:border-blue-500"
                />
              </label>
              <label className="text-sm">
                <span className="mb-2 block font-semibold">{t("Count")}</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={form.limit}
                  onChange={(event) => updateForm("limit", Number(event.target.value))}
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 outline-none focus:border-blue-500"
                />
              </label>
              <label className="text-sm">
                <span className="mb-2 block font-semibold">{t("Render workers")}</span>
                <input
                  type="number"
                  min={1}
                  max={4}
                  value={form.renderConcurrency}
                  onChange={(event) => updateForm("renderConcurrency", Number(event.target.value))}
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 outline-none focus:border-blue-500"
                />
              </label>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {t("Count is how many scripts to render this batch; render workers is how many videos render in parallel (1-4).")}
            </p>
          </div>

          <details className="mt-4 rounded-lg border border-border bg-card/40">
            <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t("Advanced: file paths")}
            </summary>
            <div className="grid gap-4 px-3 pb-3">
              <label className="text-sm">
                <span className="mb-2 block font-semibold">{t("Script workbook")}</span>
                <input
                  value={form.xlsxPath}
                  onChange={(event) => updateForm("xlsxPath", event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs outline-none focus:border-blue-500"
                />
              </label>
              <label className="text-sm">
                <span className="mb-2 block font-semibold">{t("Cover image")}</span>
                <input
                  value={form.coverImagePath}
                  onChange={(event) => updateForm("coverImagePath", event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs outline-none focus:border-blue-500"
                />
              </label>
              <label className="text-sm">
                <span className="mb-2 block font-semibold">{t("Output folder")}</span>
                <input
                  value={form.outputDir}
                  onChange={(event) => updateForm("outputDir", event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs outline-none focus:border-blue-500"
                />
              </label>
            </div>
          </details>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <button
              type="button"
              disabled={!canStart}
              onClick={startRun}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
            >
              {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              {starting ? t("Starting...") : t(copy.startLabel)}
            </button>
            <span className="text-sm text-muted-foreground">
              {t("Scripts {start}-{end} from the 60-script workbook.", {
                start: form.start,
                end: form.start + form.limit - 1,
              })}
            </span>
          </div>
          {startedNotice && (
            <p className="mt-3 flex items-center gap-2 text-sm text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
              {startedNotice}
            </p>
          )}
          {error && <p className="mt-3 text-sm text-red-400">{operatorError(error, lang, t)}</p>}
        </div>

        <aside className="rounded-lg border border-border bg-background p-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold">{t("Runs")}</h3>
            <span className="text-xs text-muted-foreground">{t("{n} recent", { n: runs.length })}</span>
          </div>
          <div className="mt-3 flex flex-col gap-2">
            {runs.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t(copy.emptyRuns)}</p>
            ) : runs.map((run) => (
              <button
                type="button"
                key={run.runId}
                onClick={() => setActiveRunId(run.runId)}
                className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
                  activeRunId === run.runId
                    ? "border-emerald-500 bg-emerald-500/10"
                    : "border-border hover:bg-muted"
                }`}
              >
                <span className="flex items-center gap-2 font-semibold">
                  {statusIcon(run.status)}
                  {run.params.start}-{run.params.start + run.params.limit - 1}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {outputSummary(run, t)} · {formatWhen(run.createdAt, dateLocale)}
                </span>
                <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-emerald-500"
                    style={{ width: `${progressPercent(run)}%` }}
                  />
                </span>
              </button>
            ))}
          </div>
        </aside>
      </div>

      <div className="mt-5 rounded-lg border border-border bg-background p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2">
            <Clapperboard className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold">{t("Finished videos")}</h3>
            <span className="text-xs text-muted-foreground">
              {rendersLoading ? t("loading...") : t("{n} on the render server", { n: renders.length })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!activeRun}
              onClick={() => {
                setShowActiveOnly((value) => !value);
                setVisibleRenderCount(9);
              }}
              className={`inline-flex h-9 items-center justify-center rounded-lg border px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
                showActiveOnly ? "border-blue-500 bg-blue-500/15 text-blue-300" : "border-border hover:bg-muted"
              }`}
            >
              {showActiveOnly ? t("Showing active run") : t("Show active run")}
            </button>
            <a
              href={activeDownloadUrl || undefined}
              aria-disabled={!activeRun || activeRunRenders.length === 0}
              className={`inline-flex h-9 items-center justify-center gap-2 rounded-lg border px-3 text-xs font-semibold ${
                activeRun && activeRunRenders.length > 0
                  ? "border-border hover:bg-muted"
                  : "pointer-events-none cursor-not-allowed border-border opacity-50"
              }`}
            >
              <Archive className="h-3.5 w-3.5" />
              {t("Download active .tar")}
            </a>
            <a
              href={allDownloadUrl}
              aria-disabled={renders.length === 0}
              className={`inline-flex h-9 items-center justify-center gap-2 rounded-lg border px-3 text-xs font-semibold ${
                renders.length > 0
                  ? "border-border hover:bg-muted"
                  : "pointer-events-none cursor-not-allowed border-border opacity-50"
              }`}
            >
              <Archive className="h-3.5 w-3.5" />
              {t("Download all .tar")}
            </a>
          </div>
        </div>

        {reports.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-semibold">{t("Recent batches:")}</span>
            {reports.slice(0, 5).map((report) => (
              <span key={report.file} className="rounded-md border border-border px-2 py-0.5">
                {t("{time} · {done} ok{failed}", {
                  time: formatWhen(report.modifiedAt, dateLocale),
                  done: report.done,
                  failed: report.failed > 0 ? t(" / {n} failed", { n: report.failed }) : "",
                })}
              </span>
            ))}
          </div>
        )}

        {rendersError ? (
          <p className="mt-3 text-sm text-red-400">{operatorError(rendersError, lang, t)}</p>
        ) : rendersLoading ? (
          <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("Scanning the render server...")}
          </div>
        ) : displayedRenders.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {showActiveOnly
              ? t("No finished videos for the selected active run yet.")
              : t("No finished videos yet — start a batch above and they will appear here for preview and download.")}
          </p>
        ) : (
          <>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {displayedRenders.slice(0, visibleRenderCount).map((render) => {
                const badge = gateBadge(render.gate);
                return (
                  <div key={render.file} className="overflow-hidden rounded-lg border border-border bg-card">
                    <video
                      controls
                      preload="metadata"
                      playsInline
                      poster={render.coverUrl ?? undefined}
                      src={render.url}
                      className="aspect-[9/16] max-h-[340px] w-full bg-black object-contain"
                    />
                    <div className="p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold">
                          {render.number !== null ? `#${render.number} ` : ""}{render.label}
                        </span>
                        <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold tracking-wide ${badge.className}`}>
                          {t(badge.text)}
                        </span>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          {[formatDuration(render.durationSec), formatSize(render.sizeBytes), formatWhen(render.modifiedAt, dateLocale)]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        <a
                          href={render.url}
                          download
                          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 font-semibold hover:bg-muted"
                        >
                          <Download className="h-3 w-3" />
                          {t("Save")}
                        </a>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            {displayedRenders.length > visibleRenderCount && (
              <button
                type="button"
                onClick={() => setVisibleRenderCount((count) => count + 12)}
                className="mt-4 w-full rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted"
              >
                {t("Show more ({n} hidden)", { n: displayedRenders.length - visibleRenderCount })}
              </button>
            )}
          </>
        )}
      </div>

      <div className="mt-5 rounded-lg border border-border bg-background p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold">{t("Active run")}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{runTitle}</p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {activeRun && activeRunRenders.length > 0 && (
              <a
                href={activeDownloadUrl}
                className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted"
              >
                <Archive className="h-3.5 w-3.5" />
                {t("Download run")}
              </a>
            )}
            {activeRun?.params.outputDir && (
              <div className="inline-flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <FolderOpen className="h-4 w-4 shrink-0" />
                <span className="max-w-[520px] truncate">{activeRun.params.outputDir}</span>
              </div>
            )}
          </div>
        </div>

        {activeRun ? (
          <>
            <div className="mt-4 grid gap-3 md:grid-cols-4">
              <div className="rounded-lg border border-border bg-card p-3">
                <div className="text-xs uppercase text-muted-foreground">{t("Rendered")}</div>
                <div className="mt-1 text-xl font-semibold">{renderedCount(activeRun)}/{activeRun.params.limit}</div>
              </div>
              <div className="rounded-lg border border-border bg-card p-3">
                <div className="text-xs uppercase text-muted-foreground">{t("Status")}</div>
                <div className="mt-1 flex items-center gap-2 text-sm font-semibold">
                  {statusIcon(activeRun.status)}
                  {t(activeRun.status)}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-card p-3">
                <div className="text-xs uppercase text-muted-foreground">{t("Started")}</div>
                <div className="mt-1 text-sm font-semibold">{formatWhen(activeRun.createdAt, dateLocale)}</div>
              </div>
              <div className="rounded-lg border border-border bg-card p-3">
                <div className="text-xs uppercase text-muted-foreground">{t("Gate")}</div>
                <div className="mt-1 text-sm font-semibold">
                  {t("{pass} pass · {repair} repair · {fail} fail", {
                    pass: activeGateCounts.pass,
                    repair: activeGateCounts.repair,
                    fail: activeGateCounts.fail,
                  })}
                </div>
              </div>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-5">
              {activeRun.outputs.map((output) => (
                <div
                  key={output.number}
                  className={`rounded-md border px-2 py-2 text-xs ${
                    output.videoPath ? "border-emerald-500/60 bg-emerald-500/10" : "border-border bg-card"
                  }`}
                >
                  <div className="font-semibold">#{String(output.number).padStart(3, "0")}</div>
                  <div className="mt-1 text-muted-foreground">{output.videoPath ? formatSize(output.sizeBytes) : t("pending")}</div>
                </div>
              ))}
            </div>
            <details className="mt-4 rounded-lg border border-border bg-card/40">
              <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-muted-foreground">
                {t("Server log (advanced)")}
              </summary>
              <pre className="max-h-[360px] overflow-auto border-t border-border bg-black p-3 text-xs leading-5 text-zinc-200">
                {activeRun.logTail || t("Waiting for batch log...")}
              </pre>
            </details>
          </>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">{t("Select or start a run to view progress.")}</p>
        )}
      </div>
    </section>
  );
}
