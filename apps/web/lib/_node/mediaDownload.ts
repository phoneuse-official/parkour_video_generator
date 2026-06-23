import { access, mkdir, writeFile } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import path from "node:path";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";
const DEFAULT_MAX_BYTES = 8_000_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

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
    case "image/svg+xml":
      return ".svg";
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
  if (normalized === "image/svg+xml") {
    return "image/svg+xml";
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
  if (lowerUrl.endsWith(".svg")) {
    return "image/svg+xml";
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

function normalizedHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

export function isPublicIpAddress(address: string): boolean {
  const normalized = normalizedHostname(address);
  if (isIP(normalized) === 4) {
    const parts = normalized.split(".").map((part) => Number(part));
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return false;
    }
    const [a, b] = parts;
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a === 169 && b === 254 ||
      a === 172 && b >= 16 && b <= 31 ||
      a === 192 && b === 168 ||
      a === 100 && b >= 64 && b <= 127 ||
      a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2) ||
      a === 198 && (b === 18 || b === 19 || (b === 51 && parts[2] === 100)) ||
      a === 203 && b === 0 && parts[2] === 113 ||
      a >= 224
    );
  }
  if (isIP(normalized) === 6) {
    const lower = normalized.toLowerCase();
    if (lower.startsWith("::ffff:")) {
      return isPublicIpAddress(lower.slice("::ffff:".length));
    }
    return !(
      lower === "::" ||
      lower === "::1" ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      /^fe[89ab]/.test(lower) ||
      lower.startsWith("2001:db8:")
    );
  }
  return false;
}

async function publicHttpUrl(url: string): Promise<URL | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  const hostname = normalizedHostname(parsed.hostname);
  if (
    hostname === "localhost" ||
    hostname === "localhost.localdomain" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  ) {
    return null;
  }
  if (isIP(hostname)) {
    return isPublicIpAddress(hostname) ? parsed : null;
  }
  try {
    const addresses = await lookup(hostname, { all: true });
    if (addresses.length === 0 || addresses.some((item) => !isPublicIpAddress(item.address))) {
      return null;
    }
  } catch {
    return null;
  }
  return parsed;
}

async function fetchPublicHttpUrl(
  url: string,
  init: RequestInit,
): Promise<Response | null> {
  let currentUrl = url;
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const parsed = await publicHttpUrl(currentUrl);
    if (!parsed) {
      return null;
    }
    const response = await fetch(parsed, {
      ...init,
      redirect: "manual",
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return response;
    }
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || redirectCount >= MAX_REDIRECTS) {
      return null;
    }
    currentUrl = new URL(location, parsed).toString();
  }
  return null;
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
    const response = await fetchPublicHttpUrl(url, {
      headers: {
        Accept: options.accept ?? "video/mp4,image/gif,image/*,*/*;q=0.8",
        "User-Agent": DEFAULT_USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!response) {
      return null;
    }

    if (!response.ok) {
      return null;
    }

    const mimeType = inferMimeType(response.url || url, response.headers.get("content-type"));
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

export async function fetchPublicText(
  url: string,
  options: {
    accept?: string;
    maxBytes?: number;
    timeoutMs?: number;
  } = {},
): Promise<string | null> {
  if (!isHttpUrl(url)) {
    return null;
  }

  const maxBytes = options.maxBytes ?? 750_000;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );

  try {
    const response = await fetchPublicHttpUrl(url, {
      headers: {
        Accept: options.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "User-Agent": DEFAULT_USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!response?.ok) {
      return null;
    }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      return null;
    }
    const bytes = await readResponseBufferWithLimit(response, maxBytes);
    return bytes ? bytes.toString("utf8") : null;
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
