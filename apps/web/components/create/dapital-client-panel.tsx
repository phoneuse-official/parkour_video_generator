"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Archive,
  CheckCircle2,
  CircleDashed,
  CircleDollarSign,
  Clapperboard,
  FolderOpen,
  ListChecks,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useLanguage, useT, type Translator } from "@/lib/i18n";
import { ExclusiveBatchRequestIdempotency } from "@/components/create/exclusive-batch-request-idempotency";
import {
  ExclusiveRenderCard,
  type ExclusiveRenderEntry,
} from "@/components/create/exclusive-render-card";
import { ExclusiveRunList } from "@/components/create/exclusive-run-list";
import { OperatorErrorAlert } from "@/components/create/operator-error-alert";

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
  status:
    | "queued"
    | "running"
    | "paused"
    | "completed"
    | "failed"
    | "cancelled";
  stage?: "supplying-scripts" | "rendering";
  supply?: {
    requestedCount: number;
    availableAtStart: number;
    shortage: number;
    completedCount: number;
  };
  pid?: number;
  params: DapitalBatchParams;
  items?: Array<{ number: number; variantId: string }>;
  logTail: string;
  exitCode?: number;
  completedAt?: string;
  outputs: Array<{
    number: number;
    variantId?: string;
    videoPath?: string;
    coverPath?: string;
    sizeBytes?: number;
    status?: "done" | "cached" | "failed";
    publishAuthority: {
      readyToPost: boolean;
      qaStatus: "pass" | "repair" | "fail" | "unscored";
      gateScore: number | null;
    };
    error?: string;
  }>;
};

type ExclusiveBatchInventory = {
  total: number;
  rendered: number;
  reserved: number;
  available: number;
  invalid: number;
};

type ClientRenderEntry = ExclusiveRenderEntry;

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

function formatWhen(iso: string, locale?: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function statusIcon(status: DapitalBatchRun["status"]) {
  if (status === "completed")
    return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
  if (status === "failed" || status === "cancelled")
    return <XCircle className="h-4 w-4 text-red-400" />;
  if (status === "queued" || status === "paused")
    return <CircleDashed className="h-4 w-4 text-amber-400" />;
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
  return (
    run?.outputs.filter(
      (output) => output.publishAuthority.readyToPost && output.videoPath,
    ).length ?? 0
  );
}

function runSelectionLabel(run: DapitalBatchRun, t: Translator): string {
  if (run.stage === "supplying-scripts") {
    return t("{n} videos · supplying {shortage} scripts", {
      n: run.params.limit,
      shortage: run.supply?.shortage ?? 0,
    });
  }
  const numbers = run.items?.map((item) => item.number) ?? [];
  if (numbers.length === 0) return t("{n} videos", { n: run.params.limit });
  const first = Math.min(...numbers);
  const last = Math.max(...numbers);
  return first === last
    ? t("{n} video · script #{first}", { n: run.params.limit, first })
    : t("{n} videos · scripts #{first}-#{last}", {
        n: run.params.limit,
        first,
        last,
      });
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
    run?.outputs.flatMap((output) =>
      output.publishAuthority.readyToPost && output.videoPath
        ? [outputFileName(output.videoPath)]
        : [],
    ) ?? [],
  );
}

function stageFromLog(logTail: string) {
  const lines = logTail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const latestStage = [...lines]
    .reverse()
    .find((line) =>
      /\b(supplying scripts|generate|planning|broll-director|audio|render|audio mix|Twelve Labs|done|repair|density QA)\b/i.test(
        line,
      ),
    );
  return latestStage ?? "Waiting for batch log";
}

