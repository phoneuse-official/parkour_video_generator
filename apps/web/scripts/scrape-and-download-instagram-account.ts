import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { CompanyId } from "../config/brand";
import { runApifyActor } from "../lib/_node/apifyRunner";
import { asArray, asNumber, asRecord, asString } from "../lib/_node/coerce";
import { loadEnvFiles } from "../lib/_node/loadEnv";
import { cacheToDisk, fetchMedia } from "../lib/_node/mediaDownload";
import type { Word } from "../lib/types";

const INSTAGRAM_ACTOR_ID = "3C7L8IMQOkq3isV2Y";
const DEFAULT_HANDLE = "interviewpeter";
const DEFAULT_LIMIT = 60;
const DEFAULT_CUTOFF = "2026-02-25";
const MAX_REEL_BYTES = 80_000_000;
const INSTAGRAM_APP_ID = "936619743392459";
const INSTAGRAM_USER_AGENT = "Instagram 219.0.0.12.117 Android";
const OUTPUT_DIR = path.join(process.cwd(), "docs", "references");
const VIDEO_DIR = path.join(process.cwd(), "public", "generated", "instagram-videos");
const ACCOUNT_REFERENCES_PATH = path.join(
  OUTPUT_DIR,
  "interviewpeter-account-references.json",
);
const CURATED_REFERENCES_PATH = path.join(
  OUTPUT_DIR,
  "instagram-viral-video-references.json",
);
const OVERRIDES_PATH = path.join(
  OUTPUT_DIR,
  "interviewpeter-company-overrides.json",
);

type CompanySource = "date" | "manual" | "missing";

type InstagramWord = Word;

type InstagramAccountRecord = {
  shortcode: string;
  instagramUrl: string;
  account: string | null;
  captionText: string;
  transcriptText: string;
  words: InstagramWord[];
  needsWhisper: boolean;
  metrics: {
    views: number | null;
    plays: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
  };
  durationSec: number | null;
  postedAt: string | null;
  inferredCompany: CompanyId | null;
  companySource: CompanySource;
  cutoffDate: string;
  videoFile: string;
  curatedAnnotations?: Record<string, unknown>;
  raw: Record<string, unknown>;
};

type CliOptions = {
  handle: string;
  limit: number;
  cutoff: string;
};

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    handle: DEFAULT_HANDLE,
    limit: DEFAULT_LIMIT,
    cutoff: DEFAULT_CUTOFF,
  };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--handle" && next) {
      options.handle = next.replace(/^@/, "");
      index++;
    } else if (arg === "--limit" && next) {
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error("`--limit` must be a positive integer.");
      }
      options.limit = parsed;
      index++;
    } else if (arg === "--cutoff" && next) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) {
        throw new Error("`--cutoff` must use YYYY-MM-DD format.");
      }
      options.cutoff = next;
      index++;
    }
  }

  return options;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function ensureOverridesFile(): Promise<Record<string, CompanyId>> {
  await mkdir(path.dirname(OVERRIDES_PATH), { recursive: true });
  if (!(await fileExists(OVERRIDES_PATH))) {
    await writeFile(OVERRIDES_PATH, "{}\n");
  }

  const raw = await readJsonFile<Record<string, unknown>>(OVERRIDES_PATH, {});
  const overrides: Record<string, CompanyId> = {};
  for (const [shortcode, companyId] of Object.entries(raw)) {
    if (companyId === "interviewcoder" || companyId === "cluely") {
      overrides[shortcode] = companyId;
    }
  }
  return overrides;
}

function extractShortcodeFromUrl(value: string | null): string | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = new URL(value);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const marker = parts.findIndex((part) => part === "p" || part === "reel");
    if (marker !== -1 && parts[marker + 1]) {
      return parts[marker + 1];
    }
  } catch {
  }

  return null;
}

