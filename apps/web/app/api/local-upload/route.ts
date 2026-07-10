import { NextResponse } from "next/server";

import { cacheLocalSourceUpload, LocalUploadError } from "@/lib/localUpload";
import { withOperatorAuditCompletion } from "@/lib/operatorAuditRemote";
import { isLoopbackHostname } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

function sameOrigin(origin: string, allowedOrigins: string[]): boolean {
  try {
    return allowedOrigins.includes(new URL(origin).origin);
  } catch {
    return false;
  }
}

function localUploadAccessError(req: Request): string | null {
  const url = new URL(req.url);
  const host = req.headers.get("host") || url.host;
  if (!isLoopbackHostname(host)) {
    return "Local upload is only available from a local host.";
  }

  const origin = req.headers.get("origin");
  const hostOrigin = `${url.protocol}//${host}`;
  if (origin && !sameOrigin(origin, [url.origin, hostOrigin])) {
    return "Cross-origin local upload requests are blocked.";
  }

  return null;
}

async function handlePost(req: Request) {
  const accessError = localUploadAccessError(req);
  if (accessError) {
    return NextResponse.json({ error: accessError }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Upload request must be multipart form data." }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Upload request must include a file." }, { status: 400 });
  }

  try {
    return NextResponse.json(await cacheLocalSourceUpload(file));
  } catch (error) {
    if (error instanceof LocalUploadError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: "Upload failed while processing the video." },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  return withOperatorAuditCompletion(req, () => handlePost(req));
}
