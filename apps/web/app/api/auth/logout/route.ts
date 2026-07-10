import { NextRequest, NextResponse } from "next/server";

import {
  OPERATOR_SESSION_COOKIE,
  isOperatorAuthDisabled,
  isSameOriginWriteAllowed,
  openAccessOperatorIdentity,
  operatorSessionCookieOptions,
  verifyOperatorSession,
} from "@/lib/operatorAuth";
import { withOperatorAuditCompletion } from "@/lib/operatorAuditRemote";

export async function POST(request: NextRequest) {
  const authDisabled = isOperatorAuthDisabled();
  let auditedOperator = "unauthenticated";
  return withOperatorAuditCompletion(request, async () => {
    const session = await verifyOperatorSession(request.cookies.get(OPERATOR_SESSION_COOKIE)?.value);
    auditedOperator = authDisabled
      ? openAccessOperatorIdentity().email
      : session?.email || "unauthenticated";
    if (!isSameOriginWriteAllowed(request)) {
      return NextResponse.json({ ok: false, error: "Cross-origin write request blocked." }, { status: 403 });
    }
    const response = NextResponse.json({ ok: true, authenticationRequired: !authDisabled });
    response.cookies.set({
      ...operatorSessionCookieOptions(request.nextUrl.protocol === "https:"),
      value: "",
      maxAge: 0,
    });
    return response;
  }, {
    standaloneOperator: () => auditedOperator,
  });
}
