import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  HARVESTER_USER_AGENT,
  dedupeCandidatesByUrl,
  fetchSourceText,
  harvestCompanyCandidates,
  withinFreshnessWindow,
  type FetchLike,
} from "../lib/topicCards/topicHarvest";
import { topicSourcesFor, type TopicCandidate } from "../lib/topicCards/topicSources";
import {
  ATOM_FIXTURE,
  COINGECKO_MARKETS_FIXTURE,
  COINGECKO_TRENDING_FIXTURE,
  FNG_FIXTURE,
  HN_FIXTURE,
  RSS2_FIXTURE,
} from "./topic-card-fixtures";

const NOW = new Date("2026-07-31T12:00:00.000Z");

const THEBLOCK_FIXTURE = `<?xml version="1.0"?><rss version="2.0"><channel>
  <item>
    <title>Exchange outflows spike as whales rotate</title>
    <link>https://www.theblock.co/post/whale-rotation</link>
    <pubDate>Fri, 31 Jul 2026 06:00:00 GMT</pubDate>
    <description>Net outflows reached a two-month high.</description>
  </item>
</channel></rss>`;

function okResponse(body: string) {
  return { ok: true, status: 200, text: async () => body };
}

function fetchByUrl(payloads: Record<string, string>, options: { fail?: string[]; recordUrls?: string[] } = {}): FetchLike {
  return async (url, init) => {
    options.recordUrls?.push(url);
    assert.equal(init.headers["User-Agent"], HARVESTER_USER_AGENT);
    if (options.fail?.some((prefix) => url.startsWith(prefix))) {
      return { ok: false, status: 503, text: async () => "unavailable" };
    }
    const match = Object.entries(payloads).find(([prefix]) => url.startsWith(prefix));
    if (!match) throw new Error(`fetch failed`);
    return okResponse(match[1]);
  };
}

const DAPITAL_PAYLOADS: Record<string, string> = {
  "https://api.coingecko.com/api/v3/search/trending": COINGECKO_TRENDING_FIXTURE,
  "https://api.coingecko.com/api/v3/coins/markets": COINGECKO_MARKETS_FIXTURE,
  "https://www.coindesk.com/arc/outboundfeeds/rss/": RSS2_FIXTURE,
  "https://www.theblock.co/rss.xml": THEBLOCK_FIXTURE,
  "https://api.alternative.me/fng/": FNG_FIXTURE,
};

describe("topic harvest: failure tolerance", () => {
  it("continues past a single failed source with a warning", async () => {
    const result = await harvestCompanyCandidates({
      companyId: "dapital",
      now: NOW,
      fetchLike: fetchByUrl(DAPITAL_PAYLOADS, { fail: ["https://www.theblock.co"] }),
    });
    assert.equal(result.totalSources, 5);
    assert.equal(result.succeededSources, 4);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /dapital\/theblock-rss failed/);
    assert.ok(result.candidates.length > 0);
    assert.ok(!result.candidates.some((candidate) => candidate.sourceId === "theblock-rss"));
  });

  it("returns zero candidates plus warnings when every source fails", async () => {
    const result = await harvestCompanyCandidates({
      companyId: "cluely",
      now: NOW,
      fetchLike: async () => {
        throw new Error("network down");
      },
    });
    assert.equal(result.succeededSources, 0);
    assert.equal(result.candidates.length, 0);
    assert.equal(result.warnings.length, result.totalSources);
  });

  it("treats a parser throw as that source failing, not the harvest", async () => {
    const result = await harvestCompanyCandidates({
      companyId: "dapital",
      now: NOW,
      fetchLike: fetchByUrl({
        ...DAPITAL_PAYLOADS,
        "https://api.coingecko.com/api/v3/coins/markets": '{"error":"rate limited"}',
      }),
    });
    assert.equal(result.succeededSources, 4);
    assert.ok(result.warnings.some((warning) => warning.includes("coingecko-markets")));
  });

  it("retries a failed request once before giving up", async () => {
    let calls = 0;
    const source = topicSourcesFor("dapital")[0];
    const raw = await fetchSourceText(source, async () => {
      calls += 1;
      if (calls === 1) throw new Error("transient");
      return okResponse(COINGECKO_TRENDING_FIXTURE);
    });
    assert.equal(calls, 2);
    assert.equal(raw, COINGECKO_TRENDING_FIXTURE);
  });

  it("stops starting requests once the wall budget is exhausted", async () => {
    const urls: string[] = [];
    const result = await harvestCompanyCandidates({
      companyId: "dapital",
      now: NOW,
      wallBudgetMs: -1,
      fetchLike: fetchByUrl(DAPITAL_PAYLOADS, { recordUrls: urls }),
    });
    assert.equal(urls.length, 0);
    assert.equal(result.succeededSources, 0);
    assert.ok(result.warnings.every((warning) => warning.includes("wall budget exhausted")));
  });
});

