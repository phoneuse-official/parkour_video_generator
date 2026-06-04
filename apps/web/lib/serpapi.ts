import "server-only";

const SERPAPI_BASE_URL = "https://serpapi.com/search.json";
const SEARCH_TIMEOUT_MS = Math.max(
  3_000,
  Number(process.env.BROLL_SEARCH_TIMEOUT_MS ?? 12_000) || 12_000,
);
let quotaExhausted = false;

export type SerpApiImageCandidate = {
  id: string;
  title: string;
  pageUrl: string;
  source: string;
  imageUrl: string;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
};

type SerpApiPayload = {
  images_results?: Array<{
    title?: string;
    link?: string;
    original?: string;
    thumbnail?: string;
    source?: string;
    original_width?: number;
    original_height?: number;
  }>;
};

function getSerpApiKey(): string | null {
  return process.env.SERPAPI_API_KEY ?? null;
}

export async function searchSerpApiImages(
  query: string,
  count = 6,
): Promise<SerpApiImageCandidate[]> {
  const apiKey = getSerpApiKey();
  if (!apiKey || quotaExhausted || query.trim() === "") {
    return [];
  }

  const url = new URL(SERPAPI_BASE_URL);
  url.searchParams.set("engine", "google_images");
  url.searchParams.set("q", query);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("num", String(count));
  url.searchParams.set("safe", "active");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const body = await response.text();
    if (response.status === 429) {
      quotaExhausted = true;
      console.warn("[broll] SerpAPI quota exhausted — falling back to Brave/DALL-E for ALL future searches this session. Rotate or top up SERPAPI_API_KEY.");
    }
    throw new Error(`SerpAPI image search failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as SerpApiPayload;
  const seen = new Set<string>();

  return (payload.images_results ?? [])
    .map((item, index) => {
      const imageUrl = item.original?.trim();
      if (!imageUrl) {
        return null;
      }

      return {
        id: `serp-${index + 1}`,
        title: item.title?.trim() || "Untitled image",
        pageUrl: item.link?.trim() || "",
        source: item.source?.trim() || "unknown",
        imageUrl,
        thumbnailUrl: item.thumbnail?.trim() || null,
        width: item.original_width ?? null,
        height: item.original_height ?? null,
      } satisfies SerpApiImageCandidate;
    })
    .filter((candidate): candidate is SerpApiImageCandidate => {
      if (!candidate) {
        return false;
      }
      if (seen.has(candidate.imageUrl)) {
        return false;
      }
      seen.add(candidate.imageUrl);
      return true;
    });
}
