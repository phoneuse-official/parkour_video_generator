import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";

const SOURCE_UPLOAD_ALLOWED_SUFFIXES = new Set([".mp4", ".mov", ".m4v", ".webm"]);
const SOURCE_UPLOAD_MAX_BYTES = 1_000_000_000;

export class LocalUploadError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type LocalUploadOptions = {
  uploadsDir?: string;
  ffprobeDuration?: (filePath: string) => Promise<number>;
};

function repoRoot(): string {
  const cwd = process.cwd();
  if (existsSync(path.join(cwd, "services", "video-worker"))) {
    return cwd;
  }
  return path.resolve(cwd, "..", "..");
}

function defaultUploadsDir(): string {
  return process.env.VIDEO_WORKER_UPLOADS_DIR
    || path.join(repoRoot(), "services", "video-worker", ".runtime", "uploads");
}

function sourceUploadSuffix(filename: string): string {
  const suffix = path.extname(filename || "").toLowerCase();
  if (!SOURCE_UPLOAD_ALLOWED_SUFFIXES.has(suffix)) {
    throw new LocalUploadError(400, "Upload an MP4, MOV, M4V, or WEBM source video.");
  }
  return suffix;
}

async function defaultFfprobeDuration(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath,
      ],
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        const duration = Number.parseFloat(stdout.trim());
        if (!Number.isFinite(duration)) {
          reject(new Error("ffprobe did not return a duration."));
          return;
        }
        resolve(duration);
      },
    );
  });
}

function durationLabel(durationSec: number): string {
  if (durationSec <= 0) {
    return "Uploaded file";
  }
  const total = Math.max(0, Math.round(durationSec));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export async function cacheLocalSourceUpload(file: File, options: LocalUploadOptions = {}) {
  const suffix = sourceUploadSuffix(file.name);
  if (typeof file.size === "number" && file.size > SOURCE_UPLOAD_MAX_BYTES) {
    throw new LocalUploadError(413, "Uploaded source video is too large.");
  }

  const uploadsDir = options.uploadsDir ?? defaultUploadsDir();
  await mkdir(uploadsDir, { recursive: true });
  const targetName = `upload_${randomUUID().replace(/-/g, "").slice(0, 8)}${suffix}`;
  const targetPath = path.join(uploadsDir, targetName);
  const partialPath = `${targetPath}.partial`;
  const handle = await open(partialPath, "wx");
  let total = 0;

  try {
    const reader = file.stream().getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > SOURCE_UPLOAD_MAX_BYTES) {
        throw new LocalUploadError(413, "Uploaded source video is too large.");
      }
      await handle.write(value);
    }
    await handle.close();

    if (total <= 0) {
      throw new LocalUploadError(400, "Uploaded source video is empty.");
    }

    let durationSec = 0;
    try {
      durationSec = await (options.ffprobeDuration ?? defaultFfprobeDuration)(partialPath);
    } catch {
      throw new LocalUploadError(400, "Upload a valid source video file.");
    }

    await rename(partialPath, targetPath);
    const title = path.parse(file.name || "upload.mp4").name || "upload";
    return {
      inputType: "upload",
      inputValue: file.name,
      sourceVideos: [
        {
          id: `upload_video_${randomUUID().replace(/-/g, "").slice(0, 8)}`,
          title,
          durationLabel: durationLabel(durationSec),
          publishedAt: "Local upload",
          sourceType: "upload",
          sourceLabel: "Local file",
          posterSeed: targetName,
          posterUrl: null,
          previewUrl: `/api/uploads/${targetName}`,
          sourceRef: `upload:${targetName}`,
          selected: true,
        },
      ],
    };
  } catch (error) {
    try {
      await handle.close();
    } catch {
      // The handle may already be closed after a successful write.
    }
    await rm(partialPath, { force: true });
    await rm(targetPath, { force: true });
    throw error;
  }
}
