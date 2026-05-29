import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { DISCOVERY_PERFORMANCE_PATH } from "@/lib/discovery/paths";
import type { VideoPerformance } from "@/lib/discovery/types";

function avg(values: number[]): number {
  return values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

async function main() {
  let entries: VideoPerformance[] = [];
  try {
    entries = JSON.parse(await readFile(DISCOVERY_PERFORMANCE_PATH, "utf8")) as VideoPerformance[];
  } catch {
    entries = [];
  }

  const byPlatform = new Map<string, VideoPerformance[]>();
  const byCompany = new Map<string, VideoPerformance[]>();
  for (const entry of entries) {
    byPlatform.set(entry.publishedTo, [...(byPlatform.get(entry.publishedTo) ?? []), entry]);
    byCompany.set(entry.companyId, [...(byCompany.get(entry.companyId) ?? []), entry]);
  }

  const lines = [
    "# Discovery Performance Report",
    "",
    `Generated: ${new Date().toISOString()}`,
    `Entries: ${entries.length}`,
    "",
    "## Platform Averages",
    "",
    ...Array.from(byPlatform.entries()).map(([platform, list]) => {
      return `- ${platform}: ${Math.round(avg(list.map((entry) => entry.metrics.views)))} avg views across ${list.length} videos`;
    }),
    "",
    "## Company Averages",
    "",
    ...Array.from(byCompany.entries()).map(([company, list]) => {
      return `- ${company}: ${Math.round(avg(list.map((entry) => entry.metrics.views)))} avg views across ${list.length} videos`;
    }),
    "",
    "## Notes",
    "",
    entries.length < 30
      ? "Fewer than 30 entries. Use this as descriptive context only; do not regenerate few-shots yet."
      : "Data floor reached for descriptive analysis. Review top quartile bridge plans manually before changing prompts.",
  ];

  const outPath = path.join(process.cwd(), "docs", "references", "performance-report.md");
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${lines.join("\n")}\n`);
  console.log(outPath);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
