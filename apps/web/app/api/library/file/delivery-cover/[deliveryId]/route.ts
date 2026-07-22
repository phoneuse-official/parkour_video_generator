import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import { NextRequest } from "next/server";

import { GENERATED_COVERS_DIR } from "@/lib/generatedPaths";
import { getRenderDelivery } from "@/lib/renderArtifactStore";
import { verifySignedDownload } from "@/lib/signedDownload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ deliveryId: string }> };

export async function GET(request: NextRequest, context: Context) {
  if (!(await verifySignedDownload(request.nextUrl.pathname, request.nextUrl.searchParams.get("expires"), request.nextUrl.searchParams.get("sig")))) {
    return Response.json({ error: "Cover link is invalid or expired." }, { status: 403 });
  }
  const { deliveryId } = await context.params;
  const delivery = getRenderDelivery(deliveryId);
  if (!delivery?.coverPath) return Response.json({ error: "Cover not found." }, { status: 404 });
  const resolved = path.resolve(delivery.coverPath);
  const root = path.resolve(GENERATED_COVERS_DIR);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return Response.json({ error: "Cover not found." }, { status: 404 });
  const info = await stat(resolved).catch(() => null);
  if (!info?.isFile()) return Response.json({ error: "Cover not found." }, { status: 404 });
  return new Response(Readable.toWeb(createReadStream(resolved)) as ReadableStream<Uint8Array>, {
    headers: { "Content-Type": "image/jpeg", "Content-Length": String(info.size), "Cache-Control": "private, max-age=3600" },
  });
}
