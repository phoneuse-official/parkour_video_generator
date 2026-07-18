/**
 * Mint visual quality contracts for an existing script workbook.
 *
 * Client-delivered workbooks carry finished script text but no
 * qualityContract, so the exclusive batch preflight (correctly) refuses to
 * render them. This tool runs the SAME deterministic, no-spend contract
 * builder the script generator uses (buildExclusiveVisualContract) over each
 * row and writes a contract-bearing copy of the workbook. Rows whose contract
 * comes back unapproved are reported with their reasons and left unapproved —
 * the preflight will keep refusing them, which is the intended fail-closed
 * behavior.
 *
 * Usage:
 *   node --conditions=react-server --import tsx scripts/mint-workbook-contracts.ts \
 *     --company=cluely --in=/path/workbook.json --out=/path/workbook-contracted.json
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
  buildExclusiveVisualContract,
} from "../lib/exclusiveVisualContract";
import { defaultCtaTokens } from "../lib/beatTimeline";

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<number> {
  const companyId = argValue("company");
  const inPath = argValue("in");
  const outPath = argValue("out");
  if (!companyId || !inPath || !outPath) {
    console.error("Usage: --company=<id> --in=<workbook.json> --out=<workbook-contracted.json>");
    return 2;
  }
  const workbook = JSON.parse(await readFile(path.resolve(inPath), "utf8")) as {
    companyId?: string;
    scripts?: Array<{ number: number; angle?: string; script: string; qualityContract?: unknown }>;
  };
  const rows = workbook.scripts ?? [];
  if (rows.length === 0) {
    console.error("Workbook has no scripts.");
    return 1;
  }
  const ctaTokens = defaultCtaTokens(companyId);
  let approved = 0;
  const rejected: Array<{ number: number; reasons: string[] }> = [];
  for (const row of rows) {
    const contract = await buildExclusiveVisualContract({
      companyId,
      referenceId: "G01",
      script: row.script,
      approvedCtaTokens: ctaTokens,
      authoringPlanVersion: EXCLUSIVE_DYNAMIC_MULTI_AI_PLAN_VERSION,
    });
    row.qualityContract = contract;
    if (contract.approved) {
      approved += 1;
    } else {
      rejected.push({ number: row.number, reasons: contract.errors.slice(0, 4) });
    }
  }
  await writeFile(path.resolve(outPath), JSON.stringify(workbook, null, 2), "utf8");
  console.log(`minted ${rows.length} contracts for ${companyId}: ${approved} approved, ${rejected.length} unapproved`);
  for (const item of rejected.slice(0, 10)) {
    console.log(`  [${item.number}] ${item.reasons.join(" | ")}`);
  }
  if (rejected.length > 10) console.log(`  ... and ${rejected.length - 10} more`);
  console.log(`out: ${path.resolve(outPath)}`);
  return rejected.length === rows.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
