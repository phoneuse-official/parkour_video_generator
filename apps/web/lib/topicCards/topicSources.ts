/**
 * Topic cards — source parsers (pure text -> candidates, no network).
 *
 * Each parser turns one fetched payload into TopicCandidate rows whose facts
 * are already receipt-shaped: the excerpt is a verbatim quote of the payload
 * (title+snippet for RSS/HN, a JSON field render for APIs) — the harvester
 * never paraphrases into a receipt. Parsers throw on malformed payloads; the
 * harvest orchestrator treats a throw as that single source failing.
 */
import { createHash } from "node:crypto";

import { TOPIC_EXCERPT_MAX_CHARS, type TopicCompanyId } from "@/lib/topicCards/topicCardSchema";

/** Receipt seed — becomes a TopicFact once the distiller keeps the topic and
 * proof capture assigns a receipt_grade. */
export type HarvestedFactSeed = {
  fact_id: string;
  claim: string;
  source_name: string;
  source_url: string;
  excerpt: string;
  retrieved_at: string;
};

export type TopicCandidate = {
  companyId: TopicCompanyId;
  sourceId: string;
  sourceName: string;
  title: string;
  url: string;
  publishedAt: string;
  /** Verbatim payload quote backing the candidate (same rules as receipts). */
  excerpt: string;
  /** Source-normalized 0..1 signal strength (|%change|, HN points, feed rank). */
  magnitude: number;
  facts: HarvestedFactSeed[];
};

export type SourceParseContext = {
  companyId: TopicCompanyId;
  retrievedAt: string;
};

export type TopicSourceDefinition = {
  sourceId: string;
  sourceName: string;
  url: string;
  /** Ingest filter: candidates older than this are dropped pre-distillation. */
  freshnessHours: number;
  parse: (raw: string, context: SourceParseContext) => TopicCandidate[];
};

export function verbatimExcerpt(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= TOPIC_EXCERPT_MAX_CHARS
    ? collapsed
    : collapsed.slice(0, TOPIC_EXCERPT_MAX_CHARS - 1).trimEnd() + "…";
}

export function harvestFactId(sourceId: string, sourceUrl: string, claim: string): string {
  return `f-${createHash("sha1").update(`${sourceId}\n${sourceUrl}\n${claim}`).digest("hex").slice(0, 10)}`;
}

