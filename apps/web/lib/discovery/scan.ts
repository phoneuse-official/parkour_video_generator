import "server-only";

import { COMPANY_CONFIGS } from "@/config/brand";
import { readQueue, writeLastSummary, withDiscoveryLock } from "@/lib/discovery/store";
import type { DiscoveryPlatform, DiscoveryScanSummary } from "@/lib/discovery/types";

const PLATFORMS: DiscoveryPlatform[] = ["web", "reddit", "x", "linkedin"];

function emptyPlatform() {
  return {
    fetched: 0,
    keptAfterFilters: 0,
    scored: 0,
    disabled: true,
    rateLimited: false,
    errors: [] as string[],
  };
}

export async function runDiscoveryScan(): Promise<DiscoveryScanSummary> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();

  return withDiscoveryLock(async () => {
    const queue = await readQueue();
    const summary: DiscoveryScanSummary = {
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      locked: false,
      newCount: 0,
      totalQueued: queue.length,
      llmScoresUsed: 0,
      budgetLimited: false,
      perPlatform: Object.fromEntries(
        PLATFORMS.map((platform) => [platform, emptyPlatform()]),
      ) as DiscoveryScanSummary["perPlatform"],
      perCompany: Object.fromEntries(
        Object.keys(COMPANY_CONFIGS).map((companyId) => [
          companyId,
          {
            newCount: queue.filter((entry) => entry.statusByCompany[companyId as keyof typeof entry.statusByCompany] === "new").length,
            bridgeRejectedCount: queue.filter((entry) => entry.statusByCompany[companyId as keyof typeof entry.statusByCompany] === "bridge-rejected").length,
          },
        ]),
      ) as DiscoveryScanSummary["perCompany"],
    };
    await writeLastSummary(summary);
    return summary;
  });
}
