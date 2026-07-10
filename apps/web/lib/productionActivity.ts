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
  if (Number.isNaN(date.getTime())) return "--:--:--";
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
        event.candidateId ?? "",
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