function stageLabel(logTail: string, lang: "en" | "zh", t: Translator): string {
  const stage = stageFromLog(logTail);
  if (lang === "en") return stage;
  if (stage === "Waiting for batch log") return t("Waiting for batch log");
  if (/supplying scripts/i.test(stage)) return t("Supplying scripts");
  if (/Twelve Labs|density QA/i.test(stage)) return t("Running TwelveLabs QA");
  if (/repair/i.test(stage)) return t("Repairing failed QA");
  if (/render/i.test(stage)) return t("Rendering video");
  if (/audio/i.test(stage)) return t("Generating and mixing audio");
  if (/broll-director|b-?roll/i.test(stage))
    return t("Planning and preparing B-roll");
  if (/generate|planning/i.test(stage)) return t("Generating video assets");
  if (/done/i.test(stage)) return t("Batch item completed");
  return t("Batch is running");
}

function runStageLabel(
  run: DapitalBatchRun,
  lang: "en" | "zh",
  t: Translator,
): string {
  if (run.status === "completed") return t("Batch completed");
  if (run.status === "failed") return t("Batch failed");
  if (run.status === "cancelled") return t("Batch cancelled");
  if (run.stage === "supplying-scripts") {
    return t("Supplying scripts: {done}/{shortage}", {
      done: run.supply?.completedCount ?? 0,
      shortage: run.supply?.shortage ?? 0,
    });
  }
  if (run.status === "queued") return t("Waiting for VPS scheduler");
  if (run.status === "paused") return t("Paused");
  return stageLabel(run.logTail, lang, t);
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
    {
      pass: 0,
      repair: 0,
      fail: 0,
      manualReview: 0,
      superseded: 0,
      unscored: 0,
    },
  );
}

const clientCopy: Record<
  string,
  {
    name: string;
    icon: "money" | "sparkles";
    description: string;
    startLabel: string;
    emptyRuns: string;
  }
