"use client";

import { CheckCircle2, CircleDashed, Loader2, XCircle } from "lucide-react";
import { useT, type Translator } from "@/lib/i18n";

type ExclusiveRunListRun = {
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
  supply?: { shortage: number };
  params: { limit: number };
  items?: Array<{ number: number }>;
  outputs: Array<{
    videoPath?: string;
    publishAuthority: { readyToPost: boolean };
  }>;
};

type ExclusiveRunListProps = {
  runs: ExclusiveRunListRun[];
  activeRunId: string;
  emptyLabel: string;
  dateLocale?: string;
  onSelect: (runId: string) => void;
};

const ACTIVE_STATUSES = new Set<ExclusiveRunListRun["status"]>([
  "queued",
  "running",
  "paused",
]);

function renderedCount(run: ExclusiveRunListRun): number {
  return run.outputs.filter(
    (output) => output.publishAuthority.readyToPost && output.videoPath,
  ).length;
}

function outputSummary(run: ExclusiveRunListRun, t: Translator): string {
  return t("{rendered}/{total} renders complete", {
    rendered: renderedCount(run),
    total: run.params.limit,
  });
}

function progressPercent(run: ExclusiveRunListRun): number {
  if (run.params.limit <= 0) return 0;
  return Math.round((renderedCount(run) / run.params.limit) * 100);
}

function runSelectionLabel(run: ExclusiveRunListRun, t: Translator): string {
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

function formatWhen(iso: string, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function StatusIcon({ status }: { status: ExclusiveRunListRun["status"] }) {
  if (status === "completed")
    return <CheckCircle2 className="h-4 w-4 text-emerald-400" />;
  if (status === "failed" || status === "cancelled")
    return <XCircle className="h-4 w-4 text-red-400" />;
  if (status === "queued" || status === "paused")
    return <CircleDashed className="h-4 w-4 text-amber-400" />;
  return <Loader2 className="h-4 w-4 animate-spin text-blue-400" />;
}

function RunButton({
  run,
  activeRunId,
  dateLocale,
  onSelect,
}: {
  run: ExclusiveRunListRun;
  activeRunId: string;
  dateLocale?: string;
  onSelect: (runId: string) => void;
}) {
  const t = useT();
  return (
    <button
      data-spatial-control
      type="button"
      onClick={() => onSelect(run.runId)}
      className={`rounded-[12px] border px-3 py-2 text-left text-sm transition ${
        activeRunId === run.runId
          ? "border-[#667CF3]/40 bg-[#667CF3]/[0.075] [.light_&]:border-[#4E63C6]/30 [.light_&]:bg-[#4E63C6]/[0.055]"
          : "border-white/[0.1] bg-white/[0.02] hover:bg-white/[0.05] [.light_&]:border-black/[0.1] [.light_&]:bg-white/24 [.light_&]:hover:bg-white/55"
      }`}
    >
      <span className="flex items-center gap-2 font-semibold">
        <StatusIcon status={run.status} />
        {runSelectionLabel(run, t)}
      </span>
      <span className="mt-1 block text-xs text-muted-foreground">
        {outputSummary(run, t)} · {formatWhen(run.createdAt, dateLocale)}
      </span>
      <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full bg-[#667CF3] [.light_&]:bg-[#4E63C6]"
          style={{ width: `${progressPercent(run)}%` }}
        />
      </span>
    </button>
  );
}

export function ExclusiveRunList({
  runs,
  activeRunId,
  emptyLabel,
  dateLocale,
  onSelect,
}: ExclusiveRunListProps) {
  const t = useT();
  const activeRuns = runs.filter((run) => ACTIVE_STATUSES.has(run.status));
  const historicalRuns = runs.filter((run) => !ACTIVE_STATUSES.has(run.status));

  return (
    <aside data-spatial-inset className="rounded-[16px] border p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">{t("Runs")}</h3>
        <span className="text-xs text-muted-foreground">
          {t("{n} recent", { n: runs.length })}
        </span>
      </div>
      <div className="mt-3 flex flex-col gap-2">
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyLabel}</p>
        ) : activeRuns.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">
            {t("No active run")}
          </p>
        ) : (
          activeRuns.map((run) => (
            <RunButton
              key={run.runId}
              run={run}
              activeRunId={activeRunId}
              dateLocale={dateLocale}
              onSelect={onSelect}
            />
          ))
        )}
      </div>

      {historicalRuns.length > 0 ? (
        <details className="mt-3 rounded-lg border border-border/70 bg-card/40">
          <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-muted-foreground">
            {t("Recent batches:")} {historicalRuns.length}
          </summary>
          <div className="grid gap-2 border-t border-border/70 p-2">
            {historicalRuns.map((run) => (
              <RunButton
                key={run.runId}
                run={run}
                activeRunId={activeRunId}
                dateLocale={dateLocale}
                onSelect={onSelect}
              />
            ))}
          </div>
        </details>
      ) : null}
    </aside>
  );
}
