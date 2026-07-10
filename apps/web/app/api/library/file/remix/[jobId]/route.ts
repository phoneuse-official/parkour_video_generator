import { NextRequest } from "next/server";

import { mp4FileResponse } from "@/lib/fileResponse";
import { remixArtifactId, syncRemixArtifactsFromWorker } from "@/lib/remixArtifactSync";
import { getRenderArtifact } from "@/lib/renderArtifactStore";
import { verifySignedDownload } from "@/lib/signedDownload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Context = { params: Promise<{ jobId: string }> };

export async function GET(request: NextRequest, context: Context) {
  if (!(await verifySignedDownload(request.nextUrl.pathname, request.nextUrl.searchParams.get("expires"), request.nextUrl.searchParams.get("sig")))) {
    return Response.json({ error: "Download link is invalid or expired." }, { status: 403 });
  }
  const { jobId } = await context.params;
  let artifact = getRenderArtifact(remixArtifactId(jobId));
  if (!artifact) {
    await syncRemixArtifactsFromWorker();
    artifact = getRenderArtifact(remixArtifactId(jobId));
  }
  if (!artifact || artifact.pipeline !== "remix" || !artifact.filePath.toLowerCase().endsWith(".mp4")) {
    return Response.json({ error: "Remix artifact not found." }, { status: 404 });
  }
  try {
    const response = await mp4FileResponse(artifact.filePath, request);
    if (request.nextUrl.searchParams.get("download") !== "1") return response;
    const headers = new Headers(response.headers);
    headers.set(
      "Content-Disposition",
      `attachment; filename="${jobId.replace(/[^a-zA-Z0-9._-]/g, "-")}.mp4"`,
    );
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return Response.json({ error: "Remix file is missing." }, { status: 404 });
  }
}
