import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

type ByteRange =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "invalid" };

export type Mp4FileResponseOptions = {
  attachmentFilename?: string;
  onComplete?: () => void | Promise<void>;
};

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

/** Wraps a source stream and runs the receipt callback only after the exact
 * advertised byte count reaches EOF. Cancellation, source errors, short reads,
 * and overlong streams never produce a completion receipt. */
export function withStreamCompletion(
  source: ReadableStream<Uint8Array>,
  expectedBytes: number,
  onComplete: () => void | Promise<void>,
): ReadableStream<Uint8Array> {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) {
    throw new Error("A non-negative expected stream length is required.");
  }
  const reader = source.getReader();
  let bytesRead = 0;
  let settled = false;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (settled) return;
      try {
        const chunk = await reader.read();
        if (settled) return;
        if (!chunk.done) {
          bytesRead += chunk.value.byteLength;
          if (bytesRead > expectedBytes) {
            throw new Error(`Stream exceeded its declared length (${bytesRead} > ${expectedBytes}).`);
          }
          controller.enqueue(chunk.value);
          return;
        }
        if (bytesRead !== expectedBytes) {
          throw new Error(`Stream ended before its declared length (${bytesRead} != ${expectedBytes}).`);
        }
        await onComplete();
        settled = true;
        controller.close();
      } catch (error) {
        if (settled) return;
        settled = true;
        await reader.cancel(error).catch(() => undefined);
        controller.error(error);
      }
    },
    async cancel(reason) {
      settled = true;
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

export async function mp4FileResponse(
  filePath: string,
  request: Request,
  options: Mp4FileResponseOptions = {},
): Promise<Response> {
  const info = await stat(filePath);
  if (!info.isFile() || info.size <= 0) return new Response("Not found", { status: 404 });
  const attachment = Boolean(options.attachmentFilename || options.onComplete);
  // Explicit downloads are always one full transfer. Preview keeps Range
  // support, but a resumed/partial request cannot be mistaken for success.
  const range = attachment ? { kind: "full" } as const : parseRange(request.headers.get("range"), info.size);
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
  const fileStream = createReadStream(filePath, { start, end });
  const source = Readable.toWeb(fileStream) as ReadableStream<Uint8Array>;
  const stream = options.onComplete
    ? withStreamCompletion(source, end - start + 1, options.onComplete)
    : source;
  const headers = new Headers({
    "Accept-Ranges": attachment ? "none" : "bytes",
    "Cache-Control": "private, no-store",
    "Content-Type": "video/mp4",
    "Content-Length": String(end - start + 1),
    "Content-Disposition": `${attachment ? "attachment" : "inline"}; filename="${(
      options.attachmentFilename || path.basename(filePath)
    ).replace(/["\r\n]/g, "")}"`,
  });
  if (range.kind === "partial") headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
  return new Response(stream, {
    status: range.kind === "partial" ? 206 : 200,
    headers,
  });
}
