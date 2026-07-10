import { NextRequest } from "next/server";

import { libraryBundleTar, readLibraryBundle } from "@/lib/libraryBundles";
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
  return new Response(tar.stream, {
    headers: {
      "Content-Type": "application/x-tar",
      "Content-Length": String(tar.size),
      "Content-Disposition": `attachment; filename="${manifest.label}-${manifest.files.length}.tar"`,
      "Cache-Control": "private, no-store",
    },
  });
}
