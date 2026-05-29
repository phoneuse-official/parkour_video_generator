import { createServer, IncomingMessage, ServerResponse } from "node:http";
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

const VALID_SORTS = ["hot", "new", "top", "rising"] as const;
const VALID_TIMES = ["hour", "day", "week", "month", "year", "all"] as const;

type SortType = (typeof VALID_SORTS)[number];
type TimeType = (typeof VALID_TIMES)[number];

async function fetchPage(
  subreddit: string,
  sort: SortType,
  time: TimeType,
  limit: number,
  after?: string
): Promise<{ posts: RedditPost[]; after: string | null }> {
  const url = new URL(`https://www.reddit.com/r/${subreddit}/${sort}.json`);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("raw_json", "1");
  if (after) url.searchParams.set("after", after);
  if (sort === "top") url.searchParams.set("t", time);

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

async function scrape(
  subreddit: string,
  limit: number,
  sort: SortType,
  time: TimeType
): Promise<RedditPost[]> {
  const posts: RedditPost[] = [];
  let after: string | undefined;

  while (posts.length < limit) {
    const batch = Math.min(limit - posts.length, 100);
    const page = await fetchPage(subreddit, sort, time, batch, after);

    if (!page.posts.length) break;
    posts.push(...page.posts);

    if (!page.after) break;
    after = page.after;

    // Reddit rate limit is ~60 req/min, 1s delay keeps us safe
    if (posts.length < limit) await new Promise((r) => setTimeout(r, 1000));
  }

  return posts.slice(0, limit);
}

function parseRequest(url: string) {
  const parsed = new URL(url, "http://localhost");
  const match = parsed.pathname.match(/^\/r\/([a-zA-Z0-9_]+)\/?$/);
  const sortParam = parsed.searchParams.get("sort") as SortType | null;
  const timeParam = parsed.searchParams.get("time") as TimeType | null;

  return {
    subreddit: match?.[1] ?? null,
    limit: Math.min(Math.max(1, parseInt(parsed.searchParams.get("limit") || "25") || 25), 500),
    sort: sortParam && VALID_SORTS.includes(sortParam) ? sortParam : "hot",
    time: timeParam && VALID_TIMES.includes(timeParam) ? timeParam : "all",
  };
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(data));
}

async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.url === "/" || req.url === "/health") {
    return json(res, 200, { status: "ok", usage: "GET /r/:subreddit?limit=25&sort=hot&time=all" });
  }

  const { subreddit, limit, sort, time } = parseRequest(req.url || "");

  if (!subreddit) {
    return json(res, 400, { error: "Use GET /r/:subreddit" });
  }

  try {
    const posts = await scrape(subreddit, limit, sort, time);
    json(res, 200, { subreddit, count: posts.length, sort, time: sort === "top" ? time : undefined, posts });
  } catch (e) {
    json(res, 500, { error: e instanceof Error ? e.message : String(e) });
  }
}

const port = parseInt(process.argv[2] || "3001");
createServer(handler).listen(port, () => console.log(`http://localhost:${port}`));
