import { NextRequest } from "next/server";

import { verifySignedDownload } from "@/lib/signedDownload";
import {
  WORKER_PROXY_HEADER,
  WORKER_PROXY_HEADER_VALUE,
  WORKER_PROXY_TOKEN_HEADER,
} from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Context = { params: Promise<{ jobId: string }> };

const VIDEO_WORKER_BASE = (
  process.env.VIDEO_WORKER_BASE || process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE || "http://127.0.0.1:8789"
).replace(/\/+$/, "");

export async function GET(request: NextRequest, context: Context) {
  if (!(await verifySignedDownload(request.nextUrl.pathname, request.nextUrl.searchParams.get("expires"), request.nextUrl.searchParams.get("sig")))) {
    return Response.json({ error: "Download link is invalid or expired." }, { status: 403 });
  }
  const { jobId } = await context.params;
  const headers = new Headers();
  headers.set(WORKER_PROXY_HEADER, WORKER_PROXY_HEADER_VALUE);
  const token = process.env.WORKER_PROXY_TOKEN?.trim();
  if (token) headers.set(WORKER_PROXY_TOKEN_HEADER, token);
  const range = request.headers.get("range");
  if (range) headers.set("Range", range);
  const response = await fetch(`${VIDEO_WORKER_BASE}/api/jobs/${encodeURIComponent(jobId)}/download`, {
    cache: "no-store",
    headers,
    signal: request.signal,
  });
  if (!response.ok || !response.body) {
    return Response.json({ error: `Remix file is unavailable (HTTP ${response.status}).` }, { status: response.status });
  }
  const outputHeaders = new Headers(response.headers);
  outputHeaders.delete("content-encoding");
  outputHeaders.set("Cache-Control", "private, no-store");
  const disposition = request.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline";
  outputHeaders.set("Content-Disposition", `${disposition}; filename="${jobId.replace(/[^a-zA-Z0-9._-]/g, "-")}.mp4"`);
  return new Response(response.body, { status: response.status, headers: outputHeaders });
}
