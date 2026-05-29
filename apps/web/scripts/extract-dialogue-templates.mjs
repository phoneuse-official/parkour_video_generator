import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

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
  "dialogue-templates.json",
);

const DEFAULT_REPORT = path.join(
  process.cwd(),
  "docs",
  "references",
  "dialogue-templates-report.md",
);

const countWords = (line) => line.trim().split(/\s+/).filter(Boolean).length;

const normalizePattern = (transcript) => {
  const opening = transcript.slice(0, 4).join(" ").toLowerCase();
  if (opening.includes("wait") || opening.includes("what") || opening.includes("no way")) {
    return "shock-reaction";
  }
  if (opening.includes("bro") || opening.includes("damn")) {
    return "casual-brainrot";
  }
  return "general-dialogue";
};

const buildTemplate = (ref, index) => {
  const transcript = (ref.transcript ?? []).slice(0, 8);
  const lineLengths = transcript.map(countWords);
  return {
    id: `dialogue-template-${String(index + 1).padStart(3, "0")}`,
    pattern: normalizePattern(transcript),
    lineCount: transcript.length,
    averageWordsPerLine:
      lineLengths.length > 0
        ? Number((lineLengths.reduce((sum, value) => sum + value, 0) / lineLengths.length).toFixed(1))
        : 0,
    sequence: transcript,
  };
};

const main = async () => {
  const [inputArg, outputArg, reportArg] = process.argv.slice(2);
  const inputPath = inputArg ? path.resolve(inputArg) : DEFAULT_INPUT;
  const outputPath = outputArg ? path.resolve(outputArg) : DEFAULT_OUTPUT;
  const reportPath = reportArg ? path.resolve(reportArg) : DEFAULT_REPORT;

  const raw = await readFile(inputPath, "utf8");
  const refs = JSON.parse(raw);

  const templates = refs
    .filter((ref) => Array.isArray(ref.transcript) && ref.transcript.length >= 6)
    .slice(0, 20)
    .map(buildTemplate);

  await writeFile(outputPath, JSON.stringify(templates, null, 2));

  const report = [
    "# Dialogue Templates Report",
    "",
    `- Total templates: ${templates.length}`,
    "",
    "## Templates",
    "",
    ...templates.flatMap((template) => [
      `### ${template.id}`,
      `- Pattern: ${template.pattern}`,
      `- Line count: ${template.lineCount}`,
      `- Avg words/line: ${template.averageWordsPerLine}`,
      ...template.sequence.map((line) => `- ${line}`),
      "",
    ]),
  ].join("\n");

  await writeFile(reportPath, `${report}\n`);
  console.log(`Wrote ${templates.length} dialogue templates to ${path.relative(process.cwd(), outputPath)}`);
  console.log(`Wrote report to ${path.relative(process.cwd(), reportPath)}`);
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
