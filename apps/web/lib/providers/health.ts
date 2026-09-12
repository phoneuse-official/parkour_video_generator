import { resolveOpenAIBaseUrl } from "@/lib/_node/openaiConfig";
import { hasProviderConfig, providerConfigs, type ProviderConfig } from "@/lib/providers/config";

export type ProviderHealthStatus = "healthy" | "configured" | "degraded" | "exhausted" | "missing" | "optional";

export type ProviderHealthRow = {
  name: string;
  configured: boolean;
  required: boolean;
  status: ProviderHealthStatus;
  checkedAt: string;
  detail: string;
  account?: string;
  plan?: string;
};

let cache: { expiresAt: number; rows: ProviderHealthRow[] } | null = null;
const CACHE_MS = 5 * 60 * 1000;

export function providerPlanLabel(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim() || undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  for (const key of ["name", "displayName", "planName", "id", "title"]) {
    const label = providerPlanLabel(row[key]);
    if (label) return label;
  }
  return undefined;
}

function classifyHttp(name: string, status: number, body: string): Pick<ProviderHealthRow, "status" | "detail"> {
  const compact = body.replace(/\s+/g, " ").slice(0, 180);
  if (/\binvalid tokens?\b/i.test(compact)) {
    return { status: "degraded", detail: `${name} rejected the configured credential or placed it in a temporary credential cooldown (HTTP ${status}).` };
  }
  if (status === 402 || /quota|credit|billing|usage limit/i.test(compact)) {
    return { status: "exhausted", detail: `${name} quota or billing limit reached (HTTP ${status}).` };
  }
  if (status === 429) {
    return { status: "degraded", detail: `${name} is rate-limited or saturated (HTTP 429).` };
  }
  if (status === 401 || status === 403) {
    return { status: "degraded", detail: `${name} rejected the configured credential (HTTP ${status}).` };
  }
  return { status: "degraded", detail: `${name} health probe returned HTTP ${status}${compact ? `: ${compact}` : ""}.` };
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 6_000): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timeout);
  }
}

async function probeApify(config: ProviderConfig): Promise<ProviderHealthRow> {
  const checkedAt = new Date().toISOString();
  const token = process.env.APIFY_API_TOKEN || process.env.APIFY_TOKEN || "";
  const response = await fetchWithTimeout("https://api.apify.com/v2/users/me", {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = await response.text();
  if (!response.ok) return { name: config.name, configured: true, required: true, checkedAt, ...classifyHttp(config.name, response.status, body) };
  const payload = JSON.parse(body) as { data?: Record<string, unknown> };
  const data = payload.data ?? {};
  const account = String(data.username ?? data.email ?? "").trim() || undefined;
  const plan =
    providerPlanLabel(data.planName) ??
    providerPlanLabel(data.plan) ??
    providerPlanLabel(data.subscriptionPlan);
  return {
    name: config.name,
    configured: true,
    required: true,
    status: "healthy",
    checkedAt,
    detail: plan ? `API reachable · ${plan}` : "API reachable and token accepted.",
    account,
    plan,
  };
}

async function probeOpenAI(config: ProviderConfig): Promise<ProviderHealthRow> {
  const checkedAt = new Date().toISOString();
  const key = process.env.OPENAI_API_KEY || process.env.VECTORENGINE_API_KEY || "";
  const baseUrl = resolveOpenAIBaseUrl(process.env).replace(/\/+$/, "");
  const model = process.env.PUBLISHING_ASSETS_TEXT_MODEL ||
    process.env.OPENAI_SCRIPT_MODEL ||
    process.env.OPENAI_STRUCTURED_MODEL ||
    "gpt-4.1-mini";
  const response = await fetchWithTimeout(`${baseUrl}/responses`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      input: "Reply with exactly OK.",
      max_output_tokens: 32,
    }),
  });
  const body = await response.text();
  if (!response.ok) return { name: config.name, configured: true, required: true, checkedAt, ...classifyHttp(config.name, response.status, body) };
  return {
    name: config.name,
    configured: true,
    required: true,
    status: "healthy",
    checkedAt,
    detail: `Real generation succeeded with ${model} at ${new URL(baseUrl).host}.`,
  };
}

async function probeHeyToken(config: ProviderConfig): Promise<ProviderHealthRow> {
  const checkedAt = new Date().toISOString();
  const key = process.env.HEYTOKEN_API_KEY || "";
  const baseUrl = (process.env.HEYTOKEN_API_BASE || "https://api.vectorengine.ai/v1").replace(/\/+$/, "");
  const model = process.env.HEYTOKEN_HEALTH_MODEL || "gemini-3-flash-preview";
  const response = await fetchWithTimeout(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "Reply OK" }],
      max_tokens: 8,
      temperature: 0,
    }),
  });
  const body = await response.text();
  if (!response.ok) {
    return { name: config.name, configured: true, required: true, checkedAt, ...classifyHttp(config.name, response.status, body) };
  }
  return {
    name: config.name,
    configured: true,
    required: true,
    status: "healthy",
    checkedAt,
    detail: `Real generation succeeded with ${model} at ${new URL(baseUrl).host}.`,
  };
}

async function providerRow(config: ProviderConfig): Promise<ProviderHealthRow> {
  const checkedAt = new Date().toISOString();
  const configured = hasProviderConfig(config);
  const required = config.required === true;
  if (!configured) {
    return {
      name: config.name,
      configured: false,
      required,
      status: required ? "missing" : "optional",
      checkedAt,
      detail: required ? "Required credential is missing." : "Optional integration is not configured.",
    };
  }
  try {
    if (config.probe === "apify") return await probeApify(config);
    if (config.probe === "openai") return await probeOpenAI(config);
    if (config.probe === "heytoken") return await probeHeyToken(config);
    return {
      name: config.name,
      configured: true,
      required,
      status: "configured",
      checkedAt,
      detail: "Credential is present; no billable request was sent.",
    };
  } catch (error) {
    return {
      name: config.name,
      configured: true,
      required,
      status: "degraded",
      checkedAt,
      detail: `${config.name} probe failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function collectProviderHealth(force = false): Promise<ProviderHealthRow[]> {
  if (!force && cache && cache.expiresAt > Date.now()) return cache.rows;
  const rows = await Promise.all(providerConfigs.map(providerRow));
  cache = { expiresAt: Date.now() + CACHE_MS, rows };
  return rows;
}
