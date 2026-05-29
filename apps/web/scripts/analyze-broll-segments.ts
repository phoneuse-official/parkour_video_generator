import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { CompanyId } from "../config/brand";
import { loadEnvFiles } from "../lib/_node/loadEnv";
import { openaiVisionStructuredOutput } from "../lib/_node/openaiClient";
import {
  extractAudioMp3,
  extractFramesForVideo,
  hasFFmpeg,
  readFrameIndex,
  type ExtractedFrame,
} from "../lib/_node/videoFrames";
import { transcribeAudioFile } from "../lib/_node/whisperClient";
import type { Word } from "../lib/types";

const REFERENCES_DIR = path.join(process.cwd(), "docs", "references");
const ACCOUNT_REFERENCES_PATH = path.join(
  REFERENCES_DIR,
  "interviewpeter-account-references.json",
);
const BROLL_ANALYSIS_PATH = path.join(
  REFERENCES_DIR,
  "interviewpeter-broll-analysis.json",
);
const MAX_GROUP_GAP_SEC = 1.5;
const BATCH_SIZE = 4;

type CompanySource = "date" | "manual" | "missing";

type AccountRecord = {
  shortcode: string;
  instagramUrl: string;
  account: string | null;
  captionText: string;
  transcriptText: string;
  words: Word[];
  needsWhisper: boolean;
  metrics: Record<string, number | null>;
  durationSec: number | null;
  postedAt: string | null;
  inferredCompany: CompanyId | null;
  companySource: CompanySource;
  cutoffDate: string;
  videoFile: string;
  curatedAnnotations?: Record<string, unknown>;
};

type BrollType =
  | "screenshot_app"
  | "screenshot_text"
  | "meme_image"
  | "stock_photo"
  | "chart_or_data"
  | "news_headline"
  | "code_or_terminal"
  | "video_clip"
  | "generated_image"
  | "other";

type FrameClassification = {
  frameId: string;
  frameFile: string;
  timestampSec: number;
  isTalkingHead: boolean;
  isBroll: boolean;
  brollType: BrollType;
  subject: string;
  hasTextOverlay: boolean;
  overlayText: string | null;
  confidence: number;
};

type BrollSegment = {
  startSec: number;
  endSec: number;
  brollType: BrollType;
  subject: string;
  overlayText: string | null;
  anchorPhrase: string;
  frameIds: string[];
  confidence: number;
};

type BrollAnalysisRecord = {
  shortcode: string;
  instagramUrl: string;
  account: string | null;
  captionText: string;
  transcriptText: string;
  metrics: Record<string, number | null>;
  durationSec: number | null;
  postedAt: string | null;
  inferredCompany: CompanyId | null;
  companySource: CompanySource;
  cutoffDate: string;
  videoFile: string;
  framesDir: string;
  framesAnalyzed: number;
  frameClassifications: FrameClassification[];
  brollSegments: BrollSegment[];
  curatedAnnotations?: Record<string, unknown>;
};

type CliOptions = {
  shortcode: string | null;
  limit: number | null;
  force: boolean;
};

type VisionBatchResponse = {
  frames: Array<{
    frameId: string;
    timestampSec: number;
    isTalkingHead: boolean;
    isBroll: boolean;
    brollType: BrollType;
    subject: string;
    hasTextOverlay: boolean;
    overlayText: string | null;
    confidence: number;
  }>;
};

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    shortcode: null,
    limit: null,
    force: false,
  };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--shortcode" && next) {
      options.shortcode = next;
      index++;
    } else if (arg === "--limit" && next) {
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error("`--limit` must be a positive integer.");
      }
      options.limit = parsed;
      index++;
    } else if (arg === "--force") {
      options.force = true;
    }
  }

  return options;
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function videoPathFor(record: AccountRecord): string {
  return path.isAbsolute(record.videoFile)
    ? record.videoFile
    : path.join(process.cwd(), record.videoFile);
}

function framesDirFor(record: AccountRecord): string {
  return path.join(
    path.dirname(videoPathFor(record)),
    record.shortcode,
    "frames",
  );
}

