import { NextRequest, NextResponse } from "next/server";

import { createLibraryBundle } from "@/lib/libraryBundles";
import { listLibraryGroupRenderIds, type LibraryPipeline } from "@/lib/libraryRenders";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { signedDownloadUrl } from "@/lib/signedDownload";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function publicOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE || process.env.PUBLIC_GENERATED_ORIGIN || "";
  try { return new URL(raw).origin; } catch { return null; }
}

function libraryPipeline(value: unknown): LibraryPipeline | null {
  return value === "remix" || value === "exclusive" || value === "production" ? value : null;
}

async function post(request: NextRequest) {
  const proxied = await proxyToProductionWorker(request, request.nextUrl.pathname);
  if (proxied) return proxied;
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as {
    ids?: unknown;
    label?: unknown;
    pipeline?: unknown;
    groupId?: unknown;
  } | null;
  const hasIds = Array.isArray(body?.ids);
  const pipeline = libraryPipeline(body?.pipeline);
  const groupId = typeof body?.groupId === "string" ? body.groupId.trim() : "";
  const hasGroup = pipeline !== null && groupId.length > 0;
  if (hasIds === hasGroup) {
    return NextResponse.json(
      { ok: false, error: "Provide either ids or a pipeline + groupId selection." },
      { status: 400 },
    );
  }
  try {
    const ids = hasGroup
      ? await listLibraryGroupRenderIds(pipeline, groupId)
      : (body!.ids as unknown[]).filter((value): value is string => typeof value === "string");
    if (hasGroup && ids.length === 0) {
      return NextResponse.json({ ok: false, error: "No downloadable videos were found in this group." }, { status: 404 });
    }
    const manifest = await createLibraryBundle(
      ids,
      typeof body?.label === "string" ? body.label : undefined,
      // A whole-group download resolves its IDs from the artifact store, so a
      // few members may point at files already reclaimed off disk. Package the
      // rest rather than failing the entire archive. Hand-picked `ids`
      // selections stay strict so a missing chosen video still surfaces.
      hasGroup ? { tolerateMissing: true } : undefined,
    );
    const pathname = `/api/library/file/bundle/${manifest.id}`;
    return NextResponse.json({
      ok: true,
      bundle: {
        id: manifest.id,
        count: manifest.files.length,
        sizeBytes: manifest.files.reduce((sum, file) => sum + file.sizeBytes, 0),
        expiresAt: manifest.expiresAt,
        // 6h signed window so an interrupted 20GB download can resume.
        href: await signedDownloadUrl(pathname, publicOrigin(), 6 * 60 * 60),
      },
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

export const POST = auditedOperatorRoute(post);
