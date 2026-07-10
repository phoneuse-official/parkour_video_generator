import { NextResponse } from "next/server";

/** Deprecated after Library V2. Bundles are materialized on the VPS through
 * POST /api/library/bundles, then downloaded with a short-lived signed URL. */
export async function GET() {
  return NextResponse.json(
    { ok: false, error: "Use POST /api/library/bundles with explicit final artifact IDs." },
    { status: 410 },
  );
}