async function frameDataUrl(framePath: string): Promise<string> {
  const bytes = await readFile(framePath);
  return `data:image/jpeg;base64,${bytes.toString("base64")}`;
}

function brollTypeSchema() {
  return {
    type: "string",
    enum: [
      "screenshot_app",
      "screenshot_text",
      "meme_image",
      "stock_photo",
      "chart_or_data",
      "news_headline",
      "code_or_terminal",
      "video_clip",
      "generated_image",
      "other",
    ],
  };
}

function frameAnalysisSchema() {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      frames: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            frameId: { type: "string" },
            timestampSec: { type: "number" },
            isTalkingHead: { type: "boolean" },
            isBroll: { type: "boolean" },
            brollType: brollTypeSchema(),
            subject: { type: "string" },
            hasTextOverlay: { type: "boolean" },
            overlayText: { type: ["string", "null"] },
            confidence: { type: "number" },
          },
          required: [
            "frameId",
            "timestampSec",
            "isTalkingHead",
            "isBroll",
            "brollType",
            "subject",
            "hasTextOverlay",
            "overlayText",
            "confidence",
          ],
        },
      },
    },
    required: ["frames"],
  };
}

function buildVisionPrompt(record: AccountRecord, frames: ExtractedFrame[]): string {
  return [
    "Classify each sampled frame from an Instagram Reel.",
    "A B-roll frame is a visual overlay/cutaway/screenshot/meme/chart/code/news/image/video clip that is not just the Peter/Stewie talking-head layout.",
    "Return exactly one entry for each provided frameId. Echo frameId and timestampSec exactly.",
    "Use isTalkingHead=true when the frame is primarily the character dialogue shot.",
    "Use isBroll=true when a screenshot, meme, app screen, data chart, web page, code view, stock image, or other cutaway dominates the visible frame.",
    "",
    `Reel shortcode: ${record.shortcode}`,
    `Company tag: ${record.inferredCompany ?? "missing"}`,
    `Caption: ${record.captionText.slice(0, 1200)}`,
    `Transcript: ${record.transcriptText.slice(0, 2400)}`,
    "",
    "Frames:",
    JSON.stringify(
      frames.map((frame) => ({
        frameId: frame.frameFile,
        timestampSec: frame.timestampSec,
      })),
      null,
      2,
    ),
  ].join("\n");
}

function normalizeVisionFrame(
  item: VisionBatchResponse["frames"][number],
  frame: ExtractedFrame,
): FrameClassification {
  return {
    frameId: frame.frameFile,
    frameFile: frame.frameFile,
    timestampSec: frame.timestampSec,
    isTalkingHead: item.isTalkingHead,
    isBroll: item.isBroll,
    brollType: item.brollType,
    subject: item.subject.trim(),
    hasTextOverlay: item.hasTextOverlay,
    overlayText: item.overlayText?.trim() || null,
    confidence: item.confidence,
  };
}

async function classifyFramesBatch(params: {
  record: AccountRecord;
  framesDir: string;
  frames: ExtractedFrame[];
}): Promise<FrameClassification[]> {
  const framesWithData = await Promise.all(
    params.frames.map(async (frame) => ({
      frameId: frame.frameFile,
      timestampSec: frame.timestampSec,
      dataUrl: await frameDataUrl(path.join(params.framesDir, frame.frameFile)),
    })),
  );

  const result = await openaiVisionStructuredOutput<VisionBatchResponse>({
    frames: framesWithData,
    prompt: buildVisionPrompt(params.record, params.frames),
    schemaName: "interviewpeter_broll_frame_batch",
    schema: frameAnalysisSchema(),
    maxOutputTokens: 1800,
    temperature: 0,
  });

  const byId = new Map(result.frames.map((frame) => [frame.frameId, frame]));
  return params.frames
    .map((frame) => {
      const item = byId.get(frame.frameFile);
      if (!item) {
        return null;
      }
      return normalizeVisionFrame(item, frame);
    })
    .filter((item): item is FrameClassification => item !== null);
}

