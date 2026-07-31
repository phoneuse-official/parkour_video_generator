/** Shared fixture payloads for the topic-card test suite (not a test file). */

export const COINGECKO_TRENDING_FIXTURE = JSON.stringify({
  coins: [
    {
      item: {
        id: "pepe",
        name: "Pepe",
        symbol: "pepe",
        market_cap_rank: 24,
        data: { price_change_percentage_24h: { usd: 18.42 } },
      },
    },
    {
      item: {
        id: "sui",
        name: "Sui",
        symbol: "sui",
        market_cap_rank: 12,
        data: { price_change_percentage_24h: { usd: -6.1 } },
      },
    },
  ],
});

export const COINGECKO_MARKETS_FIXTURE = JSON.stringify([
  { id: "bitcoin", name: "Bitcoin", symbol: "btc", current_price: 118000, price_change_percentage_24h: 2.1, market_cap_rank: 1 },
  { id: "ethereum", name: "Ethereum", symbol: "eth", current_price: 4100, price_change_percentage_24h: 8.3, market_cap_rank: 2 },
  { id: "solana", name: "Solana", symbol: "sol", current_price: 210, price_change_percentage_24h: -12.5, market_cap_rank: 5 },
  { id: "dogecoin", name: "Dogecoin", symbol: "doge", current_price: 0.31, price_change_percentage_24h: 6.4, market_cap_rank: 8 },
  { id: "cardano", name: "Cardano", symbol: "ada", current_price: 1.02, price_change_percentage_24h: -3.3, market_cap_rank: 10 },
  { id: "tron", name: "TRON", symbol: "trx", current_price: 0.24, price_change_percentage_24h: 0.4, market_cap_rank: 11 },
  { id: "stellar", name: "Stellar", symbol: "xlm", current_price: 0.44, price_change_percentage_24h: 15.9, market_cap_rank: 14 },
  { id: "monero", name: "Monero", symbol: "xmr", current_price: 180, price_change_percentage_24h: -7.7, market_cap_rank: 20 },
  { id: "tether", name: "Tether", symbol: "usdt", current_price: 1.0, price_change_percentage_24h: 0, market_cap_rank: 3 },
  { id: "broken", name: "Broken", symbol: "brk", current_price: 1, price_change_percentage_24h: null, market_cap_rank: 99 },
]);

export const FNG_FIXTURE = JSON.stringify({
  data: [
    { value: "27", value_classification: "Fear", timestamp: "1785441600" },
    { value: "44", value_classification: "Neutral", timestamp: "1785355200" },
  ],
});

export const HN_FIXTURE = JSON.stringify({
  hits: [
    {
      title: "Ask HN: AI took my interview loop — what now?",
      url: null,
      objectID: "44001122",
      points: 412,
      num_comments: 388,
      created_at: "2026-07-31T08:00:00.000Z",
    },
    {
      title: "GPT-6 leaked benchmark scores",
      url: "https://example.com/gpt6-benchmarks",
      objectID: "44001123",
      points: 155,
      num_comments: 90,
      created_at: "2026-07-30T22:00:00.000Z",
    },
    { title: "", url: "https://example.com/empty", objectID: "44001124", points: 999 },
  ],
});

export const RSS2_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>CoinDesk</title>
  <item>
    <title><![CDATA[Bitcoin ETF inflows hit $1.2B in a single day]]></title>
    <link>https://www.coindesk.com/markets/2026/07/30/etf-inflows/</link>
    <pubDate>Thu, 30 Jul 2026 10:00:00 GMT</pubDate>
    <description><![CDATA[Spot bitcoin ETFs recorded &amp; logged $1.2B of net inflows &lt;b&gt;on Wednesday&lt;/b&gt;, the largest since launch.]]></description>
  </item>
  <item>
    <title>Old story that fell out of the window</title>
    <link>https://www.coindesk.com/markets/2026/07/20/old-story/</link>
    <pubDate>Mon, 20 Jul 2026 10:00:00 GMT</pubDate>
    <description>Stale by more than 48 hours.</description>
  </item>
</channel></rss>`;

export const ATOM_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>The Verge - AI</title>
  <link rel="self" href="https://www.theverge.com/rss/ai-artificial-intelligence/index.xml"/>
  <entry>
    <title>Anthropic&#8217;s new model aces coding interviews</title>
    <link rel="alternate" href="https://www.theverge.com/ai/2026/7/31/anthropic-model"/>
    <published>2026-07-31T09:30:00Z</published>
    <summary>The model solved 9 of 10 interview problems in a livestreamed test.</summary>
  </entry>
</feed>`;
