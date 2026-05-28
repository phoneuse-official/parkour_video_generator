import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
const DEFAULT_MAX_BYTES = 8_000_000;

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

export async function fetchMedia(
  url: string,
  options: {
    accept?: string;
    maxBytes?: number;
    includeDataUrl?: boolean;
  } = {},
): Promise<DownloadedMedia | null> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: options.accept ?? "video/mp4,image/gif,image/*,*/*;q=0.8",
        "User-Agent": DEFAULT_USER_AGENT,
      },
      redirect: "follow",
    });

    if (!response.ok) {
      return null;
    }

    const mimeType = inferMimeType(url, response.headers.get("content-type"));
    if (!mimeType) {
      return null;
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    if (bytes.length === 0 || bytes.length > maxBytes) {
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