> = {
  dapital: {
    name: "Dapital",
    icon: "money",
    description:
      "Runs the fixed Dapital flow: automatic non-duplicate script continuation, Peter left, Dapital gallery plus fresh AI B-roll, keyword captions, music/SFX mix, official Dapital reveal, and CTA brand close.",
    startLabel: "Start Dapital batch",
    emptyRuns: "No Dapital batches yet.",
  },
  cluely: {
    name: "Cluely",
    icon: "sparkles",
    description:
      "Runs the Cluely exclusive flow with automatic non-duplicate script continuation, the Cluely brand playbook, Cluely Peter asset, meeting/interview context B-roll, fresh AI B-roll, keyword captions, and music/SFX mix.",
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

export function DapitalClientPanel({
  clientId = "dapital",
}: {
  clientId?: ExclusiveClientId;
}) {
  const t = useT();
  const { lang } = useLanguage();
  const dateLocale = lang === "zh" ? "zh-CN" : undefined;
  const copy = clientCopy[clientId] ?? genericCopy(clientId);
  const [defaults, setDefaults] = useState<DapitalBatchParams | null>(null);
  const [form, setForm] = useState<DapitalBatchParams | null>(null);
  const [inventory, setInventory] = useState<ExclusiveBatchInventory | null>(
    null,
  );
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
  const batchRequestIdempotency = useRef(
    new ExclusiveBatchRequestIdempotency(),
  );

  const fetchRenders = useCallback(async () => {
    setRendersError("");
    try {
      const response = await fetch(`/api/clients/${clientId}/renders`, {
        cache: "no-store",
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error ?? t("Failed to load renders."));
      }
      // Signed media URLs get a fresh expires+sig on every poll. Swapping the
      // <video src> every 5s aborts and restarts the whole download, so the
      // player never finishes buffering. Keep the previously issued URL for
      // files that haven't changed (the 15-minute TTL outlives a session).
      setRenders((previous) => {
        const prior = new Map(previous.map((entry) => [entry.file, entry]));
        return ((payload.renders ?? []) as ClientRenderEntry[]).map((entry) => {
          const old = prior.get(entry.file);
          return old && old.modifiedAt === entry.modifiedAt
            ? { ...entry, url: old.url, coverUrl: old.coverUrl }
            : entry;
        });
      });
      setReports(payload.reports ?? []);
    } catch (fetchError) {
      setRendersError(
        fetchError instanceof Error
          ? fetchError.message
          : t("Failed to load renders."),
      );
    } finally {
      setRendersLoading(false);
    }
  }, [clientId, t]);

  useEffect(() => {
    fetchRenders();
  }, [fetchRenders]);

  const fetchOverview = useCallback(async () => {
    setError("");
    const response = await fetch(`/api/clients/${clientId}/batch`, {
      cache: "no-store",
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      throw new Error(
        payload.error ?? `Failed to load ${copy.name} batch defaults.`,
      );
    }
    setDefaults(payload.defaults);
    setForm((current) => current ?? payload.defaults);
    setInventory(payload.inventory ?? null);
    const incomingRuns = (payload.runs ?? []) as DapitalBatchRun[];
    setRuns(incomingRuns);
    const defaultRun =
      incomingRuns.find((run) =>
        ["queued", "running", "paused"].includes(run.status),
      ) ?? incomingRuns.find((run) => run.status === "completed");
    if (!activeRunId && defaultRun) {
      setActiveRunId(defaultRun.runId);
      setActiveRun(defaultRun);
    }
  }, [activeRunId, clientId, copy.name]);

  const fetchRun = useCallback(
    async (runId: string) => {
      if (!runId) return;
      const response = await fetch(
        `/api/clients/${clientId}/batch?runId=${encodeURIComponent(runId)}`,
        { cache: "no-store" },
      );
      const payload = await response.json();
      if (!response.ok || !payload.ok) {
        throw new Error(
          payload.error ?? `Failed to refresh ${copy.name} batch.`,
        );
      }
      setActiveRun(payload.run);
      setRuns((current) => {
        const next = current.filter((run) => run.runId !== payload.run.runId);
        return [payload.run, ...next].sort((left, right) =>
          right.createdAt.localeCompare(left.createdAt),
        );
      });
    },
    [clientId, copy.name],
  );

  useEffect(() => {
    fetchOverview()
      .catch((fetchError) =>
        setError(
          fetchError instanceof Error
            ? fetchError.message
            : `Failed to load ${copy.name} panel.`,
        ),
      )
      .finally(() => setLoading(false));
  }, [copy.name, fetchOverview]);

  useEffect(() => {
    if (!activeRunId) return;
    fetchRun(activeRunId).catch((fetchError) => {
      setError(
        fetchError instanceof Error
          ? fetchError.message
          : `Failed to refresh ${copy.name} run.`,
      );
    });
  }, [activeRunId, copy.name, fetchRun]);

  useEffect(() => {
    if (
      !activeRunId ||
      ["completed", "failed", "cancelled"].includes(activeRun?.status ?? "")
    )
      return;
    const id = window.setInterval(() => {
      fetchRun(activeRunId).catch((fetchError) => {
        setError(
          fetchError instanceof Error
            ? fetchError.message
            : `Failed to refresh ${copy.name} run.`,
        );
      });
      void fetchRenders();
    }, 5000);
    return () => window.clearInterval(id);
  }, [activeRun?.status, activeRunId, copy.name, fetchRenders, fetchRun]);

  const activeSupply = runs.some(
    (run) =>
      run.stage === "supplying-scripts" &&
      (run.status === "queued" ||
        run.status === "running" ||
        run.status === "paused"),
  );
  const canStart = Boolean(form) && !starting && !activeSupply;
  const runTitle = useMemo(() => {
    if (!activeRun) return t("No run selected");
    return `${runSelectionLabel(activeRun, t)} · ${t(activeRun.status)}`;
  }, [activeRun, t]);
  const activeFiles = useMemo(() => activeRunFileSet(activeRun), [activeRun]);
  const activeRunRenders = useMemo(
    () => renders.filter((render) => activeFiles.has(render.file)),
    [activeFiles, renders],
  );
  const displayedRenders =
    showActiveOnly && activeRun ? activeRunRenders : renders;
  const activeGateCounts = useMemo(
    () => gateCounts(activeRunRenders),
    [activeRunRenders],
  );
  const activePublishReady = useMemo(
    () => activeRunRenders.filter((render) => render.readyToPost).length,
    [activeRunRenders],
  );
  const allPublishReady = useMemo(
    () => renders.filter((render) => render.readyToPost).length,
    [renders],
  );
  const activeDownloadUrl = activeRun
    ? `/api/clients/${clientId}/renders/download?runId=${encodeURIComponent(activeRun.runId)}`
    : "";
  const allDownloadUrl = `/api/clients/${clientId}/renders/download?limit=200`;

  async function startRun() {
    if (!form) return;
    const requestKey = batchRequestIdempotency.current.begin({
      clientId,
      count: form.limit,
      renderConcurrency: 1,
    });
    setStarting(true);
    setStartedNotice("");
    setError("");
    try {
      const response = await fetch(`/api/clients/${clientId}/batch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": requestKey,
        },
        body: JSON.stringify({
          count: form.limit,
          renderConcurrency: 1,
        }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) {
        if (payload.inventory) setInventory(payload.inventory);
        throw new Error(payload.error ?? `Failed to start ${copy.name} batch.`);
      }
      if (
        !payload.run ||
        typeof payload.run.runId !== "string" ||
        !payload.run.runId
      ) {
        throw new Error(`Failed to confirm the started ${copy.name} batch.`);
      }
      batchRequestIdempotency.current.markSucceeded(requestKey);
      setActiveRunId(payload.run.runId);
      setActiveRun(payload.run);
      setRuns((current) => [
        payload.run,
        ...current.filter((run) => run.runId !== payload.run.runId),
      ]);
      setStartedNotice(
        payload.run.stage === "supplying-scripts"
          ? t(
              "Script supply queued; rendering will start automatically after the exact count is ready.",
            )
          : t("Batch queued."),
      );
      void fetchOverview();
    } catch (startError) {
      batchRequestIdempotency.current.markFailed(requestKey);
      setError(
        startError instanceof Error
          ? startError.message
          : `Failed to start ${copy.name} batch.`,
      );
    } finally {
      setStarting(false);
    }
  }

  const updateForm = <Key extends keyof DapitalBatchParams>(
    key: Key,
    value: DapitalBatchParams[Key],
  ) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
  };

  if (loading || !form || !defaults) {
    return (
      <section
        role="tabpanel"
        aria-label={t("{name} client videos", { name: copy.name })}
        data-spatial-surface="content"
        className="rounded-[20px] border p-5 sm:p-6"
      >
        {error ? (
          <OperatorErrorAlert
            message={error}
            onRetry={() => {
              setError("");
              setLoading(true);
              fetchOverview()
                .catch((fetchError) =>
                  setError(
                    fetchError instanceof Error
                      ? fetchError.message
                      : `Failed to load ${copy.name} panel.`,
                  ),
                )
                .finally(() => setLoading(false));
            }}
          />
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
    <section
      role="tabpanel"
      aria-label={t("{name} client videos", { name: copy.name })}
      data-spatial-surface="content"
      className="rounded-[20px] border p-5 sm:p-6"
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex items-center gap-2">
            {copy.icon === "money" ? (
              <CircleDollarSign className="h-5 w-5 text-emerald-400" />
            ) : (
              <Sparkles className="h-5 w-5 text-sky-400" />
            )}
            <h2 className="text-lg font-semibold">
              {t("{name} client batch", { name: copy.name })}
            </h2>
          </div>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
            {t(copy.description)}
          </p>
        </div>
        <button
          data-spatial-control
          data-spatial-button="glass"
          type="button"
          disabled={refreshing}
          onClick={() => {
            setRefreshing(true);
            setRendersLoading(true);
            Promise.all([
              fetchOverview().catch((refreshError) =>
                setError(
                  refreshError instanceof Error
                    ? refreshError.message
                    : "Refresh failed.",
                ),
              ),
              fetchRenders(),
            ]).finally(() => setRefreshing(false));
          }}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-[11px] border px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw
            className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
          />
          {refreshing ? t("Refreshing...") : t("Refresh")}
        </button>
      </div>

      <div data-spatial-inset className="mt-5 rounded-[16px] border p-4">
        <div className="grid gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] md:divide-x md:divide-border">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase text-muted-foreground">
              <Activity className="h-4 w-4 text-[#8E9AFF] [.light_&]:text-[#4E63C6]" />
              {t("Current stage")}
            </div>
            <p className="mt-2 line-clamp-2 text-sm font-semibold">
              {activeRun
                ? runStageLabel(activeRun, lang, t)
                : t("No active run")}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {activeRun ? t(activeRun.status) : t("No run selected")}
            </p>
          </div>
          <div className="min-w-0 md:pl-4">
            <div className="text-xs font-semibold uppercase text-muted-foreground">
              {t("Active progress")}
            </div>
            <div className="mt-2 text-2xl font-semibold tabular-nums">
              {outputSummary(activeRun, t)}
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-[#667CF3] [.light_&]:bg-[#4E63C6]"
                style={{ width: `${progressPercent(activeRun)}%` }}
              />
            </div>
          </div>
          <div className="min-w-0 md:pl-4">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase text-muted-foreground">
              <ListChecks className="h-4 w-4 text-emerald-400" />
              {t("Active gate")}
            </div>
            <div className="mt-2 flex items-baseline gap-3 text-sm">
              <span>
                <strong className="text-emerald-400">
                  {activeGateCounts.pass}
                </strong>{" "}
                {t("pass")}
              </span>
              <span>
                <strong className="text-amber-400">
                  {activeGateCounts.repair}
                </strong>{" "}
                {t("repair")}
              </span>
              <span>
                <strong className="text-red-400">
                  {activeGateCounts.fail}
                </strong>{" "}
                {t("fail")}
              </span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {t("Render files on disk")}:{" "}
              <span className="font-semibold text-foreground">
                {renders.length}
              </span>
            </p>
          </div>
        </div>
      </div>
      <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div data-spatial-inset className="rounded-[16px] border p-4">
          <h3 className="text-sm font-semibold">{t("Batch setup")}</h3>

          <div className="mt-4">
            <div className="flex items-baseline justify-between gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("Automatic continuation")}
              </h4>
              <span className="text-xs text-muted-foreground">
                {t("{available} ready to continue", {
                  available: inventory?.available ?? 0,
                })}
              </span>
            </div>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <label className="text-sm">
                <span className="mb-2 block font-semibold">
                  {t("Videos to generate")}
                </span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={form.limit}
                  onChange={(event) =>
                    updateForm("limit", Number(event.target.value))
                  }
                  className="h-10 w-full rounded-lg border border-border bg-card px-3 outline-none focus:border-blue-500"
                />
              </label>
              <label className="text-sm">
                <span className="mb-2 block font-semibold">
                  {t("Render workers")}
                </span>
                <input
                  type="number"
                  min={1}
                  max={1}
                  value={1}
                  disabled
                  className="h-10 w-full cursor-not-allowed rounded-lg border border-border bg-muted px-3 text-muted-foreground"
                />
              </label>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {t(
                "The server automatically reserves the next quality-approved scripts that have not been rendered or queued. It never silently shortens or duplicates a batch.",
              )}{" "}
              {t(
                "The current single-VPS Exclusive lane is locked to one render worker for memory safety.",
              )}
            </p>
            {inventory && (
              <p className="mt-2 text-xs text-muted-foreground">
                {t(
                  "Workbook {total} · rendered {rendered} · queued {reserved} · invalid {invalid}",
                  inventory,
                )}
              </p>
            )}
          </div>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
            <button
              data-spatial-primary
              type="button"
              disabled={!canStart}
              onClick={startRun}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-[12px] px-4 text-sm font-medium text-white disabled:cursor-not-allowed"
            >
              {starting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
              {starting ? t("Starting...") : t(copy.startLabel)}
            </button>
            <span className="text-sm text-muted-foreground">
              {activeSupply
                ? t(
                    "A script supply run is already active; its exact render batch will start automatically when ready.",
                  )
                : (inventory?.available ?? 0) >= form.limit
                  ? t(
                      "The next {count} unrendered scripts will be reserved atomically.",
                      { count: form.limit },
                    )
                  : t(
                      "{available} scripts are ready; the server will supply exactly {shortage} more in safe chunks, then start all {count} videos automatically.",
                      {
                        available: inventory?.available ?? 0,
                        shortage: Math.max(
                          0,
                          form.limit - (inventory?.available ?? 0),
                        ),
                        count: form.limit,
                      },
                    )}
            </span>
          </div>
          {startedNotice && (
            <p className="mt-3 flex items-center gap-2 text-sm text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
              {startedNotice}
            </p>
          )}
          {error ? (
            <div className="mt-3">
              <OperatorErrorAlert
                message={error}
                onRetry={async () => {
                  setError("");
                  await fetchOverview().catch((fetchError) => {
                    setError(
                      fetchError instanceof Error
                        ? fetchError.message
                        : `Failed to load ${copy.name} panel.`,
                    );
                  });
                }}
              />
            </div>
          ) : null}
        </div>

        <ExclusiveRunList
          runs={runs}
          activeRunId={activeRunId}
          emptyLabel={t(copy.emptyRuns)}
          dateLocale={dateLocale}
          onSelect={setActiveRunId}
        />
      </div>

      <div data-spatial-inset className="mt-5 rounded-[16px] border p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2">
            <Clapperboard className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold">{t("Finished videos")}</h3>
            <span className="text-xs text-muted-foreground">
              {rendersLoading
                ? t("loading...")
                : t("{n} on the render server", { n: renders.length })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              data-spatial-control
              data-spatial-button="glass"
              type="button"
              disabled={!activeRun}
              onClick={() => {
                setShowActiveOnly((value) => !value);
                setVisibleRenderCount(9);
              }}
              className={`inline-flex h-9 items-center justify-center rounded-[10px] border px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50 ${
                showActiveOnly
                  ? "border-[#667CF3]/35 bg-[#667CF3]/10 text-[#B7C0FF] [.light_&]:text-[#4054B9]"
                  : ""
              }`}
            >
              {showActiveOnly ? t("Showing active run") : t("Show active run")}
            </button>
            <a
              href={activeDownloadUrl || undefined}
              aria-disabled={!activeRun || activePublishReady === 0}
              className={`inline-flex h-9 items-center justify-center gap-2 rounded-lg border px-3 text-xs font-semibold ${
                activeRun && activePublishReady > 0
                  ? "border-border hover:bg-muted"
                  : "pointer-events-none cursor-not-allowed border-border opacity-50"
              }`}
            >
              <Archive className="h-3.5 w-3.5" />
              {t("Download active .tar")}
            </a>
            <a
              href={allDownloadUrl}
              aria-disabled={allPublishReady === 0}
              className={`inline-flex h-9 items-center justify-center gap-2 rounded-lg border px-3 text-xs font-semibold ${
                allPublishReady > 0
                  ? "border-border hover:bg-muted"
                  : "pointer-events-none cursor-not-allowed border-border opacity-50"
              }`}
            >
              <Archive className="h-3.5 w-3.5" />
              {t("Download latest 200 ready .tar")}
            </a>
          </div>
        </div>

        {reports.length > 0 && (
          <details className="mt-3 rounded-lg border border-border/70 bg-card/40 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none px-3 py-2 font-semibold">
              {t("Recent batches:")} {reports.length}
            </summary>
            <div className="flex flex-wrap gap-2 border-t border-border/70 p-3">
              {reports.slice(0, 5).map((report) => (
                <span
                  key={report.file}
                  className="rounded-md border border-border px-2 py-0.5"
                >
                  {t("{time} · {done} ok{failed}", {
                    time: formatWhen(report.modifiedAt, dateLocale),
                    done: report.done,
                    failed:
                      report.failed > 0
                        ? t(" / {n} failed", { n: report.failed })
                        : "",
                  })}
                </span>
              ))}
            </div>
          </details>
        )}

        {rendersError ? (
          <div className="mt-3">
            <OperatorErrorAlert message={rendersError} onRetry={fetchRenders} />
          </div>
        ) : rendersLoading ? (
          <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("Scanning the render server...")}
          </div>
        ) : displayedRenders.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">
            {showActiveOnly
              ? t("No finished videos for the selected active run yet.")
              : t(
                  "No finished videos yet — start a batch above and they will appear here for preview and download.",
                )}
          </p>
        ) : (
          <>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {displayedRenders.slice(0, visibleRenderCount).map((render) => (
                <ExclusiveRenderCard
                  key={render.file}
                  render={render}
                  dateLocale={dateLocale}
                />
              ))}
            </div>
            {displayedRenders.length > visibleRenderCount && (
              <button
                data-spatial-control
                data-spatial-button="glass"
                type="button"
                onClick={() => setVisibleRenderCount((count) => count + 12)}
                className="mt-4 w-full rounded-[11px] border px-3 py-2 text-sm font-medium"
              >
                {t("Show more ({n} hidden)", {
                  n: displayedRenders.length - visibleRenderCount,
                })}
              </button>
            )}
          </>
        )}
      </div>

      <div data-spatial-inset className="mt-5 rounded-[16px] border p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold">{t("Active run")}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{runTitle}</p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {activeRun && activePublishReady > 0 && (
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
                <span className="max-w-[520px] truncate">
                  {activeRun.params.outputDir}
                </span>
              </div>
            )}
          </div>
        </div>

        {activeRun ? (
          <>
            <div className="mt-4 grid gap-3 md:grid-cols-4">
              <div data-spatial-surface="clear" className="rounded-[12px] border p-3">
                <div className="text-xs uppercase text-muted-foreground">
                  {t("Publish ready")}
                </div>
                <div className="mt-1 text-xl font-semibold">
                  {renderedCount(activeRun)}/{activeRun.params.limit}
                </div>
              </div>
              <div data-spatial-surface="clear" className="rounded-[12px] border p-3">
                <div className="text-xs uppercase text-muted-foreground">
                  {t("Status")}
                </div>
                <div className="mt-1 flex items-center gap-2 text-sm font-semibold">
                  {statusIcon(activeRun.status)}
                  {t(activeRun.status)}
                </div>
              </div>
              <div data-spatial-surface="clear" className="rounded-[12px] border p-3">
                <div className="text-xs uppercase text-muted-foreground">
                  {t("Started")}
                </div>
                <div className="mt-1 text-sm font-semibold">
                  {formatWhen(activeRun.createdAt, dateLocale)}
                </div>
              </div>
              <div data-spatial-surface="clear" className="rounded-[12px] border p-3">
                <div className="text-xs uppercase text-muted-foreground">
                  {t("Gate")}
                </div>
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
                    output.publishAuthority.readyToPost
                      ? "border-emerald-500/60 bg-emerald-500/10"
                      : output.status === "failed"
                        ? "border-red-500/60 bg-red-500/10"
                        : "border-border bg-card"
                  }`}
                >
                  <div className="font-semibold">
                    #{String(output.number).padStart(3, "0")}
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    {output.publishAuthority.readyToPost && output.videoPath
                      ? formatSize(output.sizeBytes)
                      : output.status === "failed"
                        ? t("failed quality gate")
                        : t("pending")}
                  </div>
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
          <p className="mt-4 text-sm text-muted-foreground">
            {t("Select or start a run to view progress.")}
          </p>
        )}
      </div>
    </section>
  );
}
