/**
 * Enforce-mode calibration for the Twelve Labs final gate.
 *
 * Re-runs the gate (current prompt, force — ignores stale sidecars) over a
 * sample of finished production renders and reports what enforce WOULD do:
 * decision distribution, score spread, and issue-type tallies. Run this after
 * any prompt change and before flipping TWELVELABS_GATE_MODE=enforce.
 *
 * Usage:
 *   pnpm --filter @parkourforge/web exec node --conditions=react-server --import tsx \
 *     scripts/calibrate-twelvelabs-gate.ts --limit=10 [--company=cluely] [--renders=/path]
 *
 * Each sampled video costs one Pegasus analyze call (daily budget applies).
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { runTwelveLabsFinalGate } from "@/lib/twelveLabsFinalGate";
import type { MainCompositionInputProps } from "@/lib/types";

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<number> {
  const rendersDir = parseArg("renders") ??
    path.join(process.env.HOME ?? "", "Movies", "InterviewPeterTool", "renders");
  const propsDir = path.join(path.dirname(rendersDir), "props");
  const limit = Math.max(1, Number.parseInt(parseArg("limit") ?? "10", 10) || 10);
  const companyFilter = parseArg("company");

  const entries = (await readdir(rendersDir))
    .filter((name) => !name.startsWith(".")) // macOS AppleDouble (._*) etc.
    .filter((name) => name.endsWith(".mp4") && !/\.(v\d+|old)\.mp4$/.test(name))
    .filter((name) => (companyFilter ? name.startsWith(companyFilter) : true))
    .sort()
    .reverse();

  // Interleave companies when unfiltered so the sample is not one-brand.
  const byCompany = new Map<string, string[]>();
  for (const name of entries) {
    const company = name.split("-")[0];
    byCompany.set(company, [...(byCompany.get(company) ?? []), name]);
  }
  const sample: string[] = [];
  const lists = [...byCompany.values()];
  for (let i = 0; sample.length < limit && lists.some((list) => list[i]); i++) {
    for (const list of lists) {
      if (list[i] && sample.length < limit) sample.push(list[i]);
    }
  }

  const rows: Array<{ name: string; score?: number; decision?: string; issues: Record<string, number> }> = [];
  for (const name of sample) {
    const videoPath = path.join(rendersDir, name);
    const propsPath = path.join(propsDir, name.replace(/\.mp4$/, ".json"));
    let props: MainCompositionInputProps;
    try {
      props = JSON.parse(await readFile(propsPath, "utf-8"));
    } catch {
      console.log(`skip ${name}: no props json`);
      continue;
    }
    const companyId = (props.companyId ?? name.split("-")[0]) as never;
    const variantId = name.replace(/\.mp4$/, "");
    console.log(`gating ${name}...`);
    try {
      const report = await runTwelveLabsFinalGate({
        companyId,
        variantId,
        scope: "production",
        videoPath,
        inputProps: props,
        force: true,
      });
      const issues: Record<string, number> = {};
      for (const issue of (report as { issues?: Array<{ type?: string }> }).issues ?? []) {
        const key = String(issue.type ?? "?");
        issues[key] = (issues[key] ?? 0) + 1;
      }
      const flat = report as { publishScore?: number; score?: number; decision?: string };
      rows.push({ name, score: flat.publishScore ?? flat.score, decision: flat.decision, issues });
    } catch (error) {
      console.log(`  gate error: ${error instanceof Error ? error.message : error}`);
    }
  }

  console.log("\n=== CALIBRATION (current prompt) ===");
  const decisions: Record<string, number> = {};
  const allIssues: Record<string, number> = {};
  for (const row of rows) {
    decisions[row.decision ?? "?"] = (decisions[row.decision ?? "?"] ?? 0) + 1;
    for (const [k, v] of Object.entries(row.issues)) allIssues[k] = (allIssues[k] ?? 0) + v;
    console.log(`  ${row.name.slice(0, 58)} score=${row.score} decision=${row.decision} issues=${JSON.stringify(row.issues)}`);
  }
  console.log("decisions:", decisions);
  console.log("issue totals:", allIssues);
  const scores = rows.map((r) => r.score).filter((s): s is number => typeof s === "number").sort((a, b) => a - b);
  if (scores.length) {
    console.log(`scores: min=${scores[0]} median=${scores[Math.floor(scores.length / 2)]} max=${scores[scores.length - 1]}`);
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => { console.error("calibration failed:", error); process.exit(1); },
);
