import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: { timeout: number },
) => Promise<{ stdout: string; stderr: string }>;

export function parseProbeDimensions(stdout: string): { width: number; height: number } | null {
  const [widthRaw, heightRaw] = stdout.trim().split(/[,\n]/);
  const width = Number(widthRaw ?? 0);
  const height = Number(heightRaw ?? 0);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** @deprecated macOS-era name kept for callers/tests; sips is gone. */
export const parseSipsDimensions = parseProbeDimensions;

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
    // ffprobe decodes png/jpeg/webp/gif/avif headers and is the one binary
    // every deployment target already has (sips was macOS-only).
    const { stdout } = await run(
      "ffprobe",
      [
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=width,height",
        "-of", "csv=p=0",
        filePath,
      ],
      { timeout: 5000 },
    );
    return parseProbeDimensions(stdout) !== null;
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    return nodeError.code === "ENOENT" ? null : false;
  }
}
