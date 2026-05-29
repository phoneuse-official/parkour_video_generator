import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const APIFY_BASE_URL = "https://api.apify.com/v2";
const ACTOR_ID = "3C7L8IMQOkq3isV2Y";
const WAIT_FOR_FINISH_SEC = 180;

const DEFAULT_INPUT = path.join(process.cwd(), "docs", "references", "instagram-apify-input.json");
const DEFAULT_OUTPUT = path.join(process.cwd(), "docs", "references", "instagram-viral-video-references.json");
const DEFAULT_URL_SOURCE = path.join(process.cwd(), "docs", "references", "instagram-viral-video-urls.txt");

const loadEnvFiles = async () => {
  const candidates = [
    path.join(process.cwd(), ".env.local"),
    path.join(process.cwd(), ".env"),
  ];

  for (const filePath of candidates) {
    try {
      const raw = await readFile(filePath, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
        if (!match) continue;
        const key = match[1];
        let value = match[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        if (!(key in process.env)) {
          process.env[key] = value;
        }
      }
    } catch {
    }
  }
};

const getToken = () => {
  const token = process.env.APIFY_API_TOKEN;
  if (!token) throw new Error("Missing APIFY_API_TOKEN in environment.");
  return token;
};

const asString = (value) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
};

const asNumber = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.replace(/[^0-9.-]+/g, "");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const makeId = (index) => `ig-ref-${String(index + 1).padStart(3, "0")}`;

const splitTranscript = (text) => {
  if (!text) return [];
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
};

const toSpeakerName = (speaker, index) => {
  if (speaker === "SPEAKER_00") return "Peter";
  if (speaker === "SPEAKER_01") return "Stewie";
  return index % 2 === 0 ? "Peter" : "Stewie";
};

const fromSegmentArray = (segments) => {
  if (!Array.isArray(segments) || segments.length === 0) {
    return [];
  }

  return segments
    .map((segment, index) => {
      if (!segment || typeof segment !== "object") return null;
      const text = asString(segment.text);
      if (!text) return null;
      const speaker = toSpeakerName(asString(segment.speaker), index);
      return `${speaker}: ${text}`;
    })
    .filter(Boolean);
};

const isCommentOrEmpty = (line) => {
  const trimmed = line.trim();
  return trimmed === "" || trimmed.startsWith("#");
};

const isInstagramUrl = (line) => {
  try {
    const url = new URL(line.trim());
    return url.hostname.includes("instagram.com");
  } catch {
    return false;
  }
};

const normalizeItem = (item, index, url) => {
  const segmentTranscript = [
    fromSegmentArray(item.segmentsSpeakers),
    fromSegmentArray(item.segments),
    fromSegmentArray(item.rawData?.segmentsSpeakers),
    fromSegmentArray(item.rawData?.segments),
  ].find((lines) => lines.length > 0) ?? [];

  const transcriptText =
    asString(item.transcript) ??
    asString(item.caption) ??
    asString(item.text) ??
    asString(item.description) ??
    "";

  const transcript = segmentTranscript.length > 0
    ? segmentTranscript
    : splitTranscript(transcriptText);

  return {
    id: makeId(index),
    url,
    account: asString(item.ownerUsername) ?? asString(item.username) ?? asString(item.owner) ?? null,
    durationSec: asNumber(item.durationSec) ?? asNumber(item.videoDuration) ?? asNumber(item.duration) ?? null,
    views:
      asNumber(item.videoViewCount) ??
      asNumber(item.videoPlayCount) ??
      asNumber(item.views) ??
      asNumber(item.playCount) ??
      null,
    likes:
      asNumber(item.likesCount) ??
      asNumber(item.likes) ??
      asNumber(item.likeCount) ??
      null,
    comments:
      asNumber(item.commentsCount) ??
      asNumber(item.comments) ??
      asNumber(item.commentCount) ??
      null,
    shares:
      asNumber(item.reshareCount) ??
      asNumber(item.shares) ??
      asNumber(item.shareCount) ??
      null,
    transcript,
    hook: transcript.slice(0, 2),
    pattern: null,
    whyItWorks: [],
    adaptableToLevelsFyi: false,
    raw: item,
  };
};

const runActor = async (item) => {
  const token = getToken();
  const response = await fetch(`${APIFY_BASE_URL}/acts/${ACTOR_ID}/runs?token=${token}&waitForFinish=${WAIT_FOR_FINISH_SEC}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(item),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Apify actor run failed (${response.status}): ${body}`);
  }

  const payload = await response.json();
  const datasetId = payload?.data?.defaultDatasetId;
  const status = payload?.data?.status;
  if (!datasetId) throw new Error("Apify actor run returned no dataset id.");
  if (status && ["FAILED", "ABORTED", "TIMED-OUT"].includes(status)) {
    throw new Error(payload?.data?.statusMessage || `Actor failed with status ${status}`);
  }
  return datasetId;
};

const fetchDatasetItems = async (datasetId) => {
  const token = getToken();
  const response = await fetch(`${APIFY_BASE_URL}/datasets/${datasetId}/items?token=${token}`);
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Apify dataset fetch failed (${response.status}): ${body}`);
  }
  const payload = await response.json();
  if (!Array.isArray(payload)) throw new Error("Dataset response was not an array.");
  return payload;
};

const loadItems = async (inputPath) => {
  try {
    const rawInput = await readFile(inputPath, "utf8");
    const payload = JSON.parse(rawInput);
    if (Array.isArray(payload?.items)) return payload.items;
  } catch {}

  const raw = await readFile(DEFAULT_URL_SOURCE, "utf8");
  const urls = raw.split(/\r?\n/).map((line) => line.trim()).filter((line) => !isCommentOrEmpty(line)).filter(isInstagramUrl);
  return urls.map((instagramUrl) => ({
    instagramUrl,
    wordLevelTimestamps: false,
    fastProcessing: false,
    channelUsername: "",
    reelCount: 10,
    onlyPostsNewerThan: "",
  }));
};

const main = async () => {
  await loadEnvFiles();
  const [inputArg, outputArg] = process.argv.slice(2);
  const inputPath = inputArg ? path.resolve(inputArg) : DEFAULT_INPUT;
  const outputPath = outputArg ? path.resolve(outputArg) : DEFAULT_OUTPUT;

  const items = await loadItems(inputPath);
  const references = [];

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    console.log(`Processing ${index + 1}/${items.length}: ${item.instagramUrl}`);
    try {
      const datasetId = await runActor(item);
      const datasetItems = await fetchDatasetItems(datasetId);
      references.push(normalizeItem(datasetItems[0] ?? {}, index, item.instagramUrl));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      references.push({
        id: makeId(index),
        url: item.instagramUrl,
        account: null,
        durationSec: null,
        views: null,
        likes: null,
        comments: null,
        shares: null,
        transcript: [],
        hook: [],
        pattern: null,
        whyItWorks: [`Extraction failed: ${message}`],
        adaptableToLevelsFyi: false,
        raw: { error: message },
      });
    }
  }

  await writeFile(outputPath, JSON.stringify(references, null, 2));
  console.log(`Saved ${references.length} references to ${path.relative(process.cwd(), outputPath)}`);
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
