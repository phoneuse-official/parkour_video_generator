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

type ByteRange =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "invalid" };

function parseByteRange(rangeHeader: string | null, fileSize: number): ByteRange {
  if (!rangeHeader) {
    return { kind: "full" };
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    return { kind: "invalid" };
  }

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) {
    return { kind: "invalid" };
  }

  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: "invalid" };
    }
    const start = Math.max(0, fileSize - suffixLength);
    return { kind: "partial", start, end: fileSize - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd ? Number(rawEnd) : fileSize - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    start >= fileSize
  ) {
    return { kind: "invalid" };
  }

  return { kind: "partial", start, end: Math.min(end, fileSize - 1) };
}

function fileStream(
  req: Request,
  filePath: string,
  range: { start?: number; end?: number } = {},
): ReadableStream<Uint8Array> {
  const nodeStream = createReadStream(filePath, range);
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
  // History contains SQLite databases, audit logs, bundle manifests, and
  // content-addressed Remix authority snapshots. None are public assets;
  // videos are exposed only through signed /api/library/file/* handlers.
  if (fileParts[0]?.toLowerCase() === "history") {
    return Response.json(
      { error: "Generated history is not publicly accessible." },
      { status: 404 },
    );
  }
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

  const range = parseByteRange(req.headers.get("range"), stats.size);
  if (range.kind === "invalid") {
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${stats.size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      },
    });
  }

  if (range.kind === "partial") {
    const webStream = fileStream(req, filePath, {
      start: range.start,
      end: range.end,
    });
    const contentLength = range.end - range.start + 1;
    return new Response(webStream, {
      status: 206,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(contentLength),
        "Content-Range": `bytes ${range.start}-${range.end}/${stats.size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      },
    });
  }

  const webStream = fileStream(req, filePath);

  return new Response(webStream, {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(stats.size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    },
  });
}
