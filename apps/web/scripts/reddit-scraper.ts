import { fetch as wreqFetch } from "wreq-js";

type RedditPost = {
  id: string;
  title: string;
  selftext: string;
  author: string;
  score: number;
  num_comments: number;
  created_utc: number;
  permalink: string;
  url: string;
  is_self: boolean;
  over_18: boolean;
  subreddit: string;
};

type RedditListing = {
  kind: "Listing";
  data: {
    after: string | null;
    children: Array<{ kind: "t3"; data: RedditPost }>;
  };
};

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

async function fetchPage(
  subreddit: string,
  limit: number,
  after?: string
): Promise<{ posts: RedditPost[]; after: string | null }> {
  const url = new URL(`https://www.reddit.com/r/${subreddit}/hot.json`);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("raw_json", "1");
  if (after) url.searchParams.set("after", after);

  const res = await wreqFetch(url.toString(), {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      "Accept-Language": "en-US,en;q=0.9",
      Referer: "https://www.reddit.com/",
      "sec-ch-ua": '"Chrome";v="147"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
    },
    browser: "chrome_131",
  });

  if (!res.ok) throw new Error(`Reddit ${res.status}`);

  const data = (await res.json()) as RedditListing;
  return {
    posts: data.data.children.filter((c) => c.kind === "t3").map((c) => c.data),
    after: data.data.after,
  };
}

async function scrape(subreddit: string, limit: number): Promise<RedditPost[]> {
  const posts: RedditPost[] = [];
  let after: string | undefined;

  while (posts.length < limit) {
    const batch = Math.min(limit - posts.length, 100);
    const page = await fetchPage(subreddit, batch, after);

    if (!page.posts.length) break;
    posts.push(...page.posts);

    if (!page.after) break;
    after = page.after;

    if (posts.length < limit) await new Promise((r) => setTimeout(r, 1000));
  }

  return posts.slice(0, limit);
}

async function main() {
  const [subreddit, limitArg] = process.argv.slice(2);

  if (!subreddit) {
    console.error("Usage: npx tsx scripts/reddit-scraper.ts <subreddit> [limit]");
    process.exit(1);
  }

  const posts = await scrape(subreddit.replace(/^r\//, ""), parseInt(limitArg || "25") || 25);
  console.log(JSON.stringify(posts, null, 2));
}

main();
