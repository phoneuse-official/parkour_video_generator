export const WORKER_PROXY_HEADER = "X-ParkourForge-Worker-Proxy";
export const WORKER_PROXY_HEADER_VALUE = "1";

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

function sameOrigin(origin: string, allowedOrigins: string[]): boolean {
  try {
    return allowedOrigins.includes(new URL(origin).origin);
  } catch {
    return false;
  }
}

export function workerProxyAccessDecision(
  input: WorkerProxyAccessInput,
): WorkerProxyAccessDecision {
  const requestUrl = new URL(input.url);
  const host = getHeader(input.headers, "host") || requestUrl.host;
  if (!isLoopbackHostname(host)) {
    return {
      allowed: false,
      reason: "Worker proxy is only available from a local host.",
    };
  }

  const origin = getHeader(input.headers, "origin");
  const hostOrigin = `${requestUrl.protocol}//${host}`;
  if (origin && !sameOrigin(origin, [requestUrl.origin, hostOrigin])) {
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
