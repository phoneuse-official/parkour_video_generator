import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

import { resolveGeneratedPath } from "@/lib/generatedPaths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function contentTypeFor(filePath: string): string | null {
  switch (path.extname(filePath).toLowerCase()) {
    case ".gif":
      return "image/gif";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".mp3":
      return "audio/mpeg";
    case ".mp4":
      return "video/mp4";
    case ".png":
      return "image/png";
    case ".txt":
      return "text/plain; charset=utf-8";
    case ".webp":
      return "image/webp";
    default:
      return null;
  }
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

export async function GET(
  req: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path: fileParts } = await params;
  const filePath = resolveGeneratedPath(fileParts);
  const contentType = filePath ? contentTypeFor(filePath) : null;
  if (!filePath || !contentType) {
    return Response.json(
      { error: "Invalid generated file path." },
      { status: 400 },
    );
  }

  let stats;
  try {
    stats = await stat(filePath);
    if (!stats.isFile()) {
      throw new Error("Generated path is not a file.");
    }
  } catch {
    return Response.json(
      { error: "Generated file not found." },
      { status: 404 },
    );
  }

  const webStream = fileStream(req, filePath);

  return new Response(webStream, {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(stats.size),
      "Cache-Control": "no-store",
    },
  });
}
