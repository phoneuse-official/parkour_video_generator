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

function sameOrigin(origin: string, allowedOrigins: string[]): boolean {
  try {
    return allowedOrigins.includes(new URL(origin).origin);
  } catch {
    return false;
  }
}

function hasValidWorkerProxyToken(headers: HeaderLookup): boolean {
  const expected = process.env.WORKER_PROXY_TOKEN?.trim();
  if (!expected) {
    return false;
  }
  return getHeader(headers, WORKER_PROXY_TOKEN_HEADER) === expected;
}

function hasRemoteWorkerProxy(): boolean {
  return Boolean(process.env.PRODUCTION_WORKER_BASE_URL?.trim());
}

/** Finished-video download endpoints serve artifacts that are already
 * operator-visible in the UI. Browser links may point at the render host
 * directly because multi-video bundles are too big for the Vercel proxy. */
const PUBLIC_DOWNLOAD_PATH =
  /^\/api\/(?:worker\/jobs\/(?:[^/]+\/download|download-bundle)|clients\/[a-z0-9_-]+\/renders\/download)$/;

export function workerProxyAccessDecision(
  input: WorkerProxyAccessInput,
): WorkerProxyAccessDecision {
  const requestUrl = new URL(input.url);
  const readMethod = input.method.toUpperCase();
  if ((readMethod === "GET" || readMethod === "HEAD") && PUBLIC_DOWNLOAD_PATH.test(requestUrl.pathname)) {
    return { allowed: true };
  }
  const host = getHeader(input.headers, "host") || requestUrl.host;
  const isLoopbackRequest = isLoopbackHostname(host);
  const isTrustedRemoteProxy = hasValidWorkerProxyToken(input.headers);
  if (!isLoopbackRequest && !isTrustedRemoteProxy && !hasRemoteWorkerProxy()) {
    return {
      allowed: false,
      reason: "Worker proxy is only available from a local host.",
    };
  }

  const origin = getHeader(input.headers, "origin");
  const hostOrigin = `${requestUrl.protocol}//${host}`;
  if (origin && isLoopbackRequest && !sameOrigin(origin, [requestUrl.origin, hostOrigin])) {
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

/** Receiver-side gate for the heavy routes (render / render-file / daily100 /
 * workers) when this instance IS the production worker (VPS): a non-loopback
 * caller must present the shared proxy token. Opt-in by env so nothing breaks
 * before both sides are configured:
 *   - PRODUCTION_WORKER_BASE_URL set (Vercel/proxy origin) → never gate here;
 *     the request is forwarded instead, and browsers hitting the Vercel
 *     origin never carry the token.
 *   - WORKER_PROXY_TOKEN unset on the receiver → legacy/unlocked mode (a VPS
 *     without the env keeps working; local dev unaffected).
 *   - Token set on the receiver → non-loopback requests without it get 403.
 * Returns a Response to short-circuit with, or null to continue. */
export function requireWorkerProxyAuthForLocalFallback(req: Request): Response | null {
  if (hasRemoteWorkerProxy()) {
    return null;
  }
  const expected = process.env.WORKER_PROXY_TOKEN?.trim();
  if (!expected) {
    return null;
  }
  const requestUrl = new URL(req.url);
  const host = req.headers.get("host") || requestUrl.host;
  if (isLoopbackHostname(host)) {
    return null;
  }
  if (req.headers.get(WORKER_PROXY_TOKEN_HEADER) === expected) {
    return null;
  }
  return new Response(
    JSON.stringify({ error: "Production worker requires a valid proxy token." }),
    { status: 403, headers: { "Content-Type": "application/json" } },
  );
}