function normalizeWords(raw: unknown): InstagramWord[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw
    .map((item) => {
      const record = asRecord(item);
      if (!record) {
        return null;
      }

      const text = asString(record.text) ?? asString(record.word);
      const start = asNumber(record.start);
      const end = asNumber(record.end);
      if (!text || start === null || end === null) {
        return null;
      }

      return { text, start, end };
    })
    .filter((item): item is InstagramWord => item !== null);
}

function readNestedWords(item: Record<string, unknown>): InstagramWord[] {
  const direct =
    normalizeWords(item.words).length > 0
      ? normalizeWords(item.words)
      : normalizeWords(asRecord(item.rawData)?.words);
  if (direct.length > 0) {
    return direct;
  }

  const segments = [
    item.segments,
    asRecord(item.rawData)?.segments,
    item.segmentsSpeakers,
    asRecord(item.rawData)?.segmentsSpeakers,
  ];
  const words: InstagramWord[] = [];
  for (const segmentGroup of segments) {
    if (!Array.isArray(segmentGroup)) {
      continue;
    }
    for (const segment of segmentGroup) {
      const segmentRecord = asRecord(segment);
      if (!segmentRecord) {
        continue;
      }
      words.push(...normalizeWords(segmentRecord.words));
    }
  }

  return words;
}

