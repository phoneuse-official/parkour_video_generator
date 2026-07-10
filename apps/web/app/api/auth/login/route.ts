import { NextRequest, NextResponse } from "next/server";

import {
  createOperatorSession,
  operatorAuthConfig,
  operatorSessionCookieOptions,
  verifyOperatorCredentials,
} from "@/lib/operatorAuth";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const config = operatorAuthConfig();
  if (!config.configured) {
    return NextResponse.json({ ok: false, error: config.reason }, { status: 503 });
  }
  const body = await request.json().catch(() => null) as { email?: unknown; password?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!(await verifyOperatorCredentials(email, password))) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    return NextResponse.json({ ok: false, error: "Invalid email or password." }, { status: 401 });
  }
  const response = NextResponse.json({ ok: true, operator: { email: config.email, name: config.name } });
  response.cookies.set({
    ...operatorSessionCookieOptions(request.nextUrl.protocol === "https:"),
    value: await createOperatorSession(config),
  });
  return response;
}
