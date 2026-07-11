import { NextResponse } from "next/server";

import {
  HARD_AD_UPLOAD_MAX_BYTES,
  directUploadTargetOrigin,
  issueHardAdUploadTicket,
} from "@/lib/directUploadTicket";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type TicketBody = {
  fileName?: unknown;
  contentType?: unknown;
  fileBytes?: unknown;
  label?: unknown;
  brand?: unknown;
  variant?: unknown;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizedOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

async function post(req: Request) {
  let body: TicketBody;
  try {
    body = await req.json() as TicketBody;
  } catch {
    return NextResponse.json({ error: "Upload ticket request must be valid JSON." }, { status: 400 });
  }
  const fileBytes = Number(body.fileBytes);
  if (!Number.isInteger(fileBytes) || fileBytes <= 0 || fileBytes > HARD_AD_UPLOAD_MAX_BYTES) {
    return NextResponse.json({ error: "Hard-ad video must be between 1 byte and 1 GB." }, { status: 400 });
  }
  const targetOrigin = directUploadTargetOrigin();
  if (!targetOrigin) {
    return NextResponse.json({ error: "Direct upload target is not configured." }, { status: 503 });
  }
  const requestUrl = new URL(req.url);
  const sourceOrigin = req.headers.get("origin")?.trim() ?? "";
  if (!sourceOrigin) {
    return NextResponse.json({ error: "Hard-ad upload ticket requires a browser Origin header." }, { status: 403 });
  }
  if (normalizedOrigin(sourceOrigin) !== requestUrl.origin) {
    return NextResponse.json({ error: "Hard-ad upload ticket requires a same-origin request." }, { status: 403 });
  }
  try {
    const ticket = issueHardAdUploadTicket({
      sourceOrigin,
      targetOrigin,
      fileName: text(body.fileName),
      contentType: text(body.contentType),
      fileBytes,
      label: text(body.label),
      brand: text(body.brand),
      variant: text(body.variant),
    });
    return NextResponse.json({ ok: true, ...ticket }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({
      error: message,
    }, { status: /unavailable|not configured/i.test(message) ? 503 : 400 });
  }
}

export const POST = auditedOperatorRoute(post);
