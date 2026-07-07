import "server-only";

import { COMPANY_CONFIGS, type CompanyId } from "@/config/brand";
import { DISCOVERY_CONFIG } from "@/config/discoverySources";
import { redditProvider } from "./providers/redditProvider";
import { xProvider } from "./providers/xProvider";
import { linkedinProvider } from "./providers/linkedinProvider";
import { webProvider } from "./providers/webProvider";
import { instagramProvider } from "./providers/instagramProvider";
import { rawVelocity, scoreCandidates } from "./scoring";
import { preflightWebSource } from "./sourcePreflight";
import {
  DiscoveryLockError,
  appendBaselineSamples,
  expireQueueEntries,
  mergeCandidates,
  mergeSeenState,
  readLastSummary,
  readQueue,
  readSeenState,
  withDiscoveryLock,
  writeLastSummary,
  writeQueueAtomic,
  writeSeenState,
} from "./store";
import type {
  CandidatePost,
  DiscoveryConfig,
  DiscoveryPlatform,
  DiscoveryProvider,
  DiscoveryScanSummary,
  ProviderScanResult,
  QueueEntry,
} from "./types";

const PROVIDERS: Record<DiscoveryPlatform, DiscoveryProvider> = {
  reddit: redditProvider,
  x: xProvider,
  linkedin: linkedinProvider,
  web: webProvider,
  instagram: instagramProvider,
};

const DEFAULT_PROVIDER_NAMES: DiscoveryPlatform[] = ["web", "instagram", "reddit", "x", "linkedin"];

function emptyPlatformSummary() {
  return {
    fetched: 0,
    keptAfterFilters: 0,
    scored: 0,
    disabled: false,
    rateLimited: false,
    errors: [] as string[],
    filterReasons: {} as Record<string, number>,
  };
}

function emptyCompanySummary(): DiscoveryScanSummary["perCompany"] {
  return Object.fromEntries(
    Object.keys(COMPANY_CONFIGS).map((companyId) => [
      companyId,
      { newCount: 0, bridgeRejectedCount: 0 },
    ]),
  ) as DiscoveryScanSummary["perCompany"];
}

function scopeCompanyRecord<T>(
  record: Record<CompanyId, T[]>,
  companyId: CompanyId,
): Record<CompanyId, T[]> {
  return Object.fromEntries(
    Object.keys(COMPANY_CONFIGS).map((id) => [
      id,
      id === companyId ? record[id as CompanyId] ?? [] : [],
    ]),
  ) as Record<CompanyId, T[]>;
}

export function scopeDiscoveryConfig(
  config: DiscoveryConfig,
  companyId?: CompanyId,
): DiscoveryConfig {
  if (!companyId) {
    return config;
  }

  return {
    ...config,
    reddit: {
      ...config.reddit,
      subreddits: scopeCompanyRecord(config.reddit.subreddits, companyId),
    },
    x: {
      ...config.x,
      handles: scopeCompanyRecord(config.x.handles, companyId),
      searchQueries: scopeCompanyRecord(config.x.searchQueries, companyId),
    },
    linkedin: {
      ...config.linkedin,
      handles: scopeCompanyRecord(config.linkedin.handles, companyId),
    },
    web: {
      ...config.web,
      searchQueries: scopeCompanyRecord(config.web.searchQueries, companyId),
    },
    instagram: {
      ...config.instagram,
      searchQueries: scopeCompanyRecord(config.instagram.searchQueries, companyId),
    },
  };
}

function isFresh(candidate: CandidatePost, freshnessHours: number): boolean {
  const posted = new Date(candidate.postedAt ?? candidate.fetchedAt).getTime();
  return Date.now() - posted <= freshnessHours * 60 * 60 * 1000;
}

function isSpam(candidate: CandidatePost): boolean {
  const text = `${candidate.title ?? ""} ${candidate.text}`.toLowerCase();
  return /(giveaway|airdrop|promo code|nft mint|casino|betting|porn)/.test(text);
}

function isRemovedOrUnavailable(candidate: CandidatePost): boolean {
  const haystack = `${candidate.url} ${candidate.title ?? ""} ${candidate.text}`.toLowerCase();
  return (
    haystack.includes("removed_by_moderator") ||
    haystack.includes("[deleted]") ||
    haystack.includes("[removed]") ||
    haystack.includes("sorry, this post was removed") ||
    haystack.includes("this content is unavailable") ||
    haystack.includes("page not found")
  );
}

function recentBridgeRejected(entry: QueueEntry | undefined, candidateCompany?: string): boolean {
  if (!entry || !candidateCompany) {
    return false;
  }
  const status = entry.statusByCompany[candidateCompany as keyof typeof entry.statusByCompany];
  if (status !== "bridge-rejected") {
    return false;
  }
  return Date.now() - new Date(entry.updatedAt).getTime() < 7 * 24 * 60 * 60 * 1000;
}

