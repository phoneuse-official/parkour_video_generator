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

const UNSIGNED_WORKER_ARTIFACT_PATH =
  /^\/api\/worker\/jobs\/(?:download-bundle|[^/]+\/(?:download|artifacts\/.+))\/?$/;
const WORKER_JOBS_NAMESPACE = /^\/api\/worker\/jobs(?:\/|$)/;
const MAX_PATH_DECODE_ROUNDS = 8;

function decodeWorkerPathOnce(pathname: string): { decoded: string; malformed: boolean } {
  try {
    return { decoded: decodeURIComponent(pathname), malformed: false };
  } catch {
    // decodeURIComponent is deliberately all-or-nothing. Decode any valid
    // ASCII escapes as well so an invalid escape cannot hide an encoded jobs
    // namespace from the fail-closed check below.
    const decoded = pathname.replace(/%([0-9a-f]{2})/gi, (match, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      return codePoint <= 0x7f ? String.fromCharCode(codePoint) : match;
    });
    return { decoded, malformed: true };
  }
}

/** Browser-facing Worker downloads and work-directory artifacts must use the
 * short-lived signed Library routes. Only an already authenticated internal
 * service hop may call these legacy Worker endpoints directly. Check every
 * plausible decoding layer because different HTTP tiers may normalize an
 * encoded path a different number of times. Malformed or over-encoded paths
 * inside the jobs namespace fail closed. */
export function isUnsignedWorkerDownloadPath(pathname: string): boolean {
  const candidates: string[] = [];
  let current = pathname;
  let malformed = false;
  let decodeLimitReached = false;

  for (let round = 0; round <= MAX_PATH_DECODE_ROUNDS; round += 1) {
    if (!candidates.includes(current)) candidates.push(current);
    if (!current.includes("%")) break;
    if (round === MAX_PATH_DECODE_ROUNDS) {
      decodeLimitReached = true;
      break;
    }
    const result = decodeWorkerPathOnce(current);
    malformed ||= result.malformed;
    if (result.decoded === current) break;
    current = result.decoded;
  }

  if (candidates.some((candidate) => UNSIGNED_WORKER_ARTIFACT_PATH.test(candidate))) {
    return true;
  }

  return (
    candidates.some((candidate) => WORKER_JOBS_NAMESPACE.test(candidate)) &&
    (malformed || decodeLimitReached)
  );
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
