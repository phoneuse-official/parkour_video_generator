import {
  WORKER_PROXY_TOKEN_HEADER,
  requireWorkerProxyAuthForLocalFallback,
} from "@/lib/workerProxyAccess";
import {
  completedOperatorAudit,
  postRemoteOperatorAudit,
} from "@/lib/operatorAuditRemote";

const PRODUCTION_WORKER_BASE_URL = (
  process.env.PRODUCTION_WORKER_BASE_URL ||
  ""
).trim();

export function productionWorkerBaseUrl(): string | null {
  if (!PRODUCTION_WORKER_BASE_URL) {
    return null;
  }
  try {
    const url = new URL(PRODUCTION_WORKER_BASE_URL);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function copyRequestHeaders(headers: Headers): Headers {
  const next = new Headers(headers);
  next.delete("host");
  next.delete("connection");
  next.delete("content-length");
  next.delete("accept-encoding");
  next.delete(WORKER_PROXY_TOKEN_HEADER);
  // Authenticate the hop to the production worker exactly like the
  // /api/worker/[...path] proxy does — without this, the render/production
  // routes reached the VPS with no shared-secret at all.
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

export async function proxyToProductionWorker(
  req: Request,
  pathname: string,
): Promise<Response | null> {
  const baseUrl = productionWorkerBaseUrl();
  if (!baseUrl) {
    return null;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    const audit = completedOperatorAudit(req, denied.status);
    if (audit) await postRemoteOperatorAudit(audit, 2_000);
    return denied;
  }

  const sourceUrl = new URL(req.url);
  const targetUrl = new URL(pathname, `${baseUrl}/`);
  targetUrl.search = sourceUrl.search;

  const method = req.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : req.body;
  let response: Response;
  try {
    response = await fetch(targetUrl, {
      method,
      headers: copyRequestHeaders(req.headers),
      body,
      cache: "no-store",
      duplex: body ? "half" : undefined,
      redirect: "manual",
      signal: req.signal,
    } as RequestInit & { duplex?: "half" });
  } catch (error) {
    const audit = completedOperatorAudit(req, 502);
    if (audit) await postRemoteOperatorAudit(audit, 2_000);
    return new Response(JSON.stringify({
      error: "Production worker proxy request failed.",
      detail: error instanceof Error ? error.message : String(error),
    }), {
      status: 502,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const audit = completedOperatorAudit(req, response.status);
  if (audit) await postRemoteOperatorAudit(audit, 2_000);

  return new Response(method === "HEAD" ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: copyResponseHeaders(response.headers),
  });
}
