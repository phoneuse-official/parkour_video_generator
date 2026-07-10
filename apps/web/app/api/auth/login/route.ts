import { NextRequest, NextResponse } from "next/server";

import {
  createOperatorSession,
  clearOperatorLoginFailures,
  isOperatorAuthDisabled,
  isSameOriginWriteAllowed,
  openAccessOperatorIdentity,
  operatorLoginRateLimitDecision,
  operatorLoginRateLimitKeys,
  operatorAuthConfig,
  operatorSessionCookieOptions,
  recordOperatorLoginFailure,
  verifyOperatorCredentials,
} from "@/lib/operatorAuth";
import { withOperatorAuditCompletion } from "@/lib/operatorAuditRemote";

export const runtime = "nodejs";

function rateLimitResponse(retryAfterSeconds: number) {
  return NextResponse.json(
    { ok: false, error: "Too many sign-in attempts. Try again later." },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(Math.max(1, retryAfterSeconds)),
      },
    },
  );
}

export async function POST(request: NextRequest) {
  let auditedOperator = "unauthenticated";
  return withOperatorAuditCompletion(request, async () => {
    if (!isSameOriginWriteAllowed(request)) {
      return NextResponse.json({ ok: false, error: "Cross-origin write request blocked." }, { status: 403 });
    }
    if (isOperatorAuthDisabled()) {
      const operator = openAccessOperatorIdentity();
      auditedOperator = operator.email;
      return NextResponse.json({ ok: true, authenticationRequired: false, operator });
    }
    const config = operatorAuthConfig();
    if (!config.configured) {
      return NextResponse.json({ ok: false, error: config.reason }, { status: 503 });
    }
    const body = await request.json().catch(() => null) as { email?: unknown; password?: unknown } | null;
    const email = typeof body?.email === "string" ? body.email : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const rateLimitKeys = operatorLoginRateLimitKeys(request.headers, email);
    const currentLimit = operatorLoginRateLimitDecision(rateLimitKeys);
    if (!currentLimit.allowed) {
      return rateLimitResponse(currentLimit.retryAfterSeconds);
    }
    if (!(await verifyOperatorCredentials(email, password))) {
      const nextLimit = recordOperatorLoginFailure(rateLimitKeys);
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (!nextLimit.allowed) return rateLimitResponse(nextLimit.retryAfterSeconds);
      return NextResponse.json({ ok: false, error: "Invalid email or password." }, { status: 401 });
    }
    clearOperatorLoginFailures(rateLimitKeys);
    auditedOperator = config.email;
    const response = NextResponse.json({ ok: true, operator: { email: config.email, name: config.name } });
    response.cookies.set({
      ...operatorSessionCookieOptions(request.nextUrl.protocol === "https:"),
      value: await createOperatorSession(config),
    });
    return response;
  }, {
    standaloneOperator: () => auditedOperator,
  });
}
