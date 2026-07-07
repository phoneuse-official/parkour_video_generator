import type {
  SocialSourcePost,
  SourceContentType,
  SourceQualityGrade,
  SourceQualityResult,
} from "@/lib/types";

const MAJOR_PUBLICATION_HOSTS = [
  "nytimes.com",
  "wsj.com",
  "bloomberg.com",
  "techcrunch.com",
  "reuters.com",
  "axios.com",
  "theinformation.com",
  "fortune.com",
  "forbes.com",
  "cnbc.com",
  "apnews.com",
  "openai.com",
  "anthropic.com",
  "google.com",
  "blog.google",
  "meta.com",
  "microsoft.com",
  "nvidia.com",
  "linkedin.com",
  "leetcode.com",
  "shrm.org",
  "gallup.com",
  "mckinsey.com",
  "levels.fyi",
];

const KNOWN_ENTITY_PATTERN =
  /\b(Google|Meta|OpenAI|Anthropic|Nvidia|Microsoft|Amazon|Apple|Salesforce|Atlassian|xAI|LinkedIn|Reddit|LeetCode|CoderPad|HackerRank|Purdue|Stanford|MIT|FAANG|Andrew Ng|Jensen Huang|Sam Altman|Satya Nadella)\b/g;

const REMOVED_SOURCE_PATTERNS = [
  /removed_by_moderator/i,
  /\[deleted\]/i,
  /\[removed\]/i,
  /sorry,\s*this post was removed/i,
  /this content is unavailable/i,
  /page not found/i,
  /\b404\b/i,
];

function unique(values: string[]): string[] {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

function sourceUrls(post: SocialSourcePost): string[] {
  return unique(
    [post.sourceUrl, post.canonicalUrl]
      .filter((value): value is string => typeof value === "string" && /^https?:\/\//i.test(value)),
  );
}

function urlHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function urlPath(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return "";
  }
}

function redditJsonUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    if (!host.endsWith("reddit.com") || !parsed.pathname.includes("/comments/")) {
      return null;
    }
    parsed.pathname = `${parsed.pathname.replace(/\/$/, "")}.json`;
    parsed.search = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

function hasMajorPublicationUrl(urls: string[]): boolean {
  return urls.some((url) => {
    const host = urlHost(url);
    return MAJOR_PUBLICATION_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  });
}

function extractNumbers(text: string): string[] {
  return unique(Array.from(text.matchAll(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+(?:\.\d+)?\s*[KMB]\b|\b\d+(?:\.\d+)?\b/gi)).map((match) => {
    const raw = match[0].replace(/,/g, "").replace(/\s+/g, "");
    const suffix = raw.match(/[KMB]$/i)?.[0].toLowerCase();
    const value = Number(raw.replace(/[KMB]$/i, ""));
    if (!suffix || !Number.isFinite(value)) {
      return raw;
    }
    const multiplier = suffix === "k" ? 1000 : suffix === "m" ? 1_000_000 : 1_000_000_000;
    return String(value * multiplier);
  }));
}

function extractNamedEntities(text: string): string[] {
  const known = Array.from(text.matchAll(KNOWN_ENTITY_PATTERN)).map((match) => match[0]);
  const titleCase = Array.from(text.matchAll(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}\b/g))
    .map((match) => match[0])
    .filter((entity) => !/^(Peter|Stewie|Comment|InterviewCoder)$/i.test(entity));
  return unique([...known, ...titleCase]).slice(0, 20);
}

function extractTimeAnchors(text: string, postDate: string | null): string[] {
  const anchors = Array.from(
    text.matchAll(/\b(yesterday|today|this week|last week|this month|last month|this quarter|Q[1-4]\s*20\d{2}|20\d{2})\b/gi),
  ).map((match) => match[0]);
  if (postDate) {
    anchors.push(postDate);
  }
  return unique(anchors);
}

function daysOld(postDate: string | null): number | null {
  if (!postDate) {
    return null;
  }
  const parsed = new Date(postDate).getTime();
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return (Date.now() - parsed) / (1000 * 60 * 60 * 24);
}