async function classifyFrames(params: {
  record: AccountRecord;
  framesDir: string;
  frames: ExtractedFrame[];
}): Promise<FrameClassification[]> {
  const classifications: FrameClassification[] = [];
  for (let index = 0; index < params.frames.length; index += BATCH_SIZE) {
    const batch = params.frames.slice(index, index + BATCH_SIZE);
    const batchResult = await classifyFramesBatch({
      record: params.record,
      framesDir: params.framesDir,
      frames: batch,
    });
    const returnedIds = new Set(batchResult.map((item) => item.frameId));
    classifications.push(...batchResult);

    for (const missingFrame of batch.filter(
      (frame) => !returnedIds.has(frame.frameFile),
    )) {
      const [single] = await classifyFramesBatch({
        record: params.record,
        framesDir: params.framesDir,
        frames: [missingFrame],
      });
      if (!single) {
        throw new Error(
          `OpenAI did not classify frame ${missingFrame.frameFile} for ${params.record.shortcode}.`,
        );
      }
      classifications.push(single);
    }
  }

  const sorted = classifications.sort((left, right) => left.timestampSec - right.timestampSec);
  if (sorted.length !== params.frames.length) {
    throw new Error(
      `Expected ${params.frames.length} frame classifications for ${params.record.shortcode}, got ${sorted.length}.`,
    );
  }
  return sorted;
}

