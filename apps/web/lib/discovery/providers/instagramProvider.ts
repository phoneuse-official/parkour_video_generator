import "server-only";

import { runApifyActor } from "@/lib/_node/apifyRunner";
import type {
  CandidatePost,
  DiscoveryConfig,
  DiscoveryProvider,
  DiscoveryProviderContext,
  ProviderScanResult,
} from "../types";

const DEFAULT_INSTAGRAM_SEARCH_REELS_ACTOR_ID = "data-slayer/instagram-search-reels";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nestedRecord(item: Record<string, unknown>, keys: string[]): Record<string, unknown> | null {
  for (const key of keys) {
    const value = item[key];
    if (isRecord(value)) {
      return value;
    }
  }
  return null;
}

function stringField(item: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function parseCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.round(value));
  }
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  const normalized = value.trim().toLowerCase().replace(/,/g, "");
  const match = normalized.match(/^(\d+(?:\.\d+)?)\s*([kmb])?$/);
  if (!match) {
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : null;
  }
  const base = Number(match[1]);
  const multiplier = match[2] === "b" ? 1_000_000_000 : match[2] === "m" ? 1_000_000 : match[2] === "k" ? 1_000 : 1;
  return Math.max(0, Math.round(base * multiplier));
}

function numberField(item: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const parsed = parseCount(item[key]);
    if (parsed !== null) {
      return parsed;
    }
  }
  return null;
}

