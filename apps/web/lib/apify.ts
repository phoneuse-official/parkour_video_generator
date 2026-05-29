import "server-only";

import { runApifyActor } from "./_node/apifyRunner";
import { asNumber, pickFirstString } from "./_node/coerce";
import type { LinkedinMediaItem, LinkedinPost } from "./types";

const APIFY_ACTOR_ID = "Wpp1BZ6yGWjySadk3";
const APIFY_RUN_TIMEOUT_SEC = 180;

type ApifyDatasetItem = Record<string, unknown>;

function normalizeMedia(raw: unknown): LinkedinMediaItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw
    .map((item) => {
      if (!item || typeof item !== "object") {
        return null;
      }
      const record = item as Record<string, unknown>;
      return {
        type: pickFirstString(record, ["type", "mediaType", "kind"]) ?? "unknown",
        url: pickFirstString(record, ["url", "src", "mediaUrl"]),
        thumbnailUrl: pickFirstString(record, [
          "thumbnailUrl",
          "thumbnail",
          "previewUrl",
        ]),
      } satisfies LinkedinMediaItem;
    })
    .filter((item): item is LinkedinMediaItem => item !== null);
}

function normalizePost(sourceUrl: string, item: ApifyDatasetItem): LinkedinPost {
  const postText =
    pickFirstString(item, ["text", "postText", "content", "description"]) ?? "";

  if (!postText) {
    throw new Error("Apify returned a result without post text.");
  }

  return {
    sourcePlatform: "linkedin",
    sourceUrl,
    canonicalUrl: pickFirstString(item, ["url", "postUrl", "linkedinUrl"]),
    authorName: pickFirstString(item, ["authorName", "author", "fullName"]),
    authorHeadline: pickFirstString(item, [
      "authorHeadline",
      "headline",
      "authorTitle",
    ]),
    companyName: pickFirstString(item, [
      "companyName",
      "company",
      "organizationName",
    ]),
    postText,
    postDate: pickFirstString(item, ["postDate", "date", "timestamp"]),
    reactionCount: asNumber(item.reactionCount ?? item.likes ?? item.likeCount),
    commentCount: asNumber(item.commentCount ?? item.comments),
    shareCount: asNumber(item.shareCount ?? item.reposts),
    media: normalizeMedia(item.media ?? item.images ?? item.attachments),
    raw: item,
  };
}

function normalizeLinkedinUrl(input: string): string {
  const parsed = new URL(input.trim());
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

function isLikelyLinkedinPostUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /\/posts?\//.test(parsed.pathname) || /\/activity-/.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isLinkedinUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname.includes("linkedin.com");
  } catch {
    return false;
  }
}

export async function extractLinkedinPost(sourceUrl: string): Promise<LinkedinPost> {
  if (!isLinkedinUrl(sourceUrl)) {
    throw new Error("Please provide a valid LinkedIn URL.");
  }

  const normalizedUrl = normalizeLinkedinUrl(sourceUrl);
  if (!isLikelyLinkedinPostUrl(normalizedUrl)) {
    throw new Error(
      "Please paste a LinkedIn post URL, not a profile, company page, or search results page.",
    );
  }

  const urlCandidates = Array.from(new Set([normalizedUrl]));
  let lastError: Error | null = null;

  for (const candidate of urlCandidates) {
    try {
      const { items } = await runApifyActor({
        actorId: APIFY_ACTOR_ID,
        timeoutSec: APIFY_RUN_TIMEOUT_SEC,
        input: {
          urls: [candidate],
          limitPerSource: 1,
          deepScrape: true,
          rawData: false,
        },
      });

      if (items.length === 0) {
        throw new Error("Apify returned no results.");
      }

      return normalizePost(candidate, items[0]);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }

  throw new Error(
    `${lastError?.message ?? "Apify returned no results for this LinkedIn post."} Try removing tracking params, using the direct post URL, or paste the post text manually.`,
  );
}
