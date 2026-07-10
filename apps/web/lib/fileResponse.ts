import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

function parseRange(value: string | null, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value ?? "");
  if (!match) return null;
  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) return null;
  return { start, end: Math.min(size - 1, end) };
}

export async function mp4FileResponse(filePath: string, request: Request): Promise<Response> {
  const info = await stat(filePath);
  if (!info.isFile() || info.size <= 0) return new Response("Not found", { status: 404 });
  const range = parseRange(request.headers.get("range"), info.size);
  const start = range?.start ?? 0;
  const end = range?.end ?? info.size - 1;
  const stream = createReadStream(filePath, { start, end });
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Type": "video/mp4",
    "Content-Length": String(end - start + 1),
    "Content-Disposition": `inline; filename="${path.basename(filePath).replace(/["\r\n]/g, "")}"`,
  });
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    status: range ? 206 : 200,
    headers,
  });
}
