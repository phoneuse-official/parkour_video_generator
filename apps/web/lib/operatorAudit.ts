import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import { GENERATED_HISTORY_DIR } from "@/lib/generatedPaths";

export type OperatorAuditEvent = {
  id: string;
  at: string;
  operator: string;
  method: string;
  path: string;
  status?: number;
  completedAt?: string;
  durationMs?: number;
  requestId?: string;
  sourceIp?: string;
};

const AUDIT_PATH = path.join(GENERATED_HISTORY_DIR, "operator-audit.ndjson");

export function mergeOperatorAuditEvents(
  events: OperatorAuditEvent[],
  limit = 100,
): OperatorAuditEvent[] {
  const merged = new Map<string, OperatorAuditEvent>();
  for (const event of events) {
    const previous = merged.get(event.id);
    merged.set(event.id, previous
      ? { ...previous, ...event, at: previous.at || event.at }
      : event);
  }
  return [...merged.values()]
    .sort((left, right) => (right.completedAt || right.at).localeCompare(left.completedAt || left.at))
    .slice(0, Math.max(1, Math.min(500, limit)));
}

function clean(value: unknown, max = 300): string {
  return typeof value === "string" ? value.replace(/[\r\n\0]/g, " ").slice(0, max) : "";
}

export async function appendOperatorAudit(input: Partial<OperatorAuditEvent>): Promise<OperatorAuditEvent> {
  const event: OperatorAuditEvent = {
    id: clean(input.id, 80) || crypto.randomUUID(),
    at: clean(input.at, 40) || new Date().toISOString(),
    operator: clean(input.operator, 160) || "unknown",
    method: clean(input.method, 12).toUpperCase() || "UNKNOWN",
    path: clean(input.path, 500) || "/",
    status: typeof input.status === "number" ? input.status : undefined,
    completedAt: clean(input.completedAt, 40) || undefined,
    durationMs: typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
      ? Math.max(0, Math.round(input.durationMs))
      : undefined,
    requestId: clean(input.requestId, 120) || undefined,
    sourceIp: clean(input.sourceIp, 120) || undefined,
  };
  await mkdir(path.dirname(AUDIT_PATH), { recursive: true });
  await appendFile(AUDIT_PATH, `${JSON.stringify(event)}\n`, { encoding: "utf8", mode: 0o600 });
  return event;
}

export async function readOperatorAudit(limit = 100): Promise<OperatorAuditEvent[]> {
  try {
    const rows = (await readFile(AUDIT_PATH, "utf8")).trim().split("\n").filter(Boolean);
    const parsed = rows.slice(-5_000).flatMap((row) => {
      try {
        return [JSON.parse(row) as OperatorAuditEvent];
      } catch {
        return [];
      }
    });
    // Start and completion are appended with the same id. Merge them so the
    // operator sees one durable event carrying the handler's final status.
    return mergeOperatorAuditEvents(parsed, limit);
  } catch {
    return [];
  }
}
