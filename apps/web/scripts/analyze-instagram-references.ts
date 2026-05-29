import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type ReferenceItem = {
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
  "instagram-viral-video-references.json",
);

const DEFAULT_OUTPUT = path.join(
  process.cwd(),
  "docs",
  "references",
  "viral-patterns-report.md",
);

function average(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function countWords(line: string): number {
  return line.trim().split(/\s+/).filter(Boolean).length;
}

function topTokens(lines: string[], count = 12): Array<[string, number]> {
  const stopWords = new Set([
    "the",
    "and",
    "that",
    "with",
    "this",
    "what",
    "your",
    "they",
    "just",
    "like",
    "have",
    "from",
    "into",
    "there",
    "would",
    "could",
    "about",
    "really",
    "them",
  ]);

  const counts = new Map<string, number>();
  for (const line of lines) {
    const tokens = line
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length >= 4)
      .filter((token) => !stopWords.has(token));

    for (const token of tokens) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }

  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, count);
}

async function main() {
  const [inputArg, outputArg] = process.argv.slice(2);
  const inputPath = inputArg ? path.resolve(inputArg) : DEFAULT_INPUT;
  const outputPath = outputArg ? path.resolve(outputArg) : DEFAULT_OUTPUT;

  const raw = await readFile(inputPath, "utf8");
  const refs = JSON.parse(raw) as ReferenceItem[];

  const successful = refs.filter((ref) => ref.transcript.length > 0);
  const failed = refs.filter((ref) => ref.transcript.length === 0);
  const allHookLines = successful.flatMap((ref) => ref.hook);
  const allTranscriptLines = successful.flatMap((ref) => ref.transcript);

  const avgDuration = average(
    successful.map((ref) => ref.durationSec).filter((v): v is number => v !== null),
  );
  const avgHookWords = average(allHookLines.map(countWords));
  const avgLineWords = average(allTranscriptLines.map(countWords));

  const report = [
    "# Viral Patterns Report",
    "",
    "## Summary",
    "",
    `- Total references: ${refs.length}`,
    `- Successful transcript extractions: ${successful.length}`,
    `- Failed or empty transcript extractions: ${failed.length}`,
    `- Average duration: ${avgDuration ? `${avgDuration.toFixed(1)}s` : "n/a"}`,
    `- Average words per hook line: ${avgHookWords ? avgHookWords.toFixed(1) : "n/a"}`,
    `- Average words per line: ${avgLineWords ? avgLineWords.toFixed(1) : "n/a"}`,
    "",
    "## Common Hook Tokens",
    "",
    ...topTokens(allHookLines).map(([token, freq]) => `- ${token}: ${freq}`),
    "",
    "## Common Script Tokens",
    "",
    ...topTokens(allTranscriptLines).map(([token, freq]) => `- ${token}: ${freq}`),
    "",
    "## Strong Hook Examples",
    "",
    ...successful.slice(0, 10).flatMap((ref) => [
      `### ${ref.id}`,
      `- URL: ${ref.url}`,
      ...ref.hook.map((line) => `- ${line}`),
      "",
    ]),
    "## Notes",
    "",
    "- Use this report to identify repeated opener patterns.",
    "- The best references usually have shorter hook lines and immediate conflict.",
    "- Once labels are added, this report can be extended to cluster by pattern.",
  ].join("\n");

  await writeFile(outputPath, `${report}\n`);
  console.log(`Wrote report to ${path.relative(process.cwd(), outputPath)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
