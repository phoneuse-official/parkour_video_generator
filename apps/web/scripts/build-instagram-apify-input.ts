import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type ActorInput = {
  items: Array<{
    instagramUrl: string;
    wordLevelTimestamps: boolean;
    fastProcessing: boolean;
    channelUsername: string;
    reelCount: number;
    onlyPostsNewerThan: string;
  }>;
};

const DEFAULT_SOURCE = path.join(
  process.cwd(),
  "docs",
  "references",
  "instagram-viral-video-urls.txt",
);

const DEFAULT_OUTPUT = path.join(
  process.cwd(),
  "docs",
  "references",
  "instagram-apify-input.json",
);

function isCommentOrEmpty(line: string): boolean {
  const trimmed = line.trim();
  return trimmed === "" || trimmed.startsWith("#");
}

function isInstagramUrl(line: string): boolean {
  try {
    const url = new URL(line.trim());
    return url.hostname.includes("instagram.com");
  } catch {
    return false;
  }
}

async function main() {
  const [sourceArg, outputArg] = process.argv.slice(2);
  const sourcePath = sourceArg ? path.resolve(sourceArg) : DEFAULT_SOURCE;
  const outputPath = outputArg ? path.resolve(outputArg) : DEFAULT_OUTPUT;

  const raw = await readFile(sourcePath, "utf8");
  const urls = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => !isCommentOrEmpty(line))
    .filter(isInstagramUrl);

  const payload: ActorInput = {
    items: urls.map((instagramUrl) => ({
      instagramUrl,
      wordLevelTimestamps: false,
      fastProcessing: false,
      channelUsername: "",
      reelCount: 10,
      onlyPostsNewerThan: "",
    })),
  };

  await writeFile(outputPath, JSON.stringify(payload, null, 2));

  console.log(
    `Wrote ${urls.length} Instagram URLs to ${path.relative(process.cwd(), outputPath)}`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
