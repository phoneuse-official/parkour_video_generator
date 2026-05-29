import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);

export type ExtractedFrame = {
  frameFile: string;
  timestampSec: number;
};

type FfprobeFramesPayload = {
  frames?: Array<{
    best_effort_timestamp_time?: string;
    tags?: {
      "lavfi.scene_score"?: string;
    };
  }>;
};

type FfprobeFormatPayload = {
  format?: {
    duration?: string;
  };
};

export async function hasFFmpeg(): Promise<boolean> {
  try {
    await execFileAsync("ffmpeg", ["-version"]);
    await execFileAsync("ffprobe", ["-version"]);
    return true;
  } catch {
    return false;
  }
}

async function assertFFmpeg() {
  if (!(await hasFFmpeg())) {
    throw new Error(
      "ffmpeg and ffprobe are required for video analysis. Install ffmpeg, then rerun this script.",
    );
  }
}

function escapeLavfiMoviePath(filePath: string): string {
  return filePath
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/,/g, "\\,")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/ /g, "\\ ");
}

function parseFiniteNumber(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function getVideoDurationSec(inputPath: string): Promise<number> {
  await assertFFmpeg();
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "json",
    inputPath,
  ]);
  const payload = JSON.parse(stdout) as FfprobeFormatPayload;
  const duration = parseFiniteNumber(payload.format?.duration);
  if (!duration || duration <= 0) {
    throw new Error(`Could not determine video duration for ${inputPath}`);
  }
  return duration;
}

export async function getSceneChangeTimestamps(params: {
  inputPath: string;
  threshold?: number;
}): Promise<Array<{ timestampSec: number; sceneScore: number | null }>> {
  await assertFFmpeg();
  const threshold = params.threshold ?? 0.3;
  const filter = `movie=${escapeLavfiMoviePath(params.inputPath)},select=gt(scene\\,${threshold})`;

  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_frames",
      "-of",
      "json",
      "-f",
      "lavfi",
      filter,
    ]);

    const payload = JSON.parse(stdout) as FfprobeFramesPayload;
    return (payload.frames ?? [])
      .map((frame) => {
        const timestampSec = parseFiniteNumber(frame.best_effort_timestamp_time);
        if (timestampSec === null) {
          return null;
        }
        return {
          timestampSec,
          sceneScore: parseFiniteNumber(frame.tags?.["lavfi.scene_score"]),
        };
      })
      .filter(
        (
          item,
        ): item is { timestampSec: number; sceneScore: number | null } =>
          item !== null,
      );
  } catch {
    // Uniform sampling is the reliability floor. Scene detection is additive.
    return [];
  }
}

function uniformTimestamps(durationSec: number, intervalSec: number): number[] {
  const lastAllowedTimestamp = Math.max(0, durationSec - 0.5);
  const timestamps: number[] = [];
  for (let current = 0; current <= lastAllowedTimestamp; current += intervalSec) {
    timestamps.push(Number(current.toFixed(3)));
  }
  if (
    timestamps.length === 0 ||
    timestamps[timestamps.length - 1] < lastAllowedTimestamp - 0.25
  ) {
    timestamps.push(Number(lastAllowedTimestamp.toFixed(3)));
  }
  return timestamps;
}

function mergeTimestamps(
  timestamps: number[],
  minGapSec: number,
  maxTimestampSec: number,
): number[] {
  return timestamps
    .filter(
      (value) => Number.isFinite(value) && value >= 0 && value <= maxTimestampSec,
    )
    .sort((left, right) => left - right)
    .reduce<number[]>((merged, timestamp) => {
      const previous = merged[merged.length - 1];
      if (previous === undefined || timestamp - previous >= minGapSec) {
        merged.push(timestamp);
      }
      return merged;
    }, []);
}

export async function extractFramesForVideo(params: {
  inputPath: string;
  outputDir: string;
  sceneThreshold?: number;
  uniformIntervalSec?: number;
  dedupeGapSec?: number;
}): Promise<ExtractedFrame[]> {
  await assertFFmpeg();
  await mkdir(params.outputDir, { recursive: true });

  const durationSec = await getVideoDurationSec(params.inputPath);
  const sceneTimestamps = await getSceneChangeTimestamps({
    inputPath: params.inputPath,
    threshold: params.sceneThreshold,
  });
  const timestamps = mergeTimestamps(
    [
      ...sceneTimestamps.map((item) => item.timestampSec),
      ...uniformTimestamps(durationSec, params.uniformIntervalSec ?? 1),
    ],
    params.dedupeGapSec ?? 0.4,
    Math.max(0, durationSec - 0.5),
  );

  const frames: ExtractedFrame[] = [];
  for (const timestampSec of timestamps) {
    const tsMs = Math.round(timestampSec * 1000);
    const frameFile = `${String(frames.length + 1).padStart(4, "0")}_${String(tsMs).padStart(8, "0")}.jpg`;
    const outputPath = path.join(params.outputDir, frameFile);
    try {
      await execFileAsync("ffmpeg", [
        "-y",
        "-ss",
        String(timestampSec),
        "-i",
        params.inputPath,
        "-frames:v",
        "1",
        "-q:v",
        "2",
        outputPath,
      ]);
    } catch (error) {
      console.warn(
        `[videoFrames] skipped ${timestampSec}s in ${params.inputPath}: ${
          error instanceof Error ? error.message.split("\n")[0] : String(error)
        }`,
      );
      continue;
    }
    frames.push({ frameFile, timestampSec });
  }

  if (frames.length === 0) {
    throw new Error(`No frames could be extracted from ${params.inputPath}`);
  }

  await writeFile(
    path.join(params.outputDir, "index.json"),
    JSON.stringify(frames, null, 2),
  );
  return frames;
}

export async function readFrameIndex(outputDir: string): Promise<ExtractedFrame[] | null> {
  try {
    const raw = await readFile(path.join(outputDir, "index.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return null;
    }
    return parsed.filter(
      (item): item is ExtractedFrame =>
        !!item &&
        typeof item === "object" &&
        typeof (item as ExtractedFrame).frameFile === "string" &&
        typeof (item as ExtractedFrame).timestampSec === "number",
    );
  } catch {
    return null;
  }
}

export async function extractAudioMp3(params: {
  inputPath: string;
  outputPath: string;
}): Promise<string> {
  await assertFFmpeg();
  await mkdir(path.dirname(params.outputPath), { recursive: true });
  await execFileAsync("ffmpeg", [
    "-y",
    "-i",
    params.inputPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-acodec",
    "libmp3lame",
    params.outputPath,
  ]);
  return params.outputPath;
}

function resolveCliInput(arg: string): string {
  if (arg.endsWith(".mp4") || arg.includes(path.sep)) {
    return path.resolve(arg);
  }

  return path.join(
    process.cwd(),
    "public",
    "generated",
    "instagram-videos",
    `${arg}.mp4`,
  );
}

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    throw new Error("Usage: npm run x lib/_node/videoFrames.ts <shortcode|video.mp4>");
  }

  const inputPath = resolveCliInput(arg);
  const shortcode = path.basename(inputPath, path.extname(inputPath));
  const outputDir = path.join(path.dirname(inputPath), shortcode, "frames");
  const frames = await extractFramesForVideo({ inputPath, outputDir });
  console.log(`Extracted ${frames.length} frames to ${outputDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
