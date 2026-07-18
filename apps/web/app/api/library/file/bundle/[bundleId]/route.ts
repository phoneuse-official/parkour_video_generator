import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";

import { withStreamCompletion } from "@/lib/fileResponse";
import { libraryBundleTar, readLibraryBundle } from "@/lib/libraryBundles";
import { getRenderArtifact, recordRenderArtifactDownload } from "@/lib/renderArtifactStore";
import { verifySignedDownload } from "@/lib/signedDownload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 900;

type Context = { params: Promise<{ bundleId: string }> };

export async function GET(request: NextRequest, context: Context) {
  if (!(await verifySignedDownload(request.nextUrl.pathname, request.nextUrl.searchParams.get("expires"), request.nextUrl.searchParams.get("sig")))) {
    return Response.json({ error: "Download link is invalid or expired." }, { status: 403 });
  }
  const { bundleId } = await context.params;
  const manifest = await readLibraryBundle(bundleId);
  if (!manifest) return Response.json({ error: "Bundle is missing or expired." }, { status: 404 });
  const tar = libraryBundleTar(manifest);
  // artifactId was added additively to manifests. Keep an alias fallback for
  // short-lived manifests created by the immediately previous release.
  const artifactIds = Array.from(new Set(manifest.files.flatMap((file) => {
    if (typeof file.artifactId === "string" && file.artifactId) return [file.artifactId];
    const legacyArtifact = getRenderArtifact(file.id);
    return legacyArtifact ? [legacyArtifact.id] : [];
  })));
  const stream = artifactIds.length > 0
    ? withStreamCompletion(tar.stream, tar.size, () => {
        recordRenderArtifactDownload({
          transferId: randomUUID(),
          artifactIds,
          kind: "bundle",
        });
      })
    : tar.stream;
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/x-tar",
    "Content-Disposition": `attachment; filename="${manifest.label}-${manifest.files.length}.tar"`,
    "Cache-Control": "private, no-store",
    // Resume support: the tar layout is deterministic per manifest, so an
    // interrupted download can continue with a Range request instead of
    // restarting a ~20GB transfer from byte zero.
    "Accept-Ranges": "bytes",
    ETag: `"${manifest.id}"`,
    "Last-Modified": new Date(manifest.createdAt).toUTCString(),
  };
  const rangeHeader = request.headers.get("range") ?? "";
  const rangeMatch = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
  if (rangeMatch) {
    const start = Number.parseInt(rangeMatch[1], 10);
    const end = rangeMatch[2] ? Math.min(Number.parseInt(rangeMatch[2], 10), tar.size - 1) : tar.size - 1;
    if (!Number.isFinite(start) || start < 0 || start > end || start >= tar.size) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${tar.size}`, "Accept-Ranges": "bytes" },
      });
    }
    const ranged = libraryBundleTar(manifest, { start, end });
    return new Response(ranged.stream, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${tar.size}`,
      },
    });
  }
  return new Response(stream, {
    headers: { ...baseHeaders, "Content-Length": String(tar.size) },
  });
}