function isoFromValue(value: unknown): string | null {
  const numeric = asNumber(value);
  if (numeric !== null) {
    const millis = numeric > 1e12 ? numeric : numeric * 1000;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  const text = asString(value);
  if (!text) {
    return null;
  }

  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function resolvePostedAt(item: Record<string, unknown>): string | null {
  return (
    isoFromValue(item.timestamp) ??
    isoFromValue(item.taken_at) ??
    isoFromValue(item.takenAtTimestamp) ??
    isoFromValue(item.taken_at_timestamp) ??
    isoFromValue(item.publishedAt) ??
    isoFromValue(item.postedAt) ??
    isoFromValue(item.createdAt) ??
    isoFromValue(item.time) ??
    isoFromValue(asRecord(item.rawData)?.timestamp) ??
    null
  );
}

function inferCompany(params: {
  shortcode: string;
  postedAt: string | null;
  cutoff: string;
  overrides: Record<string, CompanyId>;
}): { inferredCompany: CompanyId | null; companySource: CompanySource } {
  const manual = params.overrides[params.shortcode];
  if (manual) {
    return { inferredCompany: manual, companySource: "manual" };
  }

  if (!params.postedAt) {
    return { inferredCompany: null, companySource: "missing" };
  }

  const postedMs = Date.parse(params.postedAt);
  const cutoffMs = Date.parse(`${params.cutoff}T00:00:00.000Z`);
  if (Number.isNaN(postedMs) || Number.isNaN(cutoffMs)) {
    return { inferredCompany: null, companySource: "missing" };
  }

  return {
    inferredCompany: postedMs >= cutoffMs ? "interviewcoder" : "cluely",
    companySource: "date",
  };
}

function normalizeAccountItem(params: {
  item: Record<string, unknown>;
  cutoff: string;
  overrides: Record<string, CompanyId>;
}): Omit<InstagramAccountRecord, "videoFile"> & { videoUrl: string | null } {
  const item = params.item;
  const rawData = asRecord(item.rawData);
  const caption = asRecord(item.caption);
  const instagramUrl =
    asString(item.url) ??
    asString(item.instagramUrl) ??
    asString(rawData?.url) ??
    asString(rawData?.instagramUrl) ??
    "";
  const shortcode =
    asString(item.shortCode) ??
    asString(item.shortcode) ??
    asString(item.code) ??
    asString(rawData?.shortCode) ??
    asString(rawData?.code) ??
    extractShortcodeFromUrl(instagramUrl);

  if (!shortcode) {
    throw new Error("Apify returned a reel without a shortcode.");
  }

  const captionText =
    asString(item.caption) ??
    asString(caption?.text) ??
    asString(item.firstComment) ??
    asString(rawData?.caption) ??
    "";
  const transcriptText =
    asString(item.transcript) ??
    asString(rawData?.transcript) ??
    asString(item.text) ??
    asString(item.description) ??
    "";
  const words = readNestedWords(item);
  const postedAt = resolvePostedAt(item);
  const company = inferCompany({
    shortcode,
    postedAt,
    cutoff: params.cutoff,
    overrides: params.overrides,
  });

  return {
    shortcode,
    instagramUrl:
      instagramUrl || `https://www.instagram.com/reel/${shortcode}/`,
    account:
      asString(item.ownerUsername) ??
      asString(rawData?.ownerUsername) ??
      asString(item.username) ??
      asString(asRecord(item.user)?.username) ??
      asString(item.owner) ??
      null,
    captionText,
    transcriptText,
    words,
    needsWhisper: words.length === 0,
    metrics: {
      views:
        asNumber(item.videoViewCount) ??
        asNumber(item.views) ??
        asNumber(item.view_count) ??
        asNumber(rawData?.videoViewCount),
      plays:
        asNumber(item.videoPlayCount) ??
        asNumber(item.playCount) ??
        asNumber(item.play_count) ??
        asNumber(rawData?.videoPlayCount),
      likes:
        asNumber(item.likesCount) ??
        asNumber(item.likes) ??
        asNumber(item.likeCount) ??
        asNumber(item.like_count) ??
        asNumber(rawData?.likesCount),
      comments:
        asNumber(item.commentsCount) ??
        asNumber(item.comments) ??
        asNumber(item.commentCount) ??
        asNumber(item.comment_count) ??
        asNumber(rawData?.commentsCount),
      shares:
        asNumber(item.reshareCount) ??
        asNumber(item.shares) ??
        asNumber(item.shareCount) ??
        asNumber(rawData?.reshareCount),
    },
    durationSec:
      asNumber(item.durationSec) ??
      asNumber(item.videoDuration) ??
      asNumber(item.video_duration) ??
      asNumber(item.duration) ??
      asNumber(rawData?.videoDuration),
    postedAt,
    inferredCompany: company.inferredCompany,
    companySource: company.companySource,
    cutoffDate: params.cutoff,
    videoUrl:
      asString(item.videoUrl) ??
      asString(rawData?.videoUrl) ??
      pickBestInstagramVideoUrl(item) ??
      null,
    raw: item,
  };
}

function pickBestInstagramVideoUrl(item: Record<string, unknown>): string | null {
  const versions = asArray(item.video_versions)
    .map((version) => asRecord(version))
    .filter((version): version is Record<string, unknown> => version !== null)
    .sort((left, right) => {
      const leftHeight = asNumber(left.height) ?? 0;
      const rightHeight = asNumber(right.height) ?? 0;
      return rightHeight - leftHeight;
    });

  for (const version of versions) {
    const url = asString(version.url);
    if (url) {
      return url;
    }
  }
  return null;
}

async function instagramFetchJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": INSTAGRAM_USER_AGENT,
      "x-ig-app-id": INSTAGRAM_APP_ID,
      "sec-fetch-site": "same-origin",
    },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Instagram fallback fetch failed (${response.status}): ${body}`);
  }

  return (await response.json()) as Record<string, unknown>;
}

async function resolveInstagramUserId(handle: string): Promise<string> {
  const payload = await instagramFetchJson(
    `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(handle)}`,
  );
  const user = asRecord(asRecord(payload.data)?.user);
  const id = asString(user?.id);
  if (!id) {
    throw new Error(`Could not resolve Instagram user id for @${handle}.`);
  }
  return id;
}

async function discoverInstagramFeedItems(params: {
  handle: string;
  limit: number;
}): Promise<Record<string, unknown>[]> {
  const userId = await resolveInstagramUserId(params.handle);
  const items: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let nextMaxId: string | null = null;

  while (items.length < params.limit) {
    const pageSize = Math.min(50, params.limit - items.length);
    const url = new URL(`https://i.instagram.com/api/v1/feed/user/${userId}/`);
    url.searchParams.set("count", String(pageSize));
    if (nextMaxId) {
      url.searchParams.set("max_id", nextMaxId);
    }

    const payload = await instagramFetchJson(url.toString());
    const pageItems = asArray(payload.items)
      .map((item) => asRecord(item))
      .filter((item): item is Record<string, unknown> => item !== null);
    if (pageItems.length === 0) {
      break;
    }

    for (const item of pageItems) {
      const shortcode = asString(item.code);
      const isVideo =
        asString(item.product_type) === "clips" || asNumber(item.media_type) === 2;
      if (!shortcode || !isVideo || seen.has(shortcode)) {
        continue;
      }
      seen.add(shortcode);
      items.push(item);
      if (items.length >= params.limit) {
        break;
      }
    }

    nextMaxId = asString(payload.next_max_id);
    if (!nextMaxId || payload.more_available === false) {
      break;
    }
  }

  return items;
}

