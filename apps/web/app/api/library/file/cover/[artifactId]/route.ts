import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import { NextRequest } from "next/server";

import { GENERATED_COVERS_DIR } from "@/lib/generatedPaths";
import { getRenderArtifact } from "@/lib/renderArtifactStore";
import { verifySignedDownload } from "@/lib/signedDownload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ artifactId: string }> };

export async function GET(request: NextRequest, context: Context) {
  if (!(await verifySignedDownload(
    request.nextUrl.pathname,
    request.nextUrl.searchParams.get("expires"),
    request.nextUrl.searchParams.get("sig"),
  ))) {
    return Response.json({ error: "Cover link is invalid or expired." }, { status: 403 });
  }
  const { artifactId } = await context.params;
  const artifact = getRenderArtifact(artifactId);
  if (!artifact?.coverPath) {
    return Response.json({ error: "Cover not found." }, { status: 404 });
  }
  // Posters are derived data the server owns. Serve only from inside the covers
  // directory so a doctored cover_path can never turn this into a file reader.
  const resolved = path.resolve(artifact.coverPath);
  const root = path.resolve(GENERATED_COVERS_DIR);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return Response.json({ error: "Cover not found." }, { status: 404 });
  }
  const info = await stat(resolved).catch(() => null);
  if (!info?.isFile()) {
    return Response.json({ error: "Cover not found." }, { status: 404 });
  }
  const stream = Readable.toWeb(createReadStream(resolved)) as ReadableStream<Uint8Array>;
  return new Response(stream, {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(info.size),
      // Posters are immutable for the life of an artifact id; the signed URL
      // already carries its own expiry.
      "Cache-Control": "private, max-age=3600",
    },
  });
}
