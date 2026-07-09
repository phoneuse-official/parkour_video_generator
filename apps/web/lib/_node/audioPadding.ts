import { execFile } from "node:child_process";
import { rename, rm } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function padMp3TrailingSilence(filePath: string, padSec: number): Promise<boolean> {
  if (padSec <= 0) return false;
  const tmpPath = `${filePath}.pad.mp3`;
  try {
    await execFileAsync("ffmpeg", [
      "-v", "error", "-y",
      "-i", filePath,
      "-af", `apad=pad_dur=${padSec.toFixed(3)}`,
      "-c:a", "libmp3lame", "-q:a", "2",
      tmpPath,
    ]);
    await rename(tmpPath, filePath);
    return true;
  } catch {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    return false;
  }
}
