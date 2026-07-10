import { NextRequest, NextResponse } from "next/server";

import { createLibraryBundle } from "@/lib/libraryBundles";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { signedDownloadUrl } from "@/lib/signedDownload";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function publicOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE || process.env.PUBLIC_GENERATED_ORIGIN || "";
  try { return new URL(raw).origin; } catch { return null; }
}

export async function POST(request: NextRequest) {
  const proxied = await proxyToProductionWorker(request, request.nextUrl.pathname);
  if (proxied) return proxied;
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null) as { ids?: unknown; label?: unknown } | null;
  if (!Array.isArray(body?.ids)) {
    return NextResponse.json({ ok: false, error: "ids must be an array." }, { status: 400 });
  }
  try {
    const manifest = await createLibraryBundle(
      body.ids.filter((value): value is string => typeof value === "string"),
      typeof body.label === "string" ? body.label : undefined,
    );
    const pathname = `/api/library/file/bundle/${manifest.id}`;
    return NextResponse.json({
      ok: true,
      bundle: {
        id: manifest.id,
        count: manifest.files.length,
        sizeBytes: manifest.files.reduce((sum, file) => sum + file.sizeBytes, 0),
        expiresAt: manifest.expiresAt,
        href: await signedDownloadUrl(pathname, publicOrigin()),
      },
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
