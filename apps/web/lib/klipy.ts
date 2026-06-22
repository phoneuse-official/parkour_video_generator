import "server-only";

const KLIPY_BASE_URL = "https://api.klipy.com/api/v1";

export type KlipyCandidate = {
  id: string;
  title: string;
  gifUrl: string;
  mp4Url: string;
  width: number;
  height: number;
  duration: number;
  source: "klipy";
};

type KlipyMediaFile = { url?: string; width?: number; height?: number };
type KlipyTier = { gif?: KlipyMediaFile; mp4?: KlipyMediaFile };
type KlipyItem = {
  id?: string | number;
  title?: string;
  file?: Record<string, KlipyTier | undefined>;
};
type KlipyPayload = {
  // Klipy nests the result array under `data.data` and groups each clip's
  // renditions by quality tier under `file` (not a flat `files` object).
  data?: {
    data?: KlipyItem[];
  };
};

const TIER_PRIORITY = ["hd", "md", "sm", "xs"] as const;

function getKlipyApiKey(): string | null {
  return process.env.KLIPY_API_KEY ?? null;
}

export async function searchKlipyGifs(
  query: string,
  count = 8,
): Promise<KlipyCandidate[]> {
  const apiKey = getKlipyApiKey();
  if (!apiKey || query.trim() === "") {
    return [];
  }

  const url = new URL(`${KLIPY_BASE_URL}/${apiKey}/gifs/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("per_page", String(count));
  url.searchParams.set("rating", "pg");
  url.searchParams.set("locale", "en");

  const response = await fetch(url);
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`KLIPY search failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as KlipyPayload;
  return (payload.data?.data ?? [])
    .map((item) => {
      const tier = TIER_PRIORITY.map((name) => item.file?.[name]).find(
        (candidate) => candidate?.mp4?.url && candidate?.gif?.url,
      );
      const mp4 = tier?.mp4;
      const gif = tier?.gif;
      if (!mp4?.url || !gif?.url) {
        return null;
      }

      return {
        id: item.id != null ? String(item.id) : crypto.randomUUID(),
        title: item.title?.trim() || "Untitled clip",
        gifUrl: gif.url,
        mp4Url: mp4.url,
        width: mp4.width ?? gif.width ?? 0,
        height: mp4.height ?? gif.height ?? 0,
        // Klipy no longer returns clip duration; downstream treats <= 0 as unknown.
        duration: 0,
        source: "klipy",
      } satisfies KlipyCandidate;
    })
    .filter((item): item is KlipyCandidate => item !== null);
}
