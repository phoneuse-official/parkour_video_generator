import {
  isLocalAuthBypassAllowed,
  isProductionRuntime,
  isSameOriginWriteAllowed,
} from "@/lib/operatorAuth";

export const WORKER_PROXY_HEADER = "X-ParkourForge-Worker-Proxy";
export const WORKER_PROXY_HEADER_VALUE = "1";
export const WORKER_PROXY_TOKEN_HEADER = "X-ParkourForge-Worker-Proxy-Token";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type HeaderLookup =
  | Headers
  | Record<string, string | undefined | null>;

export type WorkerProxyAccessInput = {
  method: string;
  url: string;
  headers: HeaderLookup;
};

export type WorkerProxyAccessDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

function getHeader(headers: HeaderLookup, name: string): string {
  if (headers instanceof Headers) {
    return headers.get(name) ?? "";
  }
  const lowerName = name.toLowerCase();
  return (
    headers[name] ??
    headers[lowerName] ??
    headers[name.toUpperCase()] ??
    ""
  ).toString();
}

function normalizedHostname(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  try {
    return new URL(`http://${trimmed}`).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return trimmed.replace(/^\[|\]$/g, "").split(":")[0]?.toLowerCase() ?? "";
  }
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = normalizedHostname(hostname);
  if (normalized === "localhost" || normalized === "::1" || normalized === "0.0.0.0") {
    return true;
  }
  const parts = normalized.split(".");
  return (
    parts.length === 4 &&
    parts[0] === "127" &&
    parts.every((part) => {
      const parsed = Number(part);
      return Number.isInteger(parsed) && parsed >= 0 && parsed <= 255;
    })
  );
}

export function hasValidWorkerProxyToken(headers: HeaderLookup): boolean {
  const expected = process.env.WORKER_PROXY_TOKEN?.trim();
  if (!expected) {
    return false;
  }
  const actual = getHeader(headers, WORKER_PROXY_TOKEN_HEADER);
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

export function workerProxyAccessDecision(
  input: WorkerProxyAccessInput,
): WorkerProxyAccessDecision {
  if (hasValidWorkerProxyToken(input.headers)) {
    return { allowed: true };
  }
  if (!isSameOriginWriteAllowed({
    method: input.method,
    url: input.url,
    headers: input.headers instanceof Headers
      ? input.headers
      : new Headers(Object.entries(input.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
  })) {
    return {
      allowed: false,
      reason: "Cross-origin worker proxy requests are blocked.",
    };
  }

  const method = input.method.toUpperCase();
  if (
    MUTATING_METHODS.has(method) &&
    getHeader(input.headers, WORKER_PROXY_HEADER) !== WORKER_PROXY_HEADER_VALUE
  ) {
    return {
      allowed: false,
      reason: "Worker proxy write requests require the local proxy header.",
    };
  }

  return { allowed: true };
}

export function workerProxyHeaders(headers?: HeadersInit): Headers {
  const next = new Headers(headers);
  next.set(WORKER_PROXY_HEADER, WORKER_PROXY_HEADER_VALUE);
  return next;
}

/** Headers for trusted server/CLI hops. Browser code must use
 * workerProxyHeaders() and must never receive the shared token. */
export function internalWorkerProxyHeaders(headers?: HeadersInit): Headers {
  const next = workerProxyHeaders(headers);
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) next.set(WORKER_PROXY_TOKEN_HEADER, token);
  return next;
}

/** Route-handler defense in depth for both Vercel and VPS. The Next proxy
 * injects the shared token only after a valid operator session or internal
 * hop. Production never treats loopback/Host as authentication. */
export function requireWorkerProxyAuthForLocalFallback(req: Request): Response | null {
  const expected = process.env.WORKER_PROXY_TOKEN?.trim();
  const requestUrl = new URL(req.url);
  if (
    !isProductionRuntime() &&
    isLocalAuthBypassAllowed(requestUrl.hostname)
  ) {
    return null;
  }
  if (expected && hasValidWorkerProxyToken(req.headers)) {
    return null;
  }
  if (!expected) {
    return new Response(
      JSON.stringify({ error: "Production worker proxy token is not configured." }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response(
    JSON.stringify({ error: "Production worker requires a valid proxy token." }),
    { status: 403, headers: { "Content-Type": "application/json" } },
  );
}
