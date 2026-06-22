import "server-only";

import { extractLinkedinPost, isLinkedinUrl } from "./apify";
import type {
  LinkedinMediaItem,
  LinkedinPost,
  SocialSourcePlatform,
} from "./types";

const FETCH_TIMEOUT_MS = 5000;
const USER_AGENT =
  "Mozilla/5.0 (compatible; InterviewPeterBot/1.0; +https://interviewpeter.local)";

type JsonRecord = Record<string, unknown>;

function parseSourceUrl(sourceUrl: string): URL {
  try {
    return new URL(sourceUrl.trim());
  } catch {
    throw new Error("Please provide a valid URL.");
  }
}

function hostnameWithoutWww(url: URL): string {
  return url.hostname.toLowerCase().replace(/^www\./, "");
}

function cleanUrl(sourceUrl: string): string {
  const parsed = parseSourceUrl(sourceUrl);
  parsed.hash = "";
  parsed.search = "";
  return parsed.toString().replace(/\/$/, "");
}

function asRecord(value: unknown): JsonRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  return value as JsonRecord;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value.replace(/[^0-9.-]+/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function firstString(record: JsonRecord, keys: string[]): string | null {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value) {
      return value;
    }
  }

  return null;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "user-agent": USER_AGENT,
        ...(init.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetchWithTimeout(url, init);
  if (!response.ok) {
    throw new Error(`Fetch failed with HTTP ${response.status}.`);
  }

  return response.json() as Promise<unknown>;
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    gt: ">",
    lt: "<",
    quot: "\"",
    apos: "'",
    nbsp: " ",
  };

  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const parsed = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(parsed) ? String.fromCodePoint(parsed) : match;
    }
    if (lower.startsWith("#")) {
      const parsed = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(parsed) ? String.fromCodePoint(parsed) : match;
    }

    return named[lower] ?? match;
  });
}

function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>|<\/div>|<\/blockquote>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function trimTweetChrome(text: string): string {
  return text
    .replace(
      /\s+[-\u2014]\s+[^-\u2014]+?\(@[^)]+\)\s+[A-Z][a-z]+ \d{1,2}, \d{4}[\s\S]*$/,
      "",
    )
    .replace(/\s+pic\.twitter\.com\/\S+/gi, "")
    .trim();
}

function detectSocialPlatform(sourceUrl: string): SocialSourcePlatform {
  const parsed = parseSourceUrl(sourceUrl);
  const host = hostnameWithoutWww(parsed);

  if (isLinkedinUrl(sourceUrl)) {
    return "linkedin";
  }

  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") {
    return "x";
  }

  if (
    host === "reddit.com" ||
    host === "old.reddit.com" ||
    host === "new.reddit.com" ||
    host === "redd.it"
  ) {
    return "reddit";
  }

  if (host === "github.com") {
    return "github";
  }

  if (host === "instagram.com") {
    return "instagram";
  }

  throw new Error(
    "Unsupported URL. Paste a LinkedIn, X/Twitter, Reddit, GitHub, or Instagram link.",
  );
}

function normalizeXUrl(sourceUrl: string): string {
  const parsed = parseSourceUrl(sourceUrl);
  const match = parsed.pathname.match(/^\/([^/]+)\/status(?:es)?\/(\d+)/);
  if (match) {
    return `https://x.com/${match[1]}/status/${match[2]}`;
  }

  const webStatusMatch = parsed.pathname.match(/^\/i\/web\/status\/(\d+)/);
  if (webStatusMatch) {
    return `https://x.com/i/web/status/${webStatusMatch[1]}`;
  }

  throw new Error("Please paste a direct X/Twitter post URL.");
}

function extractXStatusId(sourceUrl: string): string {
  const parsed = parseSourceUrl(sourceUrl);
  const match =
    parsed.pathname.match(/^\/[^/]+\/status(?:es)?\/(\d+)/) ??
    parsed.pathname.match(/^\/i\/web\/status\/(\d+)/);
  if (!match) {
    throw new Error("Please paste a direct X/Twitter post URL.");
  }

  return match[1];
}

function xBearerToken(): string | null {
  return process.env.X_BEARER_TOKEN?.trim() || null;
}

function xApiMedia(mediaKeys: string[], includes: JsonRecord | null): LinkedinMediaItem[] {
  const media = Array.isArray(includes?.media) ? includes.media : [];
  const mediaByKey = new Map<string, JsonRecord>();

  for (const item of media) {
    const record = asRecord(item);
    const mediaKey = asString(record?.media_key);
    if (record && mediaKey) {
      mediaByKey.set(mediaKey, record);
    }
  }

  return mediaKeys
    .map((mediaKey) => {
      const record = mediaByKey.get(mediaKey);
      if (!record) {
        return null;
      }

      const type = asString(record.type) ?? "unknown";
      const url =
        asString(record.url) ??
        asString(record.preview_image_url) ??
        null;
      if (!url) {
        return null;
      }

      const mediaItem: LinkedinMediaItem = {
        type,
        url,
        thumbnailUrl: asString(record.preview_image_url),
      };

      return mediaItem;
    })
    .filter((item): item is LinkedinMediaItem => item !== null);
}

