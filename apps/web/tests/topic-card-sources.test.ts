import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { TOPIC_EXCERPT_MAX_CHARS } from "../lib/topicCards/topicCardSchema";
import {
  harvestFactId,
  parseCoinGeckoMarkets,
  parseCoinGeckoTrending,
  parseFearGreed,
  parseHackerNewsFrontPage,
  parseRssFeed,
  topicSourcesFor,
  verbatimExcerpt,
  type TopicCandidate,
} from "../lib/topicCards/topicSources";

import {
  ATOM_FIXTURE,
  COINGECKO_MARKETS_FIXTURE,
  COINGECKO_TRENDING_FIXTURE,
  FNG_FIXTURE,
  HN_FIXTURE,
  RSS2_FIXTURE,
} from "./topic-card-fixtures";

const RETRIEVED_AT = "2026-07-31T12:00:00.000Z";
const DAPITAL_CTX = { companyId: "dapital" as const, retrievedAt: RETRIEVED_AT };
const CLUELY_CTX = { companyId: "cluely" as const, retrievedAt: RETRIEVED_AT };

function assertReceiptShapedFacts(candidates: TopicCandidate[]) {
  for (const candidate of candidates) {
    assert.ok(candidate.facts.length >= 1, `${candidate.title} has no facts`);
    for (const seed of candidate.facts) {
      assert.match(seed.fact_id, /^f-[0-9a-f]{10}$/);
      assert.ok(seed.claim.trim().length > 0);
      assert.ok(seed.source_name.trim().length > 0);
      assert.match(seed.source_url, /^https?:\/\//);
      assert.ok(seed.excerpt.trim().length > 0, "excerpt must be non-empty");
      assert.ok(seed.excerpt.length <= TOPIC_EXCERPT_MAX_CHARS);
      assert.equal(seed.retrieved_at, RETRIEVED_AT);
    }
  }
}

describe("topic sources: coingecko trending", () => {
  it("parses coins into receipt-backed candidates with JSON field-render excerpts", () => {
    const candidates = parseCoinGeckoTrending(COINGECKO_TRENDING_FIXTURE, DAPITAL_CTX);
    assert.equal(candidates.length, 2);
    const [pepe, sui] = candidates;
    assert.equal(pepe.url, "https://www.coingecko.com/en/coins/pepe");
    assert.match(pepe.title, /Pepe \(PEPE\)/);
    assert.match(pepe.title, /\+18\.4%/);
    // Excerpt is a verbatim JSON field render, not paraphrase.
    assert.deepEqual(JSON.parse(pepe.excerpt), {
      name: "Pepe",
      symbol: "PEPE",
      market_cap_rank: 24,
      price_change_percentage_24h_usd: 18.42,
    });
    assert.ok(pepe.magnitude > sui.magnitude, "larger |move| outranks smaller");
    assert.equal(pepe.publishedAt, RETRIEVED_AT);
    assertReceiptShapedFacts(candidates);
  });
});

describe("topic sources: coingecko markets", () => {
  it("derives top gainers and losers and skips rows without a 24h change", () => {
    const candidates = parseCoinGeckoMarkets(COINGECKO_MARKETS_FIXTURE, DAPITAL_CTX);
    const titles = candidates.map((candidate) => candidate.title);
    assert.ok(titles.some((title) => title.includes("Stellar") && title.includes("+15.9%")));
    assert.ok(titles.some((title) => title.includes("Solana") && title.includes("-12.5%")));
    assert.ok(!titles.some((title) => title.includes("Broken")), "null-change row must be dropped");
    // 5 positive movers exist (btc, eth, doge, trx, xlm) and 3 negative.
    assert.equal(candidates.length, 8);
    const stellar = candidates.find((candidate) => candidate.title.includes("Stellar"))!;
    assert.match(stellar.facts[0].claim, /moved \+15\.9% in 24h/);
    assert.match(stellar.facts[0].excerpt, /"price_change_percentage_24h":15\.9/);
    assertReceiptShapedFacts(candidates);
  });

  it("throws on a non-array payload so the source counts as failed", () => {
    assert.throws(() => parseCoinGeckoMarkets('{"error":"rate limited"}', DAPITAL_CTX));
  });
});

describe("topic sources: fear & greed", () => {
  it("computes the day-over-day delta into the claim", () => {
    const candidates = parseFearGreed(FNG_FIXTURE, DAPITAL_CTX);
    assert.equal(candidates.length, 1);
    const [fng] = candidates;
    assert.match(fng.title, /Fear & Greed at 27 \(Fear\), -17 vs yesterday/);
    assert.match(fng.facts[0].claim, /reads 27 \(Fear\), down 17 points versus yesterday/);
    assert.ok(Math.abs(fng.magnitude - 17 / 20) < 1e-9);
    assertReceiptShapedFacts(candidates);
  });
});

describe("topic sources: hacker news", () => {
  it("falls back to the HN item link for URL-less posts and drops empty titles", () => {
    const candidates = parseHackerNewsFrontPage(HN_FIXTURE, CLUELY_CTX);
    assert.equal(candidates.length, 2);
    assert.equal(candidates[0].url, "https://news.ycombinator.com/item?id=44001122");
    assert.equal(candidates[1].url, "https://example.com/gpt6-benchmarks");
    assert.match(candidates[0].facts[0].claim, /front page with 412 points and 388 comments/);
    assert.match(candidates[0].excerpt, /412 points, 388 comments/);
    assert.ok(candidates[0].magnitude > candidates[1].magnitude);
    assert.equal(candidates[0].publishedAt, "2026-07-31T08:00:00.000Z");
    assertReceiptShapedFacts(candidates);
  });
});

describe("topic sources: rss/atom feeds", () => {
  it("parses RSS 2.0 items with CDATA, entities, and inline HTML", () => {
    const candidates = parseRssFeed(RSS2_FIXTURE, { sourceId: "coindesk-rss", sourceName: "CoinDesk" }, DAPITAL_CTX);
    assert.equal(candidates.length, 2);
    const [etf] = candidates;
    assert.equal(etf.title, "Bitcoin ETF inflows hit $1.2B in a single day");
    assert.equal(etf.url, "https://www.coindesk.com/markets/2026/07/30/etf-inflows/");
    assert.equal(etf.publishedAt, new Date("Thu, 30 Jul 2026 10:00:00 GMT").toISOString());
    // Title+snippet excerpt, verbatim after tag/entity decode.
    assert.match(etf.excerpt, /^Bitcoin ETF inflows hit \$1\.2B in a single day — Spot bitcoin ETFs recorded & logged \$1\.2B/);
    assert.ok(!/[<>]/.test(etf.excerpt));
    assert.ok(candidates[0].magnitude > candidates[1].magnitude, "feed order is the magnitude signal");
    assertReceiptShapedFacts(candidates);
  });

  it("parses Atom entries preferring rel=alternate links", () => {
    const candidates = parseRssFeed(ATOM_FIXTURE, { sourceId: "verge-ai-rss", sourceName: "The Verge" }, CLUELY_CTX);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].url, "https://www.theverge.com/ai/2026/7/31/anthropic-model");
    assert.match(candidates[0].title, /^Anthropic’s new model aces coding interviews$/);
    assert.equal(candidates[0].publishedAt, "2026-07-31T09:30:00.000Z");
    assertReceiptShapedFacts(candidates);
  });
});

