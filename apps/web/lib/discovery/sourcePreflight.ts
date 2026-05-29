import "server-only";

import type { CandidatePost } from "./types";

type SourcePreflightResult =
  | {
      keep: true;
      verificationLevel: "verified" | "weakVerified";
      reason: string;
    }
  | {
      keep: false;
      reason: string;
    };

const TRUSTED_WEAK_HOSTS = [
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
  "shrm.org",
  "gallup.com",
  "mckinsey.com",
  "levels.fyi",
  "luel.ai",
  "kled.ai",
];

const KNOWN_ENTITY_PATTERN =
  /\b(Google|Meta|OpenAI|Anthropic|Nvidia|Microsoft|Amazon|Apple|Salesforce|Atlassian|xAI|LinkedIn|Reddit|LeetCode|CoderPad|HackerRank|Purdue|Stanford|MIT|FAANG|Andrew Ng|Jensen Huang|Sam Altman|Satya Nadella|Reuters|Bloomberg|Fortune|CNBC|AP|Luel|Scale AI|Hugging Face|Databricks|Getty|Shutterstock|Adobe)\b/i;

const REMOVED_PATTERNS = [
  /removed_by_moderator/i,
  /\[deleted\]/i,
  /\[removed\]/i,
  /sorry,\s*this post was removed/i,
  /this content is unavailable/i,
  /page not found/i,
  /\b404\b/i,
];

function hostFor(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function pathFor(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return "";
  }
}

function isTrustedWeakHost(url: string): boolean {
  const host = hostFor(url);
  return TRUSTED_WEAK_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function hasSnippetFacts(candidate: CandidatePost): boolean {
  const text = `${candidate.title ?? ""} ${candidate.text}`;
  return /\b\d+(?:\.\d+)?\b|percent|billion|million|thousand/i.test(text) && KNOWN_ENTITY_PATTERN.test(text);
}

function removedReason(text: string): string | null {
  return REMOVED_PATTERNS.some((pattern) => pattern.test(text)) ? "source unavailable" : null;
}

async function fetchWithTimeout(url: string): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      headers: {
        "User-Agent": "InterviewWithPeterDiscovery/1.0",
        Accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.8",
      },
      signal: controller.signal,
    });
    return { status: response.status, text: await response.text() };
  } finally {
    clearTimeout(timeout);
  }
}

export async function preflightWebSource(candidate: CandidatePost): Promise<SourcePreflightResult> {
  if (candidate.platform !== "web") {
    return { keep: true, verificationLevel: "verified", reason: "non-web source" };
  }

  const path = pathFor(candidate.url);
  if (path.includes("removed_by_moderator") || path.includes("/deleted/")) {
    return { keep: false, reason: "source unavailable" };
  }

  const trustedWeak = isTrustedWeakHost(candidate.url) && hasSnippetFacts(candidate);
  try {
    const response = await fetchWithTimeout(candidate.url);
    if (response.status === 403) {
      return trustedWeak
        ? { keep: true, verificationLevel: "weakVerified", reason: "weak verified snippet only" }
        : { keep: false, reason: "source http 403" };
    }
    if (response.status === 404 || response.status === 410) {
      return { keep: false, reason: "source unavailable" };
    }
    if (response.status < 200 || response.status >= 400) {
      return trustedWeak
        ? { keep: true, verificationLevel: "weakVerified", reason: "weak verified snippet only" }
        : { keep: false, reason: `source http ${response.status}` };
    }
    if (response.text.trim().length < 200) {
      return trustedWeak
        ? { keep: true, verificationLevel: "weakVerified", reason: "weak verified snippet only" }
        : { keep: false, reason: "source body too short" };
    }
    const removed = removedReason(response.text);
    if (removed) {
      return { keep: false, reason: removed };
    }
    return { keep: true, verificationLevel: "verified", reason: "source verified" };
  } catch {
    return trustedWeak
      ? { keep: true, verificationLevel: "weakVerified", reason: "weak verified snippet only" }
      : { keep: false, reason: "source unavailable" };
  }
}
