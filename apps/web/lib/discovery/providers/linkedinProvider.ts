import "server-only";

import { runApifyActor } from "@/lib/_node/apifyRunner";
import type {
  CandidatePost,
  DiscoveryConfig,
  DiscoveryProvider,
  ProviderScanResult,
} from "../types";

function stringField(item: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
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
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return null;
}

function candidateFromItem(item: Record<string, unknown>, targetUrl: string): CandidatePost | null {
  const url = stringField(item, [
    "url",
    "postUrl",
    "postURL",
    "linkedinUrl",
    "link",
    "shareUrl",
    "activityUrl",
  ]);
  const id = stringField(item, [
    "id",
    "postId",
    "urn",
    "activityId",
    "entityUrn",
    "updateUrn",
    "postUrn",
    "activityUrn",
  ]) || url;
  const text = stringField(item, [
    "text",
    "postText",
    "content",
    "commentary",
    "description",
    "title",
  ]);
  if (!id || !text) {
    return null;
  }

  return {
    id: `linkedin:${id.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80)}`,
    platform: "linkedin",
    nativeId: id,
    url: url || targetUrl,
    authorHandle: targetUrl,
    authorDisplayName:
      stringField(item, ["authorName", "author", "profileName", "companyName"]) ||
      targetUrl,
    postedAt: stringField(item, ["postedAt", "date", "createdAt", "time"]) || null,
    fetchedAt: new Date().toISOString(),
    title: stringField(item, ["title", "headline"]) || null,
    text,
    metrics: {
      likes: numberField(item, ["likes", "reactionCount", "reactions", "numLikes"]),
      comments: numberField(item, ["comments", "commentCount", "numComments"]),
      shares: numberField(item, ["shares", "shareCount", "numShares"]),
      reposts: null,
      upvotes: null,
      upvoteRatio: null,
      views: numberField(item, ["views", "viewCount", "impressions"]),
    },
    sourceContext: { handle: targetUrl },
    flags: {},
    raw: item,
  };
}

function buildActorInput(targetUrls: string[]) {
  return {
    targetUrls,
    maxPosts: Number(process.env.LINKEDIN_APIFY_MAX_POSTS ?? 5),
    includeQuotePosts: true,
    includeReposts: true,
    scrapeReactions: false,
    maxReactions: 5,
    postNestedReactions: false,
    scrapeComments: false,
    maxComments: 5,
    postNestedComments: false,
  };
}

export const linkedinProvider: DiscoveryProvider = {
  name: "linkedin",
  async scan(config: DiscoveryConfig, context): Promise<ProviderScanResult> {
    const actorId = process.env.LINKEDIN_APIFY_ACTOR_ID || "A3cAPGpwBEG8RJwse";
    const targetUrls = Array.from(new Set(Object.values(config.linkedin.handles).flat()));
    if (
      config.linkedin.mode === "disabled" ||
      !process.env.APIFY_API_TOKEN ||
      !actorId ||
      targetUrls.length === 0
    ) {
      return {
        provider: "linkedin",
        candidates: [],
        errors: [],
        rateLimited: false,
        disabled: true,
      };
    }

    const errors: string[] = [];
    const candidates: CandidatePost[] = [];
    const seenIds = new Set(context.seenState.seenIds ?? []);

    if (context.signal.aborted || Date.now() > context.deadlineAt) {
      errors.push("timeout");
    } else {
      try {
        const result = await runApifyActor({
          actorId,
          input: buildActorInput(targetUrls),
          timeoutSec: Math.max(5, Math.floor((context.deadlineAt - Date.now()) / 1000)),
        });
        for (const item of result.items) {
          const sourceUrl =
            stringField(item, ["inputUrl", "targetUrl", "profileUrl", "companyUrl"]) ||
            targetUrls[0] ||
            "";
          const candidate = candidateFromItem(item, sourceUrl);
          if (candidate && !seenIds.has(candidate.id)) {
            candidates.push(candidate);
            seenIds.add(candidate.id);
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(message);
      }
    }

    return {
      provider: "linkedin",
      candidates,
      errors,
      rateLimited: errors.some((error) => error.includes("429")),
      disabled: false,
      seenStatePatch: {
        seenIds: Array.from(seenIds),
      },
    };
  },
};
