"use client";

import { Activity, Clock3 } from "lucide-react";
import { useT } from "@/lib/i18n";

export type ProductionActivityEvent = {
  timestamp: string;
  stage: string;
  message: string;
  batch?: number;
  candidateId?: string;
  title?: string | null;
  progress?: number;
};

export type ActivityRow = {
  key: string;
  timeLabel: string;
  stage: string;
  message: string;
  detail: string | null;
  progressLabel: string | null;
  sopLabel: string | null;
};

function formatTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "--:--:--";
  }
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date);
}

export function formatActivityRows(events?: ProductionActivityEvent[]): ActivityRow[] {
  return [...(events ?? [])]
    .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime())
    .slice(0, 24)
    .map((event, index) => ({
      key: `${event.timestamp}-${event.stage}-${index}`,
      timeLabel: formatTime(event.timestamp),
      stage: event.stage,
      message: event.message,
      detail: [
        event.batch ? `batch ${event.batch}` : "",
        event.candidateId ? event.candidateId : "",
      ].filter(Boolean).join(" - ") || null,
      progressLabel:
        typeof event.progress === "number"
          ? `${Math.round(Math.max(0, Math.min(1, event.progress)) * 100)}%`
          : null,
      sopLabel: /\bSOP:\s*pass\b/i.test(event.message)
        ? "SOP pass"
        : /\bSOP:\s*needs_review\b/i.test(event.message)
          ? "SOP review"
          : /\bSOP:\s*fail\b/i.test(event.message)
            ? "SOP fail"
            : null,
    }));
}

export function RecentActivity({ events }: { events?: ProductionActivityEvent[] }) {
  const t = useT();
  const rows = formatActivityRows(events);

  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("Daily100 activity")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Live source, script, render, upload, and skip events from the current Daily100 run.")}
          </p>
        </div>
        <Activity className="h-4 w-4 text-blue-400" />
      </div>

      {rows.length === 0 ? (
        <div className="mt-4 rounded-lg bg-background p-4 text-sm text-muted-foreground">
          {t("No Daily100 events yet. Remix worker activity is shown in Command Center and Create.")}
        </div>
      ) : (
        <div className="mt-4 max-h-96 overflow-y-auto rounded-lg bg-background">
          {rows.map((row) => (
            <div
              key={row.key}
              className="grid gap-3 border-b border-border/60 p-3 last:border-b-0 sm:grid-cols-[88px_96px_1fr_auto]"
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Clock3 className="h-3.5 w-3.5" />
                {row.timeLabel}
              </div>
              <div className="text-xs font-semibold uppercase tracking-wide text-blue-300">
                {t(row.stage)}
              </div>
              <div className="min-w-0">
                <div className="break-words text-sm leading-5 text-foreground">{t(row.message)}</div>
                {row.detail && (
                  <div className="mt-1 text-xs text-muted-foreground">{row.detail}</div>
                )}
              </div>
              <div className="flex items-center justify-end gap-2">
                {row.sopLabel && (
                  <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-semibold text-amber-100">
                    {t(row.sopLabel)}
                  </span>
                )}
                {row.progressLabel && (
                  <div className="text-xs font-semibold text-muted-foreground">{row.progressLabel}</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
