import { createHmac, randomBytes } from "node:crypto";
import path from "node:path";

export const HARD_AD_DIRECT_UPLOAD_PATH = "/api/direct-upload/hard-ad";
export const SOURCE_DIRECT_UPLOAD_PATH = "/api/direct-upload/source";
export const HARD_AD_UPLOAD_MAX_BYTES = 1_000_000_000;
export const HARD_AD_UPLOAD_TICKET_TTL_SECONDS = 5 * 60;

export type HardAdUploadTicketClaims = {
  v: 1;
  scope: "hard-ad-upload";
  exp: number;
  jti: string;
  origin: string;
  aud: string;
  fileName: string;
  contentType: string;
  fileBytes: number;
  label: string;
  brand: string;
  variant: string;
};

export type SourceUploadTicketClaims = Omit<HardAdUploadTicketClaims, "scope" | "label" | "brand" | "variant"> & {
  scope: "source-upload";
};

function base64Url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

function normalizedOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function ticketSecret(): string {
  return process.env.HARD_AD_UPLOAD_TICKET_SECRET?.trim() ?? "";
}

export function directUploadTargetOrigin(): string | null {
  const candidates = [
    process.env.NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE,
    process.env.PUBLIC_GENERATED_ORIGIN,
    process.env.PRODUCTION_WORKER_BASE_URL,
    ...(process.env.NODE_ENV === "production"
      ? []
      : [process.env.NEXT_PUBLIC_VIDEO_WORKER_BASE, process.env.VIDEO_WORKER_BASE]),
  ];
  for (const candidate of candidates) {
    if (!candidate?.trim()) continue;
    const origin = normalizedOrigin(candidate.trim());
    if (origin) return origin;
  }
  return null;
}

export function issueHardAdUploadTicket(params: {
  sourceOrigin: string;
  targetOrigin: string;
  fileName: string;
  contentType: string;
  fileBytes: number;
  label: string;
  brand?: string;
  variant?: string;
  nowSeconds?: number;
}): { uploadUrl: string; token: string; expiresAt: string } {
  const secret = ticketSecret();
  if (secret.length < 32) throw new Error("Hard-ad upload ticket signing is unavailable.");
  const origin = normalizedOrigin(params.sourceOrigin);
  const aud = normalizedOrigin(params.targetOrigin);
  if (!origin || !aud) throw new Error("Hard-ad upload origin is invalid.");
  if (!Number.isInteger(params.fileBytes) || params.fileBytes <= 0 || params.fileBytes > HARD_AD_UPLOAD_MAX_BYTES) {
    throw new Error("Hard-ad file size is outside the supported range.");
  }
  const fileName = path.basename(params.fileName).slice(0, 180);
  if (!/\.(mp4|mov|m4v|webm)$/i.test(fileName)) {
    throw new Error("Upload an MP4, MOV, M4V, or WEBM hard-ad video.");
  }
  const nowSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const claims: HardAdUploadTicketClaims = {
    v: 1,
    scope: "hard-ad-upload",
    exp: nowSeconds + HARD_AD_UPLOAD_TICKET_TTL_SECONDS,
    jti: randomBytes(16).toString("hex"),
    origin,
    aud,
    fileName,
    contentType: params.contentType.slice(0, 120) || "application/octet-stream",
    fileBytes: params.fileBytes,
    label: params.label.trim().slice(0, 120),
    brand: (params.brand ?? "").trim().slice(0, 120),
    variant: (params.variant ?? "").trim().slice(0, 120),
  };
  if (!claims.label) throw new Error("Hard-ad name is required.");
  const payload = base64Url(JSON.stringify(claims));
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return {
    uploadUrl: new URL(HARD_AD_DIRECT_UPLOAD_PATH, aud).toString(),
    token: `${payload}.${signature}`,
    expiresAt: new Date(claims.exp * 1000).toISOString(),
  };
}

export function issueSourceUploadTicket(params: {
  sourceOrigin: string;
  targetOrigin: string;
  fileName: string;
  contentType: string;
  fileBytes: number;
  nowSeconds?: number;
}): { uploadUrl: string; token: string; expiresAt: string } {
  const secret = ticketSecret();
  if (secret.length < 32) throw new Error("Source upload ticket signing is unavailable.");
  const origin = normalizedOrigin(params.sourceOrigin);
  const aud = normalizedOrigin(params.targetOrigin);
  if (!origin || !aud) throw new Error("Source upload origin is invalid.");
  if (!Number.isInteger(params.fileBytes) || params.fileBytes <= 0 || params.fileBytes > HARD_AD_UPLOAD_MAX_BYTES) {
    throw new Error("Source file size is outside the supported range.");
  }
  const fileName = path.basename(params.fileName).slice(0, 180);
  if (!/\.(mp4|mov|m4v|webm)$/i.test(fileName)) {
    throw new Error("Upload an MP4, MOV, M4V, or WEBM source video.");
  }
  const nowSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const claims: SourceUploadTicketClaims = {
    v: 1,
    scope: "source-upload",
    exp: nowSeconds + HARD_AD_UPLOAD_TICKET_TTL_SECONDS,
    jti: randomBytes(16).toString("hex"),
    origin,
    aud,
    fileName,
    contentType: params.contentType.slice(0, 120) || "application/octet-stream",
    fileBytes: params.fileBytes,
  };
  const payload = base64Url(JSON.stringify(claims));
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return {
    uploadUrl: new URL(SOURCE_DIRECT_UPLOAD_PATH, aud).toString(),
    token: `${payload}.${signature}`,
    expiresAt: new Date(claims.exp * 1000).toISOString(),
  };
}