describe("topic harvest: freshness windows", () => {
  it("drops candidates outside the source window and keeps fresh ones", async () => {
    const result = await harvestCompanyCandidates({
      companyId: "dapital",
      now: NOW,
      fetchLike: fetchByUrl(DAPITAL_PAYLOADS),
    });
    const coindesk = result.candidates.filter((candidate) => candidate.sourceId === "coindesk-rss");
    // RSS2_FIXTURE has one fresh (26h < 48h) and one stale (11 days) item.
    assert.equal(coindesk.length, 1);
    assert.match(coindesk[0].title, /Bitcoin ETF inflows/);
    // API candidates are stamped with retrievedAt and always inside 24h.
    assert.ok(result.candidates.some((candidate) => candidate.sourceId === "coingecko-trending"));
    assert.ok(result.candidates.some((candidate) => candidate.sourceId === "alternative-fng"));
  });

  it("rejects unparseable and far-future timestamps", () => {
    assert.equal(withinFreshnessWindow({ publishedAt: "not a date" }, 48, NOW), false);
    assert.equal(withinFreshnessWindow({ publishedAt: "2026-08-02T00:00:00.000Z" }, 48, NOW), false);
    assert.equal(withinFreshnessWindow({ publishedAt: "2026-07-30T13:00:00.000Z" }, 24, NOW), true);
    assert.equal(withinFreshnessWindow({ publishedAt: "2026-07-30T11:00:00.000Z" }, 24, NOW), false);
  });
});

describe("topic harvest: url dedupe", () => {
  it("merges trending + movers hits on the same coin keeping the stronger signal and both receipts", () => {
    const base: Omit<TopicCandidate, "facts" | "magnitude" | "sourceId"> = {
      companyId: "dapital",
      sourceName: "CoinGecko",
      title: "Pepe (PEPE) trending",
      url: "https://www.coingecko.com/en/coins/pepe",
      publishedAt: NOW.toISOString(),
      excerpt: "{}",
    };
    const fact = (id: string) => ({
      fact_id: id,
      claim: "c",
      source_name: "CoinGecko",
      source_url: base.url,
      excerpt: "e",
      retrieved_at: NOW.toISOString(),
    });
    const merged = dedupeCandidatesByUrl([
      { ...base, sourceId: "coingecko-trending", magnitude: 0.4, facts: [fact("f-aaaaaaaaaa")] },
      { ...base, sourceId: "coingecko-markets", magnitude: 0.9, facts: [fact("f-bbbbbbbbbb"), fact("f-aaaaaaaaaa")] },
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].sourceId, "coingecko-markets");
    assert.equal(merged[0].magnitude, 0.9);
    assert.deepEqual(merged[0].facts.map((seed) => seed.fact_id).sort(), ["f-aaaaaaaaaa", "f-bbbbbbbbbb"]);
  });
});

describe("topic harvest: cluely end to end", () => {
  it("harvests HN + both AI feeds with the interview/job framing left to distillation", async () => {
    const result = await harvestCompanyCandidates({
      companyId: "cluely",
      now: NOW,
      fetchLike: fetchByUrl({
        "https://hn.algolia.com/api/v1/search": HN_FIXTURE,
        "https://techcrunch.com/category/artificial-intelligence/feed/": RSS2_FIXTURE.replaceAll("coindesk.com", "techcrunch.com"),
        "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml": ATOM_FIXTURE,
      }),
    });
    assert.equal(result.succeededSources, 3);
    const sourceIds = new Set(result.candidates.map((candidate) => candidate.sourceId));
    assert.deepEqual([...sourceIds].sort(), ["hn-front-page", "techcrunch-ai-rss", "verge-ai-rss"]);
    assert.ok(result.candidates.every((candidate) => candidate.companyId === "cluely"));
  });
});
