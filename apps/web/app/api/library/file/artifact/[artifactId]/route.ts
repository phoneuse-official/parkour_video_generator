import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";

import { mp4FileResponse } from "@/lib/fileResponse";
import { getRenderArtifact, recordRenderArtifactDownload } from "@/lib/renderArtifactStore";
import { verifySignedDownload } from "@/lib/signedDownload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Context = { params: Promise<{ artifactId: string }> };

export async function GET(request: NextRequest, context: Context) {
  if (!(await verifySignedDownload(request.nextUrl.pathname, request.nextUrl.searchParams.get("expires"), request.nextUrl.searchParams.get("sig")))) {
    return Response.json({ error: "Download link is invalid or expired." }, { status: 403 });
  }
  const { artifactId } = await context.params;
  const artifact = getRenderArtifact(artifactId);
  if (!artifact || !artifact.filePath.toLowerCase().endsWith(".mp4")) {
    return Response.json({ error: "Render artifact not found." }, { status: 404 });
  }
  try {
    const download = request.nextUrl.searchParams.get("download") === "1";
    return await mp4FileResponse(artifact.filePath, request, download ? {
      attachmentFilename: artifact.filePath.split(/[\\/]/).at(-1) || `${artifact.id}.mp4`,
      onComplete: () => {
        recordRenderArtifactDownload({
          transferId: randomUUID(),
          artifactIds: [artifact.id],
          kind: "single",
        });
      },
    } : undefined);
  } catch {
    return Response.json({ error: "Render file is missing." }, { status: 404 });
  }
}