async function extractXPostFromApi(sourceUrl: string): Promise<LinkedinPost> {
  const token = xBearerToken();
  if (!token) {
    throw new Error("Missing X_BEARER_TOKEN.");
  }

  const canonicalUrl = normalizeXUrl(sourceUrl);
  const tweetId = extractXStatusId(sourceUrl);
  const params = new URLSearchParams({
    "tweet.fields":
      "author_id,created_at,public_metrics,attachments,entities,conversation_id",
    "user.fields": "name,username,description,verified",
    "media.fields": "type,url,preview_image_url,alt_text",
    expansions: "author_id,attachments.media_keys",
  });
  const payload = asRecord(
    await fetchJson(`https://api.x.com/2/tweets/${tweetId}?${params}`, {
      headers: { authorization: `Bearer ${token}` },
    }),
  );
  const tweet = asRecord(payload?.data);
  if (!payload || !tweet) {
    throw new Error("X API returned no tweet data.");
  }

  const postText = asString(tweet.text);
  if (!postText) {
    throw new Error("X API returned a tweet without readable text.");
  }

  const includes = asRecord(payload.includes);
  const users = Array.isArray(includes?.users) ? includes.users : [];
  const author = asRecord(users[0]);
  const metrics = asRecord(tweet.public_metrics);
  const attachments = asRecord(tweet.attachments);
  const mediaKeys = Array.isArray(attachments?.media_keys)
    ? attachments.media_keys.filter((key): key is string => typeof key === "string")
    : [];

  return {
    sourcePlatform: "x",
    sourceUrl,
    canonicalUrl,
    authorName:
      [asString(author?.name), asString(author?.username) ? `@${asString(author?.username)}` : null]
        .filter(Boolean)
        .join(" ") || null,
    authorHeadline: asString(author?.description),
    companyName: null,
    postText,
    postDate: asString(tweet.created_at),
    reactionCount: asNumber(metrics?.like_count),
    commentCount: asNumber(metrics?.reply_count),
    shareCount: asNumber(metrics?.retweet_count),
    media: xApiMedia(mediaKeys, includes),
    raw: payload,
  };
}

async function extractXPostFromOembed(sourceUrl: string): Promise<LinkedinPost> {
  const canonicalUrl = normalizeXUrl(sourceUrl);
  const oembedUrl = `https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(
    canonicalUrl,
  )}`;
  const payload = asRecord(await fetchJson(oembedUrl));
  if (!payload) {
    throw new Error("X/Twitter returned an unreadable response.");
  }

  const html = asString(payload.html);
  const postText = html ? trimTweetChrome(htmlToText(html)) : null;
  if (!postText) {
    throw new Error(
      "Could not extract text from this X/Twitter post. Paste the post manually.",
    );
  }

  return {
    sourcePlatform: "x",
    sourceUrl,
    canonicalUrl,
    authorName: firstString(payload, ["author_name"]),
    authorHeadline: null,
    companyName: null,
    postText,
    postDate: null,
    reactionCount: null,
    commentCount: null,
    shareCount: null,
    media: [],
    raw: payload,
  };
}

async function extractXPost(sourceUrl: string): Promise<LinkedinPost> {
  try {
    return await extractXPostFromApi(sourceUrl);
  } catch {
    return extractXPostFromOembed(sourceUrl);
  }
}

function redditJsonUrl(sourceUrl: string): string {
  const parsed = parseSourceUrl(sourceUrl);
  const host = hostnameWithoutWww(parsed);

  if (host === "redd.it") {
    const id = parsed.pathname.split("/").filter(Boolean)[0];
    if (!id) {
      throw new Error("Please paste a direct Reddit post URL.");
    }
    return `https://www.reddit.com/comments/${id}.json?raw_json=1`;
  }

  const match = parsed.pathname.match(/\/comments\/([^/]+)/);
  if (!match) {
    throw new Error("Please paste a direct Reddit post URL.");
  }

  return `https://www.reddit.com${parsed.pathname.replace(/\/$/, "")}.json?raw_json=1`;
}

