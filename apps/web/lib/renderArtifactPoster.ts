/**
 * Poster frames and durations for Library artifacts.
 *
 * The Library shows one card per deliverable batch, and a card without a frame
 * of the video on it is just a grey box. A background worker therefore creates
 * one representative still per delivery; indexing only queues that work and
 * never runs ffmpeg on the request path.
 *
 * Posters are addressed by their owner id under GENERATED_COVERS_DIR (a
 * delivery id for Library covers) and are pure derived data: deleting the
 * directory costs one re-extraction, never a deliverable.
 */
import { execFile } from "node:child_process";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { GENERATED_COVERS_DIR } from "@/lib/generatedPaths";

const execFileAsync = promisify(execFile);

/**
 * Where to sample, as fractions of the clip. Spread across the body, skipping
 * the first and last tenth so an intro cut or an outro card cannot win.
 */
const POSTER_CANDIDATE_FRACTIONS = [0.12, 0.26, 0.4, 0.54, 0.68, 0.82];
const POSTER_MIN_SEEK_SEC = 0.5;
const POSTER_WIDTH = 480;
const POSTER_QUALITY = "4";
const PROBE_TIMEOUT_MS = 15_000;
const EXTRACT_TIMEOUT_MS = 30_000;

export type ArtifactMediaProbe = {
  durationSec?: number;
  width?: number;
  height?: number;
};

function safeSegment(artifactId: string): string {
  // Artifact ids carry ':' ("remix:job_x"), which is legal on ext4 but awkward
  // in paths and illegal on some targets. Fold to a flat, collision-free name.
  return artifactId.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function artifactPosterPath(artifactId: string): string {
  return path.join(GENERATED_COVERS_DIR, `${safeSegment(artifactId)}.jpg`);
}

export async function probeArtifactMedia(filePath: string): Promise<ArtifactMediaProbe> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_entries", "stream=width,height:format=duration",
    "-of", "default=noprint_wrappers=1",
    filePath,
  ], { timeout: PROBE_TIMEOUT_MS });

  const fields = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0) fields.set(line.slice(0, index).trim(), line.slice(index + 1).trim());
  }
  const numeric = (key: string): number | undefined => {
    const value = Number(fields.get(key));
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  return {
    durationSec: numeric("duration"),
    width: numeric("width"),
    height: numeric("height"),
  };
}

async function grabFrame(filePath: string, seekSec: number, outPath: string): Promise<number> {
  await execFileAsync("ffmpeg", [
    "-nostdin",
    "-v", "error",
    // Input-side seek: decodes from the nearest keyframe instead of the start,
    // which is what keeps sampling cheap enough to run over the whole library.
    "-ss", seekSec.toFixed(3),
    "-i", filePath,
    "-frames:v", "1",
    "-vf", `scale=${POSTER_WIDTH}:-2`,
    "-q:v", POSTER_QUALITY,
    "-y",
    outPath,
  ], { timeout: EXTRACT_TIMEOUT_MS });
  const info = await stat(outPath).catch(() => null);
  return info?.isFile() ? info.size : 0;
}

/**
 * Write a poster for `filePath`, returning its path. Existing posters are kept
 * unless `force` is set, so a backfill can be re-run cheaply after an
 * interruption.
 *
 * Frame choice matters more than it looks. These videos are a character over
 * Minecraft parkour with broll cut in over the top, and the character-only
 * stretches are visually identical across every video in the library — a poster
 * that lands on one tells the operator nothing. The frames that identify a video
 * are the ones carrying broll, and at a fixed JPEG quality those compress to
 * noticeably more bytes than flat sky-and-parkour (measured on a real render:
 * ~14-16KB with broll, ~8-10KB without). So sample across the clip and keep the
 * largest encoding.
 */
export async function extractArtifactPoster(params: {
  artifactId: string;
  filePath: string;
  durationSec?: number;
  force?: boolean;
}): Promise<string> {
  const posterPath = artifactPosterPath(params.artifactId);
  if (!params.force) {
    const existing = await stat(posterPath).catch(() => null);
    if (existing?.isFile() && existing.size > 0) return posterPath;
  }
  await mkdir(GENERATED_COVERS_DIR, { recursive: true, mode: 0o755 });

  const duration = params.durationSec ?? 0;
  if (duration <= 0) {
    // No duration to spread samples over; one early frame is all we can do.
    const size = await grabFrame(params.filePath, POSTER_MIN_SEEK_SEC, posterPath);
    if (size === 0) throw new Error(`Poster extraction produced no file for ${params.artifactId}.`);
    return posterPath;
  }

  let bestSize = 0;
  // Must still end in .jpg — ffmpeg picks the output format from the extension,
  // and a ".candidate" suffix makes every write fail with "unable to find a
  // suitable output format".
  const candidatePath = posterPath.replace(/\.jpg$/, ".candidate.jpg");
  for (const fraction of POSTER_CANDIDATE_FRACTIONS) {
    const seek = Math.max(POSTER_MIN_SEEK_SEC, duration * fraction);
    if (seek >= duration) break;
    let size = 0;
    try {
      size = await grabFrame(params.filePath, seek, candidatePath);
    } catch {
      continue; // A single unreadable seek must not lose the whole poster.
    }
    if (size > bestSize) {
      bestSize = size;
      await rename(candidatePath, posterPath);
    }
  }
  await rm(candidatePath, { force: true });

  if (bestSize === 0) throw new Error(`Poster extraction produced no file for ${params.artifactId}.`);
  return posterPath;
}
