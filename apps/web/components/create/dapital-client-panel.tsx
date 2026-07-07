"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, CircleDollarSign, Clapperboard, Download, FolderOpen, Loader2, Play, RefreshCw, Sparkles, XCircle } from "lucide-react";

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
  status: "running" | "completed" | "failed";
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
  gate: string | null;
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

function formatWhen(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function gateBadge(gate: string | null) {
  if (gate === "pass") return { text: "PASS", className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/40" };
  if (gate === "repair") return { text: "REPAIR", className: "bg-amber-500/15 text-amber-400 border-amber-500/40" };
  if (gate === "fail") return { text: "FAIL", className: "bg-red-500/15 text-red-400 border-red-500/40" };
  return { text: "UNSCORED", className: "bg-muted text-muted-foreground border-border" };
}

function statusIcon(status: DapitalBatchRun["status"]) {
  if (status === "completed") return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
  if (status === "failed") return <XCircle className="h-4 w-4 text-red-400" />;
  return <Loader2 className="h-4 w-4 animate-spin text-blue-400" />;
}

function outputSummary(run: DapitalBatchRun | null) {
  if (!run) return "No active run";
  const ready = run.outputs.filter((output) => output.videoPath).length;
  return `${ready}/${run.outputs.length} videos ready`;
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

  const fetchRenders = useCallback(async () => {
    setRendersError("");
    try {
      const response = await fetch(`/api/clients/${clientId}/renders`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error ?? "Failed to load renders.");
      }
      setRenders(payload.renders ?? []);
      setReports(payload.reports ?? []);
    } catch (fetchError) {
      setRendersError(fetchError instanceof Error ? fetchError.message : "Failed to load renders.");
    } finally {
      setRendersLoading(false);
    }
  }, [clientId]);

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
  }, [fetchOverview]);

  useEffect(() => {
    if (!activeRunId) return;
    fetchRun(activeRunId).catch((fetchError) => {
      setError(fetchError instanceof Error ? fetchError.message : `Failed to refresh ${copy.name} run.`);
    });
  }, [activeRunId, fetchRun]);

  useEffect(() => {
    if (!activeRunId || activeRun?.status !== "running") return;
    const id = window.setInterval(() => {
      fetchRun(activeRunId).catch((fetchError) => {
        setError(fetchError instanceof Error ? fetchError.message : `Failed to refresh ${copy.name} run.`);
      });
    }, 5000);
    return () => window.clearInterval(id);
  }, [activeRun?.status, activeRunId, fetchRun]);

  const canStart = Boolean(form) && !starting;
  const runTitle = useMemo(() => {
    if (!activeRun) return "No run selected";
    return `${activeRun.params.start}-${activeRun.params.start + activeRun.params.limit - 1} · ${activeRun.status}`;
  }, [activeRun]);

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
      setStartedNotice("Batch started.");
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
      <section role="tabpanel" aria-label={`${copy.name} client videos`} className="rounded-lg border border-border bg-card p-5">
        {error ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="text-red-400">{error}</span>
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
              Retry
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading {copy.name} client controls
          </div>
        )}
      </section>
    );
  }

  return (
    <section role="tabpanel" aria-label={`${copy.name} client videos`} className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex items-center gap-2">
            {copy.icon === "money" ? (
              <CircleDollarSign className="h-5 w-5 text-emerald-400" />
            ) : (
              <Sparkles className="h-5 w-5 text-sky-400" />
            )}
            <h2 className="text-lg font-semibold">{copy.name} client batch</h2>
          </div>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
            {copy.description}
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
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="rounded-lg border border-border bg-background p-4">
          <h3 className="text-sm font-semibold">Batch setup</h3>

          <div className="mt-4">
            <div className="flex items-baseline justify-between gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Batch range</h4>
              <span className="text-xs text-muted-foreground">Start 1-60</span>
            </div>
            <div className="mt-3 grid gap-4 sm:grid-cols-3">
              <label className="text-sm">
                <span className="mb-2 block font-semibold">Start script</span>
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
                <span className="mb-2 block font-semibold">Count</span>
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
                <span className="mb-2 block font-semibold">Render workers</span>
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
              Count is how many scripts to render this batch; render workers is how many videos render in parallel (1-4).
            </p>
          </div>

          <details className="mt-4 rounded-lg border border-border bg-card/40">
            <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Advanced: file paths
            </summary>
            <div className="grid gap-4 px-3 pb-3">
              <label className="text-sm">
                <span className="mb-2 block font-semibold">Script workbook</span>
                <input
                  value={form.xlsxPath}
                  onChange={(event) => updateForm("xlsxPath", event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs outline-none focus:border-blue-500"
                />
              </label>
              <label className="text-sm">
                <span className="mb-2 block font-semibold">Cover image</span>
                <input
                  value={form.coverImagePath}
                  onChange={(event) => updateForm("coverImagePath", event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs outline-none focus:border-blue-500"
                />
              </label>
              <label className="text-sm">
                <span className="mb-2 block font-semibold">Output folder</span>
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
              {starting ? "Starting…" : copy.startLabel}
            </button>
            <span className="text-sm text-muted-foreground">
              Scripts {form.start}-{form.start + form.limit - 1} from the 60-script workbook.
            </span>
          </div>
          {startedNotice && (
            <p className="mt-3 flex items-center gap-2 text-sm text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
              {startedNotice}
            </p>
          )}
          {error && <p className="mt-3 text-sm text-red-400">{error}</p>}
        </div>

        <aside className="rounded-lg border border-border bg-background p-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold">Runs</h3>
            <span className="text-xs text-muted-foreground">{runs.length} recent</span>
          </div>
          <div className="mt-3 flex flex-col gap-2">
            {runs.length === 0 ? (
              <p className="text-sm text-muted-foreground">{copy.emptyRuns}</p>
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
                <span className="mt-1 block text-xs text-muted-foreground">{outputSummary(run)}</span>
              </button>
            ))}
          </div>
        </aside>
      </div>

      <div className="mt-5 rounded-lg border border-border bg-background p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Clapperboard className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold">Finished videos</h3>
            <span className="text-xs text-muted-foreground">
              {rendersLoading ? "loading…" : `${renders.length} on the render server`}
            </span>
          </div>
          {reports.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-semibold">Recent batches:</span>
              {reports.slice(0, 4).map((report) => (
                <span key={report.file} className="rounded-md border border-border px-2 py-0.5">
                  {formatWhen(report.modifiedAt)} · {report.done} ok{report.failed > 0 ? ` / ${report.failed} failed` : ""}
                </span>
              ))}
            </div>
          )}
        </div>

        {rendersError ? (
          <p className="mt-3 text-sm text-red-400">{rendersError}</p>
        ) : rendersLoading ? (
          <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Scanning the render server…
          </div>
        ) : renders.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">
            No finished videos yet — start a batch above and they will appear here for preview and download.
          </p>
        ) : (
          <>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {renders.slice(0, visibleRenderCount).map((render) => {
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
                          {badge.text}
                        </span>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          {[formatDuration(render.durationSec), formatSize(render.sizeBytes), formatWhen(render.modifiedAt)]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        <a
                          href={render.url}
                          download
                          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 font-semibold hover:bg-muted"
                        >
                          <Download className="h-3 w-3" />
                          Save
                        </a>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            {renders.length > visibleRenderCount && (
              <button
                type="button"
                onClick={() => setVisibleRenderCount((count) => count + 12)}
                className="mt-4 w-full rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted"
              >
                Show more ({renders.length - visibleRenderCount} hidden)
              </button>
            )}
          </>
        )}
      </div>

      <div className="mt-5 rounded-lg border border-border bg-background p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold">Active run</h3>
            <p className="mt-1 text-xs text-muted-foreground">{runTitle}</p>
          </div>
          {activeRun?.params.outputDir && (
            <div className="inline-flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <FolderOpen className="h-4 w-4 shrink-0" />
              <span className="truncate">{activeRun.params.outputDir}</span>
            </div>
          )}
        </div>

        {activeRun ? (
          <>
            <div className="mt-4 grid gap-2 sm:grid-cols-5">
              {activeRun.outputs.map((output) => (
                <div
                  key={output.number}
                  className={`rounded-md border px-2 py-2 text-xs ${
                    output.videoPath ? "border-emerald-500/60 bg-emerald-500/10" : "border-border bg-card"
                  }`}
                >
                  <div className="font-semibold">#{String(output.number).padStart(3, "0")}</div>
                  <div className="mt-1 text-muted-foreground">{output.videoPath ? formatSize(output.sizeBytes) : "pending"}</div>
                </div>
              ))}
            </div>
            <pre className="mt-4 max-h-[360px] overflow-auto rounded-lg border border-border bg-black p-3 text-xs leading-5 text-zinc-200">
              {activeRun.logTail || "Waiting for batch log..."}
            </pre>
          </>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">Select or start a run to view progress.</p>
        )}
      </div>
    </section>
  );
}