function bumpReason(
  reasons: Partial<Record<DiscoveryPlatform, Record<string, number>>>,
  platform: DiscoveryPlatform,
  reason: string,
) {
  const platformReasons = reasons[platform] ?? {};
  platformReasons[reason] = (platformReasons[reason] ?? 0) + 1;
  reasons[platform] = platformReasons;
}

async function preflightSources(candidates: CandidatePost[]): Promise<{
  kept: CandidatePost[];
  filterReasons: Partial<Record<DiscoveryPlatform, Record<string, number>>>;
}> {
  const kept: CandidatePost[] = [];
  const filterReasons: Partial<Record<DiscoveryPlatform, Record<string, number>>> = {};
  const webCandidates = candidates.filter((candidate) => candidate.platform === "web");
  const webResults = new Map<string, Awaited<ReturnType<typeof preflightWebSource>>>();
  const concurrency = 6;
  let nextIndex = 0;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, webCandidates.length) }, async () => {
      while (nextIndex < webCandidates.length) {
        const candidate = webCandidates[nextIndex];
        nextIndex += 1;
        if (!candidate) continue;
        webResults.set(candidate.id, await preflightWebSource(candidate));
      }
    }),
  );

  for (const candidate of candidates) {
    if (candidate.platform !== "web") {
      kept.push(candidate);
      continue;
    }
    const result = webResults.get(candidate.id);
    if (!result?.keep) {
      bumpReason(filterReasons, "web", result?.reason ?? "source unavailable");
      continue;
    }
    if (result.verificationLevel === "weakVerified") {
      bumpReason(filterReasons, "web", "weak verified snippet only");
    }
    kept.push({
      ...candidate,
      sourceContext: {
        ...candidate.sourceContext,
        verificationLevel: result.verificationLevel,
        verificationReason: result.reason,
      },
    });
  }

  return { kept, filterReasons };
}

function cheapFilter(candidates: CandidatePost[], queue: QueueEntry[], config: DiscoveryConfig): {
  kept: CandidatePost[];
  filterReasons: Partial<Record<DiscoveryPlatform, Record<string, number>>>;
} {
  const byId = new Map(queue.map((entry) => [entry.candidate.id, entry]));
  const seen = new Set<string>();
  const result: CandidatePost[] = [];
  const filterReasons: Partial<Record<DiscoveryPlatform, Record<string, number>>> = {};

  for (const candidate of candidates) {
    const canonical = candidate.url || candidate.id;
    if (seen.has(candidate.id) || seen.has(canonical)) {
      bumpReason(filterReasons, candidate.platform, "duplicate");
      continue;
    }
    seen.add(candidate.id);
    seen.add(canonical);

    const existing = byId.get(candidate.id);
    if (
      Object.keys(COMPANY_CONFIGS).every((companyId) =>
        recentBridgeRejected(existing, companyId as CompanyId),
      )
    ) {
      bumpReason(filterReasons, candidate.platform, "recent bridge reject");
      continue;
    }
    if (!isFresh(candidate, config.freshnessHours)) {
      bumpReason(filterReasons, candidate.platform, "too old");
      continue;
    }
    if (candidate.flags.over18 || candidate.flags.stickied || candidate.flags.reply || candidate.flags.repost) {
      bumpReason(filterReasons, candidate.platform, "reply repost or unsafe flag");
      continue;
    }
    if (!candidate.text.trim()) {
      bumpReason(filterReasons, candidate.platform, "empty text");
      continue;
    }
    if (isRemovedOrUnavailable(candidate)) {
      bumpReason(filterReasons, candidate.platform, "removed or unavailable");
      continue;
    }
    if (isSpam(candidate)) {
      bumpReason(filterReasons, candidate.platform, "spam");
      continue;
    }
    result.push(candidate);
    if (result.length >= config.maxCandidatesPerScan) {
      break;
    }
  }

  return { kept: result, filterReasons };
}