function classifySourceType(post: SocialSourcePost, text: string, urls: string[]): SourceContentType {
  const hosts = urls.map(urlHost).join(" ");
  const path = urls.map(urlPath).join(" ");

  if (
    /\b(interviewcoder|interview coder|cluely|final round ai|linkjob|natively|detectable|undetectable|detection|anti-cheat|anti cheating|bypass|stealth|review|comparison)\b/i.test(text) ||
    /\b(review|comparison|best-.*assistant|tools?-.*detection)\b/i.test(path)
  ) {
    return "brand_review";
  }

  if (
    /\b(i |i'm|i’m|i’ve|i've|my |me |got rejected|got ghosted|applied|offer|interviewed|recruiter told me|fired|laid off)\b/i.test(text) &&
    /reddit\.com|linkedin\.com|x\.com|twitter\.com/.test(hosts)
  ) {
    return "personal_story";
  }

  if (
    /\b(how to|guide|tips|prepare|preparation|questions|roadmap|checklist|minimum requirements|tell me about yourself|practice|tutorial)\b/i.test(text) ||
    /\b(blog|guide|advice|questions|prep|course)\b/i.test(path)
  ) {
    return "evergreen_advice";
  }

  return "news";
}

function hasRemovedSourceMarker(value: string): boolean {
  return REMOVED_SOURCE_PATTERNS.some((pattern) => pattern.test(value));
}

function redditPostTextFromJson(value: string): string | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return null;
    const listing = parsed[0] as { data?: { children?: Array<{ data?: Record<string, unknown> }> } } | undefined;
    const data = listing?.data?.children?.[0]?.data;
    if (!data) return null;
    const title = typeof data.title === "string" ? data.title : "";
    const selftext = typeof data.selftext === "string" ? data.selftext : "";
    const removedBy = typeof data.removed_by_category === "string" ? data.removed_by_category : "";
    return [title, selftext, removedBy].filter(Boolean).join("\n");
  } catch {
    return null;
  }
}

function fetchedSourceLooksRemoved(fetchUrl: string, responseText: string): boolean {
  if (/reddit\.com\/.+\.json(?:$|\?)/i.test(fetchUrl)) {
    const postText = redditPostTextFromJson(responseText);
    return postText !== null ? hasRemovedSourceMarker(postText) : hasRemovedSourceMarker(responseText);
  }
  return hasRemovedSourceMarker(responseText);
}

async function fetchWithTimeout(url: string): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      headers: {
        "User-Agent": "InterviewWithPeterDiscovery/1.0",
        Accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.8",
      },
      signal: controller.signal,
    });
    const text = await response.text();
    return { status: response.status, text };
  } finally {
    clearTimeout(timeout);
  }
}

function isRetryableAccessError(message: string): boolean {
  return /\b(aborted|aborterror|timeout|timed out|fetch failed|econnreset|econnrefused|socket|network|http 403|http 429)\b/i.test(message);
}

function canWeakVerifyFromSnippet(params: {
  url: string;
  text: string;
  sourceType: SourceContentType;
}): boolean {
  const host = urlHost(params.url);
  const isSocialSource =
    host.endsWith("reddit.com") ||
    host.endsWith("linkedin.com") ||
    host.endsWith("instagram.com") ||
    host.endsWith("x.com") ||
    host.endsWith("twitter.com");
  const wordCount = params.text.split(/\s+/).filter(Boolean).length;
  return isSocialSource && params.sourceType !== "brand_review" && wordCount >= 20;
}

