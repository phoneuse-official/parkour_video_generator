import "server-only";

import { runApifyActor } from "@/lib/_node/apifyRunner";
import type {
  CandidatePost,
  DiscoveryConfig,
  DiscoveryProviderContext,
  DiscoveryProvider,
  ProviderScanResult,
} from "../types";

type XRecentSearchResponse = {
  data?: Array<{
    id: string;
    text: string;
    author_id?: string;
    created_at?: string;
    attachments?: {
      media_keys?: string[];
    };
    public_metrics?: {
      retweet_count?: number;
      reply_count?: number;
      like_count?: number;
      quote_count?: number;
      impression_count?: number;
    };
  }>;
  includes?: {
    media?: Array<{
      media_key: string;
      type?: string;
      url?: string;
      preview_image_url?: string;
      variants?: Array<{
        url?: string;
        content_type?: string;
        bit_rate?: number;
      }>;
    }>;
  };
  meta?: {
    newest_id?: string;
  };
};

const DEFAULT_X_APIFY_ACTOR_ID = "apidojo~tweet-scraper";
const X_HANDLE_PATTERN = /^[A-Za-z0-9_]{1,15}$/;
type CandidateMedia = NonNullable<CandidatePost["media"]>[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(item: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

function stringOrNumberField(item: Record<string, unknown>, keys: string[]): string {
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

function numberField(item: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value.replace(/,/g, ""));
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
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

function normalizeXHandle(value: string): string | null {
  const trimmed = value
    .trim()
    .replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, "")
    .replace(/^@/, "")
    .split(/[/?#]/)[0];

  return X_HANDLE_PATTERN.test(trimmed) ? trimmed : null;
}

function sourceContext(query: string): CandidatePost["sourceContext"] {
  const handle = query.startsWith("from:") ? normalizeXHandle(query.slice(5)) : null;
  return handle ? { query, handle } : { query };
}

function xSearchTerm(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  return /\b(filter:|min_faves:|min_retweets:|lang:|from:|url:|since:|until:)\b/i.test(trimmed)
    ? trimmed
    : `${trimmed} lang:en`;
}

function buildXSearchQueries(config: DiscoveryConfig): string[] {
  const keywordQueries = Object.values(config.x.searchQueries).flat().map(xSearchTerm).filter(Boolean);
  const handleQueries =
    process.env.DISCOVERY_X_INCLUDE_HANDLES === "1"
      ? Object.values(config.x.handles)
          .flat()
          .map((handle) => normalizeXHandle(handle))
          .filter((handle): handle is string => Boolean(handle))
          .map((handle) => `from:${handle}`)
      : [];

  return Array.from(new Set([...keywordQueries, ...handleQueries]));
}

function mediaType(value: string | undefined): NonNullable<CandidatePost["media"]>[number]["type"] {
  const normalized = (value ?? "").toLowerCase();
  if (normalized.includes("photo") || normalized.includes("image") || normalized.includes("jpg") || normalized.includes("png") || normalized.includes("webp")) {
    return "image";
  }
  if (normalized.includes("animated_gif") || normalized.includes("gif")) {
    return "gif";
  }
  if (normalized.includes("video") || normalized.includes("mp4") || normalized.includes("mpegurl")) {
    return "video";
  }
  return "unknown";
}

function mediaFromOfficial(
  tweet: NonNullable<XRecentSearchResponse["data"]>[number],
  mediaByKey: Map<string, NonNullable<NonNullable<XRecentSearchResponse["includes"]>["media"]>[number]>,
): CandidatePost["media"] {
  const media: NonNullable<CandidatePost["media"]> = [];
  for (const key of tweet.attachments?.media_keys ?? []) {
    const item = mediaByKey.get(key);
    if (!item) continue;
    const videoVariant = item.variants
      ?.filter((variant) => variant.url && /video\/mp4/i.test(variant.content_type ?? ""))
      .sort((left, right) => (right.bit_rate ?? 0) - (left.bit_rate ?? 0))[0];
    const url = item.url || videoVariant?.url || item.preview_image_url;
    if (!url) continue;
    media.push({
      url,
      type: mediaType(item.type || videoVariant?.content_type),
      previewUrl: item.preview_image_url,
      source: "x-official",
    });
  }
  return dedupeMedia(media);
}

function readString(item: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

function collectMediaRecords(value: unknown, records: Record<string, unknown>[]) {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectMediaRecords(item, records);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }

  const url = readString(value, [
    "url",
    "mediaUrl",
    "media_url",
    "media_url_https",
    "imageUrl",
    "image_url",
    "videoUrl",
    "video_url",
    "previewImageUrl",
    "preview_image_url",
    "thumbnailUrl",
    "thumbnail_url",
  ]);
  if (url) {
    records.push(value);
  }

  for (const key of ["media", "photos", "images", "videos", "variants", "extendedEntities", "entities", "attachments"]) {
    collectMediaRecords(value[key], records);
  }
}

function dedupeMedia(media: CandidateMedia[]): CandidatePost["media"] {
  const seen = new Set<string>();
  return media.filter((item) => {
    if (!item.url || seen.has(item.url)) {
      return false;
    }
    seen.add(item.url);
    return true;
  });
}

export function extractXMediaFromApifyItem(item: Record<string, unknown>): CandidatePost["media"] {
  const records: Record<string, unknown>[] = [];
  collectMediaRecords(item, records);
  const media: CandidateMedia[] = [];
  for (const record of records) {
    const url = readString(record, [
      "url",
      "mediaUrl",
      "media_url",
      "media_url_https",
      "imageUrl",
      "image_url",
      "videoUrl",
      "video_url",
      "previewImageUrl",
      "preview_image_url",
      "thumbnailUrl",
      "thumbnail_url",
    ]);
    const previewUrl = readString(record, [
      "previewImageUrl",
      "preview_image_url",
      "thumbnailUrl",
      "thumbnail_url",
      "mediaUrl",
      "media_url",
      "media_url_https",
    ]);
    if (!url) {
      continue;
    }
    media.push({
      url,
      type: mediaType(readString(record, ["type", "mediaType", "content_type"]) || url),
      previewUrl: previewUrl || undefined,
      source: "x-apify",
    });
  }
  return dedupeMedia(
    media,
  );
}

function candidateFromTweet(
  tweet: NonNullable<XRecentSearchResponse["data"]>[number],
  query: string,
  media: CandidatePost["media"] = [],
): CandidatePost {
  const metrics = tweet.public_metrics ?? {};
  return {
    id: `x:${tweet.id}`,
    platform: "x",
    nativeId: tweet.id,
    url: `https://x.com/i/web/status/${tweet.id}`,
    authorHandle: tweet.author_id ?? null,
    authorDisplayName: tweet.author_id ?? null,
    postedAt: tweet.created_at ?? null,
    fetchedAt: new Date().toISOString(),
    title: null,
    text: tweet.text,
    metrics: {
      likes: metrics.like_count ?? null,
      comments: metrics.reply_count ?? null,
      shares: metrics.quote_count ?? null,
      reposts: metrics.retweet_count ?? null,
      upvotes: null,
      upvoteRatio: null,
      views: metrics.impression_count ?? null,
    },
    media,
    sourceContext: sourceContext(query),
    flags: {
      reply: tweet.text.trim().startsWith("@"),
      repost: tweet.text.trim().startsWith("RT "),
    },
    raw: tweet,
  };
}

function candidateFromApify(item: Record<string, unknown>, query: string): CandidatePost | null {
  const author = nestedRecord(item, ["author", "user", "creator"]);
  const id =
    stringOrNumberField(item, ["id", "tweetId", "tweet_id", "rest_id"]) ||
    stringField(item, ["url", "tweetUrl", "twitterUrl"]);
  const text = stringField(item, [
    "text",
    "fullText",
    "full_text",
    "content",
    "tweetText",
    "body",
  ]);
  if (!id || !text) {
    return null;
  }
  const media = extractXMediaFromApifyItem(item);
  const url =
    stringField(item, ["url", "tweetUrl", "twitterUrl"]) ||
    `https://x.com/i/web/status/${id}`;
  const authorHandle = normalizeXHandle(
    stringField(item, ["username", "userName", "author", "authorUsername", "screenName"]) ||
      (author
        ? stringField(author, ["username", "userName", "screenName", "handle"])
        : ""),
  );

  return {
    id: `x:${id}`,
    platform: "x",
    nativeId: id,
    url,
    authorHandle,
    authorDisplayName:
      stringField(item, ["authorName", "name", "fullName", "displayName"]) ||
      (author ? stringField(author, ["name", "fullName", "displayName"]) : null),
    postedAt: stringField(item, ["createdAt", "created_at", "date", "timestamp"]) || null,
    fetchedAt: new Date().toISOString(),
    title: null,
    text,
    metrics: {
      likes: numberField(item, ["likes", "likeCount", "favoriteCount", "favorites"]),
      comments: numberField(item, ["replies", "replyCount", "comments", "commentCount"]),
      shares: numberField(item, ["quotes", "quoteCount", "shares", "shareCount"]),
      reposts: numberField(item, ["retweets", "retweetCount", "reposts", "repostCount"]),
      upvotes: null,
      upvoteRatio: null,
      views: numberField(item, ["views", "viewCount", "impressions", "impressionCount"]),
    },
    media,
    sourceContext: sourceContext(query),
    flags: {
      reply: text.trim().startsWith("@"),
      repost: text.trim().startsWith("RT "),
    },
    raw: item,
  };
}

async function appendApifyCandidates(params: {
  query: string;
  actorId: string;
  context: DiscoveryProviderContext;
  seenIds: Set<string>;
  candidates: CandidatePost[];
}): Promise<ProviderScanResult | null> {
  if (!params.actorId || !process.env.APIFY_API_TOKEN) {
    return {
      provider: "x",
      candidates: params.candidates,
      errors: ["X_APIFY_ACTOR_ID or APIFY_API_TOKEN missing"],
      rateLimited: false,
      disabled: true,
    };
  }

  const result = await runApifyActor({
    actorId: params.actorId,
    input: {
      searchTerms: [params.query],
      maxItems: Number(process.env.X_APIFY_MAX_ITEMS ?? 25),
      sort: process.env.X_APIFY_SORT ?? "Top",
      tweetLanguage: "en",
    },
    timeoutSec: Math.max(5, Math.floor((params.context.deadlineAt - Date.now()) / 1000)),
  });

  for (const item of result.items) {
    const candidate = candidateFromApify(item, params.query);
    if (
      candidate &&
      !candidate.flags.repost &&
      !candidate.flags.reply &&
      !params.seenIds.has(candidate.id)
    ) {
      params.candidates.push(candidate);
      params.seenIds.add(candidate.id);
    }
  }

  return null;
}

export const xProvider: DiscoveryProvider = {
  name: "x",
  async scan(config: DiscoveryConfig, context): Promise<ProviderScanResult> {
    if (config.x.mode === "disabled") {
      return {
        provider: "x",
        candidates: [],
        errors: [],
        rateLimited: false,
        disabled: true,
      };
    }

    const bearer = process.env.X_BEARER_TOKEN;
    const actorId = process.env.X_APIFY_ACTOR_ID || DEFAULT_X_APIFY_ACTOR_ID;
    const errors: string[] = [];
    const candidates: CandidatePost[] = [];
    const seenIds = new Set(context.seenState.seenIds ?? []);
    const cursors = { ...(context.seenState.cursors ?? {}) };
    let rateLimited = false;
    let officialCreditsDepleted = false;
    const queries = buildXSearchQueries(config);

    for (const query of queries) {
      if (context.signal.aborted || Date.now() > context.deadlineAt) {
        errors.push("timeout");
        break;
      }

      let triedApifyFallback = false;
      try {
        if (config.x.mode === "official") {
          if (officialCreditsDepleted && process.env.APIFY_API_TOKEN) {
            errors.push(`${query}: X API credits depleted; using Apify`);
            const disabledResult = await appendApifyCandidates({
              query,
              actorId,
              context,
              seenIds,
              candidates,
            });
            if (disabledResult) {
              return disabledResult;
            }
            continue;
          }

          if (!bearer) {
            return {
              provider: "x",
              candidates,
              errors: ["X_BEARER_TOKEN missing"],
              rateLimited: false,
              disabled: true,
            };
          }
          const sinceId = cursors[query];
          const params = new URLSearchParams({
            query: `${query} -is:retweet -is:reply lang:en`,
            max_results: "25",
            "tweet.fields": "created_at,public_metrics,author_id",
            expansions: "attachments.media_keys",
            "media.fields": "media_key,type,url,preview_image_url,variants",
          });
          if (sinceId) {
            params.set("since_id", sinceId);
          }
          const response = await fetch(`https://api.x.com/2/tweets/search/recent?${params}`, {
            signal: context.signal,
            headers: { Authorization: `Bearer ${bearer}` },
          });
          if (response.status === 429) {
            rateLimited = true;
            continue;
          }
          if (response.status === 402) {
            officialCreditsDepleted = true;
            if (process.env.APIFY_API_TOKEN) {
              errors.push(`${query}: X API returned HTTP 402; falling back to Apify`);
              triedApifyFallback = true;
              try {
                const disabledResult = await appendApifyCandidates({
                  query,
                  actorId,
                  context,
                  seenIds,
                  candidates,
                });
                if (disabledResult) {
                  return disabledResult;
                }
              } catch (fallbackError) {
                const fallbackMessage =
                  fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
                errors.push(`${query}: Apify fallback failed: ${fallbackMessage}`);
              }
              continue;
            }

            return {
              provider: "x",
              candidates,
              errors: ["X API returned HTTP 402; disabling X for this scan"],
              rateLimited: false,
              disabled: true,
              seenStatePatch: {
                seenIds: Array.from(seenIds),
                cursors,
                cooldownUntil: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
              },
            };
          }
          if (!response.ok) {
            errors.push(`${query}: HTTP ${response.status}`);
            continue;
          }
          const payload = (await response.json()) as XRecentSearchResponse;
          const mediaByKey = new Map(
            (payload.includes?.media ?? []).map((item) => [item.media_key, item]),
          );
          if (payload.meta?.newest_id) {
            cursors[query] = payload.meta.newest_id;
          }
          for (const tweet of payload.data ?? []) {
            const candidate = candidateFromTweet(tweet, query, mediaFromOfficial(tweet, mediaByKey));
            const engagement =
              (candidate.metrics.likes ?? 0) +
              (candidate.metrics.comments ?? 0) +
              (candidate.metrics.reposts ?? 0);
            if (engagement >= config.x.minEngagement && !seenIds.has(candidate.id)) {
              candidates.push(candidate);
              seenIds.add(candidate.id);
            }
          }
        } else if (config.x.mode === "apify") {
          const disabledResult = await appendApifyCandidates({
            query,
            actorId,
            context,
            seenIds,
            candidates,
          });
          if (disabledResult) {
            return disabledResult;
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("HTTP 402") && !triedApifyFallback) {
          officialCreditsDepleted = true;
          if (process.env.APIFY_API_TOKEN) {
            errors.push(`${query}: X provider returned HTTP 402; falling back to Apify`);
            triedApifyFallback = true;
            try {
              const disabledResult = await appendApifyCandidates({
                query,
                actorId,
                context,
                seenIds,
                candidates,
              });
              if (disabledResult) {
                return disabledResult;
              }
            } catch (fallbackError) {
              const fallbackMessage =
                fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
              errors.push(`${query}: Apify fallback failed: ${fallbackMessage}`);
            }
            continue;
          }

          return {
            provider: "x",
            candidates,
            errors: ["X provider returned HTTP 402; disabling X for this scan"],
            rateLimited: false,
            disabled: true,
            seenStatePatch: {
              seenIds: Array.from(seenIds),
              cursors,
              cooldownUntil: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
            },
          };
        }
        errors.push(`${query}: ${message}`);
      }
    }

    return {
      provider: "x",
      candidates,
      errors,
      rateLimited,
      disabled: false,
      seenStatePatch: {
        seenIds: Array.from(seenIds),
        cursors,
        cooldownUntil: rateLimited
          ? new Date(Date.now() + Math.min(config.scanCadenceMinutes * 2, 360) * 60 * 1000).toISOString()
          : undefined,
      },
    };
  },
};
