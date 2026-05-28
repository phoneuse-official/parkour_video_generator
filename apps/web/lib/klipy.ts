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

type KlipyPayload = {
  data?: Array<{
    id?: string;
    title?: string;
    files?: {
      gif?: { url?: string; width?: number; height?: number; duration?: number };
      mp4?: { url?: string; width?: number; height?: number; duration?: number };
    };
  }>;
};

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
  return (payload.data ?? [])
    .map((item) => {
      const mp4 = item.files?.mp4;
      const gif = item.files?.gif;
      if (!mp4?.url || !gif?.url) {
        return null;
      }

      const duration = mp4.duration ?? gif.duration ?? 0;
      if (duration < 1 || duration > 6) {
        return null;
      }

      return {
        id: item.id ?? crypto.randomUUID(),
        title: item.title?.trim() || "Untitled clip",
        gifUrl: gif.url,
        mp4Url: mp4.url,
        width: mp4.width ?? gif.width ?? 0,
        height: mp4.height ?? gif.height ?? 0,
        duration,
        source: "klipy",
      } satisfies KlipyCandidate;
    })
    .filter((item): item is KlipyCandidate => item !== null);
}
