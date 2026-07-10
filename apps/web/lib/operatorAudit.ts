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
  requestId?: string;
  sourceIp?: string;
};

const AUDIT_PATH = path.join(GENERATED_HISTORY_DIR, "operator-audit.ndjson");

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
    return rows.slice(-Math.max(1, Math.min(500, limit))).flatMap((row) => {
      try {
        return [JSON.parse(row) as OperatorAuditEvent];
      } catch {
        return [];
      }
    }).reverse();
  } catch {
    return [];
  }
}
