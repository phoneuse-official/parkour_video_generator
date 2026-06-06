import { NextRequest, NextResponse } from "next/server";

import { workerProxyAccessDecision } from "./lib/workerProxyAccess";

export function proxy(request: NextRequest) {
  const decision = workerProxyAccessDecision({
    method: request.method,
    url: request.url,
    headers: request.headers,
  });

  if (decision.allowed) {
    return NextResponse.next();
  }

  return NextResponse.json({ error: decision.reason }, { status: 403 });
}

export const config = {
  matcher: "/api/worker/:path*",
};
