import { NextRequest, NextResponse } from "next/server";

import {
  OPERATOR_SESSION_COOKIE,
  isOperatorAuthDisabled,
  openAccessOperatorIdentity,
  operatorAuthConfig,
  verifyOperatorSession,
} from "@/lib/operatorAuth";

export async function GET(request: NextRequest) {
  if (isOperatorAuthDisabled()) {
    return NextResponse.json({
      ok: true,
      configured: true,
      authenticationRequired: false,
      operator: { ...openAccessOperatorIdentity(), expiresAt: null },
    });
  }
  const config = operatorAuthConfig();
  const session = await verifyOperatorSession(request.cookies.get(OPERATOR_SESSION_COOKIE)?.value);
  return NextResponse.json({
    ok: true,
    configured: config.configured,
    authenticationRequired: true,
    operator: session ? { email: session.email, name: session.name, expiresAt: session.expiresAt } : null,
  });
}