async function scrapeProfileItems(options: CliOptions): Promise<Record<string, unknown>[]> {
  const { items } = await runApifyActor({
    actorId: INSTAGRAM_ACTOR_ID,
    timeoutSec: 240,
    input: {
      channelUsername: options.handle,
      reelCount: options.limit,
      wordLevelTimestamps: true,
      fastProcessing: false,
    },
  });

  if (items.length > 0) {
    return items;
  }

  console.warn(
    "Apify profile scrape returned 0 items; falling back to Instagram feed discovery.",
  );
  return discoverInstagramFeedItems({
    handle: options.handle,
    limit: options.limit,
  });
}

function curatedAnnotations(item: Record<string, unknown>): Record<string, unknown> {
  const annotations: Record<string, unknown> = {};
  for (const key of ["hook", "pattern", "whyItWorks", "adaptableToLevelsFyi"]) {
    if (key in item) {
      annotations[key] = item[key];
    }
  }
  return annotations;
}

async function loadCuratedAnnotations(): Promise<Map<string, Record<string, unknown>>> {
  const curated = await readJsonFile<unknown[]>(CURATED_REFERENCES_PATH, []);
  const map = new Map<string, Record<string, unknown>>();

  for (const item of curated) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const raw = asRecord(record.raw);
    const shortcode =
      asString(record.shortcode) ??
      asString(raw?.shortCode) ??
      asString(raw?.shortcode) ??
      extractShortcodeFromUrl(asString(record.url));
    if (!shortcode) {
      continue;
    }
    map.set(shortcode, curatedAnnotations(record));
  }

  return map;
}

async function scrapeSingleShortcode(shortcode: string): Promise<Record<string, unknown> | null> {
  const { items } = await runApifyActor({
    actorId: INSTAGRAM_ACTOR_ID,
    input: {
      instagramUrl: `https://www.instagram.com/reel/${shortcode}/`,
      wordLevelTimestamps: true,
      fastProcessing: false,
      reelCount: 1,
    },
    timeoutSec: 180,
  });

  return items[0] ?? null;
}

async function downloadVideo(params: {
  record: Omit<InstagramAccountRecord, "videoFile"> & { videoUrl: string | null };
}): Promise<string> {
  const relativePath = path.join(
    "public",
    "generated",
    "instagram-videos",
    `${params.record.shortcode}.mp4`,
  );
  const filePath = path.join(process.cwd(), relativePath);
  if (await fileExists(filePath)) {
    return relativePath;
  }

  let videoUrl = params.record.videoUrl;
  if (!videoUrl) {
    const retry = await scrapeSingleShortcode(params.record.shortcode);
    videoUrl = retry
      ? normalizeAccountItem({
          item: retry,
          cutoff: params.record.cutoffDate,
          overrides: {},
        }).videoUrl
      : null;
  }

  let media = videoUrl
    ? await fetchMedia(videoUrl, { maxBytes: MAX_REEL_BYTES })
    : null;
  if (!media) {
    const retry = await scrapeSingleShortcode(params.record.shortcode);
    const retryUrl = retry
      ? normalizeAccountItem({
          item: retry,
          cutoff: params.record.cutoffDate,
          overrides: {},
        }).videoUrl
      : null;
    media = retryUrl ? await fetchMedia(retryUrl, { maxBytes: MAX_REEL_BYTES }) : null;
  }

  if (!media || media.mimeType !== "video/mp4") {
    throw new Error(`Could not download MP4 for ${params.record.shortcode}.`);
  }

  await cacheToDisk({
    bytes: media.bytes,
    dir: VIDEO_DIR,
    filename: `${params.record.shortcode}.mp4`,
  });

  return relativePath;
}

