import { execFileSync } from "node:child_process";
import {
  closeSync,
  openSync,
  readSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const defaultBackgroundsDir = path.join(
  repoRoot,
  "public",
  "assets",
  "backgrounds",
);
const outputPath = path.join(repoRoot, "config", "backgroundVideos.generated.ts");
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v"]);
const FASTSTART_SAMPLE_BYTES = 4 * 1024 * 1024;

function resolveSourceDir() {
  const configured = process.env.BACKGROUND_SOURCE_DIR;
  if (!configured) {
    return defaultBackgroundsDir;
  }

  if (configured === "~" || configured.startsWith("~/")) {
    return path.join(os.homedir(), configured.slice(2));
  }

  return path.resolve(configured);
}

function runFfprobe(filePath) {
  const output = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_format",
      "-show_streams",
      "-of",
      "json",
      filePath,
    ],
    { encoding: "utf8" },
  );

  return JSON.parse(output);
}

function readVideoMetadata(filePath) {
  const metadata = runFfprobe(filePath);
  const duration = Number(metadata.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Could not read a valid duration for ${filePath}`);
  }

  const videoStream = metadata.streams?.find(
    (stream) => stream.codec_type === "video",
  );
  if (!videoStream) {
    throw new Error(`Could not find a video stream for ${filePath}`);
  }

  return {
    durationSec: Number(duration.toFixed(3)),
    codec: String(videoStream.codec_name ?? "unknown"),
    width: Number(videoStream.width ?? 0),
    height: Number(videoStream.height ?? 0),
    rFrameRate: String(videoStream.r_frame_rate ?? ""),
    avgFrameRate: String(videoStream.avg_frame_rate ?? ""),
  };
}

function hasFaststart(filePath) {
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(FASTSTART_SAMPLE_BYTES);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead);
    // Heuristic: literal 4-byte box-name search is sufficient for early-bytes detection.
    const moov = head.indexOf("moov");
    const mdat = head.indexOf("mdat");
    return moov >= 0 && mdat >= 0 && moov < mdat;
  } finally {
    closeSync(fd);
  }
}

function hasLikelyVfr(metadata) {
  return (
    metadata.rFrameRate !== "" &&
    metadata.avgFrameRate !== "" &&
    metadata.avgFrameRate !== "0/0" &&
    metadata.rFrameRate !== metadata.avgFrameRate
  );
}

function getWarnings(metadata) {
  const warnings = [];
  if (metadata.codec !== "h264") {
    warnings.push(`codec=${metadata.codec}`);
  }
  if (hasLikelyVfr(metadata)) {
    warnings.push(
      `vfr r_frame_rate=${metadata.rFrameRate} avg_frame_rate=${metadata.avgFrameRate}`,
    );
  }
  if (Math.min(metadata.width, metadata.height) < 1080) {
    warnings.push(`resolution=${metadata.width}x${metadata.height}`);
  }
  return warnings;
}

function logSummary({ file, metadata, faststart, warnings }) {
  const prefix = faststart ? (warnings.length > 0 ? "[WARN]" : "[OK]") : "[ERROR]";
  const faststartLabel = faststart ? "faststart" : "missing-faststart";
  const warningText = warnings.length > 0 ? ` ${warnings.join(" ")}` : "";
  const line = `${prefix} ${file} ${metadata.durationSec}s ${metadata.codec} ${metadata.width}x${metadata.height} ${faststartLabel}${warningText}`;

  if (!faststart) {
    console.error(line);
    return;
  }

  if (warnings.length > 0) {
    console.warn(line);
    return;
  }

  console.log(line);
}

const backgroundsDir = resolveSourceDir();
const files = readdirSync(backgroundsDir)
  .filter((file) => VIDEO_EXTENSIONS.has(path.extname(file).toLowerCase()))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

let errorCount = 0;
const entries = files.map((file) => {
  const absolutePath = path.join(backgroundsDir, file);
  const metadata = readVideoMetadata(absolutePath);
  const faststart = hasFaststart(absolutePath);
  const warnings = getWarnings(metadata);

  if (!faststart) {
    errorCount += 1;
  }

  logSummary({ file, metadata, faststart, warnings });

  return {
    id: path.basename(file, path.extname(file)),
    path: file,
    durationSec: metadata.durationSec,
  };
});

const content = `import type { GeneratedBackgroundVideo } from "@/config/backgroundVideos";

export const GENERATED_BACKGROUND_VIDEOS: GeneratedBackgroundVideo[] = ${JSON.stringify(entries, null, 2)};
`;

writeFileSync(outputPath, content);
console.log(
  `Wrote ${entries.length} background videos to ${path.relative(repoRoot, outputPath)}`,
);

if (errorCount > 0) {
  process.exitCode = 1;
}
