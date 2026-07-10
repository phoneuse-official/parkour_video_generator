import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

type ByteRange =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "invalid" };

function parseRange(value: string | null, size: number): ByteRange {
  if (value === null) return { kind: "full" };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return { kind: "invalid" };
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return { kind: "invalid" };
    return { kind: "partial", start: Math.max(0, size - suffixLength), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (
    !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
    start < 0 || end < start || start >= size
  ) {
    return { kind: "invalid" };
  }
  return { kind: "partial", start, end: Math.min(size - 1, end) };
}

export async function mp4FileResponse(filePath: string, request: Request): Promise<Response> {
  const info = await stat(filePath);
  if (!info.isFile() || info.size <= 0) return new Response("Not found", { status: 404 });
  const range = parseRange(request.headers.get("range"), info.size);
  if (range.kind === "invalid") {
    return new Response(null, {
      status: 416,
      headers: {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
        "Content-Range": `bytes */${info.size}`,
      },
    });
  }
  const start = range.kind === "partial" ? range.start : 0;
  const end = range.kind === "partial" ? range.end : info.size - 1;
  const stream = createReadStream(filePath, { start, end });
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Type": "video/mp4",
    "Content-Length": String(end - start + 1),
    "Content-Disposition": `inline; filename="${path.basename(filePath).replace(/["\r\n]/g, "")}"`,
  });
  if (range.kind === "partial") headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    status: range.kind === "partial" ? 206 : 200,
    headers,
  });
}
