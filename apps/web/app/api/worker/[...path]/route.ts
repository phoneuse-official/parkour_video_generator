import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  WORKER_PROXY_TOKEN_HEADER,
} from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type WorkerRouteContext = {
  params: Promise<{ path?: string[] }>;
};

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
  const next = new Headers(headers);
  next.delete("host");
  next.delete("connection");
  next.delete("content-length");
  next.delete("accept-encoding");
  next.delete("x-forwarded-for");
  next.delete("x-forwarded-host");
  next.delete("x-forwarded-port");
  next.delete("x-forwarded-proto");
  next.delete("x-real-ip");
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

async function proxyWorkerRequest(req: Request, context: WorkerRouteContext): Promise<Response> {
  const { baseUrl, apiPrefix } = workerTargetBase();
  const params = await context.params;
  const path = (params.path ?? []).map((part) => encodeURIComponent(part)).join("/");
  const sourceUrl = new URL(req.url);
  const targetUrl = new URL(`${apiPrefix}/${path}`, `${baseUrl}/`);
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

  return new Response(method === "HEAD" ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: copyResponseHeaders(response.headers),
  });
}

export function GET(req: Request, context: WorkerRouteContext) {
  return proxyWorkerRequest(req, context);
}

export function HEAD(req: Request, context: WorkerRouteContext) {
  return proxyWorkerRequest(req, context);
}

export function POST(req: Request, context: WorkerRouteContext) {
  return proxyWorkerRequest(req, context);
}

export function PUT(req: Request, context: WorkerRouteContext) {
  return proxyWorkerRequest(req, context);
}

export function PATCH(req: Request, context: WorkerRouteContext) {
  return proxyWorkerRequest(req, context);
}

export function DELETE(req: Request, context: WorkerRouteContext) {
  return proxyWorkerRequest(req, context);
}
