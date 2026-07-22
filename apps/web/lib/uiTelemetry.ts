"use client";

type UiEventName =
  | "page_view"
  | "control_clicked"
  | "step_completed"
  | "preview_opened"
  | "download_started"
  | "download_completed"
  | "download_failed";

type UiEventDetails = {
  control?: string;
  entityType?: string;
  entityId?: string;
  count?: number;
  result?: string;
};

const SESSION_KEY = "parkourforge.ui-session";

function sessionId(): string {
  try {
    const existing = window.sessionStorage.getItem(SESSION_KEY);
    if (existing) return existing;
    const created = crypto.randomUUID();
    window.sessionStorage.setItem(SESSION_KEY, created);
    return created;
  } catch {
    return "unavailable";
  }
}

export function trackUiEvent(event: UiEventName, details: UiEventDetails = {}): void {
  if (typeof window === "undefined") return;
  const body = JSON.stringify({
    event,
    timestamp: new Date().toISOString(),
    sessionId: sessionId(),
    route: window.location.pathname,
    ...details,
  });
  if (navigator.sendBeacon) {
    navigator.sendBeacon("/api/telemetry/ui", new Blob([body], { type: "application/json" }));
    return;
  }
  void fetch("/api/telemetry/ui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => undefined);
}
