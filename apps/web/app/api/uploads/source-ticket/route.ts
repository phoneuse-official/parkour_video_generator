import { NextResponse } from "next/server";

import {
  HARD_AD_UPLOAD_MAX_BYTES,
  directUploadTargetOrigin,
  issueSourceUploadTicket,
} from "@/lib/directUploadTicket";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function normalizedOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

async function post(req: Request) {
  let body: { fileName?: unknown; contentType?: unknown; fileBytes?: unknown };
  try {
    body = await req.json() as typeof body;
  } catch {
    return NextResponse.json({ error: "Upload ticket request must be valid JSON." }, { status: 400 });
  }
  const fileBytes = Number(body.fileBytes);
  if (!Number.isInteger(fileBytes) || fileBytes <= 0 || fileBytes > HARD_AD_UPLOAD_MAX_BYTES) {
    return NextResponse.json({ error: "Source video must be between 1 byte and 1 GB." }, { status: 400 });
  }
  const targetOrigin = directUploadTargetOrigin();
  if (!targetOrigin) {
    return NextResponse.json({ error: "Direct upload target is not configured." }, { status: 503 });
  }
  const requestUrl = new URL(req.url);
  const sourceOrigin = req.headers.get("origin")?.trim() ?? "";
  if (!sourceOrigin || normalizedOrigin(sourceOrigin) !== requestUrl.origin) {
    return NextResponse.json({ error: "Source upload ticket requires a same-origin browser request." }, { status: 403 });
  }
  try {
    return NextResponse.json({
      ok: true,
      ...issueSourceUploadTicket({
        sourceOrigin,
        targetOrigin,
        fileName: typeof body.fileName === "string" ? body.fileName.trim() : "",
        contentType: typeof body.contentType === "string" ? body.contentType.trim() : "",
        fileBytes,
      }),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: /unavailable|not configured/i.test(message) ? 503 : 400 });
  }
}

export const POST = auditedOperatorRoute(post);
