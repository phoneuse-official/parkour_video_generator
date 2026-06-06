import "server-only";

const BRAVE_API_URL = "https://api.search.brave.com/res/v1/images/search";
const BRAVE_QUOTA_BACKOFF_MS = 6 * 60 * 60 * 1000;
const SEARCH_TIMEOUT_MS = Math.max(
  3_000,
  Number(process.env.BROLL_SEARCH_TIMEOUT_MS ?? 12_000) || 12_000,
);
let braveImageSearchDisabledUntil = 0;
let braveImageSearchProbeInFlight: Promise<void> | null = null;

export type BraveImageCandidate = {
  id: string;
  title: string;
  pageUrl: string;
  source: string;
  imageUrl: string;
  thumbnailUrl: string | null;
  width: number | null;
  height: number | null;
  confidence: string | null;
};

type BravePayload = {
  results?: Array<{
    title?: string;
    url?: string;
    source?: string;
    confidence?: string;
    thumbnail?: {
      src?: string;
      width?: number;
      height?: number;
    };
    properties?: {
      url?: string;
      width?: number;
      height?: number;
    };
  }>;
};

function getBraveApiKey(): string | null {
  return process.env.BRAVE_SEARCH_API_KEY ?? null;
}

export async function searchBraveImages(
  query: string,
  count = 6,
): Promise<BraveImageCandidate[]> {
  const apiKey = getBraveApiKey();
  if (!apiKey || query.trim() === "") {
    return [];
  }
  if (Date.now() < braveImageSearchDisabledUntil) {
    return [];
  }
  if (braveImageSearchProbeInFlight) {
    await braveImageSearchProbeInFlight;
    if (Date.now() < braveImageSearchDisabledUntil) {
      return [];
    }
  }

  const url = new URL(BRAVE_API_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));
  url.searchParams.set("country", "US");
  url.searchParams.set("search_lang", "en");
  url.searchParams.set("safesearch", "strict");

  let resolveProbe = () => {};
  const currentProbe = new Promise<void>((resolve) => {
    resolveProbe = resolve;
  });
  braveImageSearchProbeInFlight = currentProbe;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "Accept-Encoding": "gzip",
        "X-Subscription-Token": apiKey,
      },
    });
  } finally {
    clearTimeout(timeout);
    resolveProbe();
    if (braveImageSearchProbeInFlight === currentProbe) {
      braveImageSearchProbeInFlight = null;
    }
  }

  if (!response.ok) {
    const body = await response.text();
    if (response.status === 402 || /usage[_ ]limit|quota/i.test(body)) {
      braveImageSearchDisabledUntil = Date.now() + BRAVE_QUOTA_BACKOFF_MS;
    }
    throw new Error(`Brave image search failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as BravePayload;
  const seen = new Set<string>();

  return (payload.results ?? [])
    .map((result, index) => {
      const imageUrl =
        result.properties?.url?.trim() || result.thumbnail?.src?.trim();
      if (!imageUrl) {
        return null;
      }

      return {
        id: `candidate-${index + 1}`,
        title: result.title?.trim() || "Untitled image",
        pageUrl: result.url?.trim() || "",
        source: result.source?.trim() || "unknown",
        imageUrl,
        thumbnailUrl: result.thumbnail?.src?.trim() || null,
        width: result.properties?.width ?? result.thumbnail?.width ?? null,
        height: result.properties?.height ?? result.thumbnail?.height ?? null,
        confidence: result.confidence?.trim() || null,
      } satisfies BraveImageCandidate;
    })
    .filter((candidate): candidate is BraveImageCandidate => {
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