describe("topic sources: registry + receipt invariants", () => {
  it("registers the design's exact source endpoints per company", () => {
    const dapital = topicSourcesFor("dapital");
    assert.deepEqual(dapital.map((source) => source.sourceId), [
      "coingecko-trending",
      "coingecko-markets",
      "coindesk-rss",
      "theblock-rss",
      "alternative-fng",
    ]);
    assert.ok(dapital.every((source) => source.url.startsWith("https://")));
    // Market data 24h, RSS 48h.
    assert.equal(dapital.find((source) => source.sourceId === "coingecko-markets")?.freshnessHours, 24);
    assert.equal(dapital.find((source) => source.sourceId === "coindesk-rss")?.freshnessHours, 48);
    const cluely = topicSourcesFor("cluely");
    assert.deepEqual(cluely.map((source) => source.sourceId), ["hn-front-page", "techcrunch-ai-rss", "verge-ai-rss"]);
    assert.ok(cluely.every((source) => source.freshnessHours === 48));
  });

  it("keeps excerpts verbatim-truncated at the receipt limit", () => {
    const long = "word ".repeat(200);
    const excerpt = verbatimExcerpt(long);
    assert.ok(excerpt.length <= TOPIC_EXCERPT_MAX_CHARS);
    assert.ok(excerpt.endsWith("…"));
    assert.ok(long.startsWith(excerpt.slice(0, 40)), "truncation must not rewrite the text");
  });

  it("derives stable fact ids from source + url + claim", () => {
    const a = harvestFactId("coindesk-rss", "https://x.test/a", "claim one");
    assert.equal(a, harvestFactId("coindesk-rss", "https://x.test/a", "claim one"));
    assert.notEqual(a, harvestFactId("coindesk-rss", "https://x.test/a", "claim two"));
    assert.notEqual(a, harvestFactId("theblock-rss", "https://x.test/a", "claim one"));
  });
});
