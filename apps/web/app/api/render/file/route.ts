import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { getCompanyConfig } from "@/config/brand";
import {
  getGeneratedRenderPath,
  getGeneratedRenderPostTextPath,
} from "@/lib/generatedPaths";
import {
  formatRenderDownloadBaseName,
  readRenderedPostTextInfo,
} from "@/lib/renderPostText";
import { isSafeVariantId } from "@/lib/variant";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function safeDate(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? fallback : parsed;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const company = getCompanyConfig(searchParams.get("companyId"));
  if (!company) {
    return Response.json(
      { error: "`companyId` must be one of: interviewcoder, cluely, luel." },
      { status: 400 },
    );
  }

  const variantId = searchParams.get("variantId");
  if (!isSafeVariantId(variantId)) {
    return Response.json(
      { error: "`variantId` must be a lowercase slug." },
      { status: 400 },
    );
  }

  const format = searchParams.get("format");
  const postInfo = await readRenderedPostTextInfo(company.id, variantId);

  if (format === "text" || format === "post") {
    const postTextPath = getGeneratedRenderPostTextPath(company.id, variantId);
    let textStats;
    try {
      textStats = await stat(postTextPath);
    } catch {
      return Response.json(
        { error: "No caption/DM text file found. Render first." },
        { status: 404 },
      );
    }

    const textBaseName = formatRenderDownloadBaseName({
      companyId: company.id,
      variantId,
      keyword: postInfo?.keyword,
      date: safeDate(postInfo?.renderedAt, textStats.mtime),
    });
    const nodeStream = createReadStream(postTextPath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new Response(webStream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": String(textStats.size),
        "Content-Disposition": `attachment; filename="${textBaseName}.txt"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const outputPath = getGeneratedRenderPath(company.id, variantId);

  let stats;
  try {
    stats = await stat(outputPath);
  } catch {
    return Response.json(
      { error: "No rendered video found. Render first." },
      { status: 404 },
    );
  }

  const filename =
    postInfo?.videoFilename ??
    `${formatRenderDownloadBaseName({
      companyId: company.id,
      variantId,
      keyword: postInfo?.keyword,
      date: safeDate(postInfo?.renderedAt, stats.mtime),
    })}.mp4`;
  const nodeStream = createReadStream(outputPath);
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

  return new Response(webStream, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(stats.size),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
