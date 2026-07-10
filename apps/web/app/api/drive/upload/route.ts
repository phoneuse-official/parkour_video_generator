import { stat } from "node:fs/promises";

import { NextResponse } from "next/server";

import { companyIdErrorMessage, getCompanyConfig } from "@/config/brand";
import {
  updateRenderedDriveMetadata,
  withDiscoveryLock,
} from "@/lib/discovery/store";
import { getGeneratedRenderPath } from "@/lib/generatedPaths";
import { uploadRenderedVideoToDrive } from "@/lib/googleDrive";
import { proxyToProductionWorker } from "@/lib/productionWorkerProxy";
import { auditedOperatorRoute } from "@/lib/operatorAuditRemote";
import { isSafeVariantId } from "@/lib/variant";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

async function post(req: Request) {
  const proxied = await proxyToProductionWorker(req, new URL(req.url).pathname);
  if (proxied) {
    return proxied;
  }
  const denied = requireWorkerProxyAuthForLocalFallback(req);
  if (denied) {
    return denied;
  }
  let body: {
    companyId?: unknown;
    variantId?: unknown;
    candidateId?: unknown;
    sourceUrl?: unknown;
    title?: unknown;
    keyword?: unknown;
    caption?: unknown;
    dmTemplate?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Body must be JSON." }, { status: 400 });
  }

  const company = getCompanyConfig(body.companyId);
  if (!company) {
    return NextResponse.json(
      { error: companyIdErrorMessage() },
      { status: 400 },
    );
  }

  if (!isSafeVariantId(body.variantId)) {
    return NextResponse.json(
      { error: "`variantId` must be a lowercase slug." },
      { status: 400 },
    );
  }
  const variantId = body.variantId;
  const candidateId = typeof body.candidateId === "string" ? body.candidateId : undefined;
  const filePath = getGeneratedRenderPath(company.id, variantId);

  try {
    await stat(filePath);
  } catch {
    return NextResponse.json(
      { error: "No rendered video found. Render first." },
      { status: 404 },
    );
  }

  const upload = await uploadRenderedVideoToDrive({
    companyId: company.id,
    variantId,
    filePath,
    sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
    title: typeof body.title === "string" ? body.title : undefined,
    keyword: typeof body.keyword === "string" ? body.keyword : undefined,
    caption: typeof body.caption === "string" ? body.caption : undefined,
    dmTemplate: typeof body.dmTemplate === "string" ? body.dmTemplate : undefined,
    createdAt: new Date().toISOString(),
  });

  if (upload.status === "disabled") {
    return NextResponse.json({ upload });
  }

  const driveMetadata =
    upload.status === "uploaded"
      ? {
          driveUploadStatus: upload.status,
          driveFileId: upload.driveFileId,
          driveWebViewLink: upload.driveWebViewLink,
          driveFolderId: upload.driveFolderId,
          driveUploadedAt: upload.driveUploadedAt,
          driveUploadError: undefined,
        }
      : {
          driveUploadStatus: upload.status,
          driveUploadError: upload.reason,
        };

  try {
    await withDiscoveryLock(async () => {
      await updateRenderedDriveMetadata({
        candidateId,
        companyId: company.id,
        renderedVariantId: variantId,
        driveMetadata,
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (upload.status === "failed") {
      return NextResponse.json(
        {
          upload,
          metadataUpdateError: message,
        },
        { status: 502 },
      );
    }
    return NextResponse.json(
      {
        upload,
        error: `Drive upload finished but queue metadata was not updated: ${message}`,
      },
      { status: 500 },
    );
  }

  return NextResponse.json({ upload });
}

export const POST = auditedOperatorRoute(post);
