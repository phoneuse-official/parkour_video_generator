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
  "hook-templates.json",
);

const DEFAULT_REPORT = path.join(
  process.cwd(),
  "docs",
  "references",
  "hook-templates-report.md",
);

const normalizePattern = (ref) => {
  if (typeof ref.pattern === "string" && ref.pattern.trim()) {
    return ref.pattern.trim().toLowerCase();
  }

  const opening = (ref.hook ?? []).join(" ").toLowerCase();
  if (opening.includes("wait") || opening.includes("what") || opening.includes("no way")) {
    return "shock";
  }
  if (opening.includes("wrong") || opening.includes("lie") || opening.includes("crazy")) {
    return "argument";
  }
  return "general";
};

const makeTemplate = (hookLines, pattern, index) => ({
  id: `hook-template-${String(index + 1).padStart(3, "0")}`,
  pattern,
  lineCount: hookLines.length,
  template: hookLines,
  notes: [],
});

const main = async () => {
  const [inputArg, outputArg, reportArg] = process.argv.slice(2);
  const inputPath = inputArg ? path.resolve(inputArg) : DEFAULT_INPUT;
  const outputPath = outputArg ? path.resolve(outputArg) : DEFAULT_OUTPUT;
  const reportPath = reportArg ? path.resolve(reportArg) : DEFAULT_REPORT;

  const raw = await readFile(inputPath, "utf8");
  const refs = JSON.parse(raw);

  const candidates = refs
    .filter((ref) => Array.isArray(ref.hook) && ref.hook.length >= 2)
    .map((ref) => ({
      pattern: normalizePattern(ref),
      hook: ref.hook.slice(0, 2),
      url: ref.url,
      views: ref.views ?? 0,
    }))
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0));

  const templates = candidates.slice(0, 20).map((item, index) =>
    makeTemplate(item.hook, item.pattern, index),
  );

  await writeFile(outputPath, JSON.stringify(templates, null, 2));

  const byPattern = new Map();
  for (const template of templates) {
    const current = byPattern.get(template.pattern) ?? 0;
    byPattern.set(template.pattern, current + 1);
  }

  const report = [
    "# Hook Templates Report",
    "",
    `- Total templates: ${templates.length}`,
    "",
    "## Templates by Pattern",
    "",
    ...[...byPattern.entries()].map(([pattern, count]) => `- ${pattern}: ${count}`),
    "",
    "## Extracted Templates",
    "",
    ...templates.flatMap((template) => [
      `### ${template.id}`,
      `- Pattern: ${template.pattern}`,
      ...template.template.map((line) => `- ${line}`),
      "",
    ]),
  ].join("\n");

  await writeFile(reportPath, `${report}\n`);
  console.log(`Wrote ${templates.length} templates to ${path.relative(process.cwd(), outputPath)}`);
  console.log(`Wrote report to ${path.relative(process.cwd(), reportPath)}`);
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