function printTally(records: InstagramAccountRecord[]) {
  const grouped = new Map<CompanyId | "missing", InstagramAccountRecord[]>();
  for (const record of records) {
    const key = record.inferredCompany ?? "missing";
    grouped.set(key, [...(grouped.get(key) ?? []), record]);
  }

  for (const key of ["cluely", "interviewcoder", "missing"] as const) {
    const items = grouped.get(key) ?? [];
    const dates = items
      .map((item) => item.postedAt)
      .filter((date): date is string => Boolean(date))
      .sort();
    const range =
      dates.length > 0
        ? `${dates[0].slice(0, 10)} -> ${dates[dates.length - 1].slice(0, 10)}`
        : "no dates";
    console.log(`${key}: ${items.length} reels (${range})`);
  }

  const needsWhisper = records.filter((record) => record.needsWhisper).length;
  const quarantined = records.filter((record) => record.inferredCompany === null).length;
  console.log(`needsWhisper: ${needsWhisper}`);
  console.log(`quarantined: ${quarantined}`);
}

async function main() {
  await loadEnvFiles();
  const options = parseArgs(process.argv.slice(2));
  const overrides = await ensureOverridesFile();
  const curatedByShortcode = await loadCuratedAnnotations();
  const previousByShortcode = new Map(
    (await readJsonFile<InstagramAccountRecord[]>(ACCOUNT_REFERENCES_PATH, [])).map(
      (record) => [record.shortcode, record],
    ),
  );

  await mkdir(VIDEO_DIR, { recursive: true });
  const items = await scrapeProfileItems(options);

  const records: InstagramAccountRecord[] = [];
  const seenShortcodes = new Set<string>();
  for (const item of items) {
    try {
      const normalized = normalizeAccountItem({
        item,
        cutoff: options.cutoff,
        overrides,
      });
      if (seenShortcodes.has(normalized.shortcode)) {
        continue;
      }
      seenShortcodes.add(normalized.shortcode);

      const videoFile = await downloadVideo({ record: normalized });
      const curated = curatedByShortcode.get(normalized.shortcode);
      const previous = previousByShortcode.get(normalized.shortcode);
      records.push({
        ...normalized,
        transcriptText:
          normalized.transcriptText ||
          (previous?.words.length ? previous.transcriptText : ""),
        words:
          normalized.words.length > 0
            ? normalized.words
            : previous?.words.length
              ? previous.words
              : [],
        needsWhisper:
          normalized.words.length > 0 || previous?.words.length
            ? false
            : normalized.needsWhisper,
        videoFile,
        curatedAnnotations:
          curated && Object.keys(curated).length > 0 ? curated : undefined,
      });
      console.log(`Saved ${normalized.shortcode}`);
    } catch (error) {
      console.warn(error instanceof Error ? error.message : String(error));
    }
  }

  await writeFile(ACCOUNT_REFERENCES_PATH, JSON.stringify(records, null, 2));
  printTally(records);

  if (options.limit >= 20) {
    const cluelyCount = records.filter((record) => record.inferredCompany === "cluely").length;
    const interviewCoderCount = records.filter(
      (record) => record.inferredCompany === "interviewcoder",
    ).length;
    if (cluelyCount === 0 || interviewCoderCount === 0) {
      throw new Error(
        "Company split looks wrong. Rerun with `--cutoff YYYY-MM-DD` or add manual overrides before downstream analysis.",
      );
    }
  }

  console.log(`Wrote ${records.length} records to ${ACCOUNT_REFERENCES_PATH}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
