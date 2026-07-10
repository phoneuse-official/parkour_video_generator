import "server-only";

import { productionWorkerBaseUrl } from "@/lib/productionWorkerProxy";
import {
  collectProviderHealth,
  type ProviderHealthRow,
  type ProviderHealthStatus,
} from "@/lib/providers/health";
import { WORKER_PROXY_TOKEN_HEADER } from "@/lib/workerProxyAccess";

export type AuthoritativeProviderHealth = {
  rows: ProviderHealthRow[];
  source: "vps" | "local" | "unavailable";
};

const STATUSES = new Set<ProviderHealthStatus>([
  "healthy",
  "configured",
  "degraded",
  "exhausted",
  "missing",
  "optional",
]);

export function providerRowsFromOverview(value: unknown): ProviderHealthRow[] {
  if (!value || typeof value !== "object") return [];
  const payload = value as {
    health?: { providerKeys?: { providers?: unknown } };
  };
  const rows = payload.health?.providerKeys?.providers;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const candidate = row as Partial<ProviderHealthRow>;
    if (
      typeof candidate.name !== "string" ||
      typeof candidate.configured !== "boolean" ||
      typeof candidate.required !== "boolean" ||
      typeof candidate.status !== "string" ||
      !STATUSES.has(candidate.status as ProviderHealthStatus) ||
      typeof candidate.checkedAt !== "string" ||
      typeof candidate.detail !== "string"
    ) {
      return [];
    }
    return [{
      name: candidate.name,
      configured: candidate.configured,
      required: candidate.required,
      status: candidate.status as ProviderHealthStatus,
      checkedAt: candidate.checkedAt,
      detail: candidate.detail,
      account: typeof candidate.account === "string" ? candidate.account : undefined,
      plan: typeof candidate.plan === "string" ? candidate.plan : undefined,
    }];
  });
}

export async function collectAuthoritativeProviderHealth(): Promise<AuthoritativeProviderHealth> {
  const baseUrl = productionWorkerBaseUrl();
  if (!baseUrl) {
    return { rows: await collectProviderHealth(), source: "local" };
  }
  const headers = new Headers();
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) headers.set(WORKER_PROXY_TOKEN_HEADER, token);
  try {
    const response = await fetch(`${baseUrl}/api/command-center/overview`, {
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return { rows: [], source: "unavailable" };
    const rows = providerRowsFromOverview(await response.json());
    return rows.length > 0
      ? { rows, source: "vps" }
      : { rows: [], source: "unavailable" };
  } catch {
    return { rows: [], source: "unavailable" };
  }
}
