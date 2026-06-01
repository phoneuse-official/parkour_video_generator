import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { companyIdErrorMessage, getCompanyConfig } from "@/config/brand";
import {
  getGeneratedRenderPath,
  getGeneratedRenderPostTextPath,
  type RenderOutputScope,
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

function parseRenderScope(searchParams: URLSearchParams): RenderOutputScope {
  const rawScope = searchParams.get("scope") ?? searchParams.get("outputScope");
  const rawSmoke = searchParams.get("smoke");
  return rawScope === "smoke" || rawSmoke === "1" || rawSmoke === "true"
    ? "smoke"
    : "production";
}

function contentDispositionAttachment(filename: string): string {
  const safeFilename =
    filename
      .split(/\r?\n/)[0]
      .replace(/[\r\n"]/g, "")
      .replace(/[\\/]/g, "-")
      .replace(/[^\x20-\x7E]/g, "")
      .trim() || "download";
  return `attachment; filename="${safeFilename}"`;
}

function fileStream(req: Request, filePath: string): ReadableStream<Uint8Array> {
  const nodeStream = createReadStream(filePath);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const abort = () => {
        closed = true;
        nodeStream.destroy();
      };
      const close = () => {
        if (closed) {
          return;
        }
        closed = true;
        try {
          controller.close();
        } catch {
        }
      };
      req.signal.addEventListener("abort", abort, { once: true });
      nodeStream.on("data", (chunk: string | Buffer) => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        } catch {
          closed = true;
          nodeStream.destroy();
        }
      });
      nodeStream.on("end", close);
      nodeStream.on("error", (error) => {
        if (closed) {
          return;
        }
        closed = true;
        try {
          controller.error(error);
        } catch {
        }
      });
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const company = getCompanyConfig(searchParams.get("companyId"));
  if (!company) {
    return Response.json(
      { error: companyIdErrorMessage() },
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
  const renderScope = parseRenderScope(searchParams);
  const postInfo = await readRenderedPostTextInfo(company.id, variantId, renderScope);

  if (format === "text" || format === "post") {
    const postTextPath = getGeneratedRenderPostTextPath(
      company.id,
      variantId,
      renderScope,
    );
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
    const webStream = fileStream(req, postTextPath);
    return new Response(webStream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": String(textStats.size),
        "Content-Disposition": contentDispositionAttachment(`${textBaseName}.txt`),
        "Cache-Control": "no-store",
      },
    });
  }

  const outputPath = getGeneratedRenderPath(company.id, variantId, renderScope);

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
  const webStream = fileStream(req, outputPath);

  return new Response(webStream, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(stats.size),
      "Content-Disposition": contentDispositionAttachment(filename),
      "Cache-Control": "no-store",
    },
  });
}
