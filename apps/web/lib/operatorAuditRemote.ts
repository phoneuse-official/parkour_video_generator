import { after } from "next/server";

import { OPERATOR_EMAIL_HEADER } from "@/lib/operatorAuth";
import { WORKER_PROXY_TOKEN_HEADER } from "@/lib/workerProxyAccess";

export const OPERATOR_AUDIT_ID_HEADER = "X-ParkourForge-Audit-Id";
export const OPERATOR_AUDIT_STARTED_HEADER = "X-ParkourForge-Audit-Started-At";

export type RemoteOperatorAuditEvent = {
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

type OperatorAuditCompletionOptions = {
  /**
   * Public handlers such as login/logout do not receive proxy-injected audit
   * headers. Give them a trusted operator label and create one self-contained
   * completion event. A callback lets login promote "unauthenticated" to the
   * verified operator only after credential validation succeeds.
   */
  standaloneOperator?: string | (() => string);
};

function auditBaseUrl(): string | null {
  const value = process.env.PRODUCTION_WORKER_BASE_URL?.trim().replace(/\/+$/, "");
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

export function beginOperatorAudit(request: Request, operator: string): RemoteOperatorAuditEvent {
  const url = new URL(request.url);
  return {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    operator,
    method: request.method.toUpperCase(),
    path: `${url.pathname}${url.search}`,
    requestId: request.headers.get("x-vercel-id") || undefined,
    sourceIp: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined,
  };
}

export function completedOperatorAudit(
  request: Request,
  status: number,
): RemoteOperatorAuditEvent | null {
  const id = request.headers.get(OPERATOR_AUDIT_ID_HEADER)?.trim();
  const at = request.headers.get(OPERATOR_AUDIT_STARTED_HEADER)?.trim();
  const operator = request.headers.get(OPERATOR_EMAIL_HEADER)?.trim();
  if (!id || !at || !operator) return null;
  const completedAt = new Date().toISOString();
  const startedMs = Date.parse(at);
  const durationMs = Number.isFinite(startedMs)
    ? Math.max(0, Date.parse(completedAt) - startedMs)
    : undefined;
  const url = new URL(request.url);
  return {
    id,
    at,
    completedAt,
    durationMs,
    operator,
    method: request.method.toUpperCase(),
    path: `${url.pathname}${url.search}`,
    status,
    requestId: request.headers.get("x-vercel-id") || undefined,
  };
}

export function completedStandaloneOperatorAudit(
  started: RemoteOperatorAuditEvent,
  status: number,
  operator = started.operator,
): RemoteOperatorAuditEvent {
  const completedAt = new Date().toISOString();
  const startedMs = Date.parse(started.at);
  return {
    ...started,
    operator,
    status,
    completedAt,
    durationMs: Number.isFinite(startedMs)
      ? Math.max(0, Date.parse(completedAt) - startedMs)
      : undefined,
  };
}

export async function postRemoteOperatorAudit(
  event: RemoteOperatorAuditEvent,
  timeoutMs = 3_000,
): Promise<boolean> {
  const base = auditBaseUrl();
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (!base || !token) return false;
  try {
    const response = await fetch(`${base}/api/internal/operator-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [WORKER_PROXY_TOKEN_HEADER]: token,
      },
      body: JSON.stringify(event),
      cache: "no-store",
      signal: AbortSignal.timeout(Math.max(250, Math.min(10_000, timeoutMs))),
    });
    return response.ok;
  } catch {
    return false;
  }
}
function queueRemoteOperatorAudit(event: RemoteOperatorAuditEvent): void {
  const task = async () => {
    await postRemoteOperatorAudit(event, 2_000);
  };
  try {
    // Route Handlers do not expose NextFetchEvent.waitUntil. `after` keeps the
    // invocation alive without adding the audit network hop to user latency.
    after(task);
  } catch {
    // Direct handler invocation in unit tests has no Next.js request scope.
    // Production Route Handlers always take the `after` path.
    void task();
  }
}

/**
 * Record a Route Handler's real final status using the audit id injected by
 * proxy.ts. Public auth routes opt into a standalone event instead. Unexpected
 * handler exceptions are recorded as the 500 response Next.js will emit.
 */
export async function withOperatorAuditCompletion<T extends Response>(
  request: Request,
  handler: () => T | Promise<T>,
  options: OperatorAuditCompletionOptions = {},
): Promise<T> {
  const standaloneOperator = options.standaloneOperator;
  const standaloneStarted = standaloneOperator === undefined
    ? null
    : beginOperatorAudit(
        request,
        typeof standaloneOperator === "function" ? standaloneOperator() : standaloneOperator,
      );

  const complete = (status: number) => {
    const event = standaloneStarted
      ? completedStandaloneOperatorAudit(
          standaloneStarted,
          status,
          typeof standaloneOperator === "function" ? standaloneOperator() : standaloneOperator,
        )
      : completedOperatorAudit(request, status);
    if (event) queueRemoteOperatorAudit(event);
  };

  try {
    const response = await handler();
    complete(response.status);
    return response;
  } catch (error) {
    complete(500);
    throw error;
  }
}
