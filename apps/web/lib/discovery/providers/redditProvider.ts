import "server-only";

import type {
  CandidatePost,
  DiscoveryConfig,
  DiscoveryProvider,
  ProviderScanResult,
} from "../types";

type RedditChild = {
  data?: {
    id?: string;
    subreddit?: string;
    title?: string;
    selftext?: string;
    author?: string;
    permalink?: string;
    url?: string;
    created_utc?: number;
    score?: number;
    ups?: number;
    upvote_ratio?: number;
    num_comments?: number;
    over_18?: boolean;
    stickied?: boolean;
  };
};

type RedditListing = {
  data?: {
    children?: RedditChild[];
  };
};

function toCandidate(child: RedditChild): CandidatePost | null {
  const data = child.data;
  if (!data?.id || !data.subreddit || data.over_18 || data.stickied) {
    return null;
  }
  if (!data.title && !data.selftext) {
    return null;
  }
  if (!data.author || data.author === "[deleted]") {
    return null;
  }

  const url = data.permalink
    ? `https://www.reddit.com${data.permalink}`
    : data.url ?? `https://www.reddit.com/r/${data.subreddit}/comments/${data.id}`;

  return {
    id: `reddit:${data.id}`,
    platform: "reddit",
    nativeId: data.id,
    url,
    authorHandle: data.author,
    authorDisplayName: data.author,
    postedAt: data.created_utc ? new Date(data.created_utc * 1000).toISOString() : null,
    fetchedAt: new Date().toISOString(),
    title: data.title ?? null,
    text: [data.title, data.selftext].filter(Boolean).join("\n\n"),
    metrics: {
      likes: null,
      comments: data.num_comments ?? null,
      shares: null,
      reposts: null,
      upvotes: data.ups ?? data.score ?? null,
      upvoteRatio: data.upvote_ratio ?? null,
      views: null,
    },
    sourceContext: { subreddit: data.subreddit },
    flags: {
      over18: data.over_18,
      stickied: data.stickied,
    },
    raw: data,
  };
}

export const redditProvider: DiscoveryProvider = {
  name: "reddit",
  async scan(config: DiscoveryConfig, context): Promise<ProviderScanResult> {
    if (config.reddit.mode === "disabled") {
      return {
        provider: "reddit",
        candidates: [],
        errors: [],
        rateLimited: false,
        disabled: true,
      };
    }

    const errors: string[] = [];
    const candidates: CandidatePost[] = [];
    const seenIds = new Set(context.seenState.seenIds ?? []);
    let rateLimited = false;
    const subreddits = Array.from(
      new Set(Object.values(config.reddit.subreddits).flat()),
    );

    for (const subreddit of subreddits) {
      for (const sort of config.reddit.sorts) {
        if (context.signal.aborted || Date.now() > context.deadlineAt) {
          errors.push("timeout");
          break;
        }
        try {
          const response = await fetch(
            `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/${sort}.json?limit=${config.reddit.limitPerSubredditSort}`,
            {
              signal: context.signal,
              headers: {
                "User-Agent": "minicraft-parkour-discovery/0.1 by local-user",
                Accept: "application/json",
              },
            },
          );
          if (response.status === 429) {
            rateLimited = true;
            continue;
          }
          if (!response.ok) {
            errors.push(`${subreddit}/${sort}: HTTP ${response.status}`);
            continue;
          }
          const listing = (await response.json()) as RedditListing;
          for (const child of listing.data?.children ?? []) {
            const candidate = toCandidate(child);
            if (candidate && !seenIds.has(candidate.id)) {
              candidates.push(candidate);
              seenIds.add(candidate.id);
            }
          }
        } catch (error) {
          errors.push(
            `${subreddit}/${sort}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }

    return {
      provider: "reddit",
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