function fact(
  sourceId: string,
  sourceName: string,
  sourceUrl: string,
  claim: string,
  excerpt: string,
  retrievedAt: string,
): HarvestedFactSeed {
  return {
    fact_id: harvestFactId(sourceId, sourceUrl, claim),
    claim,
    source_name: sourceName,
    source_url: sourceUrl,
    excerpt: verbatimExcerpt(excerpt),
    retrieved_at: retrievedAt,
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function finiteNumber(value: unknown): number | undefined {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined;
}

function formatPct(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

/** https://api.coingecko.com/api/v3/search/trending */
export function parseCoinGeckoTrending(raw: string, context: SourceParseContext): TopicCandidate[] {
  const sourceId = "coingecko-trending";
  const sourceName = "CoinGecko";
  const root = asRecord(JSON.parse(raw));
  const coins = Array.isArray(root?.coins) ? root.coins : [];
  const candidates: TopicCandidate[] = [];
  coins.forEach((entry, index) => {
    const item = asRecord(asRecord(entry)?.item);
    if (!item || typeof item.id !== "string" || typeof item.name !== "string") return;
    const symbol = typeof item.symbol === "string" ? item.symbol.toUpperCase() : item.name;
    const rank = finiteNumber(item.market_cap_rank);
    const change = finiteNumber(asRecord(asRecord(item.data)?.price_change_percentage_24h)?.usd);
    const url = `https://www.coingecko.com/en/coins/${item.id}`;
    const excerpt = JSON.stringify({
      name: item.name,
      symbol,
      market_cap_rank: rank ?? null,
      price_change_percentage_24h_usd: change === undefined ? null : Number(change.toFixed(2)),
    });
    const claim = change === undefined
      ? `${item.name} (${symbol}) is a top trending search on CoinGecko right now`
      : `${item.name} (${symbol}) is trending on CoinGecko with a ${formatPct(change)} move in 24h`;
    candidates.push({
      companyId: context.companyId,
      sourceId,
      sourceName,
      title: change === undefined
        ? `${item.name} (${symbol}) trending on CoinGecko`
        : `${item.name} (${symbol}) trending on CoinGecko, ${formatPct(change)} in 24h`,
      url,
      publishedAt: context.retrievedAt,
      excerpt: verbatimExcerpt(excerpt),
      magnitude: change === undefined ? clamp01((coins.length - index) / coins.length) * 0.5 : clamp01(Math.abs(change) / 20),
      facts: [fact(sourceId, sourceName, url, claim, excerpt, context.retrievedAt)],
    });
  });
  return candidates;
}

/** https://api.coingecko.com/api/v3/coins/markets?...&price_change_percentage=24h
 * Derives the top-5 gainers and top-5 losers of the top-100 by market cap. */
export function parseCoinGeckoMarkets(raw: string, context: SourceParseContext): TopicCandidate[] {
  const sourceId = "coingecko-markets";
  const sourceName = "CoinGecko";
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows)) throw new Error("coingecko markets payload must be an array");
  const coins = rows
    .map((row) => asRecord(row))
    .filter((row): row is Record<string, unknown> => Boolean(row))
    .map((row) => ({
      id: typeof row.id === "string" ? row.id : undefined,
      name: typeof row.name === "string" ? row.name : undefined,
      symbol: typeof row.symbol === "string" ? row.symbol.toUpperCase() : undefined,
      price: finiteNumber(row.current_price),
      change: finiteNumber(row.price_change_percentage_24h),
      rank: finiteNumber(row.market_cap_rank),
    }))
    .filter((coin) => coin.id && coin.name && coin.change !== undefined);
  const sorted = [...coins].sort((a, b) => (b.change ?? 0) - (a.change ?? 0));
  const movers = [
    ...sorted.filter((coin) => (coin.change ?? 0) > 0).slice(0, 5),
    ...sorted.filter((coin) => (coin.change ?? 0) < 0).slice(-5),
  ];
  return movers.map((coin) => {
    const change = coin.change ?? 0;
    const direction = change >= 0 ? "gainers" : "losers";
    const url = `https://www.coingecko.com/en/coins/${coin.id}`;
    const excerpt = JSON.stringify({
      name: coin.name,
      symbol: coin.symbol ?? null,
      current_price_usd: coin.price ?? null,
      price_change_percentage_24h: Number(change.toFixed(2)),
      market_cap_rank: coin.rank ?? null,
    });
    const claim = `${coin.name} (${coin.symbol ?? "?"}) moved ${formatPct(change)} in 24h, among the top-100 ${direction}` +
      (coin.price === undefined ? "" : `, trading near $${coin.price}`);
    return {
      companyId: context.companyId,
      sourceId,
      sourceName,
      title: `${coin.name} ${formatPct(change)} in 24h`,
      url,
      publishedAt: context.retrievedAt,
      excerpt: verbatimExcerpt(excerpt),
      magnitude: clamp01(Math.abs(change) / 20),
      facts: [fact(sourceId, sourceName, url, claim, excerpt, context.retrievedAt)],
    };
  });
}

/** https://api.alternative.me/fng/?limit=2 — today plus yesterday for the delta. */
export function parseFearGreed(raw: string, context: SourceParseContext): TopicCandidate[] {
  const sourceId = "alternative-fng";
  const sourceName = "Alternative.me Fear & Greed Index";
  const root = asRecord(JSON.parse(raw));
  const rows = Array.isArray(root?.data) ? root.data.map((row) => asRecord(row)) : [];
  const today = rows[0];
  if (!today) return [];
  const value = finiteNumber(today.value);
  if (value === undefined) return [];
  const classification = typeof today.value_classification === "string" ? today.value_classification : "Unknown";
  const yesterdayValue = rows[1] ? finiteNumber(rows[1].value) : undefined;
  const delta = yesterdayValue === undefined ? undefined : value - yesterdayValue;
  const timestamp = finiteNumber(today.timestamp);
  const url = "https://alternative.me/crypto/fear-and-greed-index/";
  const excerpt = JSON.stringify({
    value,
    value_classification: classification,
    yesterday_value: yesterdayValue ?? null,
  });
  const claim = delta === undefined
    ? `The crypto Fear & Greed Index reads ${value} (${classification}) today`
    : `The crypto Fear & Greed Index reads ${value} (${classification}), ${delta >= 0 ? "up" : "down"} ${Math.abs(delta)} points versus yesterday`;
  return [{
    companyId: context.companyId,
    sourceId,
    sourceName,
    title: `Fear & Greed at ${value} (${classification})${delta === undefined ? "" : `, ${delta >= 0 ? "+" : ""}${delta} vs yesterday`}`,
    url,
    publishedAt: timestamp === undefined ? context.retrievedAt : new Date(timestamp * 1000).toISOString(),
    excerpt: verbatimExcerpt(excerpt),
    magnitude: delta === undefined ? 0.2 : clamp01(Math.abs(delta) / 20),
    facts: [fact(sourceId, sourceName, url, claim, excerpt, context.retrievedAt)],
  }];
}

/** https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30 */
export function parseHackerNewsFrontPage(raw: string, context: SourceParseContext): TopicCandidate[] {
  const sourceId = "hn-front-page";
  const sourceName = "Hacker News";
  const root = asRecord(JSON.parse(raw));
  const hits = Array.isArray(root?.hits) ? root.hits : [];
  const candidates: TopicCandidate[] = [];
  for (const rawHit of hits) {
    const hit = asRecord(rawHit);
    if (!hit || typeof hit.title !== "string" || !hit.title.trim()) continue;
    const objectId = typeof hit.objectID === "string" ? hit.objectID : undefined;
    const points = finiteNumber(hit.points) ?? 0;
    const comments = finiteNumber(hit.num_comments) ?? 0;
    const url = typeof hit.url === "string" && hit.url.startsWith("http")
      ? hit.url
      : objectId
        ? `https://news.ycombinator.com/item?id=${objectId}`
        : undefined;
    const publishedAt = typeof hit.created_at === "string" ? hit.created_at : context.retrievedAt;
    if (!url) continue;
    const excerpt = `${hit.title} — ${points} points, ${comments} comments on Hacker News`;
    candidates.push({
      companyId: context.companyId,
      sourceId,
      sourceName,
      title: hit.title.trim(),
      url,
      publishedAt,
      excerpt: verbatimExcerpt(excerpt),
      magnitude: clamp01(points / 300),
      facts: [fact(
        sourceId,
        sourceName,
        url,
        `"${hit.title.trim()}" is on the Hacker News front page with ${points} points and ${comments} comments`,
        excerpt,
        context.retrievedAt,
      )],
    });
  }
  return candidates;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function xmlText(block: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block);
  if (!match) return undefined;
  const inner = match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  // Strip tags, decode entities, then strip again: CDATA bodies carry literal
  // HTML while plain bodies carry entity-encoded HTML — both must come out.
  const text = decodeXmlEntities(inner.replace(/<[^>]+>/g, " "))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

function xmlLink(block: string): string | undefined {
  const plain = /<link[^>]*>([\s\S]*?)<\/link>/i.exec(block)?.[1];
  if (plain) {
    const text = decodeXmlEntities(plain.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
    if (text.startsWith("http")) return text;
  }
  // Atom: prefer rel="alternate" (or rel-less) hrefs over rel="self"/"replies".
  const links = [...block.matchAll(/<link\b[^>]*href="([^"]+)"[^>]*\/?>/gi)];
  const alternate = links.find(([tagText]) => !/rel="(?!alternate)[^"]+"/i.test(tagText));
  const href = (alternate ?? links[0])?.[1];
  return href ? decodeXmlEntities(href) : undefined;
}

export type RssParseOptions = {
  sourceId: string;
  sourceName: string;
};

/** RSS 2.0 (<item>) and Atom (<entry>) feeds — CoinDesk, The Block,
 * TechCrunch AI, The Verge AI. Regex-based on purpose: zero new deps and the
 * shapes we consume are stable title/link/date/summary fields. */
export function parseRssFeed(raw: string, options: RssParseOptions, context: SourceParseContext): TopicCandidate[] {
  const blocks = [
    ...raw.matchAll(/<item[\s>][\s\S]*?<\/item>/gi),
    ...raw.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi),
  ].map((match) => match[0]);
  const candidates: TopicCandidate[] = [];
  blocks.forEach((block, index) => {
    const title = xmlText(block, "title");
    const url = xmlLink(block);
    if (!title || !url || !url.startsWith("http")) return;
    const publishedRaw = xmlText(block, "pubDate") ?? xmlText(block, "published") ?? xmlText(block, "updated");
    const publishedMs = publishedRaw ? Date.parse(publishedRaw) : NaN;
    const snippet = xmlText(block, "description") ?? xmlText(block, "summary") ?? xmlText(block, "content");
    const excerpt = snippet ? `${title} — ${snippet}` : title;
    candidates.push({
      companyId: context.companyId,
      sourceId: options.sourceId,
      sourceName: options.sourceName,
      title,
      url,
      publishedAt: Number.isFinite(publishedMs) ? new Date(publishedMs).toISOString() : context.retrievedAt,
      excerpt: verbatimExcerpt(excerpt),
      // Feed order is the recency/importance signal RSS gives us.
      magnitude: clamp01(1 - index * 0.08),
      facts: [fact(
        options.sourceId,
        options.sourceName,
        url,
        `${options.sourceName} reports: ${title}`,
        excerpt,
        context.retrievedAt,
      )],
    });
  });
  return candidates;
}

const rssParser = (sourceId: string, sourceName: string) =>
  (raw: string, context: SourceParseContext) => parseRssFeed(raw, { sourceId, sourceName }, context);

/** Freshness windows per design: dapital market data 24h, dapital RSS 48h,
 * cluely all sources 48h. */
export function topicSourcesFor(companyId: TopicCompanyId): TopicSourceDefinition[] {
  if (companyId === "dapital") {
    return [
      {
        sourceId: "coingecko-trending",
        sourceName: "CoinGecko",
        url: "https://api.coingecko.com/api/v3/search/trending",
        freshnessHours: 24,
        parse: parseCoinGeckoTrending,
      },
      {
        sourceId: "coingecko-markets",
        sourceName: "CoinGecko",
        url: "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&price_change_percentage=24h",
        freshnessHours: 24,
        parse: parseCoinGeckoMarkets,
      },
      {
        sourceId: "coindesk-rss",
        sourceName: "CoinDesk",
        url: "https://www.coindesk.com/arc/outboundfeeds/rss/",
        freshnessHours: 48,
        parse: rssParser("coindesk-rss", "CoinDesk"),
      },
      {
        sourceId: "theblock-rss",
        sourceName: "The Block",
        url: "https://www.theblock.co/rss.xml",
        freshnessHours: 48,
        parse: rssParser("theblock-rss", "The Block"),
      },
      {
        sourceId: "alternative-fng",
        sourceName: "Alternative.me Fear & Greed Index",
        url: "https://api.alternative.me/fng/?limit=2",
        freshnessHours: 24,
        parse: parseFearGreed,
      },
    ];
  }
  return [
    {
      sourceId: "hn-front-page",
      sourceName: "Hacker News",
      url: "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30",
      freshnessHours: 48,
      parse: parseHackerNewsFrontPage,
    },
    {
      sourceId: "techcrunch-ai-rss",
      sourceName: "TechCrunch",
      url: "https://techcrunch.com/category/artificial-intelligence/feed/",
      freshnessHours: 48,
      parse: rssParser("techcrunch-ai-rss", "TechCrunch"),
    },
    {
      sourceId: "verge-ai-rss",
      sourceName: "The Verge",
      url: "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml",
      freshnessHours: 48,
      parse: rssParser("verge-ai-rss", "The Verge"),
    },
  ];
}
