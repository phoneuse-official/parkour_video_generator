import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { runApifyActor } from "../lib/_node/apifyRunner";
import { asNumber, asString } from "../lib/_node/coerce";

const ACTOR_ID = "3C7L8IMQOkq3isV2Y";
const WAIT_FOR_FINISH_SEC = 180;

type InputItem = {
  instagramUrl: string;
  wordLevelTimestamps: boolean;
  fastProcessing: boolean;
  channelUsername: string;
  reelCount: number;
  onlyPostsNewerThan: string;
};

type InputPayload = {
  items: InputItem[];
};

type ExtractedReference = {
  id: string;
  url: string;
  account: string | null;
  durationSec: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  transcript: string[];
  hook: string[];
  pattern: string | null;
  whyItWorks: string[];
  adaptableToLevelsFyi: boolean;
  raw: unknown;
};

const DEFAULT_INPUT = path.join(
  process.cwd(),
  "docs",
  "references",
  "instagram-apify-input.json",
);

const DEFAULT_OUTPUT = path.join(
  process.cwd(),
  "docs",
  "references",
  "instagram-viral-video-references.json",
);

function makeId(index: number): string {
  return `ig-ref-${String(index + 1).padStart(3, "0")}`;
}

function splitTranscript(text: string | null): string[] {
  if (!text) {
    return [];
  }

  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function normalizeItem(item: Record<string, unknown>, index: number, url: string): ExtractedReference {
  const transcriptText =
    asString(item.transcript) ??
    asString(item.caption) ??
    asString(item.text) ??
    asString(item.description) ??
    "";

  const transcript = splitTranscript(transcriptText);

  return {
    id: makeId(index),
    url,
    account:
      asString(item.ownerUsername) ??
      asString(item.username) ??
      asString(item.owner) ??
      null,
    durationSec:
      asNumber(item.durationSec) ??
      asNumber(item.videoDuration) ??
      asNumber(item.duration) ??
      null,
    views: asNumber(item.views) ?? asNumber(item.playCount) ?? null,
    likes: asNumber(item.likes) ?? asNumber(item.likeCount) ?? null,
    comments: asNumber(item.comments) ?? asNumber(item.commentCount) ?? null,
    shares: asNumber(item.shares) ?? asNumber(item.shareCount) ?? null,
    transcript,
    hook: transcript.slice(0, 2),
    pattern: null,
    whyItWorks: [],
    adaptableToLevelsFyi: false,
    raw: item,
  };
}

async function main() {
  const [inputArg, outputArg] = process.argv.slice(2);
  const inputPath = inputArg ? path.resolve(inputArg) : DEFAULT_INPUT;
  const outputPath = outputArg ? path.resolve(outputArg) : DEFAULT_OUTPUT;

  const rawInput = await readFile(inputPath, "utf8");
  const payload = JSON.parse(rawInput) as InputPayload;
  const items = Array.isArray(payload.items) ? payload.items : [];

  const references: ExtractedReference[] = [];

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    console.log(`Processing ${index + 1}/${items.length}: ${item.instagramUrl}`);

    try {
      const { items: datasetItems } = await runApifyActor({
        actorId: ACTOR_ID,
        input: item,
        timeoutSec: WAIT_FOR_FINISH_SEC,
      });
      const first = datasetItems[0] ?? {};
      references.push(normalizeItem(first, index, item.instagramUrl));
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
