import { NextRequest, NextResponse } from "next/server";

import { operatorSessionCookieOptions } from "@/lib/operatorAuth";

export async function POST(request: NextRequest) {
  const response = NextResponse.json({ ok: true });
  response.cookies.set({
    ...operatorSessionCookieOptions(request.nextUrl.protocol === "https:"),
    value: "",
    maxAge: 0,
  });
  return response;
}