function instagramShortcodeFromUrl(value: string): string {
  const match = value.match(/instagram\.com\/(?:reel|p|tv)\/([^/?#]+)/i);
  return match?.[1] ?? "";
}

function candidateId(value: string): string {
  return value
    .replace(/^https?:\/\//i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
}

type CandidateMedia = NonNullable<CandidatePost["media"]>[number];

function readUrl(value: unknown): string {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim())
    ? value.trim()
    : "";
}

function mediaTypeFromUrl(url: string, fallback: CandidateMedia["type"]): CandidateMedia["type"] {
  if (/\.(mp4|mov|webm)(?:$|\?)/i.test(url)) return "video";
  if (/\.gif(?:$|\?)/i.test(url)) return "gif";
  if (/\.(jpe?g|png|webp)(?:$|\?)/i.test(url)) return "image";
  return fallback;
}

function pushMedia(
  media: CandidateMedia[],
  url: string,
  type: CandidateMedia["type"],
  previewUrl?: string,
) {
  if (!url) {
    return;
  }
  media.push({
    url,
    type: mediaTypeFromUrl(url, type),
    previewUrl: previewUrl || undefined,
    source: "instagram",
  });
}

function mediaFromImageVersions(item: Record<string, unknown>): string {
  const imageVersions = nestedRecord(item, ["image_versions", "imageVersions", "displayUrl"]);
  if (!imageVersions) {
    return "";
  }
  const items = imageVersions.items;
  if (Array.isArray(items)) {
    for (const image of items) {
      if (isRecord(image)) {
        const url = readUrl(image.url);
        if (url) {
          return url;
        }
      }
    }
  }
  const additional = nestedRecord(imageVersions, ["additional_items", "additionalItems"]);
  const firstFrame = additional ? nestedRecord(additional, ["first_frame", "firstFrame", "igtv_first_frame"]) : null;
  return firstFrame ? readUrl(firstFrame.url) : "";
}

function bestInstagramVideoUrl(item: Record<string, unknown>): string {
  const direct = readUrl(item.video_url) || readUrl(item.videoUrl);
  if (direct) {
    return direct;
  }
  const versions = item.video_versions ?? item.videoVersions;
  if (Array.isArray(versions)) {
    for (const version of versions) {
      if (isRecord(version)) {
        const url = readUrl(version.url);
        if (url) {
          return url;
        }
      }
    }
  }
  const clips = nestedRecord(item, ["clips_metadata", "clipsMetadata"]);
  const originalSound = clips ? nestedRecord(clips, ["original_sound_info", "originalSoundInfo"]) : null;
  return originalSound ? readUrl(originalSound.progressive_download_url) : "";
}

export function extractInstagramMediaFromApifyItem(item: Record<string, unknown>): CandidatePost["media"] {
  const raw = nestedRecord(item, ["rawData", "raw"]) ?? {};
  const previewUrl =
    readUrl(item.thumbnail_url) ||
    readUrl(item.thumbnailUrl) ||
    readUrl(item.display_url) ||
    readUrl(item.displayUrl) ||
    mediaFromImageVersions(item) ||
    mediaFromImageVersions(raw);
  const videoUrl =
    bestInstagramVideoUrl(item) ||
    bestInstagramVideoUrl(raw) ||
    readUrl(item.video_url) ||
    readUrl(raw.video_url);
  const media: CandidateMedia[] = [];
  pushMedia(media, videoUrl, "video", previewUrl);
  pushMedia(media, previewUrl, "image", previewUrl);

  const seen = new Set<string>();
  return media.filter((entry) => {
    if (seen.has(entry.url)) {
      return false;
    }
    seen.add(entry.url);
    return true;
  });
}

/** Short human title for list UIs: the caption's descriptive sentence without
 * the #hashtag/@mention spam. The FULL caption still goes into `text` for
 * search/analysis, so nothing is lost by keeping `title` concise. */
function conciseInstagramTitle(caption: string, nativeId: string): string {
  let base = caption
    .replace(/[#＃][\p{L}\p{N}_]+/gu, " ")
    .replace(/[@＠][\p{L}\p{N}_.]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!base) {
    // Caption was nothing but tags — surface the tag words themselves.
    base = caption.replace(/[#＃@＠]/gu, " ").replace(/\s+/g, " ").trim();
  }
  if (!base) return `Instagram reel ${nativeId}`;
  if (base.length <= 80) return base;
  const cut = base.slice(0, 80);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > 40 ? lastSpace : 80).trimEnd()}…`;
}

function captionText(item: Record<string, unknown>, raw: Record<string, unknown>): string {
  const caption = nestedRecord(item, ["caption"]);
  return (
    stringField(item, ["captionText", "caption", "description", "title", "text"]) ||
    (caption ? stringField(caption, ["text"]) : "") ||
    stringField(raw, ["caption", "description", "title", "text"])
  ).slice(0, 1600);
}

function buildText(params: {
  caption: string;
  transcript: string;
  query: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
}): string {
  return [
    params.caption,
    params.transcript ? `Transcript: ${params.transcript}` : "",
    `Discovery query: ${params.query}`,
    params.views !== null ? `Instagram plays/views: ${params.views}` : "",
    params.likes !== null ? `Likes: ${params.likes}` : "",
    params.comments !== null ? `Comments: ${params.comments}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function candidateFromItem(
  item: Record<string, unknown>,
  query: string,
  minViews: number,
): CandidatePost | null {
  const raw = nestedRecord(item, ["rawData", "raw"]) ?? {};
  const metricsRecord = nestedRecord(item, ["metrics"]) ?? {};
  const sourceUrl =
    stringField(item, ["sourceUrl", "instagramUrl", "reel_url", "url", "permalink", "webpage_url"]) ||
    stringField(raw, ["instagramUrl", "reel_url", "url", "permalink", "webpage_url"]);
  const shortcode =
    stringField(item, ["shortcode", "shortCode", "code", "id"]) ||
    instagramShortcodeFromUrl(sourceUrl) ||
    stringField(raw, ["shortcode", "shortCode", "code", "id"]);
  const url = sourceUrl || (shortcode ? `https://www.instagram.com/reel/${shortcode}/` : "");
  if (!url) {
    return null;
  }

  const views =
    numberField(item, ["views", "viewCount", "view_count", "videoViewCount", "ig_view_count"]) ??
    numberField(metricsRecord, ["views", "viewCount", "view_count", "videoViewCount", "ig_view_count"]) ??
    numberField(item, ["plays", "playCount", "play_count", "videoPlayCount", "ig_play_count"]) ??
    numberField(metricsRecord, ["plays", "playCount", "play_count", "videoPlayCount", "ig_play_count"]);
  if ((views ?? 0) < minViews) {
    return null;
  }

  const caption = captionText(item, raw);
  const transcript = stringField(item, ["transcriptText", "transcript", "raw_transcript"]) ||
    stringField(raw, ["transcript", "raw_transcript"]);
  const likes =
    numberField(item, ["likes", "likeCount", "like_count", "likesCount"]) ??
    numberField(metricsRecord, ["likes", "likeCount", "like_count", "likesCount"]);
  const comments =
    numberField(item, ["comments", "commentCount", "comment_count", "commentsCount"]) ??
    numberField(metricsRecord, ["comments", "commentCount", "comment_count", "commentsCount"]);
  const shares =
    numberField(item, ["shares", "shareCount", "share_count", "reshareCount"]) ??
    numberField(metricsRecord, ["shares", "shareCount", "share_count", "reshareCount"]);
  const authorHandle =
    stringField(item, ["account", "ownerUsername", "username", "uploader", "channel"]) ||
    stringField(raw, ["ownerUsername", "username", "uploader", "channel"]);
  const text = buildText({ caption, transcript, query, views, likes, comments });
  if (!text) {
    return null;
  }

  const nativeId = shortcode || candidateId(url);
  const media = extractInstagramMediaFromApifyItem(item);
  return {
    id: `instagram:${nativeId}`,
    platform: "instagram",
    nativeId,
    url,
    authorHandle: authorHandle || null,
    authorDisplayName: authorHandle || null,
    postedAt: stringField(item, ["postedAt", "publishedAt", "timestamp", "upload_date", "taken_at_date", "taken_at_iso"]) || null,
    fetchedAt: new Date().toISOString(),
    title: conciseInstagramTitle(caption, nativeId),
    text,
    metrics: {
      likes,
      comments,
      shares,
      reposts: null,
      upvotes: null,
      upvoteRatio: null,
      views,
    },
    sourceContext: { query },
    media,
    flags: {},
    raw: item,
  };
}

function buildQueries(config: DiscoveryConfig): string[] {
  return Array.from(new Set(Object.values(config.instagram.searchQueries).flat()));
}

async function appendQueryCandidates(params: {
  query: string;
  actorId: string;
  config: DiscoveryConfig;
  context: DiscoveryProviderContext;
  seenIds: Set<string>;
  candidates: CandidatePost[];
}): Promise<void> {
  const timeoutSec = Math.max(5, Math.floor((params.context.deadlineAt - Date.now()) / 1000));
  const result = await runApifyActor({
    actorId: params.actorId,
    input: {
      query: params.query,
      maxPages: Math.max(1, Math.min(20, params.config.instagram.maxPagesPerQuery)),
    },
    timeoutSec,
  });

  for (const item of result.items) {
    const candidate = candidateFromItem(item, params.query, params.config.instagram.minViews);
    if (candidate && !params.seenIds.has(candidate.id)) {
      params.candidates.push(candidate);
      params.seenIds.add(candidate.id);
    }
  }
}

export const instagramProvider: DiscoveryProvider = {
  name: "instagram",
  async scan(config: DiscoveryConfig, context): Promise<ProviderScanResult> {
    const actorId =
      process.env.DISCOVERY_INSTAGRAM_APIFY_ACTOR_ID ||
      process.env.INSTAGRAM_SEARCH_REELS_APIFY_ACTOR_ID ||
      DEFAULT_INSTAGRAM_SEARCH_REELS_ACTOR_ID;
    if (config.instagram.mode === "disabled" || !process.env.APIFY_API_TOKEN || !actorId) {
      return {
        provider: "instagram",
        candidates: [],
        errors: [],
        rateLimited: false,
        disabled: true,
      };
    }

    const errors: string[] = [];
    const candidates: CandidatePost[] = [];
    const seenIds = new Set(context.seenState.seenIds ?? []);
    const queries = buildQueries(config);
    let rateLimited = false;

    for (const query of queries) {
      if (context.signal.aborted || Date.now() > context.deadlineAt) {
        errors.push("timeout");
        break;
      }
      try {
        await appendQueryCandidates({ query, actorId, config, context, seenIds, candidates });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${query}: ${message}`);
        if (/429|rate limit|quota/i.test(message)) {
          rateLimited = true;
        }
      }
    }

    return {
      provider: "instagram",
      candidates,
      errors,
      rateLimited,
      disabled: false,
      seenStatePatch: {
        seenIds: Array.from(seenIds),
        cooldownUntil: rateLimited
          ? new Date(Date.now() + Math.min(config.scanCadenceMinutes * 2, 360) * 60 * 1000).toISOString()
          : undefined,
      },
    };
  },
};
