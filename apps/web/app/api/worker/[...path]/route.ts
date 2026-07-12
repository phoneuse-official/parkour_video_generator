import {
  OPERATOR_AUDIT_ID_HEADER,
  OPERATOR_AUDIT_STARTED_HEADER,
  auditedOperatorRoute,
} from "@/lib/operatorAuditRemote";
import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  WORKER_PROXY_TOKEN_HEADER,
  requireWorkerProxyAuthForLocalFallback,
} from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type WorkerRouteContext = {
  params: Promise<{ path?: string[] }>;
};

const HOP_BY_HOP_REQUEST_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
] as const;

const HTTP_TOKEN_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function normalizedBaseUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function workerTargetBase(): { baseUrl: string; apiPrefix: string } {
  const productionBase = normalizedBaseUrl(process.env.PRODUCTION_WORKER_BASE_URL);
  if (productionBase) {
    return { baseUrl: productionBase, apiPrefix: "/api/worker" };
  }

  return {
    baseUrl: normalizedBaseUrl(process.env.VIDEO_WORKER_BASE) ?? "http://localhost:8789",
    apiPrefix: "/api",
  };
}

function copyRequestHeaders(headers: Headers): Headers {
  const connectionHeaders = (headers.get("connection") ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => HTTP_TOKEN_PATTERN.test(name));
  const next = new Headers(headers);
  for (const name of [...HOP_BY_HOP_REQUEST_HEADERS, ...connectionHeaders]) {
    next.delete(name);
  }
  next.delete("host");
  next.delete("content-length");
  next.delete("accept-encoding");
  next.delete("x-forwarded-for");
  next.delete("x-forwarded-host");
  next.delete("x-forwarded-port");
  next.delete("x-forwarded-proto");
  next.delete("x-real-ip");
  next.delete(WORKER_PROXY_TOKEN_HEADER);
  // This Vercel/VPS proxy handler is wrapped on both tiers. The ingress tier
  // records the final status; stripping its id prevents a duplicate append on
  // the receiving tier while preserving direct-VPS browser auditing.
  next.delete(OPERATOR_AUDIT_ID_HEADER);
  next.delete(OPERATOR_AUDIT_STARTED_HEADER);
  next.set(WORKER_PROXY_HEADER, WORKER_PROXY_HEADER_VALUE);

  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) {
    next.set(WORKER_PROXY_TOKEN_HEADER, token);
  }

  return next;
}

function copyResponseHeaders(headers: Headers): Headers {
  const next = new Headers(headers);
  next.delete("content-encoding");
  next.delete("content-length");
  next.delete("transfer-encoding");
  return next;
}

function targetPath(path: string, pathParts: string[], apiPrefix: string): string {
  if (apiPrefix === "/api") {
    if (pathParts.length === 1 && pathParts[0] === "fix") return "/fix";
    if (pathParts[0] === "static") return `/static/${pathParts.slice(1).join("/")}`;
  }
  return `${apiPrefix}/${path}`;
}

function shouldRewriteWorkerUi(pathParts: string[]): boolean {
  return (
    pathParts[0] === "fix" ||
    pathParts[0] === "static" ||
    (pathParts[0] === "jobs" && pathParts.at(-1) === "fix-status")
  );
}

function rewriteWorkerUiPaths(value: string): string {
  return value
    .replace(/(["'`=])\/static\//g, "$1/api/worker/static/")
    .replace(/\/api\/jobs/g, "/api/worker/jobs")
    .replace(/\/api\/media-library/g, "/api/worker/media-library");
}

function addWorkerUiFetchGuard(value: string, pathParts: string[]): string {
  if (pathParts[0] !== "static" || !pathParts.at(-1)?.endsWith(".js") || value.includes("__parkourforgeWorkerFetchGuard")) {
    return value;
  }
  return `;(() => {
  if (window.__parkourforgeWorkerFetchGuard) return;
  window.__parkourforgeWorkerFetchGuard = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!target.startsWith("/api/worker/")) return originalFetch(input, init);
    const headers = new Headers(init.headers || {});
    headers.set("${WORKER_PROXY_HEADER}", "${WORKER_PROXY_HEADER_VALUE}");
    return originalFetch(input, { ...init, headers });
  };
})();
${value}`;
}

async function proxyWorkerRequest(req: Request, context: WorkerRouteContext): Promise<Response> {
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) return denied;

  const { baseUrl, apiPrefix } = workerTargetBase();
  const params = await context.params;
  const pathParts = params.path ?? [];
  const path = pathParts.map((part) => encodeURIComponent(part)).join("/");
  const sourceUrl = new URL(req.url);
  const targetUrl = new URL(targetPath(path, pathParts, apiPrefix), `${baseUrl}/`);
  targetUrl.search = sourceUrl.search;

  const method = req.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : req.body;
  const response = await fetch(targetUrl, {
    method,
    headers: copyRequestHeaders(req.headers),
    body,
    cache: "no-store",
    duplex: body ? "half" : undefined,
    redirect: "manual",
    signal: req.signal,
  } as RequestInit & { duplex?: "half" });

  const responseHeaders = copyResponseHeaders(response.headers);
  if (method !== "HEAD" && shouldRewriteWorkerUi(pathParts)) {
    const text = addWorkerUiFetchGuard(rewriteWorkerUiPaths(await response.text()), pathParts);
    responseHeaders.set("Content-Length", String(Buffer.byteLength(text)));
    return new Response(text, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  }

  return new Response(method === "HEAD" ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}

export function GET(req: Request, context: WorkerRouteContext) {
  return proxyWorkerRequest(req, context);
}

export function HEAD(req: Request, context: WorkerRouteContext) {
  return proxyWorkerRequest(req, context);
}

export const POST = auditedOperatorRoute(proxyWorkerRequest);
export const PUT = auditedOperatorRoute(proxyWorkerRequest);
export const PATCH = auditedOperatorRoute(proxyWorkerRequest);
export const DELETE = auditedOperatorRoute(proxyWorkerRequest);
