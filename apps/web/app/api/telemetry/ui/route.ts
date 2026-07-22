import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

import { NextResponse } from "next/server";

import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";

export const runtime = "nodejs";

const ALLOWED_EVENTS = new Set([
  "page_view",
  "control_clicked",
  "step_completed",
  "preview_opened",
  "download_started",
  "download_completed",
  "download_failed",
]);
const UI_EVENTS_PATH = path.join(GENERATED_HISTORY_DIR, "ui-events.ndjson");
let appendQueue = Promise.resolve();

function shortString(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().slice(0, max);
  return normalized || undefined;
}

async function post(request: Request) {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 16_384) {
    return NextResponse.json({ error: "Telemetry event is too large." }, { status: 413 });
  }
  const input = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!input || typeof input.event !== "string" || !ALLOWED_EVENTS.has(input.event)) {
    return NextResponse.json({ error: "Invalid telemetry event." }, { status: 400 });
  }
  const row = {
    event: input.event,
    receivedAt: new Date().toISOString(),
    timestamp: shortString(input.timestamp, 40),
    sessionId: shortString(input.sessionId, 80),
    route: shortString(input.route, 160),
    control: shortString(input.control, 120),
    entityType: shortString(input.entityType, 80),
    entityId: shortString(input.entityId, 160),
    count: typeof input.count === "number" && Number.isFinite(input.count) ? Math.max(0, Math.round(input.count)) : undefined,
    result: shortString(input.result, 80),
  };
  appendQueue = appendQueue
    .catch(() => undefined)
    .then(async () => {
      await mkdir(GENERATED_HISTORY_DIR, { recursive: true });
      await appendFile(UI_EVENTS_PATH, `${JSON.stringify(row)}\n`, "utf8");
    });
  await appendQueue;
  return NextResponse.json({ ok: true }, { status: 202 });
}

export const POST = auditedOperatorRoute(post);