function redditMedia(item: JsonRecord): LinkedinMediaItem[] {
  const url = asString(item.url_overridden_by_dest);
  if (!url) {
    return [];
  }

  const lower = url.toLowerCase();
  if (!/\.(jpg|jpeg|png|gif|webp|mp4)(\?|$)/.test(lower)) {
    return [];
  }

  return [
    {
      type: lower.includes(".mp4") ? "video" : "image",
      url,
      thumbnailUrl: null,
    },
  ];
}

async function extractRedditPost(sourceUrl: string): Promise<LinkedinPost> {
  let payload: unknown;
  try {
    payload = await fetchJson(redditJsonUrl(sourceUrl));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Reddit could not be reached (${reason}). Please paste the post manually.`,
    );
  }
  const listing = Array.isArray(payload) ? asRecord(payload[0]) : asRecord(payload);
  const listingData = asRecord(listing?.data);
  const children = Array.isArray(listingData?.children) ? listingData.children : [];
  const firstChild = asRecord(children[0]);
  const item = asRecord(firstChild?.data);

  if (!item) {
    throw new Error("Reddit returned no post data.");
  }

  const title = asString(item.title);
  const selftext = asString(item.selftext);
  const externalUrl = asString(item.url_overridden_by_dest);
  const postText = [title, selftext, externalUrl ? `Link: ${externalUrl}` : null]
    .filter(Boolean)
    .join("\n\n");

  if (!postText) {
    throw new Error("Reddit returned a post without readable text.");
  }

  const permalink = asString(item.permalink);
  const createdUtc = asNumber(item.created_utc);

  return {
    sourcePlatform: "reddit",
    sourceUrl,
    canonicalUrl: permalink ? `https://www.reddit.com${permalink}` : cleanUrl(sourceUrl),
    authorName: asString(item.author),
    authorHeadline: null,
    companyName: asString(item.subreddit_name_prefixed) ?? asString(item.subreddit),
    postText,
    postDate: createdUtc ? new Date(createdUtc * 1000).toISOString() : null,
    reactionCount: asNumber(item.score),
    commentCount: asNumber(item.num_comments),
    shareCount: null,
    media: redditMedia(item),
    raw: item,
  };
}