async function runProvider(
  provider: DiscoveryProvider,
  config: DiscoveryConfig,
): Promise<ProviderScanResult> {
  const seenState = await readSeenState(provider.name);
  if (seenState.cooldownUntil && new Date(seenState.cooldownUntil).getTime() > Date.now()) {
    return {
      provider: provider.name,
      candidates: [],
      errors: [`cooldown until ${seenState.cooldownUntil}`],
      rateLimited: true,
      disabled: false,
    };
  }

  const controller = new AbortController();
  const deadlineAt = Date.now() + config.providerTimeoutMs;
  const timeout = setTimeout(() => controller.abort(), config.providerTimeoutMs);
  try {
    const result = await provider.scan(config, {
      signal: controller.signal,
      deadlineAt,
      seenState,
    });
    if (!controller.signal.aborted && result.seenStatePatch) {
      await writeSeenState(provider.name, mergeSeenState(seenState, result.seenStatePatch));
    }
    return result;
  } catch (error) {
    return {
      provider: provider.name,
      candidates: [],
      errors: [error instanceof Error ? error.message : String(error)],
      rateLimited: false,
      disabled: false,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function runDiscoveryScan(params: {
  config?: DiscoveryConfig;
  providers?: DiscoveryPlatform[];
  companyId?: CompanyId;
  dryRun?: boolean;
  resetQueue?: boolean;
} = {}): Promise<DiscoveryScanSummary> {
  const config = scopeDiscoveryConfig(params.config ?? DISCOVERY_CONFIG, params.companyId);
  const startedAt = new Date().toISOString();
  const scanId = `scan-${Date.now().toString(36)}`;
  const providerNames = params.providers ?? DEFAULT_PROVIDER_NAMES;

  try {
    return await withDiscoveryLock(async () => {
      if (params.resetQueue && !params.dryRun) {
        for (const name of providerNames) {
          await writeSeenState(name, {});
        }
      }
      const existingQueue = params.resetQueue
        ? (await readQueue()).filter((entry) =>
            Object.values(entry.statusByCompany).some(
              (status) => status === "rendered" || status === "published",
            ),
          )
        : await readQueue();
      const queue = expireQueueEntries(existingQueue, config.freshnessHours);
      const summary: DiscoveryScanSummary = {
        startedAt,
        finishedAt: startedAt,
        durationMs: 0,
        locked: false,
        newCount: 0,
        totalQueued: queue.length,
        llmScoresUsed: 0,
        perPlatform: {
          web: emptyPlatformSummary(),
          instagram: emptyPlatformSummary(),
          reddit: emptyPlatformSummary(),
          x: emptyPlatformSummary(),
          linkedin: emptyPlatformSummary(),
        },
        perCompany: emptyCompanySummary(),
      };

      const allCandidates: CandidatePost[] = [];
      for (const name of providerNames) {
        const result = await runProvider(PROVIDERS[name], config);
        summary.perPlatform[name].fetched = result.candidates.length;
        summary.perPlatform[name].disabled = result.disabled;
        summary.perPlatform[name].rateLimited = result.rateLimited;
        summary.perPlatform[name].errors = result.errors;
        allCandidates.push(...result.candidates);
      }

      const filteredResult = cheapFilter(allCandidates, queue, config);
      const preflightResult = await preflightSources(filteredResult.kept);
      const filtered = preflightResult.kept;
      await appendBaselineSamples(
        filtered.map((candidate) => ({
          platform: candidate.platform,
          rawVelocity: rawVelocity(candidate),
          sampledAt: new Date().toISOString(),
        })),
      );

      const scoredResult = await scoreCandidates(filtered, config, scanId);
      summary.llmScoresUsed = scoredResult.used;
      summary.budgetLimited = scoredResult.budgetLimited;
      for (const name of Object.keys(summary.perPlatform) as DiscoveryPlatform[]) {
        summary.perPlatform[name].keptAfterFilters = filtered.filter(
          (candidate) => candidate.platform === name,
        ).length;
        summary.perPlatform[name].filterReasons = filteredResult.filterReasons[name] ?? {};
        for (const [reason, count] of Object.entries(preflightResult.filterReasons[name] ?? {})) {
          summary.perPlatform[name].filterReasons[reason] =
            (summary.perPlatform[name].filterReasons[reason] ?? 0) + count;
        }
        summary.perPlatform[name].scored = scoredResult.scored.filter(
          (item) => item.candidate.platform === name,
        ).length;
      }

      const kept = scoredResult.scored.filter((item) =>
        item.scores.materialGrade !== "D" &&
        (
          item.scores.materialGrade === "A" ||
          item.scores.materialGrade === "B" ||
          Object.values(item.scores.compositeScore).some(
            (score) => score >= config.minCompositeScore + 10,
          )
        ),
      );
      const merged = mergeCandidates(queue, kept, config.freshnessHours);
      summary.newCount = merged.newCount;
      summary.totalQueued = merged.entries.length;
      for (const companyId of Object.keys(COMPANY_CONFIGS) as CompanyId[]) {
        summary.perCompany[companyId].newCount = merged.entries.filter(
          (entry) => entry.statusByCompany[companyId] === "new",
        ).length;
        summary.perCompany[companyId].bridgeRejectedCount = merged.entries.filter(
          (entry) => entry.statusByCompany[companyId] === "bridge-rejected",
        ).length;
      }
      summary.finishedAt = new Date().toISOString();
      summary.durationMs = Date.now() - new Date(startedAt).getTime();

      if (!params.dryRun) {
        await writeQueueAtomic(merged.entries);
        await writeLastSummary(summary);
      }

      return summary;
    });
  } catch (error) {
    if (error instanceof DiscoveryLockError) {
      const last = await readLastSummary();
      return (
        last ?? {
          startedAt,
          finishedAt: new Date().toISOString(),
          durationMs: 0,
          locked: true,
          newCount: 0,
          totalQueued: 0,
          llmScoresUsed: 0,
          perPlatform: {
            web: emptyPlatformSummary(),
            instagram: emptyPlatformSummary(),
            reddit: emptyPlatformSummary(),
            x: emptyPlatformSummary(),
            linkedin: emptyPlatformSummary(),
          },
          perCompany: emptyCompanySummary(),
        }
      );
    }
    throw error;
  }
}
