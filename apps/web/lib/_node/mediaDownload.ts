import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
const DEFAULT_MAX_BYTES = 8_000_000;
const DEFAULT_TIMEOUT_MS = 20_000;

export type DownloadedMedia = {
  bytes: Buffer;
  mimeType: string;
  dataUrl: string;
};

export function mimeTypeToExtension(mimeType: string): string | null {
  switch (mimeType) {
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/webp":
      return ".webp";
    case "image/gif":
      return ".gif";
    case "video/mp4":
      return ".mp4";
    default:
      return null;
  }
}

export function inferMimeType(
  url: string,
  contentType: string | null,
): string | null {
  const normalized = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (normalized === "image/jpeg" || normalized === "image/jpg") {
    return "image/jpeg";
  }
  if (normalized === "image/png") {
    return "image/png";
  }
  if (normalized === "image/webp") {
    return "image/webp";
  }
  if (normalized === "image/gif") {
    return "image/gif";
  }
  if (normalized === "video/mp4") {
    return "video/mp4";
  }

  const lowerUrl = url.toLowerCase();
  if (lowerUrl.endsWith(".jpg") || lowerUrl.endsWith(".jpeg")) {
    return "image/jpeg";
  }
  if (lowerUrl.endsWith(".png")) {
    return "image/png";
  }
  if (lowerUrl.endsWith(".webp")) {
    return "image/webp";
  }
  if (lowerUrl.endsWith(".gif")) {
    return "image/gif";
  }
  if (lowerUrl.endsWith(".mp4")) {
    return "video/mp4";
  }

  return null;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function readResponseBufferWithLimit(
  response: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return null;
  }

  if (!response.body) {
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > 0 && bytes.length <= maxBytes ? bytes : null;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(Buffer.from(value));
  }

  return total > 0 ? Buffer.concat(chunks, total) : null;
}

export async function fetchMedia(
  url: string,
  options: {
    accept?: string;
    maxBytes?: number;
    includeDataUrl?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<DownloadedMedia | null> {
  if (!isHttpUrl(url)) {
    return null;
  }

  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );

  try {
    const response = await fetch(url, {
      headers: {
        Accept: options.accept ?? "video/mp4,image/gif,image/*,*/*;q=0.8",
        "User-Agent": DEFAULT_USER_AGENT,
      },
      redirect: "follow",
      signal: controller.signal,
    });

    if (!response.ok) {
      return null;
    }

    const mimeType = inferMimeType(url, response.headers.get("content-type"));
    if (!mimeType) {
      return null;
    }

    const bytes = await readResponseBufferWithLimit(response, maxBytes);
    if (!bytes) {
      return null;
    }

    return {
      bytes,
      mimeType,
      dataUrl: options.includeDataUrl
        ? `data:${mimeType};base64,${bytes.toString("base64")}`
        : "",
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function cacheToDisk(params: {
  bytes: Buffer;
  dir: string;
  filename: string;
}): Promise<string> {
  await mkdir(params.dir, { recursive: true });
  const filePath = path.join(params.dir, params.filename);

  if (!(await fileExists(filePath))) {
    await writeFile(filePath, params.bytes);
  }

  return filePath;
}
