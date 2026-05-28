import "server-only";

const GIPHY_BASE_URL = "https://api.giphy.com/v1/gifs/search";

export type GiphyCandidate = {
  id: string;
  title: string;
  gifUrl: string;
  mp4Url: string;
  previewMp4Url: string;
  width: number;
  height: number;
  source: "giphy";
};

type GiphyPayload = {
  data?: Array<{
    id?: string;
    title?: string;
    images?: {
      original?: { url?: string; mp4?: string; width?: string; height?: string };
      preview?: { mp4?: string };
    };
  }>;
};

function getGiphyApiKey(): string | null {
  return process.env.GIPHY_API_KEY ?? null;
}

export async function searchGiphyGifs(
  query: string,
  count = 8,
): Promise<GiphyCandidate[]> {
  const apiKey = getGiphyApiKey();
  if (!apiKey || query.trim() === "") {
    return [];
  }

  const url = new URL(GIPHY_BASE_URL);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(count));
  url.searchParams.set("rating", "pg");

  const response = await fetch(url);
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Giphy search failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as GiphyPayload;
  return (payload.data ?? [])
    .map((item) => {
      const original = item.images?.original;
      const preview = item.images?.preview;
      if (!original?.url || !original.mp4 || !preview?.mp4) {
        return null;
      }

      return {
        id: item.id ?? crypto.randomUUID(),
        title: item.title?.trim() || "Untitled gif",
        gifUrl: original.url,
        mp4Url: original.mp4,
        previewMp4Url: preview.mp4,
        width: Number(original.width ?? 0),
        height: Number(original.height ?? 0),
        source: "giphy",
      } satisfies GiphyCandidate;
    })
    .filter((item): item is GiphyCandidate => item !== null);
}
