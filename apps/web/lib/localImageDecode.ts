import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { timeout: number },
) => Promise<{ stdout: string; stderr: string }>;

export function parseSipsDimensions(stdout: string): { width: number; height: number } | null {
  const width = Number(/pixelWidth:\s*(\d+)/.exec(stdout)?.[1] ?? 0);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(stdout)?.[1] ?? 0);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function isRasterImageMimeType(mimeType: string): boolean {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase();
  return normalized === "image/jpeg" ||
    normalized === "image/png" ||
    normalized === "image/webp" ||
    normalized === "image/gif" ||
    normalized === "image/avif";
}

export async function validateLocalImageFile(
  filePath: string,
  options: { execFile?: ExecFileLike } = {},
): Promise<boolean | null> {
  const run = options.execFile ?? execFileAsync;
  try {
    const { stdout } = await run("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", filePath], {
      timeout: 5000,
    });
    return parseSipsDimensions(stdout) !== null;
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    return nodeError.code === "ENOENT" ? null : false;
  }
}
