import { NextFetchEvent, NextRequest, NextResponse } from "next/server";

import {
  OPERATOR_EMAIL_HEADER,
  OPERATOR_NAME_HEADER,
  OPERATOR_SESSION_COOKIE,
  isLocalAuthBypassAllowed,
  isOperatorAuthDisabled,
  isProductionRuntime,
  isSameOriginWriteAllowed,
  openAccessOperatorIdentity,
  operatorAuthConfig,
  verifyOperatorSession,
} from "./lib/operatorAuth";
import {
  WORKER_PROXY_TOKEN_HEADER,
  hasValidWorkerProxyToken,
  isUnsignedWorkerDownloadPath,
  workerProxyAccessDecision,
} from "./lib/workerProxyAccess";
import {
  OPERATOR_AUDIT_ID_HEADER,
  OPERATOR_AUDIT_STARTED_HEADER,
  beginOperatorAudit,
  postRemoteOperatorAudit,
} from "./lib/operatorAuditRemote";
import { verifySignedDownload } from "./lib/signedDownload";

const PUBLIC_PATHS = ["/login", "/api/auth/login", "/api/auth/logout", "/api/auth/session"];
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function securityContentPolicy(): string {
  const scriptSources = ["'self'", "'unsafe-inline'"];
  if (!isProductionRuntime()) scriptSources.push("'unsafe-eval'");
  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' data: blob: https: http:",
    "font-src 'self' data:",
    "connect-src 'self' https: http://localhost:* http://127.0.0.1:* ws: wss:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function withSecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("Content-Security-Policy", securityContentPolicy());
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "same-origin");
  return response;
}

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.includes(pathname) || pathname.startsWith("/_next/") || pathname === "/favicon.svg";
}

function writeRemoteAudit(request: NextRequest, event: NextFetchEvent, operator: string) {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) return null;
  const payload = beginOperatorAudit(request, operator);
  event.waitUntil(postRemoteOperatorAudit(payload, 4_000));
  return payload;
}

function forwardAuthorizedRequest(
  request: NextRequest,
  event: NextFetchEvent,
  operator: { email: string; name: string },
): NextResponse {
  const audit = writeRemoteAudit(request, event, operator.email);
  const headers = new Headers(request.headers);
  // Never trust identity/token headers supplied by a browser. Rebuild them
  // after the signed session or explicit open-access mode has been accepted.
  headers.delete(OPERATOR_EMAIL_HEADER);
  headers.delete(OPERATOR_NAME_HEADER);
  headers.delete(WORKER_PROXY_TOKEN_HEADER);
  headers.delete(OPERATOR_AUDIT_ID_HEADER);
  headers.delete(OPERATOR_AUDIT_STARTED_HEADER);
  headers.set(OPERATOR_EMAIL_HEADER, operator.email);
  headers.set(OPERATOR_NAME_HEADER, operator.name);
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) headers.set(WORKER_PROXY_TOKEN_HEADER, token);
  if (audit) {
    headers.set(OPERATOR_AUDIT_ID_HEADER, audit.id);
    headers.set(OPERATOR_AUDIT_STARTED_HEADER, audit.at);
  }
  return withSecurityHeaders(NextResponse.next({ request: { headers } }));
}

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  const pathname = request.nextUrl.pathname;
  const internalWorker = hasValidWorkerProxyToken(request.headers);
  const localBypass = isLocalAuthBypassAllowed(request.nextUrl.hostname);
  const authDisabled = isOperatorAuthDisabled();

  if (
    pathname.startsWith("/api/library/file/") &&
    await verifySignedDownload(
      pathname,
      request.nextUrl.searchParams.get("expires"),
      request.nextUrl.searchParams.get("sig"),
    )
  ) {
    return withSecurityHeaders(NextResponse.next());
  }

  if (isUnsignedWorkerDownloadPath(pathname) && !internalWorker) {
    return withSecurityHeaders(NextResponse.json(
      { error: "Use a signed Library download link." },
      { status: 403 },
    ));
  }

  if (pathname.startsWith("/api/worker/")) {
    const decision = workerProxyAccessDecision({
      method: request.method,
      url: request.url,
      headers: request.headers,
    });
    if (!decision.allowed) {
      return withSecurityHeaders(NextResponse.json({ error: decision.reason }, { status: 403 }));
    }
  }

  if (!internalWorker && !isSameOriginWriteAllowed(request)) {
    return withSecurityHeaders(NextResponse.json({ error: "Cross-origin write request blocked." }, { status: 403 }));
  }

  if (authDisabled && pathname === "/login") {
    return withSecurityHeaders(NextResponse.redirect(new URL("/command-center", request.url)));
  }

  if (isPublicPath(pathname) || internalWorker || localBypass) {
    return withSecurityHeaders(NextResponse.next());
  }

  if (authDisabled) {
    // Open-access mode must never hand the internal worker token to anonymous
    // internet callers. On hosts where the token is configured (the VPS behind
    // the Vercel proxy hop; Vercel itself sits behind platform auth and is
    // exempt), unauthenticated mutating API requests stop here — every
    // legitimate machine caller carries the token and was already admitted
    // above as internalWorker.
    if (
      process.env.WORKER_PROXY_TOKEN?.trim() &&
      !process.env.VERCEL &&
      MUTATING_METHODS.has(request.method.toUpperCase()) &&
      pathname.startsWith("/api/")
    ) {
      return withSecurityHeaders(NextResponse.json(
        { error: "Write requests require the internal worker proxy token." },
        { status: 401 },
      ));
    }
    return forwardAuthorizedRequest(request, event, openAccessOperatorIdentity());
  }

  const config = operatorAuthConfig();
  if (!config.configured) {
    if (pathname.startsWith("/api/")) {
      return withSecurityHeaders(NextResponse.json({ error: "Operator authentication is unavailable.", detail: config.reason }, { status: 503 }));
    }
    const target = new URL("/login", request.url);
    target.searchParams.set("error", "auth-not-configured");
    return withSecurityHeaders(NextResponse.redirect(target));
  }

  const session = await verifyOperatorSession(request.cookies.get(OPERATOR_SESSION_COOKIE)?.value);
  if (!session) {
    if (pathname.startsWith("/api/")) {
      return withSecurityHeaders(NextResponse.json({ error: "Operator sign-in required." }, { status: 401 }));
    }
    const target = new URL("/login", request.url);
    target.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    return withSecurityHeaders(NextResponse.redirect(target));
  }
  return forwardAuthorizedRequest(request, event, session);
}

export const config = {
  matcher: [
    "/api/:path*",
    "/generated/:path*",
    "/((?!api/|_next/static|_next/image|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|woff2?)$).*)",
  ],
};
