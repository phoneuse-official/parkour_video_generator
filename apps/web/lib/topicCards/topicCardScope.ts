import "server-only";

import { readFileSync } from "node:fs";

import {
  isTopicCompanyId,
  topicCardFilePath,
  utcDateKey,
  validateTopicCardFile,
  type TopicCardFile,
  type TopicCompanyId,
} from "./topicCardSchema";

/**
 * Server-side resolution of a contract's `topicId`.
 *
 * `topicId` is THE scope key for every topic-card relaxation, but it arrives as
 * unvalidated passthrough from caller-supplied JSON (workbook rows and the
 * generate route body). Trusting a non-empty string made the key forgeable:
 * adding `"topicId":"x"` to an evergreen row flipped a rejected contract into an
 * approved one. Topic scope must be EARNED — the id has to name a topic this
 * server actually harvested — so it is resolved here against the same card
 * files the authoring path reads (today's and yesterday's UTC file, from the
 * topic-cards dir config).
 *
 * Fail closed in every ambiguous case: missing dir, unreadable file, oversized
 * file, bad JSON, schema-invalid card, company mismatch, or an id that simply is
 * not in the file all resolve to NOT topic-authored, which restores the legacy
 * (pre-topic-card) gates for that contract. That also closes the drift for rows
 * persisted with a `topicId` before this check existed.
 */

const TOPIC_CARD_MAX_BYTES = 512 * 1024;
/** Long enough that one 210-script batch reads each card file once; short
 * enough that a harvest landing mid-run is picked up without a restart. */
const TOPIC_SCOPE_CACHE_TTL_MS = 60_000;
/** The cache is keyed by resolved card path, so a process that sees many
 * PARKOURFORGE_TOPIC_CARDS_DIR values (tests, multi-tenant runs) cannot grow
 * without bound. */
const TOPIC_SCOPE_CACHE_MAX_ENTRIES = 64;

const EMPTY_TOPIC_IDS: ReadonlySet<string> = new Set<string>();

type DayScope = { topicIds: ReadonlySet<string>; readAtMs: number };

const dayScopeCache = new Map<string, DayScope>();

function harvestedTopicIdsForDay(
  companyId: TopicCompanyId,
  dateKey: string,
  nowMs: number,
): ReadonlySet<string> {
  const cardPath = topicCardFilePath(companyId, dateKey);
  const cached = dayScopeCache.get(cardPath);
  if (cached && nowMs >= cached.readAtMs && nowMs - cached.readAtMs < TOPIC_SCOPE_CACHE_TTL_MS) {
    return cached.topicIds;
  }
  let topicIds: ReadonlySet<string> = EMPTY_TOPIC_IDS;
  try {
    const raw = readFileSync(cardPath, "utf8");
    if (raw.length > 0 && raw.length <= TOPIC_CARD_MAX_BYTES) {
      const parsed: unknown = JSON.parse(raw);
      if (validateTopicCardFile(parsed).length === 0) {
        const file = parsed as TopicCardFile;
        if (file.companyId === companyId) {
          topicIds = new Set(file.topics.map((topic) => topic.topic_id.trim()));
        }
      }
    }
  } catch {
    // Missing/unreadable card dir => fail closed toward legacy behaviour.
  }
  if (dayScopeCache.size >= TOPIC_SCOPE_CACHE_MAX_ENTRIES) dayScopeCache.clear();
  dayScopeCache.set(cardPath, { topicIds, readAtMs: nowMs });
  return topicIds;
}

/** True only when `topicId` names a topic in this company's harvested card
 * file for today or yesterday (UTC). Cached per process. */
export function isHarvestedTopicId(
  companyId: string | undefined,
  topicId: string | undefined,
  nowMs: number = Date.now(),
): boolean {
  const trimmedId = typeof topicId === "string" ? topicId.trim() : "";
  if (trimmedId.length === 0) return false;
  if (typeof companyId !== "string" || !isTopicCompanyId(companyId)) return false;
  for (const dayOffset of [0, 1]) {
    const dateKey = utcDateKey(new Date(nowMs - dayOffset * 24 * 60 * 60 * 1000));
    if (harvestedTopicIdsForDay(companyId, dateKey, nowMs).has(trimmedId)) return true;
  }
  return false;
}

/** Tests only: drop the per-process cache after writing card fixtures. */
export function resetHarvestedTopicScopeCache(): void {
  dayScopeCache.clear();
}
