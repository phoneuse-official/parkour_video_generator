import "server-only";

import type {
  CandidatePost,
  DiscoveryConfig,
  DiscoveryProvider,
  ProviderScanResult,
} from "../types";

type BraveWebResult = {
  title?: string;
  url?: string;
  description?: string;
  age?: string;
  profile?: {
    name?: string;
    url?: string;
  };
};

type BraveWebPayload = {
  web?: {
    results?: BraveWebResult[];
  };
};

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/https?:\/\//g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
}

function sourceContext(query: string): CandidatePost["sourceContext"] {
  return { query };
}

function cleanSearchText(value: string | undefined): string {
  return (value ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function candidateFromResult(result: BraveWebResult, query: string): CandidatePost | null {
  const title = cleanSearchText(result.title);
  const description = cleanSearchText(result.description);
  if (!result.url || !title) {
    return null;
  }
  const text = [
    title,
    description,
    `Discovery query: ${query}`,
    result.age ? `Freshness: ${result.age}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  if (text.length < 80) {
    return null;
  }
  const nativeId = slug(result.url);
  return {
    id: `web:${nativeId}`,
    platform: "web",
    nativeId,
    url: result.url,
    authorHandle: null,
    authorDisplayName: result.profile?.name ?? null,
    postedAt: null,
    fetchedAt: new Date().toISOString(),
    title,
    text,
    metrics: {
      likes: null,
      comments: null,
      shares: null,
      reposts: null,
      upvotes: null,
      upvoteRatio: null,
      views: null,
    },
    sourceContext: sourceContext(query),
    flags: {},
    raw: result,
  };
}

function buildQueries(config: DiscoveryConfig): string[] {
  return Array.from(new Set(Object.values(config.web.searchQueries).flat()));
}

async function fetchQuery(params: {
  apiKey: string;
  query: string;
  config: DiscoveryConfig;
  signal: AbortSignal;
}): Promise<{ candidates: CandidatePost[]; errors: string[]; rateLimited: boolean }> {
  const errors: string[] = [];
  const candidates: CandidatePost[] = [];
  try {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", params.query);
    url.searchParams.set("count", String(Math.max(1, Math.min(10, params.config.web.maxResultsPerQuery))));
    url.searchParams.set("freshness", "pm");
    url.searchParams.set("safesearch", "moderate");

    const response = await fetch(url, {
      signal: params.signal,
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": params.apiKey,
      },
    });
    if (response.status === 429) {
      return { candidates, errors, rateLimited: true };
    }
    if (!response.ok) {
      errors.push(`${params.query}: HTTP ${response.status}`);
      return { candidates, errors, rateLimited: false };
    }

    const payload = (await response.json()) as BraveWebPayload;
    for (const item of payload.web?.results ?? []) {
      const candidate = candidateFromResult(item, params.query);
      if (candidate) {
        candidates.push(candidate);
      }
    }
  } catch (error) {
    errors.push(`${params.query}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { candidates, errors, rateLimited: false };
}

export const webProvider: DiscoveryProvider = {
  name: "web",
  async scan(config: DiscoveryConfig, context): Promise<ProviderScanResult> {
    if (config.web.mode === "disabled") {
      return {
        provider: "web",
        candidates: [],
        errors: [],
        rateLimited: false,
        disabled: true,
      };
    }

    const apiKey = process.env.BRAVE_SEARCH_API_KEY;
    if (!apiKey) {
      return {
        provider: "web",
        candidates: [],
        errors: ["BRAVE_SEARCH_API_KEY is not configured"],
        rateLimited: false,
        disabled: true,
      };
    }

    const seenIds = new Set(context.seenState.seenIds ?? []);
    const candidates: CandidatePost[] = [];
    const errors: string[] = [];
    let rateLimited = false;

    const queries = buildQueries(config);
    const concurrency = 4;
    let nextIndex = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, queries.length) }, async () => {
        while (!context.signal.aborted && Date.now() <= context.deadlineAt && nextIndex < queries.length) {
          const query = queries[nextIndex];
          nextIndex += 1;
          if (!query) {
            continue;
          }
          const result = await fetchQuery({ apiKey, query, config, signal: context.signal });
          errors.push(...result.errors);
          rateLimited ||= result.rateLimited;
          for (const candidate of result.candidates) {
            if (!seenIds.has(candidate.id)) {
              candidates.push(candidate);
              seenIds.add(candidate.id);
            }
          }
        }
      }),
    );
    if (context.signal.aborted || Date.now() > context.deadlineAt) {
      errors.push("timeout");
    }

    const maxCandidates = Math.max(20, config.web.maxResultsPerQuery * 6);
    const trimmedCandidates = candidates
      .sort((left, right) => {
        const leftText = `${left.title ?? ""} ${left.text}`.toLowerCase();
        const rightText = `${right.title ?? ""} ${right.text}`.toLowerCase();
        const score = (text: string) =>
          (/\b\d+(?:\.\d+)?\b|percent|billion|million|thousand/.test(text) ? 2 : 0) +
          (/\b(report|survey|study|data|index|salary|hiring|interview|coding|software engineer|ai)\b/.test(text) ? 2 : 0) +
          (/\bgoogle|meta|openai|anthropic|nvidia|microsoft|amazon|linkedin|shrm|reuters|bloomberg|fortune|cnbc\b/.test(text) ? 2 : 0);
        return score(rightText) - score(leftText);
      })
      .slice(0, maxCandidates);

    return {
      provider: "web",
      candidates: trimmedCandidates,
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