async function sourceAccessibilityCheck(urls: string[], params: {
  text: string;
  sourceType: SourceContentType;
}): Promise<{
  issues: string[];
  warnings: string[];
  weakVerified: boolean;
}> {
  const issues: string[] = [];
  const warnings: string[] = [];
  let weakVerified = false;
  for (const url of urls) {
    const path = urlPath(url);
    if (/\/removed_by_moderator\/?$|\/deleted\/?$/i.test(path) || path.includes("removed_by_moderator")) {
      issues.push("source URL points to removed or deleted content");
      continue;
    }

    const fetchUrls = unique([redditJsonUrl(url), url].filter((value): value is string => Boolean(value)));
    let lastError = "";
    let sawReachable = false;
    for (const fetchUrl of fetchUrls) {
      try {
        const response = await fetchWithTimeout(fetchUrl);
        if (response.status === 404 || response.status === 410) {
          lastError = `HTTP ${response.status}`;
          continue;
        }
        if (response.status < 200 || response.status >= 400) {
          lastError = `HTTP ${response.status}`;
          continue;
        }
        if (response.text.trim().length < 200) {
          if (canWeakVerifyFromSnippet({ url, text: params.text, sourceType: params.sourceType })) {
            weakVerified = true;
            warnings.push("source URL response was too short, but captured social post text is usable as weak verification");
            sawReachable = true;
            continue;
          }
          lastError = "response body too short to verify source content";
          continue;
        }
        if (fetchedSourceLooksRemoved(fetchUrl, response.text)) {
          if (canWeakVerifyFromSnippet({ url, text: params.text, sourceType: params.sourceType })) {
            weakVerified = true;
            warnings.push("source URL looked unavailable, but captured social post text is usable as weak verification");
            sawReachable = true;
            continue;
          }
          issues.push("source URL content has been removed or is unavailable");
          sawReachable = true;
          break;
        }
        sawReachable = true;
        break;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!sawReachable && lastError) {
      if (hasMajorPublicationUrl([url])) {
        weakVerified = true;
        warnings.push(`trusted source URL could not be fetched directly; using search snippet as weak verification (${lastError})`);
      } else if (
        isRetryableAccessError(lastError) &&
        canWeakVerifyFromSnippet({ url, text: params.text, sourceType: params.sourceType })
      ) {
        weakVerified = true;
        warnings.push(`source URL fetch was transiently unavailable; using captured social post text as weak verification (${lastError})`);
      } else {
        issues.push(`source URL is not accessible for verification: ${lastError}`);
      }
    }
  }
  return { issues, warnings, weakVerified };
}

export async function gradeSourceQuality(post: SocialSourcePost): Promise<SourceQualityResult> {
  const text = [post.companyName, post.authorName, post.postText].filter(Boolean).join("\n");
  const urls = sourceUrls(post);
  const numbers = extractNumbers(text);
  const namedEntities = extractNamedEntities(text);
  const timeAnchors = extractTimeAnchors(text, post.postDate);
  const sourceType = classifySourceType(post, text, urls);
  const issues: string[] = [];
  const warnings: string[] = [];

  if (urls.length === 0) {
    issues.push("source must include a verifiable URL");
  }

  if (hasRemovedSourceMarker(text)) {
    issues.push("source text indicates the content was removed or deleted");
  }

  let weakVerified = false;
  if (urls.length > 0) {
    const accessibility = await sourceAccessibilityCheck(urls, { text, sourceType });
    issues.push(...accessibility.issues);
    warnings.push(...accessibility.warnings);
    weakVerified ||= accessibility.weakVerified;
  }

  if (numbers.length === 0 && namedEntities.length === 0) {
    if (sourceType === "personal_story" && text.split(/\s+/).filter(Boolean).length >= 20) {
      warnings.push("personal story has no hard stats or named entity; use story-only grounding and do not invent data");
    } else {
      issues.push("source has no verified data point and no named entity; cannot generate a credible script");
    }
  }

  const ageDays = daysOld(post.postDate);
  if (ageDays !== null) {
    if (ageDays > 90) {
      issues.push(`source is ${Math.round(ageDays)} days old; exceeds 90-day freshness rule`);
    } else if (ageDays > 30) {
      warnings.push(`source is ${Math.round(ageDays)} days old; stronger recency would improve the hook`);
    }
  }

  const hasHearsay =
    /\b(I heard|reportedly|some say|sources say|allegedly|rumored|rumoured|insiders claim|people are saying)\b/i.test(
      text,
    );
  if (hasHearsay && !hasMajorPublicationUrl(urls)) {
    issues.push("source uses hearsay language without a major-publication URL; high hallucination risk");
  }

  let grade: SourceQualityGrade = "C";
  if (
    issues.some((issue) => issue.includes("cannot generate")) ||
    (urls.length === 0 && numbers.length === 0 && sourceType !== "personal_story")
  ) {
    grade = "REJECT";
  } else if (issues.length > 0) {
    grade = "REJECT";
  } else if (numbers.length > 0 && namedEntities.length > 0 && warnings.length === 0) {
    grade = "A";
  } else if (numbers.length > 0 || namedEntities.length > 0) {
    grade = "B";
  }

  return {
    grade,
    verificationLevel: grade === "REJECT" ? "rejected" : weakVerified ? "weakVerified" : "verified",
    sourceType,
    issues,
    warnings,
    hardFacts: {
      numbers,
      namedEntities,
      timeAnchors,
      sourceUrls: urls,
    },
  };
}