function wordsOverlapping(words: Word[], startSec: number, endSec: number): string {
  return words
    .filter((word) => word.end > startSec && word.start < endSec)
    .map((word) => word.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function collapseBrollSegments(params: {
  classifications: FrameClassification[];
  words: Word[];
}): BrollSegment[] {
  const groups: FrameClassification[][] = [];
  let current: FrameClassification[] = [];

  for (const frame of params.classifications) {
    const previous = current[current.length - 1];
    const shouldBreak =
      !previous ||
      previous.isBroll !== frame.isBroll ||
      previous.brollType !== frame.brollType ||
      frame.timestampSec - previous.timestampSec > MAX_GROUP_GAP_SEC;

    if (shouldBreak) {
      if (current.length > 0) {
        groups.push(current);
      }
      current = [frame];
    } else {
      current.push(frame);
    }
  }

  if (current.length > 0) {
    groups.push(current);
  }

  return groups
    .filter((group) => group[0]?.isBroll)
    .map((group) => {
      const first = group[0];
      const last = group[group.length - 1];
      const lastIndex = params.classifications.findIndex(
        (frame) => frame.frameId === last.frameId,
      );
      const nextSample = params.classifications[lastIndex + 1];
      const endSec = nextSample
        ? Math.min(
            last.timestampSec + (nextSample.timestampSec - last.timestampSec) / 2,
            last.timestampSec + 0.75,
          )
        : last.timestampSec + 0.5;
      const confidence =
        group.reduce((sum, frame) => sum + frame.confidence, 0) / group.length;

      return {
        startSec: first.timestampSec,
        endSec,
        brollType: first.brollType,
        subject: first.subject,
        overlayText: group.find((frame) => frame.overlayText)?.overlayText ?? null,
        anchorPhrase: wordsOverlapping(params.words, first.timestampSec, endSec),
        frameIds: group.map((frame) => frame.frameId),
        confidence,
      };
    })
    .filter((segment) => {
      const duration = segment.endSec - segment.startSec;
      return segment.frameIds.length > 1 || duration >= 0.4;
    });
}

async function ensureWords(record: AccountRecord): Promise<boolean> {
  if (!record.needsWhisper && record.words.length > 0) {
    return false;
  }

  const videoPath = videoPathFor(record);
  const audioPath = path.join(path.dirname(videoPath), `${record.shortcode}.mp3`);
  await extractAudioMp3({ inputPath: videoPath, outputPath: audioPath });
  const transcription = await transcribeAudioFile({ filePath: audioPath });
  record.words = transcription.words;
  record.transcriptText = transcription.text;
  record.needsWhisper = false;
  return true;
}

async function ensureFrames(record: AccountRecord): Promise<{
  framesDir: string;
  frames: ExtractedFrame[];
}> {
  const framesDir = framesDirFor(record);
  const existing = await readFrameIndex(framesDir);
  if (existing && existing.length > 0) {
    return { framesDir, frames: existing };
  }

  const frames = await extractFramesForVideo({
    inputPath: videoPathFor(record),
    outputDir: framesDir,
  });
  return { framesDir, frames };
}

async function analyzeRecord(record: AccountRecord): Promise<BrollAnalysisRecord> {
  const { framesDir, frames } = await ensureFrames(record);
  const frameClassifications = await classifyFrames({ record, framesDir, frames });
  const brollSegments = collapseBrollSegments({
    classifications: frameClassifications,
    words: record.words,
  });

  return {
    shortcode: record.shortcode,
    instagramUrl: record.instagramUrl,
    account: record.account,
    captionText: record.captionText,
    transcriptText: record.transcriptText,
    metrics: record.metrics,
    durationSec: record.durationSec,
    postedAt: record.postedAt,
    inferredCompany: record.inferredCompany,
    companySource: record.companySource,
    cutoffDate: record.cutoffDate,
    videoFile: record.videoFile,
    framesDir: path.relative(process.cwd(), framesDir),
    framesAnalyzed: frameClassifications.length,
    frameClassifications,
    brollSegments,
    curatedAnnotations: record.curatedAnnotations,
  };
}

async function main() {
  await loadEnvFiles();
  const options = parseArgs(process.argv.slice(2));
  if (!(await hasFFmpeg())) {
    throw new Error(
      "ffmpeg and ffprobe are required. Install ffmpeg, then rerun this script.",
    );
  }

  const accountRecords = await readJsonFile<AccountRecord[]>(
    ACCOUNT_REFERENCES_PATH,
    [],
  );
  const previousAnalysis = await readJsonFile<BrollAnalysisRecord[]>(
    BROLL_ANALYSIS_PATH,
    [],
  );
  const previousByShortcode = new Map(
    previousAnalysis.map((record) => [record.shortcode, record]),
  );

  let selected = accountRecords;
  if (options.shortcode) {
    selected = selected.filter((record) => record.shortcode === options.shortcode);
    if (selected.length === 0) {
      throw new Error(`No account reference found for ${options.shortcode}.`);
    }
  }
  if (options.limit !== null) {
    selected = selected.slice(0, options.limit);
  }

  const changedShortcodes = new Set<string>();
  const updatedAnalysis = new Map(previousByShortcode);
  let accountRecordsChanged = false;

  for (const record of selected) {
    if (!options.force && previousByShortcode.has(record.shortcode)) {
      console.log(`Skipping ${record.shortcode}; analysis already exists.`);
      continue;
    }

    console.log(`Analyzing ${record.shortcode}`);
    if (await ensureWords(record)) {
      accountRecordsChanged = true;
      await writeFile(ACCOUNT_REFERENCES_PATH, JSON.stringify(accountRecords, null, 2));
    }
    const analysis = await analyzeRecord(record);
    updatedAnalysis.set(record.shortcode, analysis);
    changedShortcodes.add(record.shortcode);
    await mkdir(path.dirname(BROLL_ANALYSIS_PATH), { recursive: true });
    await writeFile(
      BROLL_ANALYSIS_PATH,
      JSON.stringify(Array.from(updatedAnalysis.values()), null, 2),
    );
  }

  if (accountRecordsChanged) {
    await writeFile(ACCOUNT_REFERENCES_PATH, JSON.stringify(accountRecords, null, 2));
  }

  const finalAnalysis = Array.from(updatedAnalysis.values()).sort((left, right) =>
    left.shortcode.localeCompare(right.shortcode),
  );
  await writeFile(BROLL_ANALYSIS_PATH, JSON.stringify(finalAnalysis, null, 2));
  console.log(
    `Wrote ${finalAnalysis.length} analysis records (${changedShortcodes.size} updated) to ${BROLL_ANALYSIS_PATH}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
