import { NextFetchEvent, NextRequest, NextResponse } from "next/server";

import {
  OPERATOR_EMAIL_HEADER,
  OPERATOR_NAME_HEADER,
  OPERATOR_SESSION_COOKIE,
  isLocalAuthBypassAllowed,
  operatorAuthConfig,
  verifyOperatorSession,
} from "./lib/operatorAuth";
import { workerProxyAccessDecision } from "./lib/workerProxyAccess";
import { WORKER_PROXY_TOKEN_HEADER } from "./lib/workerProxyAccess";
import { verifySignedDownload } from "./lib/signedDownload";

const PUBLIC_PATHS = ["/login", "/api/auth/login", "/api/auth/logout", "/api/auth/session"];
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.includes(pathname) || pathname.startsWith("/_next/") || pathname === "/favicon.svg";
}

function hasWorkerToken(request: NextRequest): boolean {
  const expected = process.env.WORKER_PROXY_TOKEN?.trim();
  return Boolean(expected && request.headers.get(WORKER_PROXY_TOKEN_HEADER) === expected);
}

function sameOriginWrite(request: NextRequest): boolean {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) return true;
  const origin = request.headers.get("origin");
  if (!origin) return request.headers.get("sec-fetch-site") !== "cross-site";
  try {
    return new URL(origin).origin === request.nextUrl.origin;
  } catch {
    return false;
  }
}

async function writeRemoteAudit(request: NextRequest, event: NextFetchEvent, operator: string) {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) return;
  const base = process.env.PRODUCTION_WORKER_BASE_URL?.trim().replace(/\/+$/, "");
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (!base || !token) return;
  const payload = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    operator,
    method: request.method,
    path: `${request.nextUrl.pathname}${request.nextUrl.search}`,
    requestId: request.headers.get("x-vercel-id") || undefined,
    sourceIp: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined,
  };
  event.waitUntil(fetch(`${base}/api/internal/operator-audit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [WORKER_PROXY_TOKEN_HEADER]: token,
    },
    body: JSON.stringify(payload),
  }).catch(() => undefined));
}

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  const pathname = request.nextUrl.pathname;
  const internalWorker = hasWorkerToken(request);
  const localBypass = isLocalAuthBypassAllowed(request.nextUrl.hostname);

  if (
    pathname.startsWith("/api/library/file/") &&
    await verifySignedDownload(
      pathname,
      request.nextUrl.searchParams.get("expires"),
      request.nextUrl.searchParams.get("sig"),
    )
  ) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/worker/")) {
    const decision = workerProxyAccessDecision({
      method: request.method,
      url: request.url,
      headers: request.headers,
    });
    if (!decision.allowed) {
      return NextResponse.json({ error: decision.reason }, { status: 403 });
    }
  }

  if (isPublicPath(pathname) || internalWorker || localBypass) {
    return NextResponse.next();
  }

  const config = operatorAuthConfig();
  if (!config.configured) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Operator authentication is unavailable.", detail: config.reason }, { status: 503 });
    }
    const target = new URL("/login", request.url);
    target.searchParams.set("error", "auth-not-configured");
    return NextResponse.redirect(target);
  }

  const session = await verifyOperatorSession(request.cookies.get(OPERATOR_SESSION_COOKIE)?.value);
  if (!session) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Operator sign-in required." }, { status: 401 });
    }
    const target = new URL("/login", request.url);
    target.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(target);
  }
  if (!sameOriginWrite(request)) {
    return NextResponse.json({ error: "Cross-origin write request blocked." }, { status: 403 });
  }

  await writeRemoteAudit(request, event, session.email);
  const headers = new Headers(request.headers);
  headers.set(OPERATOR_EMAIL_HEADER, session.email);
  headers.set(OPERATOR_NAME_HEADER, session.name);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|woff2?)$).*)"],
};
