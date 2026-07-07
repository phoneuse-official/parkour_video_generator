import type { LinkedinMediaItem } from "@/lib/types";

export type SourceMediaType = "image" | "video" | "gif" | "unknown";

export type SourceMediaItem = {
  url: string;
  type: SourceMediaType;
  previewUrl?: string | null;
  source?: string | null;
};

const SOURCE_MEDIA_TYPES = new Set<SourceMediaType>([
  "image",
  "video",
  "gif",
  "unknown",
]);

function cleanUrl(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function cleanString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function cleanType(value: unknown): SourceMediaType {
  const normalized = typeof value === "string" ? value.toLowerCase() : "";
  return SOURCE_MEDIA_TYPES.has(normalized as SourceMediaType)
    ? normalized as SourceMediaType
    : "unknown";
}

export function normalizeSourceMedia(value: unknown, limit = 8): SourceMediaItem[] {
  if (!Array.isArray(value) || limit <= 0) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: SourceMediaItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") {
      continue;
    }
    const record = raw as Record<string, unknown>;
    const url = cleanUrl(record.url);
    if (!url || seen.has(url)) {
      continue;
    }
    seen.add(url);
    normalized.push({
      url,
      type: cleanType(record.type),
      previewUrl: cleanUrl(record.previewUrl) ?? cleanUrl(record.thumbnailUrl),
      source: cleanString(record.source),
    });
    if (normalized.length >= limit) {
      break;
    }
  }
  return normalized;
}

export function sourceMediaToSocialMedia(value: unknown): LinkedinMediaItem[] {
  return normalizeSourceMedia(value).map((item) => ({
    type: item.type,
    url: item.url,
    thumbnailUrl: item.previewUrl ?? null,
  }));
}
