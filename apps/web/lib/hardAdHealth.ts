export type HardAdMediaHealth = "available" | "missing" | "unavailable" | "disabled";

type HardAdLike = {
  id: string;
  enabled: boolean;
  videoUrl?: string;
  health?: Exclude<HardAdMediaHealth, "disabled">;
};

export async function probeHardAdMedia(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5_000,
): Promise<Exclude<HardAdMediaHealth, "disabled">> {
  if (!url.trim()) return "missing";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Range: "bytes=0-0" },
      cache: "no-store",
      signal: controller.signal,
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404 || response.status === 410) return "missing";
    if (response.ok) return "available";
    return "unavailable";
  } catch {
    return "unavailable";
  } finally {
    clearTimeout(timeout);
  }
}

/** Fails closed for enabled ads: a clip remains selectable only after its
 * media endpoint returns a successful response. */
export async function applyHardAdMediaHealth<T extends HardAdLike>(
  hardAds: T[],
  resolveUrl: (videoUrl: string) => string,
  probe: typeof probeHardAdMedia = probeHardAdMedia,
): Promise<{ hardAds: T[]; healthById: Record<string, HardAdMediaHealth> }> {
  const checks = await Promise.all(hardAds.map(async (ad) => {
    if (ad.health === "missing" || ad.health === "unavailable") {
      return [ad.id, ad.health] as const;
    }
    if (!ad.enabled) return [ad.id, "disabled"] as const;
    const health = await probe(resolveUrl(ad.videoUrl ?? ""));
    return [ad.id, health] as const;
  }));
  const healthById = Object.fromEntries(checks) as Record<string, HardAdMediaHealth>;
  return {
    hardAds: hardAds.map((ad) => healthById[ad.id] === "available" ? ad : { ...ad, enabled: false }),
    healthById,
  };
}