function githubHeaders(): HeadersInit {
  const token = process.env.GITHUB_TOKEN;
  return {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

function githubPathParts(sourceUrl: string): string[] {
  const parsed = parseSourceUrl(sourceUrl);
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 2) {
    throw new Error("Please paste a GitHub repo, issue, PR, or commit URL.");
  }

  return parts;
}

async function githubApi(pathname: string): Promise<unknown> {
  return fetchJson(`https://api.github.com${pathname}`, {
    headers: githubHeaders(),
  });
}

async function githubReadme(owner: string, repo: string): Promise<string | null> {
  try {
    const response = await fetchWithTimeout(
      `https://api.github.com/repos/${owner}/${repo}/readme`,
      {
        headers: {
          ...githubHeaders(),
          accept: "application/vnd.github.raw",
        },
      },
    );

    if (!response.ok) {
      return null;
    }

    return (await response.text()).trim().slice(0, 3500);
  } catch {
    return null;
  }
}

function githubReactionsTotal(record: JsonRecord): number | null {
  const reactions = asRecord(record.reactions);
  return reactions ? asNumber(reactions.total_count) : null;
}

async function extractGithubIssueOrPull(
  sourceUrl: string,
  owner: string,
  repo: string,
  kind: "issues" | "pull",
  number: string,
): Promise<LinkedinPost> {
  const item = asRecord(
    await githubApi(`/repos/${owner}/${repo}/issues/${number}`),
  );

  if (!item) {
    throw new Error("GitHub returned no issue data.");
  }

  const labels = Array.isArray(item.labels)
    ? item.labels
        .map((label) => asRecord(label)?.name)
        .filter((label): label is string => typeof label === "string")
    : [];
  const title = asString(item.title);
  const body = asString(item.body);
  const state = asString(item.state);
  const prefix = kind === "pull" ? "GitHub pull request" : "GitHub issue";
  const postText = [
    `${prefix}: ${title ?? `${owner}/${repo} #${number}`}`,
    state ? `State: ${state}` : null,
    labels.length > 0 ? `Labels: ${labels.join(", ")}` : null,
    body,
  ]
    .filter(Boolean)
    .join("\n\n");
  const user = asRecord(item.user);

  return {
    sourcePlatform: "github",
    sourceUrl,
    canonicalUrl: asString(item.html_url) ?? cleanUrl(sourceUrl),
    authorName: asString(user?.login),
    authorHeadline: null,
    companyName: `${owner}/${repo}`,
    postText,
    postDate: asString(item.created_at),
    reactionCount: githubReactionsTotal(item),
    commentCount: asNumber(item.comments),
    shareCount: null,
    media: [],
    raw: item,
  };
}

async function extractGithubCommit(
  sourceUrl: string,
  owner: string,
  repo: string,
  ref: string,
): Promise<LinkedinPost> {
  const item = asRecord(await githubApi(`/repos/${owner}/${repo}/commits/${ref}`));
  if (!item) {
    throw new Error("GitHub returned no commit data.");
  }

  const commit = asRecord(item.commit);
  const author = asRecord(commit?.author);
  const stats = asRecord(item.stats);
  const files = Array.isArray(item.files)
    ? item.files
        .map((file) => asRecord(file)?.filename)
        .filter((filename): filename is string => typeof filename === "string")
        .slice(0, 12)
    : [];

  const postText = [
    `GitHub commit in ${owner}/${repo}`,
    asString(commit?.message),
    stats
      ? `Changes: +${asNumber(stats.additions) ?? 0} -${asNumber(stats.deletions) ?? 0}`
      : null,
    files.length > 0 ? `Files: ${files.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    sourcePlatform: "github",
    sourceUrl,
    canonicalUrl: asString(item.html_url) ?? cleanUrl(sourceUrl),
    authorName: asString(author?.name),
    authorHeadline: null,
    companyName: `${owner}/${repo}`,
    postText,
    postDate: asString(author?.date),
    reactionCount: null,
    commentCount: asNumber(item.comment_count),
    shareCount: null,
    media: [],
    raw: item,
  };
}

async function extractGithubRepo(
  sourceUrl: string,
  owner: string,
  repo: string,
): Promise<LinkedinPost> {
  const item = asRecord(await githubApi(`/repos/${owner}/${repo}`));
  if (!item) {
    throw new Error("GitHub returned no repository data.");
  }

  const readme = await githubReadme(owner, repo);
  const postText = [
    `GitHub repository: ${owner}/${repo}`,
    asString(item.description),
    `Stars: ${asNumber(item.stargazers_count) ?? 0}`,
    `Forks: ${asNumber(item.forks_count) ?? 0}`,
    readme ? `README excerpt:\n${readme}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");
  const ownerRecord = asRecord(item.owner);

  return {
    sourcePlatform: "github",
    sourceUrl,
    canonicalUrl: asString(item.html_url) ?? cleanUrl(sourceUrl),
    authorName: asString(ownerRecord?.login),
    authorHeadline: null,
    companyName: `${owner}/${repo}`,
    postText,
    postDate: asString(item.updated_at),
    reactionCount: asNumber(item.stargazers_count),
    commentCount: asNumber(item.open_issues_count),
    shareCount: asNumber(item.forks_count),
    media: [],
    raw: item,
  };
}

async function extractGithubLink(sourceUrl: string): Promise<LinkedinPost> {
  const [owner, repo, kind, ref] = githubPathParts(sourceUrl);

  if (kind === "issues" && ref) {
    return extractGithubIssueOrPull(sourceUrl, owner, repo, "issues", ref);
  }

  if (kind === "pull" && ref) {
    return extractGithubIssueOrPull(sourceUrl, owner, repo, "pull", ref);
  }

  if (kind === "commit" && ref) {
    return extractGithubCommit(sourceUrl, owner, repo, ref);
  }

  if (!kind) {
    return extractGithubRepo(sourceUrl, owner, repo);
  }

  throw new Error(
    "GitHub extraction supports repository, issue, pull request, and commit links.",
  );
}

async function extractInstagramLink(sourceUrl: string): Promise<LinkedinPost> {
  const canonicalUrl = cleanUrl(sourceUrl);
  const shortcode = canonicalUrl.match(/instagram\.com\/(?:reel|p|tv)\/([^/?#]+)/i)?.[1] ?? null;
  return {
    sourcePlatform: "instagram",
    sourceUrl,
    canonicalUrl,
    authorName: null,
    authorHeadline: null,
    companyName: "Instagram",
    postText: [
      shortcode ? `Instagram reel ${shortcode}` : "Instagram source",
      canonicalUrl,
      "Use the remix intake for full video download; discovery candidates include caption and metrics when available.",
    ].join("\n\n"),
    postDate: null,
    reactionCount: null,
    commentCount: null,
    shareCount: null,
    media: [],
    raw: { shortcode },
  };
}

export async function extractSocialPost(sourceUrl: string): Promise<LinkedinPost> {
  const platform = detectSocialPlatform(sourceUrl);

  switch (platform) {
    case "linkedin":
      return extractLinkedinPost(sourceUrl);
    case "x":
      return extractXPost(sourceUrl);
    case "reddit":
      return extractRedditPost(sourceUrl);
    case "github":
      return extractGithubLink(sourceUrl);
    case "instagram":
      return extractInstagramLink(sourceUrl);
    case "web":
      throw new Error("Generic web links are supported in discovery, not manual extraction.");
  }
}
