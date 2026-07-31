/**
 * Topic cards — harvest orchestration (fetch discipline + failure tolerance).
 *
 * Contract with the scheduler: this lane is best-effort. Any single source
 * failing (HTTP error, timeout, parse throw) is a warning and the harvest
 * continues; zero sources succeeding yields an empty candidate list plus
 * warnings — the CLI warns and exits 0, never failing the tick.
 *
 * Fetch discipline per design: 10s timeout per request, 1 retry, and a total
 * wall budget (default 90s) enforced via a deadline shared by all sources.
 */
import {
  topicSourcesFor,
  type TopicCandidate,
  type TopicSourceDefinition,
} from "@/lib/topicCards/topicSources";
import type { TopicCompanyId } from "@/lib/topicCards/topicCardSchema";

export const HARVESTER_USER_AGENT = "ParkourForgeHarvester/1.0 (+abdullaszu@gmail.com)";
export const HARVEST_REQUEST_TIMEOUT_MS = 10_000;
export const HARVEST_REQUEST_RETRIES = 1;
export const HARVEST_WALL_BUDGET_MS = 90_000;

export type FetchLikeResponse = {
  ok: boolean;
  status: number;
  text(): Promise<string>;
};

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal; redirect?: "follow" },
) => Promise<FetchLikeResponse>;

export type HarvestCompanyResult = {
  companyId: TopicCompanyId;
  retrievedAt: string;
  candidates: TopicCandidate[];
  warnings: string[];
  succeededSources: number;
  totalSources: number;
};

export async function fetchSourceText(
  source: TopicSourceDefinition,
  fetchLike: FetchLike,
  options: {
    timeoutMs?: number;
    retries?: number;
    /** Epoch ms after which no further attempts start (wall budget). */
    deadlineAt?: number;
  } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? HARVEST_REQUEST_TIMEOUT_MS;
  const retries = options.retries ?? HARVEST_REQUEST_RETRIES;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt) {
      throw new Error(`${source.sourceId}: harvest wall budget exhausted before the request could start`);
    }
    try {
      const remainingMs = options.deadlineAt === undefined
        ? timeoutMs
        : Math.max(1, options.deadlineAt - Date.now());
      const response = await fetchLike(source.url, {
        headers: { "User-Agent": HARVESTER_USER_AGENT, Accept: "*/*" },
        signal: AbortSignal.timeout(Math.min(timeoutMs, remainingMs)),
        redirect: "follow",
      });
      if (!response.ok) {
        throw new Error(`${source.sourceId}: HTTP ${response.status}`);
      }
      return await response.text();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`${source.sourceId}: ${String(lastError)}`);
}

export function withinFreshnessWindow(
  candidate: Pick<TopicCandidate, "publishedAt">,
  freshnessHours: number,
  now: Date,
): boolean {
  const publishedMs = Date.parse(candidate.publishedAt);
  if (!Number.isFinite(publishedMs)) return false;
  const ageMs = now.getTime() - publishedMs;
  // Small negative ages happen with clock skew on feed timestamps; a post
  // "from the future" by more than an hour is malformed, not fresh.
  return ageMs <= freshnessHours * 3_600_000 && ageMs >= -3_600_000;
}

/** Trending + top-movers can emit the same coin URL; keep the stronger signal
 * and merge the distinct receipts so the distiller sees every claim. */
export function dedupeCandidatesByUrl(candidates: TopicCandidate[]): TopicCandidate[] {
  const byUrl = new Map<string, TopicCandidate>();
  for (const candidate of candidates) {
    const existing = byUrl.get(candidate.url);
    if (!existing) {
      byUrl.set(candidate.url, candidate);
      continue;
    }
    const winner = candidate.magnitude > existing.magnitude ? candidate : existing;
    const loser = winner === candidate ? existing : candidate;
    const knownFactIds = new Set(winner.facts.map((seed) => seed.fact_id));
    byUrl.set(candidate.url, {
      ...winner,
      facts: [...winner.facts, ...loser.facts.filter((seed) => !knownFactIds.has(seed.fact_id))],
    });
  }
  return [...byUrl.values()];
}

export async function harvestCompanyCandidates(params: {
  companyId: TopicCompanyId;
  fetchLike?: FetchLike;
  now?: Date;
  wallBudgetMs?: number;
  timeoutMs?: number;
  sources?: TopicSourceDefinition[];
}): Promise<HarvestCompanyResult> {
  const now = params.now ?? new Date();
  const retrievedAt = now.toISOString();
  const fetchLike = params.fetchLike ?? (fetch as unknown as FetchLike);
  const sources = params.sources ?? topicSourcesFor(params.companyId);
  const deadlineAt = Date.now() + (params.wallBudgetMs ?? HARVEST_WALL_BUDGET_MS);
  const warnings: string[] = [];
  const candidates: TopicCandidate[] = [];
  let succeededSources = 0;
  for (const source of sources) {
    try {
      const raw = await fetchSourceText(source, fetchLike, {
        timeoutMs: params.timeoutMs,
        deadlineAt,
      });
      const parsed = source.parse(raw, { companyId: params.companyId, retrievedAt });
      const fresh = parsed.filter((candidate) => withinFreshnessWindow(candidate, source.freshnessHours, now));
      succeededSources += 1;
      candidates.push(...fresh);
    } catch (error) {
      warnings.push(`[topic-cards] ${params.companyId}/${source.sourceId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    companyId: params.companyId,
    retrievedAt,
    candidates: dedupeCandidatesByUrl(candidates),
    warnings,
    succeededSources,
    totalSources: sources.length,
  };
}
